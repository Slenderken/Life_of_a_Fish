import * as THREE from 'three';
import type { ChopStationBridge } from '../world/WoodChoppingStation';

const UP = new THREE.Vector3(0, 1, 0);
const LOCAL_FORWARD = new THREE.Vector3(1, 0, 0);
const LOCAL_RIGHT = new THREE.Vector3(0, 0, 1);
const HAND_AXIS = new THREE.Vector3(0, 1, 0);

const _vA = new THREE.Vector3();
const _vB = new THREE.Vector3();
const _qA = new THREE.Quaternion();
const _qB = new THREE.Quaternion();
const _qC = new THREE.Quaternion();

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / Math.max(1e-6, edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function smootherstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / Math.max(1e-6, edge1 - edge0), 0, 1);
  return t * t * t * (t * (t * 6 - 15) + 10);
}

function damp(current: number, target: number, lambda: number, dt: number): number {
  return lerp(current, target, 1 - Math.exp(-lambda * Math.max(0, dt)));
}

function pulse(t: number, start: number, rise: number, hold: number, fall: number): number {
  const a = smoothstep(start, start + rise, t);
  const b = 1 - smoothstep(start + rise + hold, start + rise + hold + fall, t);
  return a * b;
}

function applyWorldDeltaRotation(bone: THREE.Object3D, worldDelta: THREE.Quaternion): void {
  const parent = bone.parent;
  if (!parent) {
    bone.quaternion.premultiply(worldDelta);
    bone.updateMatrixWorld(true);
    return;
  }
  const parentWorldQuat = parent.getWorldQuaternion(_qA);
  const currentWorldQuat = bone.getWorldQuaternion(_qB);
  const targetWorldQuat = _qC.copy(worldDelta).multiply(currentWorldQuat);
  bone.quaternion.copy(parentWorldQuat.invert().multiply(targetWorldQuat));
  bone.updateMatrixWorld(true);
}

export interface PondInteractionBridge {
  waterY: number;
  pondCenter: THREE.Vector3;
  bobberRest: THREE.Vector3;
  getFishWorldPositions: () => THREE.Vector3[];
  onScatterFeed?: (palmWorld: THREE.Vector3) => void;
  onWaterRipple?: (worldPos: THREE.Vector3, radius?: number, strength?: number) => void;
}

export interface SwingWorldFrame {
  seatPos: THREE.Vector3;
  seatForward: THREE.Vector3;
  seatUp: THREE.Vector3;
  leftRopePos: THREE.Vector3;
  rightRopePos: THREE.Vector3;
  ropeUp: THREE.Vector3;
  swingAngle: number;
  swingVelNorm: number;
}

export interface RouteSampler {
  length: number;
  point: (distance: number) => THREE.Vector3;
  heading: (distance: number) => THREE.Vector3;
}

export interface PhoneWorldPose {
  position: THREE.Vector3;
  quaternion: THREE.Quaternion;
  visible: boolean;
}

interface BoneRest {
  position: THREE.Vector3;
  quaternion: THREE.Quaternion;
  scale: THREE.Vector3;
}

interface ArmSolveOptions {
  usePalm?: boolean;
  clavicleWeight?: number;
  maxReachRatio?: number;
  handWeight?: number;
  palmNormalWorld?: THREE.Vector3;
  palmWeight?: number;
  handRoll?: number;
}

interface SimpleFishRig {
  group: THREE.Group;
  tailPivot1: THREE.Group;
  tailPivot2: THREE.Group;
  leftFin: THREE.Mesh;
  rightFin: THREE.Mesh;
}

function createSimpleFishMesh(primaryHex: number, accentHex: number, scale = 1.0): SimpleFishRig {
  const group = new THREE.Group();
  const bodyMat = new THREE.MeshStandardMaterial({ color: primaryHex, roughness: 0.45, metalness: 0.04 });
  const finMat = new THREE.MeshStandardMaterial({
    color: accentHex,
    roughness: 0.55,
    metalness: 0.02,
    side: THREE.DoubleSide,
  });
  const eyeMat = new THREE.MeshStandardMaterial({ color: 0x1d2428, roughness: 0.2 });

  const headMesh = new THREE.Mesh(new THREE.SphereGeometry(0.068, 12, 10), bodyMat);
  headMesh.scale.set(1.65, 0.92, 0.72);
  headMesh.castShadow = true;
  group.add(headMesh);

  const spot = new THREE.Mesh(new THREE.SphereGeometry(0.046, 10, 8), finMat);
  spot.position.set(0.015, 0.032, 0);
  spot.scale.set(1.25, 0.55, 0.72);
  group.add(spot);

  for (const s of [-1, 1]) {
    const eye = new THREE.Mesh(new THREE.SphereGeometry(0.012, 8, 8), eyeMat);
    eye.position.set(0.078, 0.016, s * 0.034);
    group.add(eye);
  }

  const finGeo = new THREE.CircleGeometry(0.036, 8);
  const leftFin = new THREE.Mesh(finGeo, finMat);
  leftFin.position.set(0.02, -0.018, -0.046);
  leftFin.rotation.set(0.6, 0.5, 0.3);
  leftFin.scale.set(1.2, 0.55, 1);
  group.add(leftFin);

  const rightFin = new THREE.Mesh(finGeo, finMat);
  rightFin.position.set(0.02, -0.018, 0.046);
  rightFin.rotation.set(-0.6, -0.5, 0.3);
  rightFin.scale.set(1.2, 0.55, 1);
  group.add(rightFin);

  const tailPivot1 = new THREE.Group();
  tailPivot1.position.set(-0.085, 0, 0);
  const midTail = new THREE.Mesh(new THREE.ConeGeometry(0.044, 0.11, 10), bodyMat);
  midTail.rotation.z = Math.PI / 2;
  midTail.position.set(-0.045, 0, 0);
  midTail.scale.set(0.95, 1, 0.55);
  tailPivot1.add(midTail);
  group.add(tailPivot1);

  const tailPivot2 = new THREE.Group();
  tailPivot2.position.set(-0.095, 0, 0);
  const finShape = new THREE.Shape();
  finShape.moveTo(0, 0);
  finShape.quadraticCurveTo(-0.05, 0.055, -0.095, 0.062);
  finShape.quadraticCurveTo(-0.065, 0, -0.095, -0.062);
  finShape.quadraticCurveTo(-0.05, -0.055, 0, 0);
  const tailFinMesh = new THREE.Mesh(new THREE.ShapeGeometry(finShape), finMat);
  tailPivot2.add(tailFinMesh);
  tailPivot1.add(tailPivot2);

  group.scale.setScalar(scale);
  return { group, tailPivot1, tailPivot2, leftFin, rightFin };
}

class FoodBowlProp {
  readonly root = new THREE.Group();
  readonly leftGripSocket = new THREE.Object3D();
  readonly scoopSocket = new THREE.Object3D();

  constructor(parent: THREE.Object3D, charScale: number) {
    this.root.name = 'Procedural_FoodBowl';
    this.root.visible = false;
    this.root.scale.setScalar(charScale);
    parent.add(this.root);

    const pts = [
      new THREE.Vector2(0.001, 0.0),
      new THREE.Vector2(0.048, 0.0),
      new THREE.Vector2(0.072, 0.025),
      new THREE.Vector2(0.084, 0.068),
      new THREE.Vector2(0.080, 0.072),
      new THREE.Vector2(0.070, 0.064),
      new THREE.Vector2(0.056, 0.024),
      new THREE.Vector2(0.001, 0.012),
    ];
    const bowlMat = new THREE.MeshStandardMaterial({ color: 0x4b747a, roughness: 0.42, metalness: 0.05 });
    const bowlMesh = new THREE.Mesh(new THREE.LatheGeometry(pts, 20), bowlMat);
    bowlMesh.castShadow = true;
    bowlMesh.receiveShadow = true;
    this.root.add(bowlMesh);

    const foodMat = new THREE.MeshStandardMaterial({ color: 0xdca859, roughness: 0.85 });
    const mound = new THREE.Mesh(new THREE.SphereGeometry(0.066, 12, 8), foodMat);
    mound.position.set(0, 0.046, 0);
    mound.scale.set(1, 0.34, 1);
    this.root.add(mound);

    const pelletGeo = new THREE.SphereGeometry(0.009, 6, 5);
    const pelletMat = new THREE.MeshStandardMaterial({ color: 0xebb969, roughness: 0.78 });
    for (let i = 0; i < 14; i++) {
      const a = i * 2.399;
      const r = 0.014 + (i / 14) * 0.044;
      const dot = new THREE.Mesh(pelletGeo, pelletMat);
      dot.position.set(Math.cos(a) * r, 0.064 - r * 0.14, Math.sin(a) * r);
      this.root.add(dot);
    }

    this.leftGripSocket.position.set(-0.01, 0.032, -0.078);
    this.root.add(this.leftGripSocket);

    this.scoopSocket.position.set(0.01, 0.065, 0.01);
    this.root.add(this.scoopSocket);
  }
}

class FishingRodProp {
  readonly root = new THREE.Group();
  readonly rodRoot = new THREE.Group();
  readonly reelCrankPivot = new THREE.Group();
  readonly reelKnob: THREE.Mesh;
  readonly segments: THREE.Group[] = [];
  readonly tipSocket = new THREE.Object3D();
  readonly rightGripSocket = new THREE.Object3D();
  readonly leftSupportSocket = new THREE.Object3D();
  readonly lineMesh: THREE.Line;
  readonly bobber = new THREE.Group();
  readonly caughtFish: SimpleFishRig;

  private readonly segCount = 10;
  private readonly segLength = 0.118;
  private readonly linePointsCount = 24;
  private readonly droplets: Array<{ mesh: THREE.Mesh; vel: THREE.Vector3; age: number; maxAge: number }> = [];
  private readonly dropGeo = new THREE.SphereGeometry(0.012, 6, 5);
  private readonly dropMat = new THREE.MeshStandardMaterial({
    color: 0xdff5f7,
    roughness: 0.15,
    transparent: true,
    opacity: 0.85,
  });
  private readonly charScale: number;

  constructor(parent: THREE.Object3D, charScale: number) {
    this.charScale = charScale;
    this.root.name = 'Procedural_FishingSystem';
    this.root.visible = false;
    parent.add(this.root);

    this.rodRoot.scale.setScalar(charScale);
    this.root.add(this.rodRoot);

    const corkMat = new THREE.MeshStandardMaterial({ color: 0xc2986b, roughness: 0.84 });
    const woodMat = new THREE.MeshStandardMaterial({ color: 0x7b5638, roughness: 0.65 });
    const reelMat = new THREE.MeshStandardMaterial({ color: 0x4b5861, roughness: 0.38, metalness: 0.5 });
    const guideMat = new THREE.MeshStandardMaterial({ color: 0x3a4349, roughness: 0.4, metalness: 0.6 });

    const handle = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.017, 0.24, 10), corkMat);
    handle.rotation.z = -Math.PI / 2;
    handle.position.set(0.04, 0, 0);
    handle.castShadow = true;
    this.rodRoot.add(handle);

    const reelBody = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.026, 0.034, 12), reelMat);
    reelBody.rotation.x = Math.PI / 2;
    reelBody.position.set(0.11, -0.036, 0);
    this.rodRoot.add(reelBody);

    this.reelCrankPivot.position.set(0.11, -0.036, -0.024);
    this.rodRoot.add(this.reelCrankPivot);

    const crankArm = new THREE.Mesh(new THREE.BoxGeometry(0.008, 0.042, 0.008), reelMat);
    crankArm.position.set(0, 0.018, 0);
    this.reelCrankPivot.add(crankArm);

    this.reelKnob = new THREE.Mesh(new THREE.CylinderGeometry(0.009, 0.009, 0.022, 8), corkMat);
    this.reelKnob.rotation.x = Math.PI / 2;
    this.reelKnob.position.set(0, 0.038, -0.012);
    this.reelCrankPivot.add(this.reelKnob);

    let parentSeg: THREE.Object3D = this.rodRoot;
    for (let i = 0; i < this.segCount; i++) {
      const segPivot = new THREE.Group();
      segPivot.position.set(i === 0 ? 0.15 : this.segLength, 0, 0);
      parentSeg.add(segPivot);

      const r0 = lerp(0.012, 0.0032, i / this.segCount);
      const r1 = lerp(0.012, 0.0032, (i + 1) / this.segCount);
      const cyl = new THREE.Mesh(new THREE.CylinderGeometry(r1, r0, this.segLength + 0.004, 8), woodMat);
      cyl.rotation.z = -Math.PI / 2;
      cyl.position.set(this.segLength * 0.5, 0, 0);
      cyl.castShadow = true;
      segPivot.add(cyl);

      if (i % 2 === 1 || i === this.segCount - 1) {
        const guide = new THREE.Mesh(new THREE.TorusGeometry(0.0085, 0.0018, 6, 10), guideMat);
        guide.position.set(this.segLength * 0.85, -r1 - 0.008, 0);
        guide.rotation.y = Math.PI / 2;
        segPivot.add(guide);
      }

      this.segments.push(segPivot);
      parentSeg = segPivot;
    }

    this.tipSocket.position.set(this.segLength, -0.006, 0);
    parentSeg.add(this.tipSocket);

    this.rightGripSocket.position.set(0.01, 0, 0);
    this.rodRoot.add(this.rightGripSocket);

    this.leftSupportSocket.position.set(0.115, -0.004, -0.01);
    this.rodRoot.add(this.leftSupportSocket);

    const lineGeo = new THREE.BufferGeometry();
    lineGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(this.linePointsCount * 3), 3));
    this.lineMesh = new THREE.Line(
      lineGeo,
      new THREE.LineBasicMaterial({ color: 0xeef5f7, transparent: true, opacity: 0.82 })
    );
    this.lineMesh.frustumCulled = false;
    this.root.add(this.lineMesh);

    this.bobber.scale.setScalar(charScale);
    const bobTop = new THREE.Mesh(
      new THREE.SphereGeometry(0.032, 12, 8, 0, Math.PI * 2, 0, Math.PI * 0.52),
      new THREE.MeshStandardMaterial({ color: 0xd94e3b, roughness: 0.35 })
    );
    const bobBot = new THREE.Mesh(
      new THREE.SphereGeometry(0.032, 12, 8, 0, Math.PI * 2, Math.PI * 0.48, Math.PI * 0.52),
      new THREE.MeshStandardMaterial({ color: 0xf7efe1, roughness: 0.42 })
    );
    const bobPin = new THREE.Mesh(
      new THREE.CylinderGeometry(0.0045, 0.0045, 0.072, 6),
      new THREE.MeshStandardMaterial({ color: 0xf7efe1, roughness: 0.5 })
    );
    bobPin.position.y = 0.022;
    this.bobber.add(bobTop, bobBot, bobPin);
    this.root.add(this.bobber);

    this.caughtFish = createSimpleFishMesh(0xe97b42, 0xfff3de, 1.18 * charScale);
    this.caughtFish.group.visible = false;
    this.root.add(this.caughtFish.group);
  }

  setBend(bendDown: number, bendSide = 0, crankAngle = 0): void {
    this.reelCrankPivot.rotation.z = crankAngle;
    for (let i = 0; i < this.segCount; i++) {
      const frac = (i + 1) / this.segCount;
      const flex = 0.25 + 1.35 * frac * frac;
      this.segments[i].rotation.z = -bendDown * 0.145 * flex;
      this.segments[i].rotation.y = bendSide * 0.09 * flex;
    }
    this.rodRoot.updateMatrixWorld(true);
  }

  getTipWorld(out = new THREE.Vector3()): THREE.Vector3 {
    this.rodRoot.updateMatrixWorld(true);
    return this.tipSocket.getWorldPosition(out);
  }

  getReelKnobWorld(out = new THREE.Vector3()): THREE.Vector3 {
    this.rodRoot.updateMatrixWorld(true);
    return this.reelKnob.getWorldPosition(out);
  }

  updateLine(endWorld: THREE.Vector3, slackSag = 0.08, intermediatePoint: THREE.Vector3 | null = null): void {
    const start = this.getTipWorld(new THREE.Vector3());
    const posAttr = this.lineMesh.geometry.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < this.linePointsCount; i++) {
      const u = i / (this.linePointsCount - 1);
      if (intermediatePoint) {
        if (u <= 0.65) {
          const s = u / 0.65;
          _vA.lerpVectors(start, intermediatePoint, s);
          _vA.y -= Math.sin(s * Math.PI) * slackSag;
        } else {
          const s = (u - 0.65) / 0.35;
          _vA.lerpVectors(intermediatePoint, endWorld, s);
        }
      } else {
        _vA.lerpVectors(start, endWorld, u);
        _vA.y -= Math.sin(u * Math.PI) * slackSag;
      }
      posAttr.setXYZ(i, _vA.x, _vA.y, _vA.z);
    }
    posAttr.needsUpdate = true;
  }

  spawnSplash(originWorld: THREE.Vector3, count = 6, energy = 0.8): void {
    const sc = this.charScale;
    for (let i = 0; i < count; i++) {
      const mesh = new THREE.Mesh(this.dropGeo, this.dropMat);
      mesh.position.copy(originWorld);
      mesh.scale.setScalar((0.65 + Math.random() * 0.6) * sc);
      const a = Math.random() * Math.PI * 2;
      const sp = (0.35 + Math.random() * 0.6) * energy * sc;
      const vel = new THREE.Vector3(
        Math.cos(a) * sp,
        (0.9 + Math.random() * 0.8) * energy * sc,
        Math.sin(a) * sp
      );
      this.root.add(mesh);
      this.droplets.push({ mesh, vel, age: 0, maxAge: 0.68 });
    }
  }

  updateDroplets(dt: number, waterY: number): void {
    const g = 7.8 * this.charScale;
    for (let i = this.droplets.length - 1; i >= 0; i--) {
      const d = this.droplets[i];
      d.age += dt;
      d.vel.y -= g * dt;
      d.mesh.position.addScaledVector(d.vel, dt);
      if (d.age >= d.maxAge || d.mesh.position.y < waterY - 0.03) {
        this.root.remove(d.mesh);
        this.droplets.splice(i, 1);
      }
    }
  }

  clearDroplets(): void {
    for (const d of this.droplets) this.root.remove(d.mesh);
    this.droplets.length = 0;
  }
}

