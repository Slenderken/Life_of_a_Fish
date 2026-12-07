import * as THREE from 'three';

const UP = new THREE.Vector3(0, 1, 0);

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp((x - e0) / Math.max(1e-6, e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}

function smootherstep(e0: number, e1: number, x: number): number {
  const t = clamp((x - e0) / Math.max(1e-6, e1 - e0), 0, 1);
  return t * t * t * (t * (t * 6 - 15) + 10);
}

function damp(cur: number, target: number, lambda: number, dt: number): number {
  return lerp(cur, target, 1 - Math.exp(-lambda * Math.max(0, dt)));
}

function seededRand(seed: number): () => number {
  let s = (seed * 1664525 + 1013904223) >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function signedYawFromForward(dir: THREE.Vector3): number {
  const fx = dir.x;
  const fz = dir.z;
  if (fx * fx + fz * fz < 1e-8) return 0;
  return Math.atan2(-fz, fx);
}

export interface ChopStationBridge {
  getBlockTopWorld: (out?: THREE.Vector3) => THREE.Vector3;
  getLogTopWorld: (out?: THREE.Vector3) => THREE.Vector3;
  triggerSplit: (cycleSeed: number) => void;
  resetForCycle: (withNaturalPlace?: boolean) => void;
  clearTransient: () => void;
}

interface SplitHalfActor {
  zSide: -1 | 1;
  mesh: THREE.Group;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  rot: THREE.Euler;
  rotVel: THREE.Vector3;
  grounded: boolean;
}

interface ChipActor {
  mesh: THREE.Mesh;
  mat: THREE.MeshStandardMaterial;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  rotVel: THREE.Vector3;
  age: number;
  life: number;
  active: boolean;
  baseScale: THREE.Vector3;
}

interface DustPuffActor {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  age: number;
  life: number;
  active: boolean;
}

function createStylizedBarkTexture(
  baseHex = '#6e4e39',
  darkHex = '#4b3324',
  lightHex = '#88644a',
  seed = 11
): THREE.CanvasTexture {
  const rand = seededRand(seed);
  const size = 256;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d')!;

  ctx.fillStyle = baseHex;
  ctx.fillRect(0, 0, size, size);

  const strips = 14;
  for (let i = 0; i < strips; i++) {
    const x = (i / strips) * size;
    const w = size / strips;
    ctx.fillStyle = i % 3 === 0 ? darkHex : i % 3 === 1 ? lightHex : baseHex;
    ctx.globalAlpha = i % 3 === 0 ? 0.34 : 0.22;
    ctx.fillRect(x, 0, w * (0.55 + rand() * 0.45), size);
  }
  ctx.globalAlpha = 1;

  ctx.lineCap = 'round';
  for (let i = 0; i < 18; i++) {
    const x = (i / 18) * size + (rand() - 0.5) * 8;
    ctx.strokeStyle = i % 2 === 0 ? darkHex : 'rgba(241, 232, 214, 0.14)';
    ctx.lineWidth = i % 2 === 0 ? 3 + rand() * 3 : 2;
    const y0 = rand() * 40;
    const y1 = size - rand() * 40;
    const mid = (rand() - 0.5) * 10;
    ctx.beginPath();
    ctx.moveTo(x, y0);
    ctx.quadraticCurveTo(x + mid, size * 0.5, x, y1);
    ctx.stroke();
  }

  const mossGrad = ctx.createLinearGradient(0, size * 0.72, 0, size);
  mossGrad.addColorStop(0, 'rgba(120, 134, 91, 0)');
  mossGrad.addColorStop(1, 'rgba(110, 128, 78, 0.32)');
  ctx.fillStyle = mossGrad;
  ctx.fillRect(0, size * 0.72, size, size * 0.28);

  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function createWoodRingsTexture(withScoreMarks = false, seed = 23): THREE.CanvasTexture {
  const size = 256;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d')!;
  const cx = size * 0.5;
  const cy = size * 0.5;

  const g = ctx.createRadialGradient(cx, cy, 4, cx, cy, cx);
  g.addColorStop(0.0, '#cfa26a');
  g.addColorStop(0.32, '#e2c291');
  g.addColorStop(0.76, '#eed8b2');
  g.addColorStop(0.87, '#d8b482');
  g.addColorStop(0.91, '#6b4b37');
  g.addColorStop(1.0, '#4c3424');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);

  const ringRadii = [18, 36, 56, 76, 94, 108];
  ringRadii.forEach((r, idx) => {
    ctx.strokeStyle = idx < 2 ? 'rgba(138, 92, 50, 0.38)' : 'rgba(156, 108, 62, 0.28)';
    ctx.lineWidth = idx % 2 === 0 ? 2.6 : 1.8;
    ctx.beginPath();
    const sides = 10;
    for (let k = 0; k <= sides; k++) {
      const a = (k / sides) * Math.PI * 2;
      const wob = Math.sin(a * 3 + seed + idx) * 2.4;
      const px = cx + Math.cos(a) * (r + wob);
      const py = cy + Math.sin(a) * (r + wob);
      if (k === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.stroke();
  });

  ctx.strokeStyle = 'rgba(92, 58, 34, 0.42)';
  ctx.lineWidth = 2.4;
  ctx.lineCap = 'round';
  for (const ang of [0.55, 3.65]) {
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(ang) * 12, cy + Math.sin(ang) * 12);
    ctx.lineTo(cx + Math.cos(ang) * 92, cy + Math.sin(ang) * 92);
    ctx.stroke();
  }

  if (withScoreMarks) {
    ctx.strokeStyle = 'rgba(84, 52, 30, 0.44)';
    for (const [dx, dy, ang, len, w] of [
      [-4, -2, 0.04, 62, 3.4],
      [6, 10, -0.1, 48, 2.6],
      [-8, 12, 0.12, 42, 2.2],
    ]) {
      ctx.lineWidth = w;
      ctx.beginPath();
      ctx.moveTo(cx + dx - Math.cos(ang) * len * 0.5, cy + dy - Math.sin(ang) * len * 0.5);
      ctx.lineTo(cx + dx + Math.cos(ang) * len * 0.5, cy + dy + Math.sin(ang) * len * 0.5);
      ctx.stroke();
    }
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function createSplitHeartwoodTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 256;
  const ctx = c.getContext('2d')!;
  const g = ctx.createLinearGradient(0, 0, 128, 0);
  g.addColorStop(0.0, '#dec090');
  g.addColorStop(0.25, '#eed6ad');
  g.addColorStop(0.55, '#f5e4c2');
  g.addColorStop(0.85, '#e8cd9f');
  g.addColorStop(1.0, '#d6b47f');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 256);

  for (let i = 0; i < 16; i++) {
    const x = (i / 16) * 128 + 4;
    ctx.strokeStyle = i % 2 === 0 ? 'rgba(154, 108, 62, 0.20)' : 'rgba(255, 250, 236, 0.34)';
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x + (i % 2 ? 2 : -2), 256);
    ctx.stroke();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/**
 * Stylized low-poly interactive wood-chopping station placed at the `chopping_block` anchor.
 * Replaces the legacy static stump in Estate.glb with a sculpted 10-sided faceted oak block,
 * uncut log stack, split firewood pile, and physically splitting firewood + wood chips.
 */
export class WoodChoppingStation {
  readonly root: THREE.Group;

  // Coordinates in character-local units (1.0 = character height scale; root is scaled by charScale)
  private readonly blockX = 0.69;
  private readonly blockTopY = 0.27;
  private readonly logHeight = 0.21;
  private readonly logRadius = 0.068;

  private readonly stumpGroup: THREE.Group;
  private readonly intactLog: THREE.Group;
  private readonly activeHalves: SplitHalfActor[];
  private readonly chips: ChipActor[] = [];
  private readonly dustPuffs: DustPuffActor[] = [];
  private readonly impactRing: THREE.Mesh;
  private readonly impactRingMat: THREE.MeshBasicMaterial;
  private readonly settledPieces: THREE.Object3D[] = [];
  private readonly maxSettledPairs = 3;

  private readonly mats: {
    stumpBark: THREE.MeshStandardMaterial;
    stumpTop: THREE.MeshStandardMaterial;
    logBark: THREE.MeshStandardMaterial;
    logBarkAlt: THREE.MeshStandardMaterial;
    logEnd: THREE.MeshStandardMaterial;
    splitFace: THREE.MeshStandardMaterial;
    moss: THREE.MeshStandardMaterial;
    mushroomCap: THREE.MeshStandardMaterial;
    mushroomStem: THREE.MeshStandardMaterial;
  };
  private readonly textures: THREE.Texture[] = [];

  private isSplit = false;
  private stumpShakeAge = 99;
  private freshLogAnimAge = 99;
  private impactRingAge = 99;

  constructor(originWorld: THREE.Vector3, forwardWorld: THREE.Vector3, charScale: number) {
    this.root = new THREE.Group();
    this.root.name = 'WoodChoppingStation';
    this.root.position.copy(originWorld);
    this.root.rotation.y = signedYawFromForward(forwardWorld);
    this.root.scale.setScalar(charScale);

    const stumpBarkTex = createStylizedBarkTexture('#6d4d38', '#483021', '#846047', 17);
    const logBarkTexA = createStylizedBarkTexture('#78553d', '#503624', '#946d51', 31);
    const logBarkTexB = createStylizedBarkTexture('#694a36', '#462e1f', '#846048', 47);
    const stumpRingsTex = createWoodRingsTexture(true, 41);
    const logRingsTex = createWoodRingsTexture(false, 53);
    const splitGrainTex = createSplitHeartwoodTexture();
    this.textures.push(stumpBarkTex, logBarkTexA, logBarkTexB, stumpRingsTex, logRingsTex, splitGrainTex);

    this.mats = {
      stumpBark: new THREE.MeshStandardMaterial({ map: stumpBarkTex, roughness: 0.88, flatShading: true }),
      stumpTop: new THREE.MeshStandardMaterial({ map: stumpRingsTex, roughness: 0.84, flatShading: true }),
      logBark: new THREE.MeshStandardMaterial({ map: logBarkTexA, roughness: 0.86, flatShading: true }),
      logBarkAlt: new THREE.MeshStandardMaterial({ map: logBarkTexB, roughness: 0.88, flatShading: true }),
      logEnd: new THREE.MeshStandardMaterial({ map: logRingsTex, roughness: 0.82, flatShading: true }),
      splitFace: new THREE.MeshStandardMaterial({ map: splitGrainTex, roughness: 0.78, flatShading: true }),
      moss: new THREE.MeshStandardMaterial({ color: 0x768f56, roughness: 0.92, flatShading: true }),
      mushroomCap: new THREE.MeshStandardMaterial({ color: 0xd98a5b, roughness: 0.80, flatShading: true }),
      mushroomStem: new THREE.MeshStandardMaterial({ color: 0xf1e6d2, roughness: 0.86, flatShading: true }),
    };

    this.stumpGroup = new THREE.Group();
    this.intactLog = new THREE.Group();

    this.buildScatteredChips();
    this.buildChoppingBlock();
    this.buildUncutLogStack();
    this.buildSplitFirewoodPile();
    this.activeHalves = this.buildActiveLogAndHalves();

    const ringObj = this.buildParticlesAndRing();
    this.impactRing = ringObj.ring;
    this.impactRingMat = ringObj.mat;

    this.root.updateMatrixWorld(true);
  }

  private buildScatteredChips(): void {
    const chipMatLight = new THREE.MeshStandardMaterial({ color: 0xead2a8, roughness: 0.84, flatShading: true });
    const chipMatBark = new THREE.MeshStandardMaterial({ color: 0x73513c, roughness: 0.90, flatShading: true });
    const chipGeo = new THREE.CylinderGeometry(0.008, 0.018, 0.036, 4);
    chipGeo.rotateZ(Math.PI / 2);
    chipGeo.scale(1, 0.36, 0.85);
    const rand = seededRand(105);
    for (let i = 0; i < 22; i++) {
      const a = rand() * Math.PI * 2;
      const dist = 0.29 + rand() * 0.46;
      const m = new THREE.Mesh(chipGeo, i % 3 === 0 ? chipMatBark : chipMatLight);
      m.position.set(this.blockX + Math.cos(a) * dist, 0.006, Math.sin(a) * dist);
      m.rotation.set((rand() - 0.5) * 0.18, rand() * Math.PI * 2, (rand() - 0.5) * 0.16);
      m.scale.set(0.75 + rand() * 0.65, 0.85 + rand() * 0.45, 0.75 + rand() * 0.55);
      m.receiveShadow = true;
      this.root.add(m);
    }
  }

  private buildChoppingBlock(): void {
    this.stumpGroup.position.set(this.blockX, 0, 0);
    this.root.add(this.stumpGroup);

    const segs = 10;
    const stumpGeo = new THREE.CylinderGeometry(0.204, 0.246, this.blockTopY - 0.014, segs, 3, true);
    const pos = stumpGeo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const vx = pos.getX(i);
      const vy = pos.getY(i);
      const vz = pos.getZ(i);
      const ang = Math.atan2(vz, vx);
      const hNorm = clamp((vy + (this.blockTopY - 0.014) * 0.5) / (this.blockTopY - 0.014), 0, 1);
      const pinch = -Math.sin(hNorm * Math.PI) * 0.010;
      const facetVar = Math.sin(ang * 5 + 0.5) * 0.010 + Math.cos(ang * 3 - 0.8) * 0.007;
      const r = Math.hypot(vx, vz);
      if (r > 1e-4) {
        const nr = r + pinch + facetVar;
        pos.setX(i, (vx / r) * nr);
        pos.setZ(i, (vz / r) * nr);
      }
    }
    stumpGeo.computeVertexNormals();
    const sides = new THREE.Mesh(stumpGeo, this.mats.stumpBark);
    sides.position.y = (this.blockTopY - 0.014) * 0.5;
    sides.castShadow = true;
    sides.receiveShadow = true;
    this.stumpGroup.add(sides);

    const bevelGeo = new THREE.CylinderGeometry(0.194, 0.210, 0.018, segs, 1, false);
    const bevelPos = bevelGeo.attributes.position;
    for (let i = 0; i < bevelPos.count; i++) {
      const vx = bevelPos.getX(i);
      const vz = bevelPos.getZ(i);
      const r = Math.hypot(vx, vz);
      if (r > 0.05) {
        const ang = Math.atan2(vz, vx);
        const facetVar = Math.sin(ang * 5 + 0.5) * 0.010 + Math.cos(ang * 3 - 0.8) * 0.007;
        const nr = r + facetVar;
        bevelPos.setX(i, (vx / r) * nr);
        bevelPos.setZ(i, (vz / r) * nr);
      }
    }
    bevelGeo.computeVertexNormals();
    const bevelMesh = new THREE.Mesh(bevelGeo, [this.mats.stumpBark, this.mats.stumpTop, this.mats.stumpBark]);
    bevelMesh.position.y = this.blockTopY - 0.009;
    bevelMesh.castShadow = true;
    bevelMesh.receiveShadow = true;
    this.stumpGroup.add(bevelMesh);

    const rootConfigs = [
      { ang: 0.35, len: 0.145, w: 0.054, h: 0.095 },
      { ang: 1.55, len: 0.130, w: 0.048, h: 0.082 },
      { ang: 2.75, len: 0.155, w: 0.058, h: 0.102 },
      { ang: 4.10, len: 0.125, w: 0.046, h: 0.080 },
      { ang: 5.35, len: 0.140, w: 0.052, h: 0.090 },
    ];
    for (const rc of rootConfigs) {
      const rootGeo = new THREE.CylinderGeometry(rc.w * 0.38, rc.w * 0.95, rc.len, 5);
      rootGeo.rotateZ(-Math.PI * 0.36);
      const rootMesh = new THREE.Mesh(rootGeo, this.mats.stumpBark);
      const dist = 0.215 + rc.len * 0.22;
      rootMesh.position.set(Math.cos(rc.ang) * dist, rc.h * 0.34, Math.sin(rc.ang) * dist);
      rootMesh.rotation.y = -rc.ang;
      rootMesh.scale.set(1.0, 0.85, 0.78);
      rootMesh.castShadow = true;
      rootMesh.receiveShadow = true;
      this.stumpGroup.add(rootMesh);
    }

    const mossCluster = new THREE.Group();
    mossCluster.position.set(0.19, 0.018, 0.17);
    for (const [mx, my, mz, mr] of [
      [0, 0, 0, 0.042],
      [0.034, -0.006, 0.018, 0.032],
      [-0.028, -0.005, 0.025, 0.028],
    ]) {
      const m = new THREE.Mesh(new THREE.DodecahedronGeometry(mr, 0), this.mats.moss);
      m.position.set(mx, my, mz);
      m.scale.set(1.2, 0.55, 1.1);
      m.receiveShadow = true;
      mossCluster.add(m);
    }
    for (const [sx, sz, sh, sr] of [
      [0.012, 0.015, 0.032, 0.016],
      [0.036, 0.032, 0.022, 0.012],
    ]) {
      const stem = new THREE.Mesh(new THREE.CylinderGeometry(sr * 0.26, sr * 0.34, sh, 5), this.mats.mushroomStem);
      stem.position.set(sx, sh * 0.5 + 0.008, sz);
      const cap = new THREE.Mesh(new THREE.ConeGeometry(sr, sr * 0.85, 6), this.mats.mushroomCap);
      cap.position.set(sx, sh + 0.010, sz);
      cap.castShadow = true;
      mossCluster.add(stem, cap);
    }
    this.stumpGroup.add(mossCluster);
  }

  private makeUncutLogMesh(radius = 0.066, height = 0.21, seed = 1): THREE.Group {
    const group = new THREE.Group();
    const sides = 8;
    const bodyGeo = new THREE.CylinderGeometry(radius * 0.96, radius * 1.04, height, sides, 2);
    const pos = bodyGeo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const vx = pos.getX(i);
      const vy = pos.getY(i);
      const vz = pos.getZ(i);
      const r = Math.hypot(vx, vz);
      if (r > 0.01) {
        const a = Math.atan2(vz, vx);
        const wobble = 1 + Math.sin(a * 3 + seed) * 0.045 + Math.cos(a * 5 - seed * 0.6) * 0.025;
        const waist = 1 - Math.cos((vy / (height * 0.5)) * Math.PI * 0.5) * 0.03;
        pos.setX(i, vx * wobble * waist);
        pos.setZ(i, vz * wobble * waist);
      }
    }
    bodyGeo.computeVertexNormals();
    const barkMat = Math.round(seed * 3) % 2 === 0 ? this.mats.logBark : this.mats.logBarkAlt;
    const mesh = new THREE.Mesh(bodyGeo, [barkMat, this.mats.logEnd, this.mats.logEnd]);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
    return group;
  }

  private makeSplitHalfGroup(zSide: -1 | 1, radius = this.logRadius, height = this.logHeight): THREE.Group {
    const shape = new THREE.Shape();
    const arcSteps = 4;
    if (zSide < 0) {
      shape.moveTo(radius, 0);
      for (let i = 1; i <= arcSteps; i++) {
        const a = (i / arcSteps) * Math.PI;
        shape.lineTo(Math.cos(a) * radius, Math.sin(a) * radius);
      }
      shape.closePath();
    } else {
      shape.moveTo(-radius, 0);
      for (let i = 1; i <= arcSteps; i++) {
        const a = Math.PI + (i / arcSteps) * Math.PI;
        shape.lineTo(Math.cos(a) * radius, Math.sin(a) * radius);
      }
      shape.closePath();
    }
    const geo = new THREE.ExtrudeGeometry(shape, {
      depth: height,
      bevelEnabled: true,
      bevelThickness: 0.003,
      bevelSize: 0.0025,
      bevelSegments: 1,
      curveSegments: 1,
    });
    geo.translate(0, 0, -height * 0.5);
    geo.rotateX(-Math.PI / 2);

    const group = new THREE.Group();
    const outer = new THREE.Mesh(geo, [this.mats.logEnd, this.mats.logBark]);
    outer.castShadow = true;
    outer.receiveShadow = true;
    group.add(outer);

    const innerFace = new THREE.Mesh(new THREE.PlaneGeometry(radius * 1.94, height * 0.98), this.mats.splitFace);
    innerFace.position.z = zSide < 0 ? 0.0032 : -0.0032;
    if (zSide > 0) innerFace.rotation.y = Math.PI;
    innerFace.receiveShadow = true;
    group.add(innerFace);
    return group;
  }

  private buildUncutLogStack(): void {
    // Compact uncut log stack beside the chopping block on the open foreground-right meadow
    // (unobstructed from the SE camera and well clear of the resident's walk path & workshop shed)
    const stack = new THREE.Group();
    stack.position.set(0.96, 0, 0.84);
    stack.rotation.y = -0.38;
    this.root.add(stack);

    const railGeo = new THREE.BoxGeometry(0.042, 0.036, 0.50);
    for (const rx of [-0.076, 0.076]) {
      const rail = new THREE.Mesh(railGeo, this.mats.stumpBark);
      rail.position.set(rx, 0.018, 0);
      rail.castShadow = true;
      rail.receiveShadow = true;
      stack.add(rail);
    }
    const stakeGeo = new THREE.CylinderGeometry(0.015, 0.018, 0.24, 5);
    for (const sz of [-0.245, 0.245]) {
      const stake = new THREE.Mesh(stakeGeo, this.mats.stumpBark);
      stake.position.set(0, 0.12, sz);
      stake.rotation.x = sz < 0 ? -0.06 : 0.06;
      stake.castShadow = true;
      stake.receiveShadow = true;
      stack.add(stake);
    }

    const layout: Array<[number, number, number, number, number]> = [
      [0, 0.095, -0.15, 0.068, 0.25],
      [0, 0.095, 0.0, 0.071, 0.24],
      [0, 0.095, 0.15, 0.066, 0.26],
      [0, 0.212, -0.076, 0.066, 0.24],
      [0, 0.212, 0.078, 0.068, 0.25],
      [0, 0.326, 0.002, 0.064, 0.23],
    ];
    layout.forEach(([x, y, z, r, len], idx) => {
      const log = this.makeUncutLogMesh(r, len, idx * 1.9 + 0.5);
      log.rotation.z = Math.PI / 2;
      log.rotation.x = idx * 0.9;
      log.position.set(x + (idx % 2 - 0.5) * 0.014, y, z);
      stack.add(log);
    });

    const upright1 = this.makeUncutLogMesh(0.066, 0.21, 13.1);
    upright1.position.set(-0.21, 0.105, -0.15);
    stack.add(upright1);

    const upright2 = this.makeUncutLogMesh(0.062, 0.20, 19.4);
    upright2.position.set(-0.23, 0.10, -0.01);
    stack.add(upright2);
  }

  private buildSplitFirewoodPile(): void {
    // Cozy small pile of split firewood wedges right beside the chopping block
    const pile = new THREE.Group();
    pile.position.set(0.94, 0, -0.58);
    pile.rotation.y = 0.48;
    this.root.add(pile);

    const pieces: Array<{ p: [number, number, number]; r: [number, number, number]; side: -1 | 1; rad: number; h: number }> = [
      { p: [0.0, 0.036, -0.13], r: [Math.PI * 0.5, 0.12, 0.08], side: -1, rad: 0.064, h: 0.23 },
      { p: [0.03, 0.038, -0.02], r: [-Math.PI * 0.5, -0.18, 0.05], side: 1, rad: 0.062, h: 0.24 },
      { p: [-0.02, 0.036, 0.10], r: [Math.PI * 0.5, 0.24, -0.06], side: -1, rad: 0.066, h: 0.22 },
      { p: [0.02, 0.035, 0.21], r: [-Math.PI * 0.5, -0.08, 0.10], side: 1, rad: 0.060, h: 0.23 },
      { p: [0.01, 0.098, -0.07], r: [-Math.PI * 0.5, 0.06, -0.09], side: 1, rad: 0.062, h: 0.23 },
      { p: [-0.01, 0.10, 0.05], r: [Math.PI * 0.5, -0.14, 0.07], side: -1, rad: 0.064, h: 0.22 },
      { p: [0.03, 0.096, 0.15], r: [Math.PI * 0.5, 0.16, -0.05], side: -1, rad: 0.058, h: 0.22 },
      { p: [0.0, 0.154, 0.0], r: [-Math.PI * 0.5, -0.22, 0.08], side: 1, rad: 0.060, h: 0.22 },
      { p: [-0.17, 0.055, 0.13], r: [Math.PI * 0.42, 0.78, 0.22], side: 1, rad: 0.062, h: 0.22 },
    ];
    for (const cfg of pieces) {
      const m = this.makeSplitHalfGroup(cfg.side, cfg.rad, cfg.h);
      m.position.set(...cfg.p);
      m.rotation.set(...cfg.r);
      pile.add(m);
    }
  }

  private buildActiveLogAndHalves(): SplitHalfActor[] {
    this.intactLog.position.set(this.blockX, this.blockTopY, 0);
    this.root.add(this.intactLog);

    const mesh = this.makeUncutLogMesh(this.logRadius, this.logHeight, 3.7);
    mesh.position.y = this.logHeight * 0.5;
    this.intactLog.add(mesh);

    const seam = new THREE.Mesh(
      new THREE.BoxGeometry(this.logRadius * 1.62, 0.003, 0.003),
      new THREE.MeshStandardMaterial({ color: 0x563923, roughness: 0.92 })
    );
    seam.position.y = this.logHeight + 0.0006;
    this.intactLog.add(seam);

    return ([-1, 1] as const).map((side) => {
      const g = this.makeSplitHalfGroup(side);
      g.visible = false;
      this.root.add(g);
      return {
        zSide: side,
        mesh: g,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        rot: new THREE.Euler(),
        rotVel: new THREE.Vector3(),
        grounded: false,
      };
    });
  }

  private buildParticlesAndRing(): { ring: THREE.Mesh; mat: THREE.MeshBasicMaterial } {
    const chipGeo = new THREE.CylinderGeometry(0.007, 0.016, 0.034, 4);
    chipGeo.rotateZ(Math.PI / 2);
    chipGeo.scale(1, 0.42, 0.85);
    for (let i = 0; i < 20; i++) {
      const isBark = i % 4 === 0;
      const mat = new THREE.MeshStandardMaterial({
        color: isBark ? 0x73513c : i % 2 === 0 ? 0xf2dfb8 : 0xe0c08c,
        roughness: 0.84,
        flatShading: true,
        transparent: true,
        opacity: 1,
      });
      const mesh = new THREE.Mesh(chipGeo, mat);
      mesh.visible = false;
      this.root.add(mesh);
      this.chips.push({
        mesh,
        mat,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        rotVel: new THREE.Vector3(),
        age: 0,
        life: 1.2,
        active: false,
        baseScale: new THREE.Vector3(0.7 + (i % 3) * 0.3, 0.75 + (i % 2) * 0.45, 0.7 + ((i + 1) % 3) * 0.25),
      });
    }

    const puffGeo = new THREE.SphereGeometry(0.038, 8, 6);
    for (let i = 0; i < 8; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0xf4e6cc,
        transparent: true,
        opacity: 0,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(puffGeo, mat);
      mesh.visible = false;
      this.root.add(mesh);
      this.dustPuffs.push({
        mesh,
        mat,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        age: 0,
        life: 0.5,
        active: false,
      });
    }

    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xfff3dd,
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.036, 0.062, 20), ringMat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.set(this.blockX, this.blockTopY + 0.0035, 0);
    ring.visible = false;
    this.root.add(ring);
    return { ring, mat: ringMat };
  }

  getBridge(): ChopStationBridge {
    return {
      getBlockTopWorld: (out = new THREE.Vector3()) => {
        this.root.updateMatrixWorld(true);
        return this.root.localToWorld(out.set(this.blockX, this.blockTopY, 0));
      },
      getLogTopWorld: (out = new THREE.Vector3()) => {
        this.root.updateMatrixWorld(true);
        return this.root.localToWorld(out.set(this.blockX, this.blockTopY + this.logHeight, 0));
      },
      triggerSplit: (cycleSeed: number) => this.triggerSplit(cycleSeed),
      resetForCycle: (withNaturalPlace = false) => this.resetForCycle(withNaturalPlace),
      clearTransient: () => this.clearTransient(),
    };
  }

  triggerSplit(cycleSeed = 0): void {
    if (this.isSplit) return;
    this.isSplit = true;
    this.intactLog.visible = false;
    this.stumpShakeAge = 0;
    this.impactRingAge = 0;
    this.impactRing.visible = true;

    const s1 = Math.sin(cycleSeed * 12.9898 + 1.3) * 0.5 + 0.5;
    const s2 = Math.sin(cycleSeed * 78.233 + 2.7) * 0.5 + 0.5;

    for (const h of this.activeHalves) {
      const side = h.zSide;
      const asym = side < 0 ? 0.92 + s1 * 0.22 : 0.90 + s2 * 0.24;
      h.mesh.visible = true;
      h.mesh.scale.set(1, 1, 1);
      h.pos.set(this.blockX, this.blockTopY + this.logHeight * 0.5, side * 0.008);
      h.vel.set((side < 0 ? 0.08 : -0.06) + (s1 - 0.5) * 0.18, 0.96 + asym * 0.24, side * (0.62 + asym * 0.20));
      h.rot.set(0, 0, 0);
      h.rotVel.set(side * (5.0 + asym * 1.6), side * (1.4 + s2 * 1.8), (s1 - 0.5) * 2.2);
      h.grounded = false;
      h.mesh.position.copy(h.pos);
      h.mesh.rotation.copy(h.rot);
    }

    for (let i = 0; i < this.chips.length; i++) {
      const c = this.chips[i];
      const ang = (i / this.chips.length) * Math.PI * 2 + s1 * 1.5;
      const spd = 0.72 + ((i * 7 + cycleSeed * 3) % 10) * 0.12;
      c.active = true;
      c.age = 0;
      c.life = 1.2 + (i % 4) * 0.2;
      c.pos.set(
        this.blockX + Math.cos(ang) * 0.024,
        this.blockTopY + this.logHeight * (0.45 + (i % 3) * 0.18),
        Math.sin(ang) * 0.022
      );
      c.vel.set(Math.cos(ang) * spd * 0.85 + 0.10, 1.25 + ((i * 5) % 7) * 0.20, Math.sin(ang) * spd * 1.18);
      c.rotVel.set(7.5 + (i % 5) * 2.4, 6.2 + (i % 4) * 2.3, 8.0 + (i % 3) * 2.6);
      c.mesh.visible = true;
      c.mesh.position.copy(c.pos);
      c.mesh.scale.copy(c.baseScale);
      c.mat.opacity = 1;
    }

    for (let i = 0; i < this.dustPuffs.length; i++) {
      const p = this.dustPuffs[i];
      const a = (i / this.dustPuffs.length) * Math.PI * 2 + 0.25;
      p.active = true;
      p.age = 0;
      p.life = 0.46 + (i % 3) * 0.08;
      p.pos.set(this.blockX + Math.cos(a) * 0.03, this.blockTopY + 0.06 + (i % 2) * 0.05, Math.sin(a) * 0.035);
      p.vel.set(Math.cos(a) * 0.28, 0.26 + (i % 3) * 0.09, Math.sin(a) * 0.36);
      p.mesh.visible = true;
      p.mesh.position.copy(p.pos);
      p.mesh.scale.setScalar(0.5);
      p.mat.opacity = 0.36;
    }
  }

  resetForCycle(withNaturalPlace = false): void {
    if (this.isSplit) {
      for (const h of this.activeHalves) {
        if (!h.mesh.visible) continue;
        const clone = h.mesh.clone();
        clone.position.copy(h.pos);
        clone.rotation.copy(h.rot);
        clone.scale.setScalar(1);
        this.root.add(clone);
        this.settledPieces.push(clone);
      }
      while (this.settledPieces.length > this.maxSettledPairs * 2) {
        const oldest = this.settledPieces.shift();
        if (oldest) this.root.remove(oldest);
      }
    }

    this.isSplit = false;
    this.intactLog.visible = true;
    this.intactLog.position.set(this.blockX, this.blockTopY, 0);
    this.intactLog.rotation.set(0, 0, 0);
    this.intactLog.scale.set(1, 1, 1);
    this.freshLogAnimAge = withNaturalPlace ? 0 : 99;

    for (const h of this.activeHalves) {
      h.mesh.visible = false;
      h.mesh.scale.setScalar(1);
    }
  }

  clearTransient(): void {
    this.isSplit = false;
    this.stumpShakeAge = 99;
    this.freshLogAnimAge = 99;
    this.impactRingAge = 99;
    this.stumpGroup.position.set(this.blockX, 0, 0);
    this.impactRing.visible = false;
    this.intactLog.visible = true;
    this.intactLog.position.set(this.blockX, this.blockTopY, 0);
    this.intactLog.rotation.set(0, 0, 0);
    this.intactLog.scale.set(1, 1, 1);
    for (const h of this.activeHalves) h.mesh.visible = false;
    for (const c of this.chips) {
      c.active = false;
      c.mesh.visible = false;
    }
    for (const p of this.dustPuffs) {
      p.active = false;
      p.mesh.visible = false;
    }
  }

  update(dt: number): void {
    if (dt <= 0) return;

    if (this.stumpShakeAge < 0.28) {
      this.stumpShakeAge += dt;
      const env = Math.exp(-this.stumpShakeAge * 18);
      this.stumpGroup.position.y = Math.min(0, -Math.sin(this.stumpShakeAge * 46) * 0.005 * env);
    } else {
      this.stumpGroup.position.y = 0;
    }

    if (this.freshLogAnimAge < 0.46 && this.intactLog.visible) {
      this.freshLogAnimAge += dt;
      const u = clamp(this.freshLogAnimAge / 0.32, 0, 1);
      const easeU = smootherstep(0, 1, u);
      const arcY = Math.sin(u * Math.PI) * 0.16;
      const px = lerp(this.blockX + 0.14, this.blockX, easeU);
      const pz = lerp(0.34, 0, easeU);
      const py = lerp(this.blockTopY + 0.06, this.blockTopY, u * u) + arcY;
      this.intactLog.position.set(px, py, pz);
      this.intactLog.rotation.set((1 - easeU) * 0.22, 0, 0);

      if (u >= 1) {
        const bt = this.freshLogAnimAge - 0.32;
        const settle = Math.sin(bt * 36) * Math.exp(-bt * 20);
        const sy = 1 + settle * 0.07;
        const inv = 1 / Math.sqrt(Math.max(0.75, sy));
        this.intactLog.position.set(this.blockX, this.blockTopY, 0);
        this.intactLog.rotation.set(0, 0, 0);
        this.intactLog.scale.set(inv, sy, inv);
      } else {
        this.intactLog.scale.setScalar(lerp(0.65, 1, smoothstep(0, 0.35, u)));
      }
    } else if (this.intactLog.visible) {
      this.intactLog.position.set(this.blockX, this.blockTopY, 0);
      this.intactLog.rotation.set(0, 0, 0);
      this.intactLog.scale.set(1, 1, 1);
    }

    for (const h of this.activeHalves) {
      if (!h.mesh.visible || h.grounded) continue;
      h.vel.y -= 9.8 * dt;
      h.pos.addScaledVector(h.vel, dt);
      h.rot.x += h.rotVel.x * dt;
      h.rot.y += h.rotVel.y * dt;
      h.rot.z += h.rotVel.z * dt;

      const distStump = Math.hypot(h.pos.x - this.blockX, h.pos.z);
      const halfRestY = 0.036;
      const floorY = distStump < 0.225 ? this.blockTopY + halfRestY : halfRestY;

      if (h.pos.y <= floorY) {
        h.pos.y = floorY;
        if (Math.abs(h.vel.y) > 0.30) {
          h.vel.y = -h.vel.y * 0.30;
          h.vel.x *= 0.62;
          h.vel.z *= 0.66;
          h.rotVel.multiplyScalar(0.52);
        } else {
          h.vel.y = 0;
          h.vel.x *= Math.exp(-9 * dt);
          h.vel.z *= Math.exp(-9 * dt);
          const targetRotX = h.zSide * Math.PI * 0.5;
          h.rot.x = damp(h.rot.x, targetRotX, 12, dt);
          h.rot.z = damp(h.rot.z, 0, 12, dt);
          h.rotVel.multiplyScalar(Math.exp(-10 * dt));
          if (distStump >= 0.225 && h.vel.lengthSq() < 0.002 && Math.abs(h.rot.x - targetRotX) < 0.04) {
            h.grounded = true;
          }
        }
      }
      h.mesh.position.copy(h.pos);
      h.mesh.rotation.copy(h.rot);
    }

    for (const c of this.chips) {
      if (!c.active) continue;
      c.age += dt;
      if (c.age >= c.life) {
        c.active = false;
        c.mesh.visible = false;
        continue;
      }
      c.vel.y -= 9.8 * dt;
      c.pos.addScaledVector(c.vel, dt);
      c.mesh.rotation.x += c.rotVel.x * dt;
      c.mesh.rotation.y += c.rotVel.y * dt;
      c.mesh.rotation.z += c.rotVel.z * dt;
      const distStump = Math.hypot(c.pos.x - this.blockX, c.pos.z);
      const floorY = distStump < 0.205 ? this.blockTopY + 0.006 : 0.007;
      if (c.pos.y <= floorY) {
        c.pos.y = floorY;
        c.vel.y = Math.abs(c.vel.y) > 0.25 ? -c.vel.y * 0.26 : 0;
        c.vel.x *= 0.65;
        c.vel.z *= 0.65;
        c.rotVel.multiplyScalar(0.45);
      }
      c.mesh.position.copy(c.pos);
      c.mat.opacity = 1 - smoothstep(c.life * 0.65, c.life, c.age);
    }

    for (const p of this.dustPuffs) {
      if (!p.active) continue;
      p.age += dt;
      if (p.age >= p.life) {
        p.active = false;
        p.mesh.visible = false;
        continue;
      }
      const u = p.age / p.life;
      p.pos.addScaledVector(p.vel, dt);
      p.vel.multiplyScalar(Math.exp(-3.4 * dt));
      p.mesh.position.copy(p.pos);
      p.mesh.scale.setScalar(lerp(0.55, 2.35, u));
      p.mat.opacity = (1 - u) * (1 - u) * 0.34;
    }

    if (this.impactRingAge < 0.42) {
      this.impactRingAge += dt;
      const u = clamp(this.impactRingAge / 0.42, 0, 1);
      this.impactRing.scale.setScalar(lerp(0.65, 3.3, smoothstep(0, 1, u)));
      this.impactRingMat.opacity = (1 - u) * (1 - u) * 0.44;
      if (u >= 1) this.impactRing.visible = false;
    }
  }

  dispose(): void {
    const geos = new Set<THREE.BufferGeometry>();
    const mats = new Set<THREE.Material>();
    this.root.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        geos.add(obj.geometry);
        const list = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of list) if (m) mats.add(m);
      }
    });
    for (const g of geos) g.dispose();
    for (const m of mats) m.dispose();
    for (const t of this.textures) t.dispose();
    this.root.removeFromParent();
  }
}