class FishBasinProp {
  readonly root = new THREE.Group();
  readonly leftHandleSocket = new THREE.Object3D();
  readonly rightHandleSocket = new THREE.Object3D();
  private readonly waterPivot = new THREE.Group();
  private readonly fishInBasin: SimpleFishRig[];

  constructor(parent: THREE.Object3D, charScale: number) {
    this.root.name = 'Procedural_FishBasin';
    this.root.visible = false;
    this.root.scale.setScalar(charScale);
    parent.add(this.root);

    const radiusTop = 0.128;
    const radiusBot = 0.104;
    const height = 0.108;

    const woodMat = new THREE.MeshStandardMaterial({ color: 0xa0754e, roughness: 0.78 });
    const bandMat = new THREE.MeshStandardMaterial({ color: 0x565c61, roughness: 0.5, metalness: 0.4 });
    const innerMat = new THREE.MeshStandardMaterial({ color: 0x7f5b3c, roughness: 0.85, side: THREE.BackSide });

    const outer = new THREE.Mesh(
      new THREE.CylinderGeometry(radiusTop, radiusBot, height, 20, 1, true),
      woodMat
    );
    outer.position.y = height * 0.5;
    outer.castShadow = true;
    outer.receiveShadow = true;
    this.root.add(outer);

    const inner = new THREE.Mesh(
      new THREE.CylinderGeometry(radiusTop - 0.008, radiusBot - 0.008, height - 0.006, 20, 1, true),
      innerMat
    );
    inner.position.y = height * 0.5;
    this.root.add(inner);

    const rim = new THREE.Mesh(new THREE.TorusGeometry(radiusTop - 0.004, 0.007, 8, 24), woodMat);
    rim.rotation.x = Math.PI / 2;
    rim.position.y = height;
    this.root.add(rim);

    const floor = new THREE.Mesh(new THREE.CircleGeometry(radiusBot, 20), woodMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = 0.008;
    this.root.add(floor);

    for (const y of [0.028, 0.082]) {
      const r = lerp(radiusBot, radiusTop, y / height) + 0.002;
      const hoop = new THREE.Mesh(new THREE.TorusGeometry(r, 0.0038, 6, 24), bandMat);
      hoop.rotation.x = Math.PI / 2;
      hoop.position.y = y;
      this.root.add(hoop);
    }

    const handleMat = new THREE.MeshStandardMaterial({ color: 0x765336, roughness: 0.8 });
    for (const sz of [-1, 1]) {
      const handle = new THREE.Mesh(new THREE.TorusGeometry(0.024, 0.0065, 8, 12, Math.PI), handleMat);
      handle.position.set(0, height - 0.022, sz * (radiusTop + 0.004));
      handle.rotation.x = sz > 0 ? Math.PI * 0.5 : -Math.PI * 0.5;
      handle.castShadow = true;
      this.root.add(handle);
    }

    this.leftHandleSocket.position.set(0.008, height * 0.56, -(radiusTop + 0.006));
    this.root.add(this.leftHandleSocket);
    this.rightHandleSocket.position.set(0.008, height * 0.56, radiusTop + 0.006);
    this.root.add(this.rightHandleSocket);

    this.waterPivot.position.y = height * 0.72;
    this.root.add(this.waterPivot);

    const waterMesh = new THREE.Mesh(
      new THREE.CircleGeometry(radiusTop - 0.012, 20),
      new THREE.MeshStandardMaterial({
        color: 0x6cb5ba,
        roughness: 0.14,
        metalness: 0.05,
        transparent: true,
        opacity: 0.62,
      })
    );
    waterMesh.rotation.x = -Math.PI / 2;
    this.waterPivot.add(waterMesh);

    this.fishInBasin = [
      createSimpleFishMesh(0xe97d47, 0xfff2dc, 0.44),
      createSimpleFishMesh(0xf0b254, 0xfff5e4, 0.38),
    ];
    for (const f of this.fishInBasin) this.waterPivot.add(f.group);
  }

  updateContents(time: number, sloshPitch: number, sloshRoll: number): void {
    this.waterPivot.rotation.z = clamp(sloshPitch, -0.14, 0.14);
    this.waterPivot.rotation.x = clamp(sloshRoll, -0.14, 0.14);

    for (let i = 0; i < this.fishInBasin.length; i++) {
      const f = this.fishInBasin[i];
      const ang = time * (1.25 + i * 0.32) * (i === 0 ? 1 : -1) + i * 2.4;
      const rad = i === 0 ? 0.056 : 0.042;
      f.group.position.set(Math.cos(ang) * rad, -0.016 - i * 0.011, Math.sin(ang) * rad);
      const tangent = ang + (i === 0 ? Math.PI * 0.5 : -Math.PI * 0.5);
      f.group.rotation.y = -tangent;
      f.tailPivot1.rotation.y = Math.sin(time * 8.5 + i * 2) * 0.38;
      f.tailPivot2.rotation.y = Math.sin(time * 8.5 + i * 2 - 0.8) * 0.45;
    }
  }
}

/**
 * Stylized low-poly splitting axe prop for the wood-chopping activity.
 * Local frame: +X along 6-sided hickory shaft (pommel 0 -> eye 0.535m), -Y cutting bit.
 */
class SplittingAxeProp {
  readonly root: THREE.Group;
  readonly lowerGripSocket: THREE.Object3D;
  readonly upperGripSocket: THREE.Object3D;
  readonly bladeEdgeSocket: THREE.Object3D;
  private readonly hickoryTex: THREE.CanvasTexture;

  constructor(parent: THREE.Object3D, charScale: number) {
    this.root = new THREE.Group();
    this.root.name = 'Procedural_SplittingAxe';
    this.root.visible = false;
    this.root.scale.setScalar(charScale);
    parent.add(this.root);

    // Clean stylized hickory grain texture
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#c89862';
    ctx.fillRect(0, 0, 128, 128);
    for (let i = 0; i < 14; i++) {
      const y = (i / 14) * 128;
      ctx.strokeStyle = i % 3 === 0 ? 'rgba(120, 76, 38, 0.22)' : 'rgba(250, 228, 188, 0.18)';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(128, y + (i % 2 ? 2 : -2));
      ctx.stroke();
    }
    this.hickoryTex = new THREE.CanvasTexture(c);
    this.hickoryTex.wrapS = this.hickoryTex.wrapT = THREE.RepeatWrapping;
    this.hickoryTex.colorSpace = THREE.SRGBColorSpace;

    const hickoryMat = new THREE.MeshStandardMaterial({
      map: this.hickoryTex,
      roughness: 0.76,
      metalness: 0.02,
      flatShading: true,
    });
    const leatherMat = new THREE.MeshStandardMaterial({
      color: 0x6b4128,
      roughness: 0.86,
      metalness: 0.02,
      flatShading: true,
    });
    const forgedIronMat = new THREE.MeshStandardMaterial({
      color: 0x4c5660,
      roughness: 0.48,
      metalness: 0.62,
      flatShading: true,
    });
    const honedSteelMat = new THREE.MeshStandardMaterial({
      color: 0xdce4e9,
      roughness: 0.30,
      metalness: 0.72,
      flatShading: true,
    });

    const handleLen = 0.58;
    const segs = 10;
    const rings = 6;
    const positions: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];
    const profileAt = (u: number) => {
      const ry =
        u < 0.08
          ? lerp(0.022, 0.0155, u / 0.08)
          : u < 0.72
            ? lerp(0.0155, 0.0144, (u - 0.08) / 0.64)
            : lerp(0.0144, 0.0195, (u - 0.72) / 0.28);
      const rz = ry * 0.74;
      const cy =
        Math.sin((u - 0.18) * Math.PI * 1.4) * 0.005 * smoothstep(0.18, 0.82, u) -
        (1 - smoothstep(0, 0.11, u)) * 0.006;
      return { x: u * handleLen, cy, ry, rz };
    };
    for (let i = 0; i <= segs; i++) {
      const u = i / segs;
      const { x, cy, ry, rz } = profileAt(u);
      for (let j = 0; j <= rings; j++) {
        const v = j / rings;
        const a = v * Math.PI * 2;
        positions.push(x, cy + Math.sin(a) * ry, Math.cos(a) * rz);
        uvs.push(u * 2.2, v);
      }
    }
    const stride = rings + 1;
    for (let i = 0; i < segs; i++) {
      for (let j = 0; j < rings; j++) {
        const a = i * stride + j;
        const b = a + 1;
        const cc = a + stride + 1;
        const d = a + stride;
        indices.push(a, d, b, b, d, cc);
      }
    }
    const handleGeo = new THREE.BufferGeometry();
    handleGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    handleGeo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    handleGeo.setIndex(indices);
    handleGeo.computeVertexNormals();
    const handleMesh = new THREE.Mesh(handleGeo, hickoryMat);
    handleMesh.castShadow = true;
    handleMesh.receiveShadow = true;
    this.root.add(handleMesh);

    const pommel = new THREE.Mesh(new THREE.DodecahedronGeometry(0.021, 0), hickoryMat);
    pommel.scale.set(0.62, 1.05, 0.78);
    pommel.position.set(0.002, -0.005, 0);
    pommel.castShadow = true;
    this.root.add(pommel);

    const topWedge = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.032, 0.016), leatherMat);
    topWedge.position.set(handleLen + 0.002, 0.002, 0);
    this.root.add(topWedge);

    const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.0185, 0.0165, 0.062, 6), leatherMat);
    collar.rotation.z = -Math.PI / 2;
    collar.scale.set(1, 1, 0.8);
    collar.position.set(0.452, 0.003, 0);
    collar.castShadow = true;
    this.root.add(collar);

    const lowerWrap = new THREE.Mesh(new THREE.CylinderGeometry(0.0168, 0.0176, 0.046, 6), leatherMat);
    lowerWrap.rotation.z = -Math.PI / 2;
    lowerWrap.scale.set(1, 1, 0.8);
    lowerWrap.position.set(0.062, -0.001, 0);
    this.root.add(lowerWrap);

    const headGroup = new THREE.Group();
    headGroup.position.set(0.535, 0.002, 0);
    this.root.add(headGroup);

    const headShape = new THREE.Shape();
    headShape.moveTo(-0.034, 0.044);
    headShape.lineTo(0.034, 0.044);
    headShape.lineTo(0.038, -0.014);
    headShape.lineTo(0.058, -0.090);
    headShape.lineTo(0.002, -0.104);
    headShape.lineTo(-0.052, -0.088);
    headShape.lineTo(-0.036, -0.014);
    headShape.closePath();

    const headGeo = new THREE.ExtrudeGeometry(headShape, {
      depth: 0.030,
      bevelEnabled: true,
      bevelThickness: 0.005,
      bevelSize: 0.0035,
      bevelSegments: 1,
      curveSegments: 3,
    });
    headGeo.translate(0, 0, -0.015);
    const hPos = headGeo.attributes.position;
    for (let i = 0; i < hPos.count; i++) {
      const vy = hPos.getY(i);
      const vz = hPos.getZ(i);
      const taper = clamp(lerp(1.0, 0.16, smoothstep(0.018, -0.096, vy)), 0.16, 1.0);
      hPos.setZ(i, vz * taper);
    }
    headGeo.computeVertexNormals();
    const headMesh = new THREE.Mesh(headGeo, forgedIronMat);
    headMesh.castShadow = true;
    headMesh.receiveShadow = true;
    headGroup.add(headMesh);

    const edgeShape = new THREE.Shape();
    edgeShape.moveTo(-0.050, -0.075);
    edgeShape.lineTo(0.002, -0.088);
    edgeShape.lineTo(0.056, -0.077);
    edgeShape.lineTo(0.061, -0.099);
    edgeShape.lineTo(0.002, -0.114);
    edgeShape.lineTo(-0.055, -0.097);
    edgeShape.closePath();

    const edgeGeo = new THREE.ExtrudeGeometry(edgeShape, {
      depth: 0.0095,
      bevelEnabled: true,
      bevelThickness: 0.0014,
      bevelSize: 0.0008,
      bevelSegments: 1,
      curveSegments: 2,
    });
    edgeGeo.translate(0, 0, -0.00475);
    const ePos = edgeGeo.attributes.position;
    for (let i = 0; i < ePos.count; i++) {
      const vy = ePos.getY(i);
      const vz = ePos.getZ(i);
      const sharp = clamp(lerp(1.0, 0.10, smoothstep(-0.076, -0.110, vy)), 0.10, 1.0);
      ePos.setZ(i, vz * sharp);
    }
    edgeGeo.computeVertexNormals();
    const edgeMesh = new THREE.Mesh(edgeGeo, honedSteelMat);
    edgeMesh.castShadow = true;
    headGroup.add(edgeMesh);

    this.lowerGripSocket = new THREE.Object3D();
    this.lowerGripSocket.position.set(0.062, 0, 0);
    this.root.add(this.lowerGripSocket);

    this.upperGripSocket = new THREE.Object3D();
    this.upperGripSocket.position.set(0.375, 0, 0);
    this.root.add(this.upperGripSocket);

    this.bladeEdgeSocket = new THREE.Object3D();
    this.bladeEdgeSocket.position.set(0.535, -0.108, 0);
    this.root.add(this.bladeEdgeSocket);
  }

  setUpperGrip(s: number): void {
    this.upperGripSocket.position.set(clamp(s, 0.118, 0.435), 0, 0);
  }

  disposeTexture(): void {
    this.hickoryTex.dispose();
  }
}

interface ChopKeyframe {
  t: number;
  hold: boolean;
  hipX: number;
  hipY: number;
  hipZ: number;
  torsoPitch: number;
  torsoYaw: number;
  torsoRoll: number;
  axeX: number;
  axeY: number;
  axeZ: number;
  axePitch: number;
  axeYaw: number;
  axeRoll: number;
  upperGrip: number;
}

type ChopChannel = Exclude<keyof ChopKeyframe, 't' | 'hold'>;

const CHOP_CHANNELS: readonly ChopChannel[] = [
  'hipX', 'hipY', 'hipZ',
  'torsoPitch', 'torsoYaw', 'torsoRoll',
  'axeX', 'axeY', 'axeZ',
  'axePitch', 'axeYaw', 'axeRoll', 'upperGrip',
];

const CHOP_CYCLE_DURATION = 3.90;

const CHOP_KEYFRAMES: readonly ChopKeyframe[] = [
  { // 0: Diagonal cross-body ready stance — lead hand choked up near axe head
    t: 0.00, hold: true,
    hipX: 0.004, hipY: -0.020, hipZ: 0.004,
    torsoPitch: 0.09, torsoYaw: -0.08, torsoRoll: 0.01,
    axeX: 0.085, axeY: 0.432, axeZ: -0.165,
    axePitch: -0.04, axeYaw: -1.24, axeRoll: 0.10, upperGrip: 0.375,
  },
  { // 1: Subtle aim settle before loading
    t: 0.40, hold: false,
    hipX: 0.006, hipY: -0.024, hipZ: 0.007,
    torsoPitch: 0.11, torsoYaw: -0.11, torsoRoll: 0.016,
    axeX: 0.086, axeY: 0.426, axeZ: -0.155,
    axePitch: -0.02, axeYaw: -1.18, axeRoll: 0.08, upperGrip: 0.375,
  },
  { // 2: Anticipation knee-dip & right-hip coil
    t: 0.78, hold: false,
    hipX: -0.006, hipY: -0.042, hipZ: 0.020,
    torsoPitch: 0.14, torsoYaw: -0.24, torsoRoll: 0.036,
    axeX: 0.072, axeY: 0.406, axeZ: -0.115,
    axePitch: 0.14, axeYaw: -1.04, axeRoll: 0.02, upperGrip: 0.370,
  },
  { // 3: Pass-through mid-hoist outside right cheek
    t: 1.24, hold: false,
    hipX: -0.014, hipY: -0.010, hipZ: 0.024,
    torsoPitch: -0.04, torsoYaw: -0.29, torsoRoll: -0.055,
    axeX: 0.088, axeY: 0.460, axeZ: -0.050,
    axePitch: 0.68, axeYaw: -0.90, axeRoll: -0.08, upperGrip: 0.335,
  },
  { // 4: High over-right-shoulder apex with left head-tilt dodge
    t: 1.62, hold: false,
    hipX: -0.018, hipY: 0.008, hipZ: 0.018,
    torsoPitch: -0.11, torsoYaw: -0.25, torsoRoll: -0.085,
    axeX: 0.132, axeY: 0.530, axeZ: 0.105,
    axePitch: 1.24, axeYaw: -0.58, axeRoll: -0.12, upperGrip: 0.215,
  },
  { // 5: Brief heavy apex hang (hips initiate drop first)
    t: 1.78, hold: true,
    hipX: -0.010, hipY: -0.008, hipZ: 0.012,
    torsoPitch: -0.08, torsoYaw: -0.18, torsoRoll: -0.060,
    axeX: 0.142, axeY: 0.548, axeZ: 0.095,
    axePitch: 1.30, axeYaw: -0.44, axeRoll: -0.10, upperGrip: 0.205,
  },
  { // 6: Unbroken ballistic downswing -> cleave impact (lead hand slid to pommel!)
    t: 2.07, hold: true,
    hipX: 0.044, hipY: -0.068, hipZ: -0.006,
    torsoPitch: 0.36, torsoYaw: 0.06, torsoRoll: -0.010,
    axeX: 0.158, axeY: 0.424, axeZ: 0.000,
    axePitch: -0.09, axeYaw: 0.00, axeRoll: 0.00, upperGrip: 0.130,
  },
  { // 7: Brief grounded follow-through absorption hold
    t: 2.44, hold: true,
    hipX: 0.036, hipY: -0.058, hipZ: -0.004,
    torsoPitch: 0.30, torsoYaw: 0.04, torsoRoll: -0.008,
    axeX: 0.158, axeY: 0.428, axeZ: 0.000,
    axePitch: -0.08, axeYaw: 0.00, axeRoll: 0.00, upperGrip: 0.136,
  },
  { // 8: Pass-through recovery sweep (front hand slides back up shaft)
    t: 2.98, hold: false,
    hipX: 0.012, hipY: -0.028, hipZ: 0.004,
    torsoPitch: 0.13, torsoYaw: -0.05, torsoRoll: 0.006,
    axeX: 0.120, axeY: 0.448, axeZ: -0.072,
    axePitch: -0.02, axeYaw: -0.78, axeRoll: 0.08, upperGrip: 0.275,
  },
  { // 9: Relaxed settle back into diagonal ready stance
    t: 3.50, hold: false,
    hipX: 0.004, hipY: -0.020, hipZ: 0.005,
    torsoPitch: 0.09, torsoYaw: -0.08, torsoRoll: 0.011,
    axeX: 0.088, axeY: 0.433, axeZ: -0.158,
    axePitch: -0.04, axeYaw: -1.21, axeRoll: 0.10, upperGrip: 0.372,
  },
  { // 10: Seamless loop closure back to Keyframe 0
    t: 3.90, hold: true,
    hipX: 0.004, hipY: -0.020, hipZ: 0.004,
    torsoPitch: 0.09, torsoYaw: -0.08, torsoRoll: 0.01,
    axeX: 0.085, axeY: 0.432, axeZ: -0.165,
    axePitch: -0.04, axeYaw: -1.24, axeRoll: 0.10, upperGrip: 0.375,
  },
];

const CHOP_TANGENTS: Array<Record<ChopChannel, number>> = (() => {
  const n = CHOP_KEYFRAMES.length;
  const out = Array.from({ length: n }, () => ({} as Record<ChopChannel, number>));
  for (const ch of CHOP_CHANNELS) {
    for (let i = 0; i < n; i++) {
      if (CHOP_KEYFRAMES[i].hold || i === 0 || i === n - 1) {
        out[i][ch] = 0;
        continue;
      }
      const dtPrev = Math.max(1e-4, CHOP_KEYFRAMES[i].t - CHOP_KEYFRAMES[i - 1].t);
      const dtNext = Math.max(1e-4, CHOP_KEYFRAMES[i + 1].t - CHOP_KEYFRAMES[i].t);
      const sPrev = (CHOP_KEYFRAMES[i][ch] - CHOP_KEYFRAMES[i - 1][ch]) / dtPrev;
      const sNext = (CHOP_KEYFRAMES[i + 1][ch] - CHOP_KEYFRAMES[i][ch]) / dtNext;
      if (sPrev * sNext <= 0) {
        out[i][ch] = 0;
      } else {
        const w1 = 2 * dtNext + dtPrev;
        const w2 = dtNext + 2 * dtPrev;
        out[i][ch] = (w1 + w2) / (w1 / sPrev + w2 / sNext);
      }
    }
  }
  return out;
})();

function sampleChopPose(t: number): Record<ChopChannel, number> {
  const aSwing = CHOP_KEYFRAMES[5];
  const bSwing = CHOP_KEYFRAMES[6];
  if (t >= aSwing.t && t <= bSwing.t) {
    const raw = clamp((t - aSwing.t) / (bSwing.t - aSwing.t), 0, 1);
    const w = Math.pow(raw, 2.05);
    const arcBow = Math.sin(w * Math.PI);
    const out = {} as Record<ChopChannel, number>;
    for (const ch of CHOP_CHANNELS) {
      out[ch] = lerp(aSwing[ch], bSwing[ch], w);
    }
    const slideU = smootherstep(0.05, 0.86, raw);
    out.upperGrip = lerp(aSwing.upperGrip, bSwing.upperGrip, slideU);
    out.axeX += arcBow * 0.052;
    out.axeY += arcBow * 0.088;
    return out;
  }

  for (let i = 0; i < CHOP_KEYFRAMES.length - 1; i++) {
    const a = CHOP_KEYFRAMES[i];
    const b = CHOP_KEYFRAMES[i + 1];
    if (t <= b.t || i === CHOP_KEYFRAMES.length - 2) {
      const dtSeg = Math.max(1e-5, b.t - a.t);
      const u = clamp((t - a.t) / dtSeg, 0, 1);
      const u2 = u * u;
      const u3 = u2 * u;
      const h00 = 2 * u3 - 3 * u2 + 1;
      const h10 = u3 - 2 * u2 + u;
      const h01 = -2 * u3 + 3 * u2;
      const h11 = u3 - u2;
      const tA = CHOP_TANGENTS[i];
      const tB = CHOP_TANGENTS[i + 1];
      const out = {} as Record<ChopChannel, number>;
      for (const ch of CHOP_CHANNELS) {
        out[ch] = h00 * a[ch] + h10 * dtSeg * tA[ch] + h01 * b[ch] + h11 * dtSeg * tB[ch];
      }
      return out;
    }
  }
  const fallback = {} as Record<ChopChannel, number>;
  for (const ch of CHOP_CHANNELS) fallback[ch] = CHOP_KEYFRAMES[0][ch];
  return fallback;
}

const BONE_NAMES = [
  'Root', 'Hip', 'Pelvis',
  'Waist', 'Spine01', 'Spine02',
  'NeckTwist01', 'NeckTwist02', 'Head',
  'L_Clavicle', 'L_Upperarm', 'L_UpperarmTwist01', 'L_UpperarmTwist02',
  'L_Forearm', 'L_ForearmTwist01', 'L_ForearmTwist02', 'L_Hand',
  'R_Clavicle', 'R_Upperarm', 'R_UpperarmTwist01', 'R_UpperarmTwist02',
  'R_Forearm', 'R_ForearmTwist01', 'R_ForearmTwist02', 'R_Hand',
  'L_Thigh', 'L_ThighTwist01', 'L_ThighTwist02', 'L_Calf', 'L_CalfTwist01', 'L_CalfTwist02', 'L_Foot', 'L_ToeBase',
  'R_Thigh', 'R_ThighTwist01', 'R_ThighTwist02', 'R_Calf', 'R_CalfTwist01', 'R_CalfTwist02', 'R_Foot', 'R_ToeBase',
  'WhaleTail_01', 'WhaleTail_02', 'WhaleTail_03', 'WhaleTail_04',
] as const;

export type EverydayActivityMode = 'watchFish' | 'feedFish' | 'fishingIdle' | 'catchFish' | 'carryBasin' | 'swing' | 'phoneBed' | 'chopWood';

/**
 * Reusable procedural character animation engine for Whale.glb covering 6 everyday activities:
 *   1. Watch Fish (squatting with both palms propped flat on wooden pier)
 *   2. Feed Fish (cradling bowl, scooping & scattering food pellets, watching fish gather)
 *   3. Fishing Idle (relaxed pier stance, flexible rod, catenary line & bobber)
 *   4. Catch Fish (nibble -> bobber dip -> braced hook-set -> rod bend -> reel -> emerging wriggling fish)
 *   5. Carry Fish Basin (upright balanced walk, palms facing each other on basin handles, zero foot slide)
 *   6. Swing (seated on live swing seat, hands locked on ropes, leg pumping & trailing whale tail)
 */
export class PondAndSwingMotion {
  private readonly rig: THREE.Object3D;
  private readonly bones: Record<string, THREE.Object3D> = {};
  private readonly boneList: THREE.Object3D[] = [];
  private readonly restPose = new Map<THREE.Object3D, BoneRest>();
  private readonly savedPose = new Map<THREE.Object3D, { position: THREE.Vector3; quaternion: THREE.Quaternion }>();
  private readonly eyesSocket: THREE.Object3D | null = null;
  private readonly rightPalmSocket: THREE.Object3D | null = null;

  private readonly charScale: number;
  private readonly lAnkleRestY = 0.029;
  private readonly rAnkleRestY = 0.030;
  private readonly hipRestY = 0.360;
  private readonly palmOffset = 0.052;
  private readonly seatPelvisOffset = 0.138;

  private readonly foodBowl: FoodBowlProp;
  private readonly fishingRod: FishingRodProp;
  private readonly fishBasin: FishBasinProp;
  private readonly woodAxe: SplittingAxeProp;

  // Living base state
  private blinkTimer = 1.6;
  private blinkProgress = -1;
  private doubleBlinkQueued = false;
  private curHeadYaw = 0;
  private curHeadPitch = 0;
  private curHeadRoll = 0;

  // Cross-fade & per-activity state
  private activeMode: EverydayActivityMode | null = null;
  private blendDuration = 0.35;
  private blendElapsed = 0.35;
  private lastTickPerf = 0;

  // Watch Fish state
  private watchFishIdx = 0;
  private watchRetargetTimer = 2.4;
  private watchCuriosity = 0.25;

  // Feed Fish state
  private feedLastCycle = -1;
  private feedScatteredThisCycle = false;
  private feedScatterAimZ = 0;
  private feedScatterDist = 1.15;
  private readonly feedLastScatterWorld = new THREE.Vector3();

  // Fishing & Catch state
  private idleRippleTimer = 1.2;
  private catchDidBiteSplash = false;
  private catchDidEmergeSplash = false;
  private catchTugRippleTimer = 0;
  private catchFishPendulum = 0;
  private catchLastElapsed = -1;

  // Carry Fish Basin state
  private basinBounce = 0;
  private basinVel = 0;
  private sloshPitch = 0;
  private sloshRoll = 0;

  // Chop Wood state
  private chopLastCycle = -1;
  private chopSplitThisCycle = false;
  private chopPlacedLogThisCycle = false;
  private chopLastElapsed = -1;
  chopCyclePhase = 0;

  constructor(
    modelRoot: THREE.Object3D,
    rigNode: THREE.Object3D,
    worldParent: THREE.Object3D,
    charScale: number
  ) {
    this.rig = rigNode;
    this.charScale = charScale;

    for (const name of BONE_NAMES) {
      const bone = modelRoot.getObjectByName(name);
      if (bone) {
        this.bones[name] = bone;
        this.boneList.push(bone);
        this.restPose.set(bone, {
          position: bone.position.clone(),
          quaternion: bone.quaternion.clone(),
          scale: bone.scale.clone(),
        });
      }
    }

    if (this.bones.Head) {
      this.eyesSocket = new THREE.Object3D();
      this.eyesSocket.name = 'Procedural_EyesSocket';
      this.eyesSocket.position.set(0, 0.155, 0.14);
      this.bones.Head.add(this.eyesSocket);
    }
    if (this.bones.R_Hand) {
      this.rightPalmSocket = new THREE.Object3D();
      this.rightPalmSocket.name = 'Procedural_RightPalmSocket';
      this.rightPalmSocket.position.set(0, this.palmOffset, 0);
      this.bones.R_Hand.add(this.rightPalmSocket);
    }

    this.foodBowl = new FoodBowlProp(worldParent, charScale);
    this.fishingRod = new FishingRodProp(worldParent, charScale);
    this.fishBasin = new FishBasinProp(worldParent, charScale);
    this.woodAxe = new SplittingAxeProp(worldParent, charScale);
  }

  get isActive(): boolean {
    return this.activeMode !== null;
  }

  get mode(): EverydayActivityMode | null {
    return this.activeMode;
  }

  /** Hide all procedural props cleanly when ManorResident runs non-procedural activities. */
  deactivate(): void {
    if (this.activeMode === null) return;
    this.activeMode = null;
    this.foodBowl.root.visible = false;
    this.fishingRod.root.visible = false;
    this.fishingRod.caughtFish.group.visible = false;
    this.fishingRod.clearDroplets();
    this.fishBasin.root.visible = false;
    this.woodAxe.root.visible = false;
  }

  private beginMode(mode: EverydayActivityMode): number {
    const perfNow = performance.now() * 0.001;
    const dt = this.lastTickPerf > 0 ? clamp(perfNow - this.lastTickPerf, 1 / 120, 0.05) : 1 / 60;
    this.lastTickPerf = perfNow;

    if (this.activeMode !== mode) {
      const blendDur =
        this.activeMode === 'fishingIdle' && mode === 'catchFish'
          ? 0.18
          : this.activeMode !== null
            ? 0.35
            : 0.25;
      this.captureBoneSnapshot(blendDur);
      this.activeMode = mode;

      if (mode === 'feedFish') {
        this.feedLastCycle = -1;
        this.feedScatteredThisCycle = false;
      } else if (mode === 'catchFish') {
        this.catchDidBiteSplash = false;
        this.catchDidEmergeSplash = false;
        this.catchTugRippleTimer = 0;
        this.catchFishPendulum = 0;
        this.catchLastElapsed = -1;
      } else if (mode === 'carryBasin') {
        this.basinBounce = 0;
        this.basinVel = 0;
        this.sloshPitch = 0;
        this.sloshRoll = 0;
      } else if (mode === 'chopWood') {
        this.chopLastCycle = -1;
        this.chopSplitThisCycle = false;
        this.chopPlacedLogThisCycle = false;
        this.chopLastElapsed = -1;
      }
    }

    this.foodBowl.root.visible = mode === 'feedFish';
    this.fishingRod.root.visible = mode === 'fishingIdle' || mode === 'catchFish';
    if (mode !== 'catchFish') this.fishingRod.caughtFish.group.visible = false;
    this.fishBasin.root.visible = mode === 'carryBasin';
    this.woodAxe.root.visible = mode === 'chopWood';
    return dt;
  }

  private captureBoneSnapshot(duration: number): void {
    this.savedPose.clear();
    for (const b of this.boneList) {
      this.savedPose.set(b, {
        position: b.position.clone(),
        quaternion: b.quaternion.clone(),
      });
    }
    this.blendDuration = Math.max(0.001, duration);
    this.blendElapsed = 0;
  }

  private finishBlend(dt: number): void {
    if (this.blendElapsed >= this.blendDuration || this.savedPose.size === 0) return;
    this.blendElapsed = Math.min(this.blendDuration, this.blendElapsed + dt);
    const alpha = smootherstep(0, 1, this.blendElapsed / this.blendDuration);
    for (const b of this.boneList) {
      const saved = this.savedPose.get(b);
      if (!saved) continue;
      b.position.lerpVectors(saved.position, b.position, alpha);
      b.quaternion.slerpQuaternions(saved.quaternion, b.quaternion, alpha);
    }
    this.rig.updateMatrixWorld(true);
  }

  private resetToRestPose(): void {
    for (const b of this.boneList) {
      const rest = this.restPose.get(b);
      if (rest) {
        b.position.copy(rest.position);
        b.quaternion.copy(rest.quaternion);
        b.scale.copy(rest.scale);
      }
    }
    this.rig.updateMatrixWorld(true);
  }

  private getRigWorldQuat(out = new THREE.Quaternion()): THREE.Quaternion {
    return this.rig.getWorldQuaternion(out);
  }

  private getForward(out = new THREE.Vector3()): THREE.Vector3 {
    return out.copy(LOCAL_FORWARD).applyQuaternion(this.getRigWorldQuat(_qA)).normalize();
  }

  private getRight(out = new THREE.Vector3()): THREE.Vector3 {
    return out.copy(LOCAL_RIGHT).applyQuaternion(this.getRigWorldQuat(_qA)).normalize();
  }

  private getUp(out = new THREE.Vector3()): THREE.Vector3 {
    return out.copy(UP).applyQuaternion(this.getRigWorldQuat(_qA)).normalize();
  }

  private localPointToWorld(x: number, y: number, z: number, out = new THREE.Vector3()): THREE.Vector3 {
    this.rig.updateMatrixWorld(true);
    out.set(x, y, z);
    return this.rig.localToWorld(out);
  }

  private localDirToWorld(x: number, y: number, z: number, out = new THREE.Vector3()): THREE.Vector3 {
    return out.set(x, y, z).applyQuaternion(this.getRigWorldQuat(_qA)).normalize();
  }

  private offsetHipLocal(dx: number, dy: number, dz: number): void {
    const hip = this.bones.Hip;
    if (!hip || !hip.parent) return;
    this.rig.updateMatrixWorld(true);
    const curW = hip.getWorldPosition(_vA);
    const q = this.getRigWorldQuat(_qA);
    const deltaW = _vB.set(dx, dy, dz).multiplyScalar(this.charScale).applyQuaternion(q);
    curW.add(deltaW);
    hip.position.copy(hip.parent.worldToLocal(curW));
    hip.updateMatrixWorld(true);
  }

  private rotateBone(boneName: string, pitchForward = 0, yawLeft = 0, rollRight = 0): void {
    const bone = this.bones[boneName];
    if (!bone) return;
    if (Math.abs(pitchForward) < 1e-6 && Math.abs(yawLeft) < 1e-6 && Math.abs(rollRight) < 1e-6) return;

    const fwd = this.getForward(new THREE.Vector3());
    const up = this.getUp(new THREE.Vector3());
    const right = this.getRight(new THREE.Vector3());

    const q = new THREE.Quaternion();
    if (Math.abs(yawLeft) > 1e-6) q.premultiply(new THREE.Quaternion().setFromAxisAngle(up, yawLeft));
    if (Math.abs(pitchForward) > 1e-6) q.premultiply(new THREE.Quaternion().setFromAxisAngle(right, -pitchForward));
    if (Math.abs(rollRight) > 1e-6) q.premultiply(new THREE.Quaternion().setFromAxisAngle(fwd, rollRight));
    applyWorldDeltaRotation(bone, q);
  }

  private solveTwoBoneIK(
    upperBone: THREE.Object3D | undefined,
    lowerBone: THREE.Object3D | undefined,
    endBone: THREE.Object3D | undefined,
    targetWorld: THREE.Vector3,
    poleDirWorld: THREE.Vector3,
    maxReachRatio = 0.992
  ): void {
    if (!upperBone || !lowerBone || !endBone) return;
    this.rig.updateMatrixWorld(true);

    const rootPos = upperBone.getWorldPosition(new THREE.Vector3());
    const midPos = lowerBone.getWorldPosition(new THREE.Vector3());
    const endPos = endBone.getWorldPosition(new THREE.Vector3());

    const upperVec = midPos.clone().sub(rootPos);
    const lowerVec = endPos.clone().sub(midPos);
    const a = upperVec.length();
    const b = lowerVec.length();
    if (a < 1e-5 || b < 1e-5) return;

    const toTarget = targetWorld.clone().sub(rootPos);
    const rawDist = toTarget.length();
    if (rawDist < 1e-5) return;
    const dir = toTarget.divideScalar(rawDist);

    const maxLen = (a + b) * maxReachRatio;
    const softStart = maxLen * 0.92;
    let reach = rawDist;
    if (reach > softStart) {
      const excess = (reach - softStart) / (maxLen - softStart);
      reach = softStart + (maxLen - softStart) * Math.tanh(excess);
    }
    reach = clamp(reach, Math.abs(a - b) + 0.002 * this.charScale, maxLen);

    const bend = poleDirWorld.clone().projectOnPlane(dir);
    if (bend.lengthSq() < 1e-8) {
      bend.set(0, -1, 0).projectOnPlane(dir);
      if (bend.lengthSq() < 1e-8) bend.set(1, 0, 0).projectOnPlane(dir);
    }
    bend.normalize();

    const proj = (a * a - b * b + reach * reach) / (2 * reach);
    const h = Math.sqrt(Math.max(0, a * a - proj * proj));
    const wantedUpper = dir.clone().multiplyScalar(proj).addScaledVector(bend, h).normalize();

    const delta0 = new THREE.Quaternion().setFromUnitVectors(upperVec.normalize(), wantedUpper);
    applyWorldDeltaRotation(upperBone, delta0);

    const newMidPos = lowerBone.getWorldPosition(new THREE.Vector3());
    const newEndPos = endBone.getWorldPosition(new THREE.Vector3());
    const curLower = newEndPos.sub(newMidPos);
    const wantedLower = rootPos.clone().addScaledVector(dir, reach).sub(newMidPos);
    if (curLower.lengthSq() > 1e-8 && wantedLower.lengthSq() > 1e-8) {
      const delta1 = new THREE.Quaternion().setFromUnitVectors(curLower.normalize(), wantedLower.normalize());
      applyWorldDeltaRotation(lowerBone, delta1);
    }
  }

  private solveArm(
    side: 'L' | 'R',
    targetWorld: THREE.Vector3,
    poleWorld: THREE.Vector3,
    handAimWorld: THREE.Vector3 | null = null,
    opts: ArmSolveOptions = {}
  ): void {
    const clav = this.bones[`${side}_Clavicle`];
    const upper = this.bones[`${side}_Upperarm`];
    const fore = this.bones[`${side}_Forearm`];
    const hand = this.bones[`${side}_Hand`];
    if (!upper || !fore || !hand) return;

    const usePalm = opts.usePalm ?? true;
    const clavFollow = opts.clavicleWeight ?? 0.24;

    if (clav && clavFollow > 0) {
      this.rig.updateMatrixWorld(true);
      const clavPos = clav.getWorldPosition(new THREE.Vector3());
      const shPos = upper.getWorldPosition(new THREE.Vector3());
      const curDir = shPos.sub(clavPos).normalize();
      const desiredDir = targetWorld.clone().sub(clavPos).normalize();
      const rawTurn = new THREE.Quaternion().setFromUnitVectors(curDir, desiredDir);
      applyWorldDeltaRotation(clav, new THREE.Quaternion().slerp(rawTurn, clavFollow));
    }

    const wristTarget = targetWorld.clone();
    const worldPalmOffset = this.palmOffset * this.charScale;
    if (usePalm && handAimWorld && handAimWorld.lengthSq() > 1e-6) {
      wristTarget.addScaledVector(handAimWorld.clone().normalize(), -worldPalmOffset);
    } else if (usePalm) {
      this.rig.updateMatrixWorld(true);
      const shPos = upper.getWorldPosition(new THREE.Vector3());
      const dir = targetWorld.clone().sub(shPos);
      if (dir.lengthSq() > 1e-6) {
        wristTarget.addScaledVector(dir.normalize(), -worldPalmOffset * 0.72);
      }
    }

    this.solveTwoBoneIK(upper, fore, hand, wristTarget, poleWorld, opts.maxReachRatio ?? 0.985);

    if (handAimWorld && handAimWorld.lengthSq() > 1e-6) {
      const aimDir = handAimWorld.clone().normalize();
      const curAxis = HAND_AXIS.clone().applyQuaternion(hand.getWorldQuaternion(new THREE.Quaternion()));
      const turn = new THREE.Quaternion().setFromUnitVectors(curAxis, aimDir);
      applyWorldDeltaRotation(hand, new THREE.Quaternion().slerp(turn, opts.handWeight ?? 0.82));
    }

    if (opts.palmNormalWorld && opts.palmNormalWorld.lengthSq() > 1e-6) {
      const hQuat = hand.getWorldQuaternion(new THREE.Quaternion());
      const fingerAxis = HAND_AXIS.clone().applyQuaternion(hQuat).normalize();
      const curPalm = new THREE.Vector3(0, 0, -1).applyQuaternion(hQuat).projectOnPlane(fingerAxis);
      const wantPalm = opts.palmNormalWorld.clone().projectOnPlane(fingerAxis);
      if (curPalm.lengthSq() > 1e-6 && wantPalm.lengthSq() > 1e-6) {
        curPalm.normalize();
        wantPalm.normalize();
        const dot = clamp(curPalm.dot(wantPalm), -1, 1);
        const cross = new THREE.Vector3().crossVectors(curPalm, wantPalm);
        const applied = Math.atan2(cross.dot(fingerAxis), dot) * (opts.palmWeight ?? 1.0);
        applyWorldDeltaRotation(hand, new THREE.Quaternion().setFromAxisAngle(fingerAxis, applied));

        const twistBone = this.bones[`${side}_ForearmTwist01`];
        if (twistBone) {
          const foreAxis = HAND_AXIS.clone().applyQuaternion(fore.getWorldQuaternion(new THREE.Quaternion())).normalize();
          applyWorldDeltaRotation(twistBone, new THREE.Quaternion().setFromAxisAngle(foreAxis, applied * 0.48));
        }
      }
    }

    if (opts.handRoll && Math.abs(opts.handRoll) > 1e-4) {
      const axis = HAND_AXIS.clone().applyQuaternion(hand.getWorldQuaternion(new THREE.Quaternion()));
      applyWorldDeltaRotation(hand, new THREE.Quaternion().setFromAxisAngle(axis, opts.handRoll));
    }
  }

  private solveLeg(
    side: 'L' | 'R',
    ankleTargetWorld: THREE.Vector3,
    kneePoleWorld: THREE.Vector3,
    footForwardWorld: THREE.Vector3 | null = null,
    toePitch = 0,
    footUpWorld: THREE.Vector3 = UP
  ): void {
    const thigh = this.bones[`${side}_Thigh`];
    const calf = this.bones[`${side}_Calf`];
    const foot = this.bones[`${side}_Foot`];
    const toe = this.bones[`${side}_ToeBase`];
    if (!thigh || !calf || !foot) return;

    this.solveTwoBoneIK(thigh, calf, foot, ankleTargetWorld, kneePoleWorld, 0.996);

    if (footForwardWorld && footForwardWorld.lengthSq() > 1e-6) {
      const desiredFwd = footForwardWorld.clone().normalize();
      const curFootFwd = new THREE.Vector3(0, 1, 0).applyQuaternion(foot.getWorldQuaternion(new THREE.Quaternion()));
      const align = new THREE.Quaternion().setFromUnitVectors(curFootFwd, desiredFwd);
      applyWorldDeltaRotation(foot, align);

      const curFootUp = new THREE.Vector3(0, 0, 1).applyQuaternion(foot.getWorldQuaternion(new THREE.Quaternion()));
      const desiredUp = footUpWorld.clone().projectOnPlane(desiredFwd);
      if (desiredUp.lengthSq() > 1e-6) {
        desiredUp.normalize();
        const curUpProj = curFootUp.clone().projectOnPlane(desiredFwd);
        if (curUpProj.lengthSq() > 1e-6) {
          const twist = new THREE.Quaternion().setFromUnitVectors(curUpProj.normalize(), desiredUp);
          applyWorldDeltaRotation(foot, twist);
        }
      }
    }

    if (toe && Math.abs(toePitch) > 1e-5) {
      const rightAxis = new THREE.Vector3(1, 0, 0).applyQuaternion(toe.getWorldQuaternion(new THREE.Quaternion()));
      applyWorldDeltaRotation(toe, new THREE.Quaternion().setFromAxisAngle(rightAxis, toePitch));
    }
  }

  private plantStandingFeet(
    anchorPos: THREE.Vector3,
    anchorFwd: THREE.Vector3,
    leftOffset: { x: number; y?: number; z: number },
    rightOffset: { x: number; y?: number; z: number },
    leftYaw = 0.09,
    rightYaw = -0.11
  ): void {
    const fwd = anchorFwd.clone().normalize();
    const right = new THREE.Vector3().crossVectors(fwd, UP).normalize();
    const s = this.charScale;

    const lAnkle = anchorPos
      .clone()
      .addScaledVector(fwd, leftOffset.x * s)
      .addScaledVector(UP, (this.lAnkleRestY + (leftOffset.y ?? 0)) * s)
      .addScaledVector(right, leftOffset.z * s);
    const rAnkle = anchorPos
      .clone()
      .addScaledVector(fwd, rightOffset.x * s)
      .addScaledVector(UP, (this.rAnkleRestY + (rightOffset.y ?? 0)) * s)
      .addScaledVector(right, rightOffset.z * s);

    const lFwd = fwd.clone().applyAxisAngle(UP, leftYaw);
    const rFwd = fwd.clone().applyAxisAngle(UP, rightYaw);
    const lPole = lFwd.clone().addScaledVector(right, -0.14).normalize();
    const rPole = rFwd.clone().addScaledVector(right, 0.14).normalize();

    this.solveLeg('L', lAnkle, lPole, lFwd);
    this.solveLeg('R', rAnkle, rPole, rFwd);
  }

  private updateBlink(dt: number): number {
    if (this.blinkProgress >= 0) {
      this.blinkProgress += dt;
      const closeDur = 0.068;
      const holdDur = 0.036;
      const openDur = 0.125;
      const total = closeDur + holdDur + openDur;
      if (this.blinkProgress < closeDur) return smoothstep(0, closeDur, this.blinkProgress);
      if (this.blinkProgress < closeDur + holdDur) return 1;
      if (this.blinkProgress < total) return 1 - smoothstep(closeDur + holdDur, total, this.blinkProgress);
      this.blinkProgress = -1;
      if (this.doubleBlinkQueued) {
        this.doubleBlinkQueued = false;
        this.blinkTimer = 0.16;
      } else {
        this.blinkTimer = 2.6 + Math.random() * 2.8;
        this.doubleBlinkQueued = Math.random() < 0.22;
      }
      return 0;
    }
    this.blinkTimer -= dt;
    if (this.blinkTimer <= 0) this.blinkProgress = 0;
    return 0;
  }

  private breathWave(t: number, period = 3.9): number {
    const ph = (((t % period) + period) % period) / period;
    if (ph < 0.42) return smootherstep(0, 0.42, ph);
    if (ph < 0.88) return 1 - smootherstep(0.42, 0.88, ph);
    return 0;
  }

  private applyBreathing(t: number, strength = 1.0, period = 3.9): number {
    const b = this.breathWave(t, period) * strength;
    this.rotateBone('Spine01', -0.016 * b, 0, 0);
    this.rotateBone('Spine02', -0.026 * b, 0, 0);
    this.rotateBone('L_Clavicle', 0, 0, -0.028 * b);
    this.rotateBone('R_Clavicle', 0, 0, 0.028 * b);
    this.rotateBone('NeckTwist01', 0.018 * b, 0, 0);
    return b;
  }

  private computeLookAngles(
    targetWorld: THREE.Vector3,
    maxYaw = 0.58,
    maxPitchDown = 0.52,
    maxPitchUp = 0.32
  ): { pitch: number; yaw: number } {
    this.rig.updateMatrixWorld(true);
    const eyePos = this.eyesSocket
      ? this.eyesSocket.getWorldPosition(new THREE.Vector3())
      : this.localPointToWorld(0.14, 0.74, 0);
    const toTarget = targetWorld.clone().sub(eyePos);
    if (toTarget.lengthSq() < 1e-6) return { pitch: 0, yaw: 0 };

    const invQuat = this.getRigWorldQuat(new THREE.Quaternion()).invert();
    const local = toTarget.applyQuaternion(invQuat);
    const horiz = Math.hypot(local.x, local.z);
    const yawLeft = clamp(Math.atan2(-local.z, Math.max(0.05 * this.charScale, local.x)), -maxYaw, maxYaw);
    const pitchDown = clamp(-Math.atan2(local.y, Math.max(0.05 * this.charScale, horiz)), -maxPitchUp, maxPitchDown);
    return { pitch: pitchDown, yaw: yawLeft };
  }

  private applySmoothGaze(
    dt: number,
    targetPitch: number,
    targetYaw: number,
    targetRoll = 0,
    responsiveness = 4.2,
    spineShare = 0.22
  ): void {
    this.curHeadPitch = damp(this.curHeadPitch, targetPitch, responsiveness, dt);
    this.curHeadYaw = damp(this.curHeadYaw, targetYaw, responsiveness, dt);
    this.curHeadRoll = damp(this.curHeadRoll, targetRoll, responsiveness * 0.8, dt);

    if (spineShare > 0) {
      this.rotateBone('Spine02', this.curHeadPitch * spineShare * 0.5, this.curHeadYaw * spineShare, this.curHeadRoll * 0.15);
    }
    this.rotateBone('NeckTwist01', this.curHeadPitch * 0.28, this.curHeadYaw * 0.28, this.curHeadRoll * 0.22);
    this.rotateBone('NeckTwist02', this.curHeadPitch * 0.24, this.curHeadYaw * 0.24, this.curHeadRoll * 0.20);
    this.rotateBone('Head', this.curHeadPitch * 0.48, this.curHeadYaw * 0.48, this.curHeadRoll * 0.58);
  }

  private applyWhaleTail(t: number, wagAmp = 0.08, wagFreq = 1.6, pitchOffset = 0, yawOffset = 0): void {
    const bones = ['WhaleTail_01', 'WhaleTail_02', 'WhaleTail_03', 'WhaleTail_04'];
    const pitchWeights = [0.45, 0.25, 0.18, 0.12];
    const wagWeights = [0.22, 0.34, 0.42, 0.48];
    for (let i = 0; i < bones.length; i++) {
      const phase = t * wagFreq - i * 0.55;
      const yaw = yawOffset * 0.32 + Math.sin(phase) * wagAmp * wagWeights[i];
      const pitch = pitchOffset * pitchWeights[i] + Math.cos(phase * 0.7) * wagAmp * 0.18 * wagWeights[i];
      this.rotateBone(bones[i], pitch, yaw, 0);
    }
  }

  /**
   * 1. WATCH FISH — Squatting comfortably by the pier edge with both palms flat on the planks.
   */
  updateWatchFish(
    elapsed: number,
    anchorPos: THREE.Vector3,
    anchorFwd: THREE.Vector3,
    pond: PondInteractionBridge,
    lidClosure: { value: number }
  ): void {
    const dt = this.beginMode('watchFish');
    this.resetToRestPose();

    const fwd = anchorFwd.clone().normalize();
    const right = new THREE.Vector3().crossVectors(fwd, UP).normalize();
    const s = this.charScale;

    this.watchRetargetTimer -= dt;
    const fishPositions = pond.getFishWorldPositions();
    if (this.watchRetargetTimer <= 0 && fishPositions.length > 0) {
      let bestIdx = this.watchFishIdx % fishPositions.length;
      let bestScore = -Infinity;
      for (let i = 0; i < fishPositions.length; i++) {
        const d = fishPositions[i].distanceTo(anchorPos);
        const score = -d + Math.random() * 0.65 - (i === this.watchFishIdx ? 0.35 : 0);
        if (score > bestScore) {
          bestScore = score;
          bestIdx = i;
        }
      }
      this.watchFishIdx = bestIdx;
      this.watchRetargetTimer = 2.8 + Math.random() * 2.6;
    }

    const fishPos = fishPositions.length > 0 ? fishPositions[this.watchFishIdx % fishPositions.length] : pond.pondCenter;
    const fishDist = fishPos.distanceTo(anchorPos);
    const targetCuriosity = clamp(1 - (fishDist - 0.6 * s) / (2.4 * s), 0.18, 1.0);
    this.watchCuriosity = damp(this.watchCuriosity, targetCuriosity, 1.6, dt);

    const shiftWave = Math.sin(elapsed * 0.82) * 0.65 + Math.sin(elapsed * 0.37 + 1.1) * 0.35;
    const breath = this.breathWave(elapsed, 4.0);
    const spinePitch = 0.86 + 0.08 * this.watchCuriosity + Math.sin(elapsed * 0.48) * 0.022;

    this.offsetHipLocal(
      -0.022 + 0.015 * this.watchCuriosity,
      -0.195 - 0.008 * this.watchCuriosity + breath * 0.005,
      shiftWave * 0.015
    );

    this.rotateBone('Pelvis', spinePitch * 0.26, shiftWave * 0.04, -shiftWave * 0.035);
    this.rotateBone('Waist', spinePitch * 0.24, shiftWave * 0.025, shiftWave * 0.02);
    this.rotateBone('Spine01', spinePitch * 0.26, 0, shiftWave * 0.02);
    this.rotateBone('Spine02', spinePitch * 0.24 - 0.024 * breath, 0, shiftWave * 0.015);
    this.rotateBone('L_Clavicle', 0, 0, -0.025 * breath);
    this.rotateBone('R_Clavicle', 0, 0, 0.025 * breath);

    lidClosure.value = this.updateBlink(dt);

    const look = this.computeLookAngles(fishPos, 0.56, 0.42, 0.28);
    const targetHeadPitch = look.pitch - spinePitch * 0.92 + 0.015 * breath;
    const headTilt = Math.sin(elapsed * 0.55 + 0.4) * 0.085 + look.yaw * 0.14;
    this.applySmoothGaze(dt, targetHeadPitch, look.yaw, headTilt, 3.8, 0.0);

    // Both palms planted flat on the wooden pier planks in front of knees
    const lWristWorld = anchorPos
      .clone()
      .addScaledVector(fwd, 0.175 * s)
      .addScaledVector(UP, 0.022 * s)
      .addScaledVector(right, -0.098 * s);
    const rWristWorld = anchorPos
      .clone()
      .addScaledVector(fwd, 0.175 * s)
      .addScaledVector(UP, 0.022 * s)
      .addScaledVector(right, 0.098 * s);

    const lPole = this.localDirToWorld(-0.42, 0.25, -0.88);
    const rPole = this.localDirToWorld(-0.42, 0.25, 0.88);
    const lAim = this.localDirToWorld(0.96, -0.08, -0.22);
    const rAim = this.localDirToWorld(0.96, -0.08, 0.22);
    const palmDown = this.localDirToWorld(0, -1, 0);

    this.solveArm('L', lWristWorld, lPole, lAim, {
      usePalm: false,
      clavicleWeight: 0.34,
      handWeight: 0.94,
      palmNormalWorld: palmDown,
    });
    this.solveArm('R', rWristWorld, rPole, rAim, {
      usePalm: false,
      clavicleWeight: 0.34,
      handWeight: 0.94,
      palmNormalWorld: palmDown,
    });

    // Squatting legs: feet flat on wooden pier, knees bent upward-forward-outward
    const lAnkle = anchorPos
      .clone()
      .addScaledVector(fwd, 0.015 * s)
      .addScaledVector(UP, this.lAnkleRestY * s)
      .addScaledVector(right, -0.095 * s);
    const rAnkle = anchorPos
      .clone()
      .addScaledVector(fwd, 0.015 * s)
      .addScaledVector(UP, this.rAnkleRestY * s)
      .addScaledVector(right, 0.095 * s);

    const lFootFwd = fwd.clone().applyAxisAngle(UP, 0.24).normalize();
    const rFootFwd = fwd.clone().applyAxisAngle(UP, -0.24).normalize();
    const lKneePole = this.localDirToWorld(0.64, 0.56, -0.52);
    const rKneePole = this.localDirToWorld(0.64, 0.56, 0.52);

    this.solveLeg('L', lAnkle, lKneePole, lFootFwd, 0.06);
    this.solveLeg('R', rAnkle, rKneePole, rFootFwd, 0.06);

    // Whale tail lifted gracefully upward above pier planks (zero clipping!)
    this.applyWhaleTail(elapsed, 0.14 + 0.08 * this.watchCuriosity, 1.75, 0.92, -shiftWave * 0.14);
    this.finishBlend(dt);
  }

  /**
   * 2. FEED FISH — Cradling food bowl with left arm, scooping & gently scattering food into Willowmere Pond.
   */
  updateFeedFish(
    elapsed: number,
    anchorPos: THREE.Vector3,
    anchorFwd: THREE.Vector3,
    pond: PondInteractionBridge,
    lidClosure: { value: number }
  ): void {
    const dt = this.beginMode('feedFish');
    this.resetToRestPose();

    const cycleDuration = 7.0;
    const cycleIndex = Math.floor(elapsed / cycleDuration);
    const t = elapsed - cycleIndex * cycleDuration;

    if (cycleIndex !== this.feedLastCycle) {
      this.feedLastCycle = cycleIndex;
      this.feedScatteredThisCycle = false;
      const pattern = [-0.38, 0.26, -0.08, 0.42, -0.22];
      this.feedScatterAimZ = pattern[cycleIndex % pattern.length];
      this.feedScatterDist = 1.25 + (cycleIndex % 3) * 0.22;
      if (cycleIndex === 0) this.feedLastScatterWorld.copy(pond.pondCenter);
    }

    const dip = pulse(t, 0.15, 0.62, 0.38, 0.45);
    const windup = pulse(t, 1.25, 0.48, 0.15, 0.24);
    const toss = pulse(t, 1.82, 0.34, 0.14, 0.62);
    const watch = pulse(t, 2.60, 0.52, 2.85, 0.82);

    const fwdShift = -0.012 * windup + 0.026 * toss + 0.020 * watch;
    const latShift = -0.014 * dip + 0.016 * toss + Math.sin(elapsed * 0.65) * 0.011;
    const torsoYaw = 0.14 * dip - 0.15 * windup + (0.16 + this.feedScatterAimZ * 0.24) * toss;
    const torsoPitch = 0.11 * dip + 0.07 * toss + 0.12 * watch;

    this.offsetHipLocal(0.006 + fwdShift, -0.005 - 0.005 * watch, latShift);
    this.rotateBone('Pelvis', torsoPitch * 0.20, torsoYaw * 0.25, -latShift * 1.4);
    this.rotateBone('Waist', torsoPitch * 0.24, torsoYaw * 0.25, latShift * 0.8);
    this.rotateBone('Spine01', torsoPitch * 0.34, torsoYaw * 0.28, 0);
    this.rotateBone('Spine02', torsoPitch * 0.36, torsoYaw * 0.34, 0);

    const breath = this.applyBreathing(elapsed, 1.0, 3.8);
    lidClosure.value = this.updateBlink(dt);

    const bowlWorld = this.localPointToWorld(
      0.155 + fwdShift * 0.45,
      0.388 + breath * 0.006 - 0.006 * toss,
      -0.088 + latShift * 0.55
    );
    this.foodBowl.root.position.copy(bowlWorld);
    this.foodBowl.root.quaternion.copy(this.getRigWorldQuat(new THREE.Quaternion()));
    this.foodBowl.root.rotateX(0.12);
    this.foodBowl.root.rotateZ(-0.05);
    this.foodBowl.root.updateMatrixWorld(true);

    const bowlGripW = this.foodBowl.leftGripSocket.getWorldPosition(new THREE.Vector3());
    const lPole = this.localDirToWorld(-0.48, -0.68, -0.58);
    const lAim = bowlWorld.clone().sub(bowlGripW).add(new THREE.Vector3(0.03, -0.005, 0.025)).normalize();
    this.solveArm('L', bowlGripW, lPole, lAim, {
      clavicleWeight: 0.26,
      handWeight: 0.78,
      palmNormalWorld: this.localDirToWorld(0.15, 0.45, 0.88),
    });

    const scoopPosW = this.foodBowl.scoopSocket.getWorldPosition(new THREE.Vector3());
    const restPosW = this.localPointToWorld(0.115, 0.372 + breath * 0.005, 0.128);
    const windupPosW = this.localPointToWorld(0.125, 0.455, 0.175);
    const scatterEndW = this.localPointToWorld(0.245, 0.475, 0.025 - this.feedScatterAimZ * 0.18);

    const rTarget = restPosW.clone();
    if (t < 1.25) {
      const k = smoothstep(0.15, 0.68, t) * (1 - smoothstep(0.98, 1.25, t) * 0.15);
      rTarget.lerp(scoopPosW, k);
      if (t > 0.6 && t < 1.08) {
        const sw = (t - 0.6) / 0.48;
        rTarget.addScaledVector(anchorFwd, Math.sin(sw * Math.PI * 2) * 0.012 * this.charScale);
        rTarget.y -= Math.sin(sw * Math.PI) * 0.010 * this.charScale;
      }
    } else if (t < 1.92) {
      const k = smootherstep(1.25, 1.88, t);
      rTarget.copy(scoopPosW).lerp(windupPosW, k);
      rTarget.y += Math.sin(k * Math.PI) * 0.046 * this.charScale;
    } else if (t < 2.45) {
      const k = smootherstep(1.92, 2.38, t);
      rTarget.copy(windupPosW).lerp(scatterEndW, k);
      rTarget.y += Math.sin(k * Math.PI) * 0.030 * this.charScale;
    } else if (t < 3.30) {
      const k = smootherstep(2.45, 3.28, t);
      rTarget.copy(scatterEndW).lerp(restPosW, k);
    } else {
      rTarget.y += Math.sin(elapsed * 1.1) * 0.006 * this.charScale;
    }

    const rPole = this.localDirToWorld(-0.32, -0.78, 0.62);
    const rAim =
      t < 1.3
        ? this.localDirToWorld(0.25, -0.78, -0.58)
        : t < 2.55
          ? this.localDirToWorld(0.88, -0.18, -this.feedScatterAimZ * 0.45)
          : this.localDirToWorld(0.42, -0.84, -0.25);

    this.solveArm('R', rTarget, rPole, rAim, { clavicleWeight: 0.28, handWeight: 0.78 });

    // Fire real 3D pellet scatter from character's right palm at exact peak of scatter sweep!
    if (!this.feedScatteredThisCycle && t >= 2.15) {
      this.feedScatteredThisCycle = true;
      this.rig.updateMatrixWorld(true);
      const palmWorld = this.rightPalmSocket
        ? this.rightPalmSocket.getWorldPosition(new THREE.Vector3())
        : rTarget.clone();
      const fwd = anchorFwd.clone().normalize();
      const right = new THREE.Vector3().crossVectors(fwd, UP).normalize();
      this.feedLastScatterWorld
        .copy(anchorPos)
        .addScaledVector(fwd, this.feedScatterDist * this.charScale)
        .addScaledVector(right, this.feedScatterAimZ * this.charScale);
      this.feedLastScatterWorld.y = pond.waterY;
      pond.onScatterFeed?.(palmWorld);
    }

    const gazeTarget =
      t < 1.32 ? bowlWorld.clone().addScaledVector(UP, 0.04 * this.charScale) : this.feedLastScatterWorld;
    const look = this.computeLookAngles(gazeTarget, 0.55, 0.52, 0.16);
    const tilt = 0.06 * watch * Math.sin(elapsed * 0.9) - 0.05 * dip;
    this.applySmoothGaze(dt, look.pitch, look.yaw, tilt, 4.4, 0.16);

    this.plantStandingFeet(anchorPos, anchorFwd, { x: 0.022, z: -0.064 }, { x: -0.024, z: 0.060 }, 0.09, -0.16);
    this.applyWhaleTail(elapsed, 0.10 + 0.09 * watch, 1.9, -0.06, -torsoYaw * 0.4);
    this.finishBlend(dt);
  }

  private applyFishingPose(
    dt: number,
    elapsed: number,
    anchorPos: THREE.Vector3,
    anchorFwd: THREE.Vector3,
    lidClosure: { value: number },
    state: {
      hipOffset: { x: number; y: number; z: number };
      torsoPitch: number;
      torsoYaw: number;
      torsoRoll: number;
      rodPosLocal: { x: number; y: number; z: number };
      rodPitch: number;
      rodYaw: number;
      rodBend: number;
      rodBendSide: number;
      reelCrankAngle: number;
      leftHandMode: 'support' | 'reel';
      bobberPos: THREE.Vector3;
      bobberTilt: { x: number; z: number };
      lookTarget: THREE.Vector3;
      headTilt: number;
      tailWagAmp: number;
      tailWagFreq: number;
      breathStrength: number;
    }
  ): void {
    this.offsetHipLocal(state.hipOffset.x, state.hipOffset.y, state.hipOffset.z);
    this.rotateBone('Pelvis', state.torsoPitch * 0.28, state.torsoYaw * 0.25, state.torsoRoll * 0.45);
    this.rotateBone('Waist', state.torsoPitch * 0.24, state.torsoYaw * 0.24, state.torsoRoll * 0.25);
    this.rotateBone('Spine01', state.torsoPitch * 0.26, state.torsoYaw * 0.25, state.torsoRoll * 0.18);
    this.rotateBone('Spine02', state.torsoPitch * 0.30, state.torsoYaw * 0.28, state.torsoRoll * 0.15);

    const breath = this.applyBreathing(elapsed, state.breathStrength, 4.0);
    lidClosure.value = this.updateBlink(dt);

    const rodOriginWorld = this.localPointToWorld(
      state.rodPosLocal.x,
      state.rodPosLocal.y + breath * 0.007,
      state.rodPosLocal.z
    );
    this.fishingRod.rodRoot.position.copy(rodOriginWorld);
    this.fishingRod.rodRoot.quaternion.copy(this.getRigWorldQuat(new THREE.Quaternion()));
    this.fishingRod.rodRoot.rotateY(state.rodYaw);
    this.fishingRod.rodRoot.rotateZ(state.rodPitch);
    this.fishingRod.setBend(state.rodBend, state.rodBendSide, state.reelCrankAngle);

    const rGripW = this.fishingRod.rightGripSocket.getWorldPosition(new THREE.Vector3());
    const rodDirW = LOCAL_FORWARD.clone().applyQuaternion(this.fishingRod.rodRoot.quaternion).normalize();
    const rPole = this.localDirToWorld(-0.35, -0.78, 0.58);
    this.solveArm('R', rGripW, rPole, rodDirW, {
      clavicleWeight: 0.28,
      handWeight: 0.85,
      palmNormalWorld: this.localDirToWorld(0, 0.2, -1),
    });

    const lTarget =
      state.leftHandMode === 'reel'
        ? this.fishingRod.getReelKnobWorld(new THREE.Vector3())
        : this.fishingRod.leftSupportSocket.getWorldPosition(new THREE.Vector3());
    const lAim =
      state.leftHandMode === 'reel'
        ? rodDirW.clone().lerp(this.localDirToWorld(0.4, -0.35, 0.7), 0.55).normalize()
        : rodDirW.clone().lerp(this.localDirToWorld(0.55, 0.1, 0.55), 0.4).normalize();
    const lPole = this.localDirToWorld(-0.42, -0.78, -0.52);
    this.solveArm('L', lTarget, lPole, lAim, {
      clavicleWeight: 0.26,
      handWeight: 0.82,
      palmNormalWorld: this.localDirToWorld(0, 0.25, 1),
    });

    const look = this.computeLookAngles(state.lookTarget, 0.52, 0.46, 0.34);
    this.applySmoothGaze(dt, look.pitch, look.yaw, state.headTilt, 4.8, 0.18);

    this.plantStandingFeet(anchorPos, anchorFwd, { x: 0.032, z: -0.064 }, { x: -0.036, z: 0.062 }, 0.08, -0.22);

    this.fishingRod.bobber.position.copy(state.bobberPos);
    this.fishingRod.bobber.rotation.set(state.bobberTilt.x, 0, state.bobberTilt.z);
    this.applyWhaleTail(elapsed, state.tailWagAmp, state.tailWagFreq, -0.05, -state.torsoYaw * 0.35);
  }

  /**
   * 3. FISHING IDLE — Patiently holding fishing rod on pier, floating bobber & catenary line.
   */
  updateFishingIdle(
    elapsed: number,
    anchorPos: THREE.Vector3,
    anchorFwd: THREE.Vector3,
    pond: PondInteractionBridge,
    lidClosure: { value: number }
  ): void {
    const dt = this.beginMode('fishingIdle');
    this.resetToRestPose();
    const s = this.charScale;

    const weightShift = Math.sin(elapsed * 0.62) * 0.7 + Math.sin(elapsed * 0.27 + 0.8) * 0.3;
    const smallAdjust = pulse(elapsed % 9.5, 4.2, 0.55, 0.45, 0.65);

    const bobberPos = pond.bobberRest.clone();
    bobberPos.x += Math.sin(elapsed * 0.75) * 0.025 * s;
    bobberPos.z += Math.cos(elapsed * 0.61) * 0.022 * s;
    bobberPos.y = pond.waterY + Math.sin(elapsed * 2.2) * 0.008 * s;

    this.idleRippleTimer -= dt;
    if (this.idleRippleTimer <= 0) {
      pond.onWaterRipple?.(bobberPos, 0.35, 0.22);
      this.idleRippleTimer = 2.2 + Math.random() * 1.4;
    }

    const glance = pulse(elapsed % 11.0, 6.2, 0.7, 1.4, 0.8);
    const right = new THREE.Vector3().crossVectors(anchorFwd, UP).normalize();
    const lookTarget = bobberPos.clone().addScaledVector(right, glance * 0.45 * s).addScaledVector(UP, glance * 0.16 * s);

    this.applyFishingPose(dt, elapsed, anchorPos, anchorFwd, lidClosure, {
      hipOffset: { x: 0.004, y: -0.005 - Math.abs(weightShift) * 0.003, z: weightShift * 0.018 },
      torsoPitch: 0.035 + Math.sin(elapsed * 0.45) * 0.015,
      torsoYaw: -0.08 + weightShift * 0.055,
      torsoRoll: -weightShift * 0.028,
      rodPosLocal: {
        x: 0.175 + smallAdjust * 0.012,
        y: 0.432 + Math.sin(elapsed * 0.85) * 0.006 + smallAdjust * 0.014,
        z: 0.055 + weightShift * 0.014,
      },
      rodPitch: 0.36 + Math.sin(elapsed * 0.72) * 0.022 + smallAdjust * 0.045,
      rodYaw: -0.04 + Math.sin(elapsed * 0.48) * 0.03,
      rodBend: 0.10 + Math.sin(elapsed * 1.5) * 0.012,
      rodBendSide: 0,
      reelCrankAngle: smallAdjust * 0.5,
      leftHandMode: 'support',
      bobberPos,
      bobberTilt: { x: Math.sin(elapsed * 1.8) * 0.08, z: Math.cos(elapsed * 1.5) * 0.07 },
      lookTarget,
      headTilt: Math.sin(elapsed * 0.5) * 0.045,
      tailWagAmp: 0.075,
      tailWagFreq: 1.35,
      breathStrength: 1.0,
    });

    this.fishingRod.updateLine(bobberPos, 0.12 * s);
    this.fishingRod.updateDroplets(dt, pond.waterY);
    this.finishBlend(dt);
  }

  /**
   * 4. CATCH FISH — Seamless continuation from Fishing Idle through bite, rod bend, reeling, and fish emergence!
   * Maps smoothly onto any phase duration (both short 1.5s backend reel phases and full ~8s preview sequences).
   */
  updateCatchFish(
    elapsed: number,
    duration: number,
    hasFish: boolean,
    anchorPos: THREE.Vector3,
    anchorFwd: THREE.Vector3,
    pond: PondInteractionBridge,
    lidClosure: { value: number }
  ): void {
    const dt = this.beginMode('catchFish');
    this.resetToRestPose();
    const s = this.charScale;

    // Detect replay/restart
    if (elapsed < this.catchLastElapsed - 0.1) {
      this.catchDidBiteSplash = false;
      this.catchDidEmergeSplash = false;
      this.catchTugRippleTimer = 0;
      this.catchFishPendulum = 0;
    }
    this.catchLastElapsed = elapsed;

    // Normalize onto our authored 8.2s dramatic sequence timeline (so short 1.5s backend reels still hit every beat cleanly!)
    const authoredDur = 8.2;
    const p = duration > 1e-4 ? clamp(elapsed / duration, 0, 1) : 1;
    const t = duration >= 6.0 ? Math.min(elapsed, authoredDur) : lerp(1.15, 7.2, p);

    const nibble = pulse(t, 0.55, 0.12, 0.08, 0.14) + pulse(t, 0.92, 0.10, 0.08, 0.12);
    const alert = smoothstep(0.95, 1.38, t);
    const biteDip = (hasFish ? 1 : 0.35) * smoothstep(1.28, 1.48, t) * (1 - smoothstep(4.55, 4.95, t));
    const hookSet = smoothstep(1.62, 2.22, t);
    const reelActive = smoothstep(2.35, 2.75, t) * (1 - smoothstep(4.75, 5.10, t));
    const reelProgress = smootherstep(2.45, 4.95, t);
    const emerge = hasFish ? smootherstep(4.72, 5.55, t) : 0;
    const admire = smootherstep(5.95, 6.85, t);

    const tug1 = hasFish ? pulse(t, 2.85, 0.14, 0.16, 0.25) : 0;
    const tug2 = hasFish ? pulse(t, 3.82, 0.12, 0.14, 0.24) : 0;
    const totalTug = tug1 * 0.9 + tug2 * 0.75;

    if (!this.catchDidBiteSplash && t >= 1.34) {
      this.catchDidBiteSplash = true;
      pond.onWaterRipple?.(pond.bobberRest, 0.72, 0.55);
      this.fishingRod.spawnSplash(pond.bobberRest.clone().addScaledVector(UP, 0.015 * s), 6, 0.65);
    }

    const fwd = anchorFwd.clone().normalize();
    const right = new THREE.Vector3().crossVectors(fwd, UP).normalize();
    const pullTarget = anchorPos.clone().addScaledVector(fwd, 0.92 * s).addScaledVector(right, 0.05 * s);
    pullTarget.y = pond.waterY;
    const bobberPos = pond.bobberRest.clone().lerp(pullTarget, reelProgress);

    if (emerge < 0.01) {
      const swimZag = Math.sin(t * 7.5) * 0.07 * s * biteDip * (1 - reelProgress * 0.45);
      bobberPos.addScaledVector(right, swimZag + (tug1 - tug2) * 0.08 * s);
      bobberPos.addScaledVector(fwd, totalTug * 0.09 * s);
      bobberPos.y =
        pond.waterY -
        nibble * 0.042 * s -
        biteDip * (0.095 + totalTug * 0.065) * s +
        Math.sin(t * 9.0) * 0.015 * s * biteDip;

      if (biteDip > 0.25) {
        this.catchTugRippleTimer -= dt;
        if (this.catchTugRippleTimer <= 0) {
          pond.onWaterRipple?.(bobberPos, 0.55 + totalTug * 0.25, 0.42);
          this.catchTugRippleTimer = 0.26;
        }
      }
    }

    const braceBack = hookSet * (1 - admire * 0.72);
    const hipBack = -0.028 * braceBack - 0.012 * totalTug + 0.012 * admire;
    const hipDrop = -0.005 - 0.020 * braceBack - 0.012 * totalTug + 0.006 * admire;
    const torsoPitch =
      0.035 * (1 - hookSet) +
      0.055 * alert * (1 - hookSet) -
      0.16 * braceBack +
      0.085 * totalTug +
      0.06 * admire;
    const torsoYaw = -0.08 + 0.15 * braceBack + (tug1 - tug2) * 0.08 - 0.06 * admire;

    const rodPitch = 0.36 + 0.44 * hookSet - 0.13 * totalTug + 0.08 * emerge - 0.22 * admire;
    const rodYaw = -0.04 + 0.12 * hookSet + (tug1 - tug2) * 0.08 - 0.06 * admire;
    const rodBend =
      0.10 +
      0.14 * nibble +
      (hasFish ? 0.56 : 0.22) * biteDip * hookSet +
      0.28 * totalTug +
      0.28 * emerge * (1 - admire * 0.22) +
      Math.sin(t * 15.0) * 0.038 * emerge;

    this.applyFishingPose(dt, elapsed, anchorPos, anchorFwd, lidClosure, {
      hipOffset: { x: 0.004 + hipBack, y: hipDrop, z: -0.010 * braceBack + 0.01 * admire },
      torsoPitch,
      torsoYaw,
      torsoRoll: 0.04 * braceBack,
      rodPosLocal: {
        x: 0.175 - 0.022 * braceBack + 0.018 * admire,
        y: 0.432 + 0.052 * hookSet + 0.018 * emerge - 0.022 * admire - 0.016 * totalTug,
        z: 0.055 - 0.014 * braceBack,
      },
      rodPitch,
      rodYaw,
      rodBend,
      rodBendSide: Math.sin(t * 7.5) * 0.22 * biteDip + Math.sin(t * 11) * 0.06 * emerge,
      reelCrankAngle: reelProgress * Math.PI * 12,
      leftHandMode: reelActive > 0.25 ? 'reel' : 'support',
      bobberPos,
      bobberTilt: { x: Math.sin(t * 12) * 0.35 * biteDip, z: Math.cos(t * 10) * 0.32 * biteDip },
      lookTarget: bobberPos,
      headTilt: admire * 0.11 * Math.sin(t * 1.4),
      tailWagAmp: 0.08 + 0.16 * hookSet + 0.12 * admire,
      tailWagFreq: 1.5 + 2.4 * hookSet - 1.1 * admire,
      breathStrength: 1.0 - 0.35 * hookSet,
    });

    const tipWorld = this.fishingRod.getTipWorld(new THREE.Vector3());
    if (emerge > 0.01) {
      if (!this.catchDidEmergeSplash && emerge >= 0.12) {
        this.catchDidEmergeSplash = true;
        pond.onWaterRipple?.(pullTarget, 0.85, 0.65);
        this.fishingRod.spawnSplash(pullTarget.clone().addScaledVector(UP, 0.03 * s), 10, 1.0);
      }

      const hangLen = lerp(0.68, 0.46, admire) * s;
      const targetSwing = Math.sin(t * 3.8) * 0.15 * Math.exp(-Math.max(0, t - 4.72) * 0.55);
      this.catchFishPendulum = damp(this.catchFishPendulum, targetSwing, 6.0, dt);

      const suspendedFishPos = new THREE.Vector3(
        tipWorld.x + Math.sin(this.catchFishPendulum) * hangLen * 0.65,
        Math.max(pond.waterY + 0.05 * s, tipWorld.y - Math.cos(this.catchFishPendulum) * hangLen),
        tipWorld.z + Math.sin(t * 4.6) * 0.04 * s * Math.exp(-Math.max(0, t - 4.72) * 0.45)
      );

      const waterStart = pullTarget.clone();
      waterStart.y = pond.waterY - 0.09 * s;
      const fishWorld = waterStart.lerp(suspendedFishPos, emerge);

      const suspendedBobber = tipWorld.clone().lerp(fishWorld, 0.62);
      this.fishingRod.bobber.position.copy(suspendedBobber);
      this.fishingRod.bobber.rotation.set(0.25 * Math.sin(t * 5), 0, 0.3 * this.catchFishPendulum);

      const cf = this.fishingRod.caughtFish;
      cf.group.visible = true;
      cf.group.position.copy(fishWorld);
      const wiggleFreq = lerp(16.0, 9.5, admire);
      const wiggleAmp = lerp(0.52, 0.24, admire) * (0.65 + 0.35 * Math.sin(t * 2.3));
      cf.group.rotation.set(
        Math.sin(t * wiggleFreq * 0.5) * 0.14,
        Math.sin(t * 2.1) * 0.65 + Math.PI * 0.35,
        Math.PI * 0.5 + Math.sin(t * wiggleFreq) * 0.18
      );
      cf.tailPivot1.rotation.y = Math.sin(t * wiggleFreq) * wiggleAmp;
      cf.tailPivot2.rotation.y = Math.sin(t * wiggleFreq - 0.85) * wiggleAmp * 1.25;

      if (t < 6.4 && Math.random() < dt * 6.0) {
        this.fishingRod.spawnSplash(fishWorld.clone().addScaledVector(UP, -0.07 * s), 1, 0.18);
      }

      const fishMouth = fishWorld.clone().addScaledVector(UP, 0.11 * s);
      this.fishingRod.updateLine(fishMouth, 0.015 * s, suspendedBobber);

      const lookFish = this.computeLookAngles(fishWorld, 0.55, 0.42, 0.42);
      this.applySmoothGaze(dt, lookFish.pitch, lookFish.yaw, 0.11 * admire, 6.0, 0.12);
    } else {
      this.fishingRod.caughtFish.group.visible = false;
      this.fishingRod.updateLine(bobberPos, lerp(0.12, 0.012, biteDip) * s);
    }

    this.fishingRod.updateDroplets(dt, pond.waterY);
    this.finishBlend(dt);
  }

  /**
   * 5. CARRY FISH BASIN — Balanced upright walk along any ManorRoute with both palms facing each other
   * hugging the wooden fish basin handles, sloshing water + 2 swimming fish, zero arm swing, zero foot slide!
   */
  updateCarryFishBasin(
    elapsed: number,
    route: RouteSampler,
    distanceLayoutUnits: number,
    worldUnit: number,
    lidClosure: { value: number }
  ): void {
    const dt = this.beginMode('carryBasin');
    this.resetToRestPose();

    const s = this.charScale;
    // Full 2-step stride in layout units (matching 0.46 character-units -> ~23.1 layout units)
    const fullStrideLayout = (0.46 * s) / Math.max(worldUnit, 1e-6);
    const cycle = (((distanceLayoutUnits % fullStrideLayout) + fullStrideLayout) / fullStrideLayout) % 1;
    const cycleAngle = cycle * Math.PI * 2;

    const hipBob = -Math.cos(cycleAngle * 2) * 0.013;
    const latSway = -Math.sin(cycleAngle) * 0.018;
    const pelvisTwist = Math.cos(cycleAngle) * 0.085;
    const pelvisRoll = Math.sin(cycleAngle) * 0.042;

    // Balanced upright-to-slight-forward walk engagement (never leaning back!)
    this.offsetHipLocal(0.012, -0.011 + hipBob, latSway);
    this.rotateBone('Pelvis', 0.035, pelvisTwist, pelvisRoll);
    this.rotateBone('Waist', 0.032, -pelvisTwist * 0.45, -pelvisRoll * 0.45);
    this.rotateBone('Spine01', 0.042, -pelvisTwist * 0.35, -pelvisRoll * 0.35);
    this.rotateBone('Spine02', 0.048, -pelvisTwist * 0.22, -pelvisRoll * 0.25);

    const breath = this.applyBreathing(elapsed, 0.75, 3.3);
    lidClosure.value = this.updateBlink(dt);

    const targetBounce = hipBob * 0.85 + breath * 0.004;
    const springAcc = (targetBounce - this.basinBounce) * 78 - this.basinVel * 11;
    this.basinVel += springAcc * dt;
    this.basinBounce += this.basinVel * dt;

    const basinWorld = this.localPointToWorld(0.192, 0.370 + this.basinBounce, latSway * 0.38);
    this.fishBasin.root.position.copy(basinWorld);
    this.fishBasin.root.quaternion.copy(this.getRigWorldQuat(new THREE.Quaternion()));
    this.fishBasin.root.rotateZ(-0.04 - this.basinVel * 0.14);
    this.fishBasin.root.rotateX(-latSway * 1.1);
    this.fishBasin.root.updateMatrixWorld(true);

    this.sloshPitch = damp(this.sloshPitch, -this.basinVel * 0.75, 6.5, dt);
    this.sloshRoll = damp(this.sloshRoll, -Math.cos(cycleAngle) * 0.085, 5.5, dt);
    this.fishBasin.updateContents(elapsed, this.sloshPitch, this.sloshRoll);

    // BOTH PALMS FACING EACH OTHER hugging the outer basin handles (zero arm swing!)
    const lGripW = this.fishBasin.leftHandleSocket.getWorldPosition(new THREE.Vector3());
    const rGripW = this.fishBasin.rightHandleSocket.getWorldPosition(new THREE.Vector3());
    const lPole = this.localDirToWorld(-0.48, -0.75, -0.52);
    const rPole = this.localDirToWorld(-0.48, -0.75, 0.52);
    const lAim = this.localDirToWorld(0.95, -0.06, 0.28);
    const rAim = this.localDirToWorld(0.95, -0.06, -0.28);
    const lPalm = this.localDirToWorld(0, 0.12, 1);
    const rPalm = this.localDirToWorld(0, 0.12, -1);

    this.solveArm('L', lGripW, lPole, lAim, { clavicleWeight: 0.28, handWeight: 0.9, palmNormalWorld: lPalm });
    this.solveArm('R', rGripW, rPole, rAim, { clavicleWeight: 0.28, handWeight: 0.9, palmNormalWorld: rPalm });

    const glanceDown = pulse(elapsed % 7.5, 3.2, 0.55, 1.35, 0.65);
    const aheadDist = Math.min(route.length, distanceLayoutUnits + (0.95 * s) / Math.max(worldUnit, 1e-6));
    const aheadPoint = route.point(aheadDist).addScaledVector(UP, 0.68 * s);
    const lookTarget = aheadPoint.lerp(basinWorld.clone().addScaledVector(UP, 0.1 * s), glanceDown * 0.82);
    const look = this.computeLookAngles(lookTarget, 0.45, 0.52, 0.15);
    this.applySmoothGaze(dt, look.pitch, look.yaw, -latSway * 0.9, 4.5, 0.12);

    // World-pinned feet along the actual ManorRoute (zero foot sliding!)
    this.solveCarryFootOnRoute(route, 'L', distanceLayoutUnits, fullStrideLayout, 0.0, -0.068 * s);
    this.solveCarryFootOnRoute(route, 'R', distanceLayoutUnits, fullStrideLayout, 0.5, 0.068 * s);

    this.applyWhaleTail(elapsed, 0.11, 2.8, 0.04, -pelvisTwist * 0.9);
    this.finishBlend(dt);
  }

  private solveCarryFootOnRoute(
    route: RouteSampler,
    side: 'L' | 'R',
    dist: number,
    fullStride: number,
    phaseOffset: number,
    lateralWorld: number
  ): void {
    const shiftedDist = dist + phaseOffset * fullStride;
    const stepIndex = Math.floor(shiftedDist / fullStride);
    const u = (shiftedDist - stepIndex * fullStride) / fullStride;

    const stanceRatio = 0.56;
    const stanceCenter = stanceRatio * 0.5;
    const s = this.charScale;
    const ankleRestY = (side === 'L' ? this.lAnkleRestY : this.rAnkleRestY) * s;

    let footPathDist: number;
    let liftY = 0;
    let footPitch = 0;
    let toeBend = 0;

    if (u < stanceRatio) {
      footPathDist = (stepIndex + stanceCenter) * fullStride - phaseOffset * fullStride;
      const st = u / stanceRatio;
      if (st < 0.18) {
        footPitch = (1 - smoothstep(0, 0.18, st)) * 0.16;
      } else if (st > 0.72) {
        const push = smoothstep(0.72, 1.0, st);
        footPitch = -push * 0.24;
        liftY = push * 0.012 * s;
        toeBend = push * 0.22;
      }
    } else {
      const sw = (u - stanceRatio) / (1 - stanceRatio);
      const prevSpot = (stepIndex + stanceCenter) * fullStride - phaseOffset * fullStride;
      const nextSpot = (stepIndex + 1 + stanceCenter) * fullStride - phaseOffset * fullStride;
      footPathDist = lerp(prevSpot, nextSpot, smootherstep(0, 1, sw));
      liftY = Math.sin(sw * Math.PI) * 0.044 * s;
      footPitch = lerp(-0.22, 0.14, smootherstep(0, 1, sw));
    }

    const clampedDist = clamp(footPathDist, 0, route.length);
    const pt = route.point(clampedDist);
    const heading = route.heading(clampedDist);
    heading.y = 0;
    if (heading.lengthSq() < 1e-6) heading.copy(this.getForward());
    else heading.normalize();

    const right = new THREE.Vector3().crossVectors(heading, UP).normalize();
    const ankleWorld = pt
      .clone()
      .addScaledVector(right, lateralWorld)
      .addScaledVector(UP, ankleRestY + liftY);

    const footFwd = heading.clone().applyAxisAngle(right, footPitch).normalize();
    const kneePole = heading.clone().addScaledVector(right, side === 'L' ? -0.1 : 0.1).normalize();
    this.solveLeg(side, ankleWorld, kneePole, footFwd, toeBend);
  }

  /**
   * 6. SWING — Seated directly on Swing.glb's moving cedar seat, gripping both actual hemp ropes
   * with inward-facing palms, leg pumping in phase, torso counter-lean, and trailing whale tail!
   */
  updateSwing(
    elapsed: number,
    swingFrame: SwingWorldFrame,
    lidClosure: { value: number }
  ): void {
    const dt = this.beginMode('swing');
    this.resetToRestPose();

    const { swingAngle, swingVelNorm } = swingFrame;

    // Seated hip height directly on top of the cedar swing plank
    const hipYDrop = -(this.hipRestY - this.seatPelvisOffset);
    this.offsetHipLocal(0.018, hipYDrop, 0);

    const torsoLean = -swingAngle * 0.48 - 0.04;
    const playfulSway = Math.sin(elapsed * 0.72) * 0.03;

    this.rotateBone('Pelvis', -0.06 + torsoLean * 0.18, 0, playfulSway * 0.3);
    this.rotateBone('Waist', torsoLean * 0.28, 0, playfulSway * 0.3);
    this.rotateBone('Spine01', torsoLean * 0.32, 0, playfulSway * 0.3);
    this.rotateBone('Spine02', torsoLean * 0.34, 0, playfulSway * 0.3);

    this.applyBreathing(elapsed, 0.9, 3.7);
    lidClosure.value = this.updateBlink(dt);

    // Lock BOTH HANDS onto Swing.glb's real left & right hemp ropes (palms facing inward!)
    const lPole = this.localDirToWorld(-0.52, -0.72, -0.48);
    const rPole = this.localDirToWorld(-0.52, -0.72, 0.48);
    const lAim = swingFrame.ropeUp.clone().lerp(this.localDirToWorld(0.58, 0.28, 0.12), 0.48).normalize();
    const rAim = swingFrame.ropeUp.clone().lerp(this.localDirToWorld(0.58, 0.28, -0.12), 0.48).normalize();

    this.solveArm('L', swingFrame.leftRopePos, lPole, lAim, {
      clavicleWeight: 0.26,
      handWeight: 0.88,
      palmNormalWorld: this.localDirToWorld(0.25, 0, 1),
    });
    this.solveArm('R', swingFrame.rightRopePos, rPole, rAim, {
      clavicleWeight: 0.26,
      handWeight: 0.88,
      palmNormalWorld: this.localDirToWorld(0.25, 0, -1),
    });

    // Natural leg pumping synchronized to the swing pendulum!
    const normPhase = Math.atan2(swingAngle / 0.28, swingVelNorm);
    const legPump = clamp(Math.sin(normPhase + 0.38) * Math.min(1, Math.hypot(swingAngle / 0.22, swingVelNorm * 0.8)), -1, 1);
    const asym = Math.sin(elapsed * 1.1) * 0.014;
    const rigQuat = this.getRigWorldQuat(new THREE.Quaternion());

    for (const [side, zSign] of [['L', -1], ['R', 1]] as const) {
      const pumpSide = clamp(legPump + zSign * asym * 3.0, -1, 1);
      const ankleX = lerp(0.145, pumpSide > 0 ? 0.245 : 0.055, Math.abs(pumpSide));
      const ankleY = lerp(-0.155, pumpSide > 0 ? -0.045 : -0.185, Math.abs(pumpSide));
      const ankleZ = zSign * 0.068;

      const ankleWorld = this.localPointToWorld(ankleX, ankleY, ankleZ);
      const kneePole = this.localDirToWorld(0.86, 0.52, zSign * 0.16);
      const footWorldFwd = new THREE.Vector3(
        0.78 + pumpSide * 0.16,
        -0.55 + pumpSide * 0.22,
        zSign * 0.08
      )
        .normalize()
        .applyQuaternion(rigQuat)
        .normalize();
      this.solveLeg(side, ankleWorld, kneePole, footWorldFwd);
    }

    const scenicYaw = Math.sin(elapsed * 0.42) * 0.22;
    const headPitch = swingAngle * 0.45 - 0.08 * Math.max(0, swingAngle) - 0.04;
    const headRoll = playfulSway * 1.6 + scenicYaw * 0.15;
    this.applySmoothGaze(dt, headPitch, scenicYaw, headRoll, 5.2, 0.08);

    // Whale tail trails gently behind the swing seat (zero seat clipping!)
    this.applyWhaleTail(elapsed, 0.08, 2.0, 0.34 - swingVelNorm * 0.22, playfulSway * 1.2);
    this.finishBlend(dt);
  }

  /**
   * 7. PHONE ON BED — Lying comfortably on her stomach on the made bed quilt,
   * upper body gently propped on both elbows resting on the mattress, both hands
   * cradling the phone in front of her face, eyes focused on the screen with
   * natural blinking and gentle breathing, knees bent on the bed with raised feet
   * swinging lazily and asynchronously in the air.
   */
  updatePhoneBed(
    phase: 'lie' | 'phone' | 'rise',
    elapsed: number,
    progress: number,
    phaseDuration: number,
    mattressY: number,
    lidClosure: { value: number }
  ): PhoneWorldPose {
    const dt = this.beginMode('phoneBed');
    this.resetToRestPose();

    const s = this.charScale;
    const fwd = this.getForward(new THREE.Vector3());
    const right = this.getRight(new THREE.Vector3());

    // Smooth entry/exit pose weight (C1-continuous across lie -> phone -> rise)
    // Delay prone pitch slightly during 'lie' so she hops cleanly over the mattress edge before lying down!
    const poseWeight =
      phase === 'phone'
        ? 1.0
        : phase === 'lie'
          ? smootherstep(0.20, 0.96, progress)
          : 1.0 - smootherstep(0.04, 0.80, progress);

    // Gentle living rhythm ramps in smoothly once settled on the bed and calms before rising
    const settleIn = phase === 'phone' ? smoothstep(0, 0.55, elapsed) : 0;
    const settleOut =
      phase === 'phone' && phaseDuration > 1.2
        ? 1 - smoothstep(Math.max(0.6, phaseDuration - 0.55), phaseDuration, elapsed)
        : 1;
    const liveAmt = phase === 'phone' ? settleIn * settleOut : 0;

    // Gentle asymmetric breathing (soft inhale, relaxed exhale)
    const breath = this.breathWave(elapsed, 4.15);
    const breathShift = (breath - 0.35) * liveAmt;

    // 1. Place pelvis resting comfortably flush on the mattress (belly down)
    // Lowered so the belly/coat lies cleanly on the quilt and shoulders stay within true upperArm reach of mattress!
    const hipRestWorldY = this.bones.Hip
      ? this.bones.Hip.getWorldPosition(new THREE.Vector3()).y
      : mattressY + this.hipRestY * s;
    const targetPelvisWorldY = mattressY + 0.088 * s + 0.0020 * s * breathShift;
    const hipDropRig = ((targetPelvisWorldY - hipRestWorldY) / s) * poseWeight;
    const hipBackRig = -0.04 * poseWeight;
    this.offsetHipLocal(hipBackRig, hipDropRig, 0);

    // Subtle relaxed lateral settle in the hips as the feet swing asynchronously
    const hipMicroRoll = Math.sin(elapsed * 0.68) * 0.016 * liveAmt;

    // Prone belly-down pelvis pitch (~86 deg forward) + gentle relaxed upper-body raise (~26 deg lifted)
    // Keeps shoulders at ~0.074m above mattress so chibi upper arms (0.060-0.065m) plant elbows firmly on the bed!
    this.rotateBone('Pelvis', 1.50 * poseWeight, 0, hipMicroRoll);
    this.rotateBone('Waist', (-0.09 - 0.012 * breathShift) * poseWeight, 0, -hipMicroRoll * 0.45);
    this.rotateBone('Spine01', (-0.14 - 0.018 * breathShift) * poseWeight, 0, -hipMicroRoll * 0.35);
    this.rotateBone('Spine02', (-0.16 - 0.022 * breathShift) * poseWeight, 0, -hipMicroRoll * 0.25);

    // Gently protract clavicles slightly forward & downward so shoulders sit comfortably over grounded elbows
    this.rotateBone('L_Clavicle', 0.14 * poseWeight, -0.18 * poseWeight, (-0.12 - 0.018 * breath * liveAmt) * poseWeight);
    this.rotateBone('R_Clavicle', 0.14 * poseWeight, 0.18 * poseWeight, (0.12 + 0.018 * breath * liveAmt) * poseWeight);

    this.rig.updateMatrixWorld(true);

    // 2. Grounded-elbow arm placement & believable phone position cleanly in front of her face
    const lUpper = this.bones.L_Upperarm;
    const lFore = this.bones.L_Forearm;
    const lHand = this.bones.L_Hand;
    const rUpper = this.bones.R_Upperarm;
    const rFore = this.bones.R_Forearm;
    const rHand = this.bones.R_Hand;

    const phonePos = new THREE.Vector3();
    const phoneQuat = new THREE.Quaternion();
    let phoneVisible = false;

    if (lUpper && lFore && lHand && rUpper && rFore && rHand) {
      const lSh = lUpper.getWorldPosition(new THREE.Vector3());
      const rSh = rUpper.getWorldPosition(new THREE.Vector3());
      const shMid = lSh.clone().add(rSh).multiplyScalar(0.5);

      const lUpperLen = lFore.getWorldPosition(new THREE.Vector3()).distanceTo(lSh);
      const lForeLen = lHand.getWorldPosition(new THREE.Vector3()).distanceTo(lFore.getWorldPosition(new THREE.Vector3()));
      const rUpperLen = rFore.getWorldPosition(new THREE.Vector3()).distanceTo(rSh);
      const rForeLen = rHand.getWorldPosition(new THREE.Vector3()).distanceTo(rFore.getWorldPosition(new THREE.Vector3()));

      // Elbow resting height: sleeve outer radius (~0.044 * s ≈ 2.2cm) directly flush on mattressY
      const elbowRestY = mattressY + 0.044 * s;

      // Place each elbow squarely on the mattress plane ahead of and slightly outside the shoulder
      const computeGroundedElbow = (sh: THREE.Vector3, upperLen: number, sideSign: number): THREE.Vector3 => {
        const dy = clamp(sh.y - elbowRestY, 0.008 * s, upperLen * 0.90);
        const horiz = Math.sqrt(Math.max(1e-6, upperLen * upperLen - dy * dy));
        // Reach mostly forward (+fwd) and slightly outward so elbows rest naturally ahead of chest
        const dirH = fwd
          .clone()
          .multiplyScalar(0.95)
          .addScaledVector(right, sideSign * 0.31)
          .normalize();
        return new THREE.Vector3(
          sh.x + dirH.x * horiz,
          sh.y - dy,
          sh.z + dirH.z * horiz
        );
      };

      const lElbow = computeGroundedElbow(lSh, lUpperLen, -1);
      const rElbow = computeGroundedElbow(rSh, rUpperLen, 1);
      const elbowMid = lElbow.clone().add(rElbow).multiplyScalar(0.5);

      // Angle forearms FORWARD and gently UPWARD (~36 deg above mattress) so the portrait phone sits
      // cleanly IN FRONT OF her face with comfortable viewing distance and zero chin/hand clipping
      const avgForeLen = (lForeLen + rForeLen) * 0.5;
      const handReach = avgForeLen + 0.042 * s;
      phonePos
        .copy(elbowMid)
        .addScaledVector(fwd, handReach * 0.86)
        .addScaledVector(UP, handReach * 0.50 + 0.015 * s);
      // Keep bottom of portrait phone comfortably clear of the mattress surface
      phonePos.y = Math.max(phonePos.y, mattressY + 0.140 * s);

      // Orient phone in portrait tilted comfortably toward her eyes (local +Y = screen normal, +X = top, +Z = right edge)
      const approxEyePos = shMid
        .clone()
        .addScaledVector(fwd, 0.045 * s)
        .addScaledVector(UP, 0.175 * s);
      const screenNormal = approxEyePos.clone().sub(phonePos).normalize();
      const idealNormal = fwd.clone().multiplyScalar(-0.74).addScaledVector(UP, 0.67).normalize();
      screenNormal.lerp(idealNormal, 0.45).normalize();

      const phoneRight = right.clone().projectOnPlane(screenNormal).normalize();
      const phoneTop = new THREE.Vector3().crossVectors(screenNormal, phoneRight).normalize();
      phoneQuat.setFromRotationMatrix(new THREE.Matrix4().makeBasis(phoneTop, screenNormal, phoneRight));

      // Both hands cradle the lower-left and lower-right outer rims of the portrait phone cleanly:
      // phone width = 0.029m (half = 0.0145m), length = 0.046m (half = 0.023m).
      // Placing palms at +/-0.0205m, lower edge (-0.013m), and slightly behind (-0.008m) keeps fingers
      // wrapping gently outside the casing with ZERO finger-phone clipping while leaving the upper screen clearly visible!
      const halfGripW = 0.0205;
      const gripDown = -0.013;
      const gripBack = -0.008;

      const solveGroundedArm = (
        side: 'L' | 'R',
        upper: THREE.Object3D,
        fore: THREE.Object3D,
        hand: THREE.Object3D,
        sh: THREE.Vector3,
        elbowTarget: THREE.Vector3,
        foreLen: number,
        sideSign: number
      ) => {
        const gripWorld = phonePos
          .clone()
          .addScaledVector(phoneRight, sideSign * halfGripW)
          .addScaledVector(phoneTop, gripDown)
          .addScaledVector(screenNormal, gripBack);

        const foreDir = gripWorld.clone().sub(elbowTarget);
        const rawForeDist = foreDir.length();
        if (rawForeDist > 1e-5) foreDir.divideScalar(rawForeDist);
        else foreDir.copy(fwd);

        // Fingers align cleanly upward-forward along the outer side edge (never poking inward into the phone!)
        const handAim = foreDir
          .clone()
          .multiplyScalar(0.55)
          .addScaledVector(phoneTop, 0.45)
          .addScaledVector(phoneRight, sideSign * 0.06)
          .normalize();

        const palmOff = 0.036 * s;
        const desiredWrist = gripWorld.clone().addScaledVector(handAim, -palmOff);
        const toWrist = desiredWrist.sub(elbowTarget);
        const wristDist = toWrist.length();
        if (wristDist > 1e-5) {
          toWrist.multiplyScalar(foreLen / wristDist);
        }
        const exactWrist = elbowTarget.clone().add(toWrist);

        if (poseWeight < 0.999) {
          // Blend from a natural relaxed arms-at-sides standing pose (never raw T-pose) into grounded-elbow grip
          const standElbow = sh
            .clone()
            .addScaledVector(UP, -0.052 * s)
            .addScaledVector(right, sideSign * 0.018 * s)
            .addScaledVector(fwd, 0.008 * s);
          const standWrist = standElbow
            .clone()
            .addScaledVector(UP, -0.048 * s)
            .addScaledVector(fwd, 0.022 * s)
            .addScaledVector(right, sideSign * 0.006 * s);
          const blendedElbow = standElbow.lerp(elbowTarget, poseWeight);
          const blendedWrist = standWrist.lerp(exactWrist, poseWeight);
          const pole = blendedElbow.clone().sub(sh).addScaledVector(UP, -0.35);
          this.solveTwoBoneIK(upper, fore, hand, blendedWrist, pole, 0.995);
        } else {
          const curUpper = fore.getWorldPosition(new THREE.Vector3()).sub(sh).normalize();
          const wantUpper = elbowTarget.clone().sub(sh).normalize();
          applyWorldDeltaRotation(upper, new THREE.Quaternion().setFromUnitVectors(curUpper, wantUpper));

          const liveElbow = fore.getWorldPosition(new THREE.Vector3());
          const curLower = hand.getWorldPosition(new THREE.Vector3()).sub(liveElbow).normalize();
          const wantLower = exactWrist.clone().sub(liveElbow).normalize();
          applyWorldDeltaRotation(fore, new THREE.Quaternion().setFromUnitVectors(curLower, wantLower));
        }

        const curAxis = HAND_AXIS.clone().applyQuaternion(hand.getWorldQuaternion(new THREE.Quaternion()));
        const turn = new THREE.Quaternion().setFromUnitVectors(curAxis, handAim);
        applyWorldDeltaRotation(hand, new THREE.Quaternion().slerp(turn, 0.90 * poseWeight));

        const hQuat = hand.getWorldQuaternion(new THREE.Quaternion());
        const fingerAxis = HAND_AXIS.clone().applyQuaternion(hQuat).normalize();
        const curPalm = new THREE.Vector3(0, 0, -1).applyQuaternion(hQuat).projectOnPlane(fingerAxis);
        const wantPalm = phoneRight
          .clone()
          .multiplyScalar(-sideSign * 0.88)
          .addScaledVector(screenNormal, 0.48)
          .projectOnPlane(fingerAxis);
        if (curPalm.lengthSq() > 1e-6 && wantPalm.lengthSq() > 1e-6) {
          curPalm.normalize();
          wantPalm.normalize();
          const dot = clamp(curPalm.dot(wantPalm), -1, 1);
          const cross = new THREE.Vector3().crossVectors(curPalm, wantPalm);
          const twist = Math.atan2(cross.dot(fingerAxis), dot) * poseWeight;
          applyWorldDeltaRotation(hand, new THREE.Quaternion().setFromAxisAngle(fingerAxis, twist));
          const twistBone = this.bones[`${side}_ForearmTwist01`];
          if (twistBone) {
            const fAxis = HAND_AXIS.clone().applyQuaternion(fore.getWorldQuaternion(new THREE.Quaternion())).normalize();
            applyWorldDeltaRotation(twistBone, new THREE.Quaternion().setFromAxisAngle(fAxis, twist * 0.45));
          }
        }
      };

      solveGroundedArm('L', lUpper, lFore, lHand, lSh, lElbow, lForeLen, -1);
      solveGroundedArm('R', rUpper, rFore, rHand, rSh, rElbow, rForeLen, 1);

      // Anchor phone center directly between both live palms so grip is 100% locked with zero gap or clipping
      this.rig.updateMatrixWorld(true);
      const lPalmW = lHand.localToWorld(new THREE.Vector3(0, 0.036, 0));
      const rPalmW = rHand.localToWorld(new THREE.Vector3(0, 0.036, 0));
      const palmMid = lPalmW.add(rPalmW).multiplyScalar(0.5);
      phonePos
        .copy(palmMid)
        .addScaledVector(phoneTop, -gripDown)
        .addScaledVector(screenNormal, -gripBack);

      const phoneShow =
        phase === 'phone'
          ? 1
          : phase === 'lie'
            ? smoothstep(0.62, 0.92, progress)
            : 1 - smoothstep(0.08, 0.38, progress);
      phoneVisible = phoneShow > 0.15;
    }

    // 3. Head & Eyes lifted comfortably looking straight at the phone screen + natural blinking
    // Lift neck/head cleanly above the mattress so chibi head stays clear of arms/phone and eyes focus on screen
    const baseNeckLift = -0.96 * poseWeight;
    this.rotateBone('NeckTwist01', baseNeckLift * 0.38, 0, 0);
    this.rotateBone('NeckTwist02', baseNeckLift * 0.34, 0, 0);
    this.rotateBone('Head', baseNeckLift * 0.28, 0, 0);

    if (poseWeight > 0.25) {
      const look = this.computeLookAngles(phonePos, 0.26, 0.42, 0.34);
      const gentleTilt = (Math.sin(elapsed * 0.52) * 0.042 + Math.sin(elapsed * 0.23 + 1.1) * 0.020) * liveAmt;
      const gentleNod = Math.sin(elapsed * 0.85 + 0.5) * 0.016 * liveAmt;
      const gentleYaw = Math.sin(elapsed * 0.39 - 0.7) * 0.022 * liveAmt;
      this.applySmoothGaze(
        dt,
        (look.pitch + gentleNod) * poseWeight,
        (look.yaw + gentleYaw) * poseWeight,
        gentleTilt,
        5.5,
        0.0
      );
    }

    lidClosure.value = phase === 'phone' ? this.updateBlink(dt) : 0;

    // 4. Bent knees resting cleanly on mattress + raised lower legs & feet gently swinging asynchronously!
    this.rig.updateMatrixWorld(true);
    const kneeRestY = mattressY + 0.056 * s;

    // Relaxed, slightly irregular, asynchronous foot-swinging rhythm (seamless continuous waves)
    const swingL =
      liveAmt *
      (0.35 * Math.sin(elapsed * 1.48) +
        0.10 * Math.sin(elapsed * 2.96 + 0.75) +
        0.07 * Math.sin(elapsed * 0.61 - 0.4));
    const swingR =
      liveAmt *
      (0.33 * Math.sin(elapsed * 1.37 + 2.25) +
        0.09 * Math.sin(elapsed * 2.74 - 0.55) +
        0.07 * Math.sin(elapsed * 0.53 + 1.3));

    const velL =
      liveAmt *
      (0.35 * 1.48 * Math.cos(elapsed * 1.48) + 0.10 * 2.96 * Math.cos(elapsed * 2.96 + 0.75));
    const velR =
      liveAmt *
      (0.33 * 1.37 * Math.cos(elapsed * 1.37 + 2.25) + 0.09 * 2.74 * Math.cos(elapsed * 2.74 - 0.55));

    const solveProneLeg = (side: 'L' | 'R', sideSign: number, swingAngle: number, swingVel: number) => {
      const thigh = this.bones[`${side}_Thigh`];
      const calf = this.bones[`${side}_Calf`];
      const foot = this.bones[`${side}_Foot`];
      if (!thigh || !calf || !foot) return;

      const hipPos = thigh.getWorldPosition(new THREE.Vector3());
      const curKnee = calf.getWorldPosition(new THREE.Vector3());
      const curAnkle = foot.getWorldPosition(new THREE.Vector3());
      const thighLen = curKnee.distanceTo(hipPos);
      const calfLen = curAnkle.distanceTo(curKnee);

      // Pin knee comfortably level on the mattress behind the hip (relaxed slight outward splay)
      const dy = clamp(hipPos.y - kneeRestY, -thighLen * 0.35, thighLen * 0.75);
      const horiz = Math.sqrt(Math.max(1e-6, thighLen * thighLen - dy * dy));
      const thighDirH = fwd
        .clone()
        .multiplyScalar(-0.985)
        .addScaledVector(right, sideSign * 0.17)
        .normalize();
      const targetKnee = new THREE.Vector3(
        hipPos.x + thighDirH.x * horiz,
        hipPos.y - dy,
        hipPos.z + thighDirH.z * horiz
      );

      // Comfortable open-to-vertical knee bend (~70 deg base, swinging lazily between ~44 deg and ~87 deg)
      // Keeps raised boots clearly visible in the air behind her hair with ZERO hair-boot clipping!
      const baseTheta = 1.21 + (sideSign > 0 ? 0.05 : -0.05);
      const theta = clamp(baseTheta + swingAngle, 0.72, 1.52);

      const latDrift = sideSign * (0.11 + 0.04 * Math.sin(elapsed * 0.78 + sideSign));
      const calfDir = fwd
        .clone()
        .multiplyScalar(-Math.cos(theta))
        .addScaledVector(UP, Math.sin(theta))
        .addScaledVector(right, latDrift)
        .normalize();
      const targetAnkle = targetKnee.clone().addScaledVector(calfDir, calfLen);

      const ankleGoal = curAnkle.clone().lerp(targetAnkle, poseWeight);
      const standingPole = fwd.clone().addScaledVector(right, sideSign * 0.12).normalize();
      const pronePole = UP.clone().multiplyScalar(-0.96).addScaledVector(right, sideSign * 0.18).normalize();
      const kneePole = standingPole.lerp(pronePole, poseWeight).normalize();

      const shinFront = UP.clone()
        .multiplyScalar(-Math.cos(theta))
        .addScaledVector(fwd, -Math.sin(theta))
        .normalize();
      const plantar = clamp(0.54 - swingVel * 0.11, 0.30, 0.82);
      const proneFootFwd = shinFront
        .clone()
        .multiplyScalar(Math.cos(plantar))
        .addScaledVector(calfDir, Math.sin(plantar))
        .addScaledVector(right, sideSign * 0.08)
        .normalize();
      const proneFootUp = calfDir
        .clone()
        .multiplyScalar(-Math.cos(plantar))
        .addScaledVector(shinFront, Math.sin(plantar))
        .normalize();

      const footFwd = fwd.clone().lerp(proneFootFwd, poseWeight).normalize();
      const footUp = UP.clone().lerp(proneFootUp, poseWeight).normalize();

      this.solveLeg(side, ankleGoal, kneePole, footFwd, 0.08 * poseWeight, footUp);
    };

    solveProneLeg('L', -1, swingL, velL);
    solveProneLeg('R', 1, swingR, velR);

    // 5. Whale tail arches gently UP above the swinging boots with a lazy, content sway (zero boot/hair clipping!)
    const tailBones = ['WhaleTail_01', 'WhaleTail_02', 'WhaleTail_03', 'WhaleTail_04'];
    const pitchLift = [0.24, 0.14, 0.06, 0.0];
    const yawRest = [0.18, 0.12, 0.08, 0.04];
    const wagWeights = [0.16, 0.28, 0.42, 0.56];
    for (let i = 0; i < tailBones.length; i++) {
      const wave = Math.sin(elapsed * 1.15 - i * 0.55) * 0.11 * liveAmt;
      this.rotateBone(
        tailBones[i],
        (pitchLift[i] + Math.cos(elapsed * 0.82 - i * 0.4) * 0.03 * liveAmt) * poseWeight,
        (yawRest[i] + wave * wagWeights[i]) * poseWeight,
        wave * 0.25 * wagWeights[i] * poseWeight
      );
    }

    this.finishBlend(dt);
    return { position: phonePos, quaternion: phoneQuat, visible: phoneVisible };
  }

  /**
   * 8. Wood Chopping — C1-continuous chopping cycle with choked-up lead hand -> pommel slide grip,
   * left head-tilt dodge ("歪头避一避"), staggered athletic stance, and live wood splitting!
   */
  updateChopWood(
    elapsed: number,
    anchorPos: THREE.Vector3,
    anchorFwd: THREE.Vector3,
    chopBridge: ChopStationBridge | null,
    lidClosure: { value: number }
  ): void {
    const dt = this.beginMode('chopWood');
    this.resetToRestPose();

    const safeElapsed = Math.max(0, elapsed);
    // Handle rehearsal loop wraps cleanly
    if (this.chopLastElapsed >= 0 && safeElapsed + 0.25 < this.chopLastElapsed) {
      this.chopLastCycle = -1;
      this.chopSplitThisCycle = false;
      this.chopPlacedLogThisCycle = false;
      chopBridge?.clearTransient();
    }
    this.chopLastElapsed = safeElapsed;

    const cycleIndex = Math.floor(safeElapsed / CHOP_CYCLE_DURATION);
    const t = safeElapsed - cycleIndex * CHOP_CYCLE_DURATION;
    this.chopCyclePhase = t;

    if (cycleIndex !== this.chopLastCycle) {
      this.chopLastCycle = cycleIndex;
      this.chopSplitThisCycle = false;
      this.chopPlacedLogThisCycle = false;
      if (cycleIndex === 0) {
        chopBridge?.resetForCycle(false);
      }
    }

    if (!this.chopSplitThisCycle && t >= 2.05) {
      this.chopSplitThisCycle = true;
      chopBridge?.triggerSplit(cycleIndex);
    }
    if (!this.chopPlacedLogThisCycle && t >= 3.16) {
      this.chopPlacedLogThisCycle = true;
      chopBridge?.resetForCycle(true);
    }

    const p = sampleChopPose(t);
    const varA = Math.sin(cycleIndex * 2.13 + 0.4);
    const varB = Math.cos(cycleIndex * 1.47 + 0.9);
    const windupWindow = pulse(t, 0.72, 0.45, 0.50, 0.35);

    let impactVib = 0;
    let impactSquash = 0;
    if (t >= 2.065 && t < 2.40) {
      const it = t - 2.065;
      impactVib = Math.sin(it * 56) * Math.exp(-it * 15);
      impactSquash = Math.sin(it * 20) * Math.exp(-it * 11);
    }

    const breathLift =
      pulse(t, 0.50, 0.90, 0.30, 0.34) * 0.88 +
      this.breathWave(safeElapsed, 3.6) * 0.24 * (1 - pulse(t, 1.75, 0.14, 0.55, 0.32));

    const hipY = p.hipY - Math.max(0, impactSquash) * 0.009 + breathLift * 0.004;
    this.offsetHipLocal(p.hipX, hipY, p.hipZ + varA * 0.005 * windupWindow);

    const downWhip = pulse(t, 1.76, 0.14, 0.12, 0.16);
    const totalPitch = p.torsoPitch + Math.max(0, impactSquash) * 0.034 - breathLift * 0.024;
    const totalYaw = p.torsoYaw + varB * 0.025 * windupWindow;

    this.rotateBone('Pelvis', totalPitch * 0.23 + downWhip * 0.04, totalYaw * 0.25, p.torsoRoll * 0.34);
    this.rotateBone('Waist', totalPitch * 0.25 + downWhip * 0.02, totalYaw * 0.25, p.torsoRoll * 0.28);
    this.rotateBone('Spine01', totalPitch * 0.26 - downWhip * 0.02, totalYaw * 0.25, p.torsoRoll * 0.22);
    this.rotateBone('Spine02', totalPitch * 0.26 - downWhip * 0.04, totalYaw * 0.25, p.torsoRoll * 0.16);

    const raiseLift = smoothstep(0.95, 1.62, t) * (1 - smoothstep(1.86, 2.04, t));
    const impactHunch = pulse(t, 2.02, 0.05, 0.14, 0.28);
    this.rotateBone('L_Clavicle', impactHunch * 0.075, 0, -(breathLift * 0.024 + raiseLift * 0.095 + impactHunch * 0.04));
    this.rotateBone('R_Clavicle', impactHunch * 0.075, 0, breathLift * 0.024 + raiseLift * 0.095 + impactHunch * 0.04);

    const baseBlink = this.updateBlink(dt);
    const strikeBlink = pulse(t, 2.03, 0.028, 0.026, 0.075) * 0.78;
    lidClosure.value = Math.max(baseBlink, strikeBlink);

    // Position the low-poly splitting axe in character-local space (+X shaft, -Y blade)
    const axe = this.woodAxe;
    const axePitch = p.axePitch + impactVib * 0.026;
    const axePosWorld = this.localPointToWorld(
      p.axeX,
      p.axeY + breathLift * 0.005 - Math.max(0, impactSquash) * 0.006,
      p.axeZ + varA * windupWindow * 0.008
    );
    axe.root.position.copy(axePosWorld);
    axe.root.quaternion.copy(this.getRigWorldQuat(new THREE.Quaternion()));
    axe.root.rotateY(p.axeYaw);
    axe.root.rotateZ(axePitch);
    axe.root.rotateX(p.axeRoll);
    axe.setUpperGrip(p.upperGrip);
    axe.root.updateMatrixWorld(true);

    // Safe reach clamp scaled by charScale so palms stay 100% locked onto the handle
    this.rig.updateMatrixWorld(true);
    const lShW = this.bones.L_Upperarm ? this.bones.L_Upperarm.getWorldPosition(new THREE.Vector3()) : anchorPos.clone();
    const rShW = this.bones.R_Upperarm ? this.bones.R_Upperarm.getWorldPosition(new THREE.Vector3()) : anchorPos.clone();
    const axeShaftDir = new THREE.Vector3(1, 0, 0).applyQuaternion(axe.root.quaternion).normalize();
    const axeBladeDir = new THREE.Vector3(0, -1, 0).applyQuaternion(axe.root.quaternion).normalize();
    const axeRightDir = new THREE.Vector3(0, 0, 1).applyQuaternion(axe.root.quaternion).normalize();
    const sideOff = 0.010 * this.charScale;

    const lGripRaw = axe.lowerGripSocket.getWorldPosition(new THREE.Vector3()).addScaledVector(axeRightDir, -sideOff);
    const rGripRaw = axe.upperGripSocket.getWorldPosition(new THREE.Vector3()).addScaledVector(axeRightDir, sideOff);
    const maxL = 0.278 * this.charScale;
    const maxR = 0.288 * this.charScale;
    const lDist = lGripRaw.distanceTo(lShW);
    const rDist = rGripRaw.distanceTo(rShW);
    if (lDist > maxL || rDist > maxR) {
      const pull = Math.max(lDist - maxL, rDist - maxR);
      const midSh = lShW.clone().add(rShW).multiplyScalar(0.5);
      const midGrip = lGripRaw.clone().add(rGripRaw).multiplyScalar(0.5);
      const toSh = midSh.sub(midGrip);
      if (toSh.lengthSq() > 1e-8) {
        axe.root.position.addScaledVector(toSh.normalize(), pull);
        axe.root.updateMatrixWorld(true);
      }
    }

    const lGripW = axe.lowerGripSocket.getWorldPosition(new THREE.Vector3()).addScaledVector(axeRightDir, -sideOff);
    const rGripW = axe.upperGripSocket.getWorldPosition(new THREE.Vector3()).addScaledVector(axeRightDir, sideOff);

    const highBlend = smoothstep(0.32, 1.38, axePitch);
    const lPole = this.localDirToWorld(lerp(-0.34, 0.36, highBlend), lerp(-0.68, -0.28, highBlend), lerp(-0.65, -0.88, highBlend));
    const rPole = this.localDirToWorld(lerp(-0.30, 0.36, highBlend), lerp(-0.68, -0.28, highBlend), lerp(0.68, 0.88, highBlend));

    const lAim = axeShaftDir.clone().multiplyScalar(0.64).addScaledVector(axeRightDir, 0.36).addScaledVector(axeBladeDir, 0.67).normalize();
    const rAim = axeShaftDir.clone().multiplyScalar(0.64).addScaledVector(axeRightDir, -0.36).addScaledVector(axeBladeDir, 0.67).normalize();
    const lPalm = axeRightDir.clone().multiplyScalar(0.82).addScaledVector(axeBladeDir, -0.56).normalize();
    const rPalm = axeRightDir.clone().multiplyScalar(-0.82).addScaledVector(axeBladeDir, -0.56).normalize();

    this.solveArm('L', lGripW, lPole, lAim, {
      usePalm: true,
      clavicleWeight: 0.34,
      handWeight: 0.90,
      palmNormalWorld: lPalm,
      palmWeight: 0.95,
    });
    this.solveArm('R', rGripW, rPole, rAim, {
      usePalm: true,
      clavicleWeight: 0.34,
      handWeight: 0.90,
      palmNormalWorld: rPalm,
      palmWeight: 0.95,
    });

    // Focused gaze + charming left head-tilt dodge ("歪头避一避") while raising the axe!
    const logTopW = chopBridge
      ? chopBridge.getLogTopWorld(new THREE.Vector3())
      : this.localPointToWorld(0.69, 0.48, 0);
    const glanceSplit = pulse(t, 2.48, 0.22, 0.42, 0.28);
    const glanceSide = cycleIndex % 2 === 0 ? 1 : -1;
    const rightW = this.getRight(new THREE.Vector3());
    const blockTopW = chopBridge
      ? chopBridge.getBlockTopWorld(new THREE.Vector3())
      : this.localPointToWorld(0.69, 0.27, 0);
    const splitLookW = blockTopW
      .clone()
      .addScaledVector(rightW, glanceSide * 0.42 * this.charScale)
      .addScaledVector(UP, -0.15 * this.charScale);
    const gazeTarget = logTopW.clone().lerp(splitLookW, glanceSplit * 0.70);

    const look = this.computeLookAngles(gazeTarget, 0.56, 0.58, 0.26);
    const impactNod = pulse(t, 2.03, 0.045, 0.08, 0.20) * 0.15;
    const headDodge = pulse(t, 0.88, 0.38, 0.48, 0.20);
    const headPitch = look.pitch - totalPitch * 0.66 + impactNod + headDodge * 0.06;
    const headYaw = look.yaw - totalYaw * 0.58 + headDodge * 0.10;
    const headRoll = glanceSplit * glanceSide * 0.09 - headDodge * 0.33;
    this.applySmoothGaze(dt, headPitch, headYaw, headRoll, 7.8, 0);

    // Wide staggered athletic chopping stance (zero foot sliding)
    this.plantStandingFeet(anchorPos, anchorFwd, { x: 0.058, z: -0.104 }, { x: -0.066, z: 0.108 }, 0.18, -0.26);

    // Expressive whale tail counterbalance
    const tailWhip = pulse(t, 2.03, 0.07, 0.10, 0.34) * 0.52;
    const tailWag = pulse(t, 2.48, 0.20, 0.52, 0.34);
    const tailPitch = 0.08 + raiseLift * 0.22 + tailWhip + totalPitch * 0.34;
    this.applyWhaleTail(
      safeElapsed,
      0.08 + tailWag * 0.14 + tailWhip * 0.12,
      1.8 + tailWag * 2.3,
      tailPitch,
      -totalYaw * 0.72 + glanceSplit * glanceSide * 0.16
    );

    this.finishBlend(dt);
  }

  dispose(): void {
    this.fishingRod.clearDroplets();
    this.woodAxe.disposeTexture();
    for (const grp of [this.foodBowl.root, this.fishingRod.root, this.fishBasin.root, this.woodAxe.root]) {
      const geos = new Set<THREE.BufferGeometry>();
      const mats = new Set<THREE.Material>();
      grp.traverse((node) => {
        if (node instanceof THREE.Mesh || node instanceof THREE.Line) {
          geos.add(node.geometry);
          const list = Array.isArray(node.material) ? node.material : [node.material];
          for (const m of list) if (m) mats.add(m);
        }
      });
      for (const g of geos) g.dispose();
      for (const m of mats) m.dispose();
      grp.removeFromParent();
    }
  }
}
