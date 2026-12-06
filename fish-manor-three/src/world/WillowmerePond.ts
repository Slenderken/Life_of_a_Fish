import * as THREE from 'three';
import { GlobalDioramaUniforms } from './EstateAssets';
import { PondFishData, PondSnapshot, QualityLevel } from '../types/world';
import {
  attachLocalLightsToMaterial,
  bindLocalLightUniforms,
  getLocalLightsGlslEval,
  getLocalLightsGlslHeader,
  LocalLightSystem,
} from '../environment/LocalLightSystem';

const TAU = Math.PI * 2;
const RX = 11.0;
const RZ = 7.55;

/**
 * Uniformly scaled & oriented placement of Willowmere Pond inside the Three.js manor.
 * Pier standing point (local x=6.30, y=0.665, z=2.69) aligns directly to Layout.json's
 * `dock` anchor (8.15, 0.12, 2.12) and its shore end meets the existing stepping-stone path.
 */
export const WILLOWMERE_TRANSFORM = {
  centerX: 7.4728,
  waterY: -0.014,
  centerZ: 3.311,
  scale: 0.2,
  rotY: (83.5 * Math.PI) / 180,
} as const;

export const WILLOWMERE_PIER_LOCAL = {
  start: 5.78,
  end: 11.68,
  z: 2.69,
  y: 0.6,
} as const;

interface SpeciesDef {
  name: string;
  label: string;
  tag: string;
  length: number;
  top: string;
  side: string;
  belly: string;
  fin: string;
  profile: Array<[number, number, number]>;
  dorsal: Array<[number, number]>;
}

export const WILLOWMERE_SPECIES: SpeciesDef[] = [
  {
    name: 'Grass carp',
    label: '草鱼',
    tag: '#7f9256',
    length: 1.27,
    top: '#465e40',
    side: '#9f9c62',
    belly: '#c8c8a3',
    fin: '#81885c',
    profile: [
      [-0.6, 0.052, 0.045],
      [-0.5, 0.075, 0.062],
      [-0.32, 0.126, 0.101],
      [-0.1, 0.161, 0.119],
      [0.12, 0.18, 0.124],
      [0.31, 0.165, 0.108],
      [0.46, 0.132, 0.087],
      [0.57, 0.083, 0.071],
      [0.634, 0.04, 0.041],
      [0.65, 0.018, 0.016],
    ],
    dorsal: [
      [-0.22, 0.145],
      [-0.1, 0.365],
      [-0.034, 0.366],
      [0.025, 0.29],
      [0.055, 0.176],
    ],
  },
  {
    name: 'Crucian carp',
    label: '鲫鱼',
    tag: '#b99156',
    length: 0.96,
    top: '#5a604a',
    side: '#ae9e68',
    belly: '#d8cbb0',
    fin: '#939177',
    profile: [
      [-0.58, 0.055, 0.044],
      [-0.48, 0.097, 0.061],
      [-0.32, 0.171, 0.092],
      [-0.12, 0.233, 0.125],
      [0.1, 0.245, 0.134],
      [0.28, 0.215, 0.112],
      [0.42, 0.159, 0.092],
      [0.54, 0.106, 0.067],
      [0.605, 0.048, 0.04],
      [0.626, 0.015, 0.014],
    ],
    dorsal: [
      [-0.42, 0.136],
      [-0.36, 0.256],
      [-0.27, 0.308],
      [-0.12, 0.371],
      [-0.02, 0.4],
      [0.075, 0.392],
      [0.18, 0.255],
    ],
  },
  {
    name: 'Nile tilapia',
    label: '罗非鱼',
    tag: '#749992',
    length: 1.08,
    top: '#465d58',
    side: '#87a49d',
    belly: '#c7d4c6',
    fin: '#6c8e85',
    profile: [
      [-0.6, 0.078, 0.058],
      [-0.49, 0.116, 0.079],
      [-0.31, 0.19, 0.098],
      [-0.1, 0.246, 0.118],
      [0.12, 0.244, 0.123],
      [0.29, 0.201, 0.103],
      [0.45, 0.14, 0.084],
      [0.55, 0.086, 0.061],
      [0.61, 0.048, 0.047],
      [0.637, 0.016, 0.015],
    ],
    dorsal: [
      [-0.49, 0.13],
      [-0.46, 0.26],
      [-0.35, 0.327],
      [-0.25, 0.361],
      [-0.13, 0.372],
      [-0.078, 0.394],
      [-0.026, 0.389],
      [0.021, 0.385],
      [0.068, 0.376],
      [0.12, 0.366],
      [0.173, 0.354],
      [0.225, 0.332],
      [0.271, 0.217],
    ],
  },
];

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function mix(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smooth(a: number, b: number, v: number): number {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
}

function damp(rate: number, dt: number): number {
  return 1 - Math.exp(-rate * dt);
}

function deltaAngle(a: number, b: number): number {
  return ((b - a + Math.PI * 3) % TAU) - Math.PI;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function willowmereShore(a: number): number {
  return 1 + 0.092 * Math.sin(3 * a + 0.63) + 0.058 * Math.cos(5 * a - 0.62) + 0.037 * Math.cos(a + 1.2);
}

export function willowmereXY(a: number, r: number): [number, number] {
  const k = r * willowmereShore(a);
  return [Math.cos(a) * RX * k, Math.sin(a) * RZ * k];
}

export function willowmereRadial(x: number, z: number): number {
  const ax = x / RX;
  const az = z / RZ;
  return Math.hypot(ax, az) / willowmereShore(Math.atan2(az, ax));
}

/**
 * Willowmere basin heightfield in local pond coordinates, with outer bank smoothly
 * matching the manor lawn at y = 0.0 (local y = (0 - waterY) / scale = +0.07).
 */
export function willowmereHeightAt(x: number, z: number, r = willowmereRadial(x, z)): number {
  const waves = Math.sin(x * 0.58 + z * 0.82) * 0.12 + Math.sin(z * 0.75 - x * 0.37) * 0.18;
  if (r < 1) {
    return -2.65 * (1 - r * r * r) + waves * (1 - r);
  }
  const manorGroundLocalY = (0.0 - WILLOWMERE_TRANSFORM.waterY) / WILLOWMERE_TRANSFORM.scale; // +0.07
  const rise = smooth(1.0, 1.08, r);
  const berm = rise * (0.14 + waves * 0.18 + 0.03 * Math.sin(x * 0.26));
  const settleToLawn = smooth(1.08, 1.18, r);
  return mix(berm, manorGroundLocalY, settleToLawn);
}

/**
 * Returns a GLSL helper function `willowmereGroundRadial(vec2 worldXZ)` using the exact
 * WILLOWMERE_TRANSFORM so EstateAssets' Ground shader cleanly cuts out Willowmere's organic basin.
 */
export function getWillowmereGroundCutoutGlsl(): string {
  const { centerX, centerZ, scale, rotY } = WILLOWMERE_TRANSFORM;
  const cosR = Math.cos(rotY);
  const sinR = Math.sin(rotY);
  return /* glsl */ `
    float willowmereGroundRadial(vec2 worldXZ) {
      vec2 d = (worldXZ - vec2(${centerX.toFixed(5)}, ${centerZ.toFixed(5)})) / ${scale.toFixed(5)};
      // Inverse Y-rotation by rotY: localX = d.x*cos - d.y*sin, localZ = d.x*sin + d.y*cos
      float lx = d.x * ${cosR.toFixed(6)} - d.y * ${sinR.toFixed(6)};
      float lz = d.x * ${sinR.toFixed(6)} + d.y * ${cosR.toFixed(6)};
      float ax = lx / ${RX.toFixed(3)};
      float az = lz / ${RZ.toFixed(3)};
      float a = atan(az, ax);
      float sh = 1.0 + 0.092 * sin(3.0 * a + 0.63) + 0.058 * cos(5.0 * a - 0.62) + 0.037 * cos(a + 1.2);
      return length(vec2(ax, az)) / sh;
    }
  `;
}

function profileAt(shape: Array<[number, number, number]>, x: number): [number, number, number] {
  const i = shape.findIndex((row) => row[0] >= x);
  if (i <= 0) return i === 0 ? shape[0] : shape[shape.length - 1];
  const l = shape[i - 1];
  const r = shape[i];
  const t = (x - l[0]) / (r[0] - l[0]);
  return [x, mix(l[1], r[1], t), mix(l[2], r[2], t)];
}

function fishBodyScale(fish: PondFishData): number {
  const spec = WILLOWMERE_SPECIES[fish.kind] ?? WILLOWMERE_SPECIES[0];
  return spec.length * fish.build * mix(0.32, 1.04, clamp(fish.growth, 0, 1));
}

interface FishActor {
  data: PondFishData;
  root: THREE.Group;
  body: THREE.Group;
  mesh: THREE.Mesh;
  mat: THREE.MeshStandardMaterial;
  wave: { value: THREE.Vector2 };
  bias: number;
  target: THREE.Vector3;
  heading: number;
  scale: number;
  velocity: number;
  vertical: number;
  pace: number;
  phase: number;
  turnHold: number;
  pellet: PelletActor | null;
}

interface PelletActor {
  actor: FishActor | null;
  destination: THREE.Vector3;
  mesh: THREE.Mesh;
  launch: THREE.Vector3;
  age: number;
  flight: number;
  awareness: number;
  landed: boolean;
  direct: boolean;
  source: 'player' | 'ai';
}

interface WakeActor {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  life: number;
  radius: number;
  strength: number;
}

interface FloatingPlant {
  x: number;
  z: number;
  rotY: number;
  scale: number;
  phase: number;
  hasFlower: boolean;
  padIndex: number;
  veinStart: number;
  petalStart: number;
  centerIndex: number;
}

interface CattailPlant {
  x: number;
  y: number;
  z: number;
  h: number;
  phase: number;
  tilt: number;
  index: number;
}

interface DragonflyActor {
  root: THREE.Group;
  wings: Array<[number, THREE.Group]>;
  index: number;
}

export interface SharedPondWaterUniforms {
  clock: { value: number };
  warmth: { value: number };
  uDaylight: { value: number };
  uOvercast: { value: number };
  uRainIntensity: { value: number };
  uSunDir: { value: THREE.Vector3 };
  uSunColor: { value: THREE.Color };
  uSkyColor: { value: THREE.Color };
  uViewDir: { value: THREE.Vector3 };
  uApplyOutputEncoding: { value: number };
}

export function createWillowmereFishMaterial(wave: { value: THREE.Vector2 }): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.44,
    metalness: 0.035,
    side: THREE.DoubleSide,
    envMapIntensity: 0.65,
  });
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.pondSwim = wave;
    shader.vertexShader =
      `attribute float skinMark; varying float scaleMask; varying vec2 scales; uniform vec2 pondSwim;\n` +
      shader.vertexShader
        .replace(
          '#include <beginnormal_vertex>',
          `#include <beginnormal_vertex>
           float flex = clamp((0.56 - position.x) / 1.61, 0.0, 1.0);
           float waveAngle = pondSwim.x - position.x * 4.6;
           objectNormal.x -= objectNormal.z * pondSwim.y *
             (-4.6 * cos(waveAngle) * flex * flex - 1.24 * flex * sin(waveAngle));`
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
           transformed.z += pondSwim.y * sin(waveAngle) * flex * flex;
           scaleMask = skinMark;
           scales = uv;`
        );
    shader.fragmentShader =
      `varying float scaleMask; varying vec2 scales;\n` +
      shader.fragmentShader.replace(
        '#include <color_fragment>',
        `#include <color_fragment>
         vec2 tile = scales * vec2(21.0, 24.0);
         tile.y += 0.5 * mod(floor(tile.x), 2.0);
         vec2 f = fract(tile) - vec2(0.40, 0.50);
         float arc = abs(length(vec2(f.x * 0.86, f.y)) - 0.44);
         float edge = (1.0 - smoothstep(0.022, 0.105, arc)) * smoothstep(-0.12, 0.24, f.x);
         float center = max(0.0, 1.0 - length(f * 2.2));
         diffuseColor.rgb *= 1.0 + scaleMask * (center * 0.21 - edge * 0.25);`
      );
  };
  // Share ONE compiled WebGL program across all fish instances!
  mat.customProgramCacheKey = () => 'willowmere-fish-swim-v1';
  return mat;
}

export interface PondEnvironmentInput {
  daylight: number;
  nightFactor: number;
  overcast: number;
  rainIntensity: number;
  warmth: number;
  sunDir: THREE.Vector3;
  sunColor: THREE.Color;
  skyColor: THREE.Color;
  viewDir: THREE.Vector3;
  postEnabled: boolean;
}

export interface WillowmerePondCallbacks {
  onFishAte?: (fishIds: number[], source: 'player' | 'ai') => void;
  onPierClicked?: () => void;
  onWaterFed?: (localPoint: [number, number]) => void;
}

const INITIAL_POSITIONS: Array<[number, number, number]> = [
  [-4.1, -0.48, 1.27],
  [-1.65, -0.55, 2.53],
  [0.6, -0.51, -2.04],
  [2.4, -0.44, 1.39],
  [4.41, -0.59, -1.53],
  [-3.38, -0.54, -2.15],
  [0.06, -0.34, 3.35],
  [-4.6, -0.53, -0.54],
  [4.48, -0.34, 2.27],
];

/**
 * Reusable Willowmere Pond Three.js module integrated directly into the manor's
 * main Scene, WebGLRenderer, OrthographicCamera, lighting/day-night/weather pipeline,
 * and authoritative backend aquaculture state.
 */
export class WillowmerePond {
  readonly group = new THREE.Group();
  readonly waterMesh: THREE.Mesh;
  readonly terrainMesh: THREE.Mesh;
  readonly surfaceEffects = new THREE.Group();

  private readonly callbacks: WillowmerePondCallbacks;
  private readonly localLights: LocalLightSystem;
  private readonly maxAnisotropy: number;
  private readonly rng = mulberry32(97231);

  private readonly landscapeTime = { value: 0 };
  private readonly uDaylight = { value: 1.0 };
  private readonly uOvercast = { value: 0.0 };
  private readonly uRainIntensity = { value: 0.0 };
  private readonly uWarmth = { value: 0.0 };
  private readonly uApplyOutputEncoding = { value: 0.0 };
  private readonly uSunDir = { value: new THREE.Vector3(-0.65, 0.78, -0.32).normalize() };
  private readonly uSunColor = { value: new THREE.Color('#fff5dd') };
  private readonly uSkyColor = { value: new THREE.Color('#9ec2df') };
  private readonly uViewDir = { value: new THREE.Vector3(-0.61237, -0.5, -0.61237).normalize() };

  private reflectionTarget: THREE.WebGLRenderTarget;
  private readonly reflectionCamera = new THREE.OrthographicCamera(-5, 5, 5, -5, 1, 140);
  private readonly reflectionPerspCamera = new THREE.PerspectiveCamera(42, 16 / 9, 0.12, 140);
  private lastReflectWasPersp: boolean | null = null;
  private readonly mirrorMatrix = new THREE.Matrix4();
  private readonly mirrorClip: THREE.Plane;
  private readonly waterMat: THREE.ShaderMaterial;

  private readonly batchRoot = new THREE.Group();
  private readonly fishRoot = new THREE.Group();
  private readonly decorRoot = new THREE.Group();
  private readonly fishModels: THREE.BufferGeometry[] = [];
  private readonly ballGeometry = new THREE.SphereGeometry(1, 10, 7);
  private readonly wakeGeometry = new THREE.RingGeometry(0.86, 1, 40);
  private readonly pelletGeo = new THREE.IcosahedronGeometry(0.073, 1);
  private readonly pelletMats: THREE.MeshStandardMaterial[];
  private readonly woodMap: THREE.CanvasTexture;

  private readonly actors: FishActor[] = [];
  private readonly pellets: PelletActor[] = [];
  private readonly wakes: WakeActor[] = [];
  private readonly floatingPlants: FloatingPlant[] = [];
  private readonly cattails: CattailPlant[] = [];
  private readonly dragonflies: DragonflyActor[] = [];
  private cattailStalkInst: THREE.InstancedMesh | null = null;
  private cattailHeadInst: THREE.InstancedMesh | null = null;
  private cattailTipInst: THREE.InstancedMesh | null = null;
  private lilyPadInst: THREE.InstancedMesh | null = null;
  private lilyVeinInst: THREE.InstancedMesh | null = null;
  private lilyPetalInst: THREE.InstancedMesh | null = null;
  private lilyCenterInst: THREE.InstancedMesh | null = null;
  private readonly animDummy = new THREE.Object3D();
  private readonly animSubDummy = new THREE.Object3D();
  private readonly animMat = new THREE.Matrix4();
  private readonly petalLocalMats: THREE.Matrix4[] = [];
  private readonly veinLocalMats: THREE.Matrix4[] = [];
  private readonly centerLocalMat = new THREE.Matrix4();

  private readonly pierLocalBox = new THREE.Box3(
    new THREE.Vector3(WILLOWMERE_PIER_LOCAL.start - 0.2, WILLOWMERE_PIER_LOCAL.y - 0.2, WILLOWMERE_PIER_LOCAL.z - 1.15),
    new THREE.Vector3(WILLOWMERE_PIER_LOCAL.end + 0.3, WILLOWMERE_PIER_LOCAL.y + 0.9, WILLOWMERE_PIER_LOCAL.z + 1.15)
  );
  private readonly raycaster = new THREE.Raycaster();
  private readonly localWaterPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  private readonly invWorldMatrix = new THREE.Matrix4();

  private readonly disposables: Array<{ dispose: () => void }> = [];
  private simTime = 0;
  private rippleAt = 1.35;
  private reflectFrame = 0;
  private quality: QualityLevel = 'high';
  private lastBackendFeedId = '';
  private pendingAtePlayer = new Set<number>();
  private pendingAteAi = new Set<number>();
  private ateFlushTimer = 0;
  private reducedMotion = false;
  private worldBoundsCache: THREE.Box3 | null = null;
  private dockWorldBoundsCache: THREE.Box3 | null = null;

  constructor(
    renderer: THREE.WebGLRenderer,
    manorGlobals: GlobalDioramaUniforms,
    localLights: LocalLightSystem,
    callbacks: WillowmerePondCallbacks = {}
  ) {
    this.callbacks = callbacks;
    this.localLights = localLights;
    this.maxAnisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    this.reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

    this.group.name = 'WillowmerePond';
    this.group.position.set(
      WILLOWMERE_TRANSFORM.centerX,
      WILLOWMERE_TRANSFORM.waterY,
      WILLOWMERE_TRANSFORM.centerZ
    );
    this.group.rotation.y = WILLOWMERE_TRANSFORM.rotY;
    this.group.scale.setScalar(WILLOWMERE_TRANSFORM.scale);
    this.group.updateMatrixWorld(true);

    this.mirrorClip = new THREE.Plane(
      new THREE.Vector3(0, 1, 0),
      -WILLOWMERE_TRANSFORM.waterY - 0.004
    );

    // Linear HDR HalfFloat reflection render target sized to >1.5x the pond's viewport footprint
    // (cuts reflection pixel fill cost by ~44% with zero visible ripple-distorted sharpness loss)
    this.reflectionTarget = new THREE.WebGLRenderTarget(384, 256, {
      depthBuffer: true,
      type: THREE.HalfFloatType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
    });

    this.woodMap = this.createWoodTexture();
    this.disposables.push(this.woodMap, this.ballGeometry, this.wakeGeometry, this.pelletGeo);

    this.pelletMats = ['#c89b4f', '#bf7c38', '#dae0a0'].map((c) => {
      const m = new THREE.MeshStandardMaterial({ color: c, roughness: 0.94 });
      this.disposables.push(m);
      return m;
    });

    // 1. Pond underwater basin & blended shoreline terrain
    this.terrainMesh = this.buildTerrain(manorGlobals);
    this.group.add(this.terrainMesh);

    // 2. Water surface & planar reflection shader
    const water = this.buildWater();
    this.waterMesh = water.mesh;
    this.waterMat = water.mat;
    this.group.add(this.waterMesh);

    // 3. Instanced shore rocks, pebbles, pier, bucket, driftwood, ferns, meadow flowers,
    //    merged wind-swaying grass/waterweed, cattails, lily pads, and dragonflies
    this.group.add(this.batchRoot, this.decorRoot, this.fishRoot, this.surfaceEffects);
    this.buildScenery();

    // 4. Three edible fish species procedural meshes
    for (let k = 0; k < WILLOWMERE_SPECIES.length; k++) {
      const geo = this.buildFishGeometry(WILLOWMERE_SPECIES[k], k);
      this.fishModels.push(geo);
      this.disposables.push(geo);
    }

    // Populate initial default 9 fish until first backend snapshot arrives
    this.syncFishList(this.createFallbackInitialFish());
  }

  private random(): number {
    return this.rng();
  }

  private range(lo: number, hi: number): number {
    return lo + this.rng() * (hi - lo);
  }

  private pick<T>(arr: T[]): T {
    return arr[Math.floor(this.rng() * arr.length)];
  }

  private nearPier(x: number, z: number): boolean {
    return x > 5.7 && x < 13.5 && Math.abs(z - 2.66) < 1.55;
  }

  /** Keep shore props off the north stepping-stone walkway while framing the pond richly. */
  private nearWalkway(x: number, z: number): boolean {
    return x > 10.6 && z > 0.2 && z < 6.4;
  }

  setQuality(q: QualityLevel): void {
    if (this.quality === q) return;
    this.quality = q;
    const w = q === 'high' ? 384 : q === 'medium' ? 288 : 192;
    const h = q === 'high' ? 256 : q === 'medium' ? 192 : 128;
    this.reflectionTarget.setSize(w, h);
  }

  getWorldPondBounds(): THREE.Box3 {
    if (this.worldBoundsCache) return this.worldBoundsCache.clone();
    this.group.updateMatrixWorld(true);
    const box = new THREE.Box3();
    const pt = new THREE.Vector3();
    for (let i = 0; i < 48; i++) {
      const a = (i / 48) * TAU;
      const [lx, lz] = willowmereXY(a, 0.96);
      pt.set(lx, 0, lz).applyMatrix4(this.group.matrixWorld);
      box.expandByPoint(pt);
    }
    this.worldBoundsCache = box;
    return box.clone();
  }

  getWorldPierBounds(): THREE.Box3 {
    if (this.dockWorldBoundsCache) return this.dockWorldBoundsCache.clone();
    this.group.updateMatrixWorld(true);
    this.dockWorldBoundsCache = this.pierLocalBox.clone().applyMatrix4(this.group.matrixWorld);
    return this.dockWorldBoundsCache.clone();
  }

  getWorldFishPositions(): THREE.Vector3[] {
    this.group.updateMatrixWorld(true);
    const out: THREE.Vector3[] = [];
    for (const actor of this.actors) {
      out.push(actor.root.position.clone().applyMatrix4(this.group.matrixWorld));
    }
    return out;
  }

  addWorldRipple(worldPos: THREE.Vector3, radius = 0.5, strength = 0.32): void {
    this.group.updateMatrixWorld(true);
    this.invWorldMatrix.copy(this.group.matrixWorld).invert();
    const local = worldPos.clone().applyMatrix4(this.invWorldMatrix);
    this.wake(local.x, local.z, radius, strength);
  }

  getSharedWaterUniforms(): SharedPondWaterUniforms {
    return {
      clock: this.landscapeTime,
      warmth: this.uWarmth,
      uDaylight: this.uDaylight,
      uOvercast: this.uOvercast,
      uRainIntensity: this.uRainIntensity,
      uSunDir: this.uSunDir,
      uSunColor: this.uSunColor,
      uSkyColor: this.uSkyColor,
      uViewDir: this.uViewDir,
      uApplyOutputEncoding: this.uApplyOutputEncoding,
    };
  }

  getSharedFishGeometries(): readonly THREE.BufferGeometry[] {
    return this.fishModels;
  }

  private buildLandscapeGeometry(isWater: boolean): THREE.BufferGeometry {
    const pos: number[] = [];
    const rings: number[] = [];
    const index: number[] = [];
    const levels = isWater
      ? Array.from({ length: 43 }, (_, i) => mix(0.0001, 1.0, i / 42))
      : [
          ...Array.from({ length: 42 }, (_, i) => mix(0.0001, 1.12, i / 41)),
          ...Array.from({ length: 12 }, (_, i) => mix(1.13, 1.24, i / 11)),
        ];
    const segments = 128;
    for (let i = 0; i < levels.length; i++) {
      const r = levels[i];
      for (let j = 0; j <= segments; j++) {
        const a = (j / segments) * TAU;
        const [x, z] = willowmereXY(a, r);
        const h = isWater ? 0 : willowmereHeightAt(x, z, r) - smooth(1.17, 1.24, r) * 0.045 + smooth(1.06, 1.16, r) * (1 - smooth(1.16, 1.21, r)) * 0.006;
        pos.push(x, h, z);
        rings.push(r);
        if (i && j) {
          const id = i * (segments + 1) + j;
          index.push(id - segments - 2, id - segments - 1, id - 1, id - 1, id - segments - 1, id);
        }
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('pondRadius', new THREE.Float32BufferAttribute(rings, 1));
    geo.setIndex(index);
    geo.computeVertexNormals();
    this.disposables.push(geo);
    return geo;
  }

  private buildTerrain(manorGlobals: GlobalDioramaUniforms): THREE.Mesh {
    const terrainMat = new THREE.MeshStandardMaterial({
      roughness: 0.96,
      metalness: 0.0,
      envMapIntensity: 0.42,
    });
    terrainMat.onBeforeCompile = (shader) => {
      shader.uniforms.pondClock = this.landscapeTime;
      shader.uniforms.uPondDaylight = this.uDaylight;
      shader.uniforms.uPondOvercast = this.uOvercast;
      shader.uniforms.uManorWetness = manorGlobals.uManorWetness;
      shader.uniforms.uManorMistColor = manorGlobals.uManorMistColor;
      shader.uniforms.uManorMistOrigin = manorGlobals.uManorMistOrigin;
      shader.uniforms.uManorMistViewDir = manorGlobals.uManorMistViewDir;
      bindLocalLightUniforms(shader.uniforms, this.localLights.uniforms);

      shader.vertexShader =
        `attribute float pondRadius; varying vec3 pondPoint; varying float band; varying vec3 vPondWorldPos;\n` +
        shader.vertexShader.replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
           pondPoint = position;
           band = pondRadius;
           vPondWorldPos = (modelMatrix * vec4(position, 1.0)).xyz;`
        );

      shader.fragmentShader =
        `
        varying vec3 pondPoint;
        varying float band;
        varying vec3 vPondWorldPos;
        uniform float pondClock;
        uniform float uPondDaylight;
        uniform float uPondOvercast;
        uniform float uManorWetness;
        uniform vec4 uManorMistColor;
        uniform vec4 uManorMistOrigin;
        uniform vec4 uManorMistViewDir;
        ${getLocalLightsGlslHeader()}
        float groundHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        float groundNoise(vec2 p) {
          vec2 cell = floor(p), f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(groundHash(cell), groundHash(cell + vec2(1.0, 0.0)), f.x),
            mix(groundHash(cell + vec2(0.0, 1.0)), groundHash(cell + 1.0), f.x),
            f.y
          );
        }
        ` +
        shader.fragmentShader
          .replace(
            '#include <color_fragment>',
            `#include <color_fragment>
            vec2 p = pondPoint.xz;
            float cloud = groundNoise(p * 0.55) * 0.64 + groundNoise(p * 1.7) * 0.36;
            float speck = groundNoise(p * 37.0);
            float meadowVariation = groundNoise(p * 0.21);
            vec3 moss = mix(vec3(0.088, 0.132, 0.036), vec3(0.205, 0.246, 0.088), cloud + 0.20 * meadowVariation);
            // Exact Estate.glb Fish_Estate_056 meadow base color (linear RGB) so bank fades invisibly into manor grass
            vec3 manorGrass = mix(vec3(0.202, 0.236, 0.094), vec3(0.246, 0.270, 0.108), cloud);
            vec3 sand = mix(vec3(0.244, 0.224, 0.110), vec3(0.465, 0.369, 0.203), cloud);
            vec3 bank = mix(sand, moss, smoothstep(0.99, 1.09, band + (cloud - 0.47) * 0.09));
            bank = mix(bank, manorGrass, smoothstep(1.08, 1.18, band));
            vec3 bottom = mix(vec3(0.018, 0.070, 0.061), vec3(0.105, 0.238, 0.156), smoothstep(0.05, 0.93, band));
            bottom *= 0.78 + cloud * 0.44;
            float flow = pondClock * 0.27;
            vec2 c = p * 4.4;
            float v = sin(c.x + sin(c.y * 0.78 + flow) * 1.8 + flow) * sin(c.y + sin(c.x * 0.87 - flow) * 1.8 - flow);
            float lines = pow(max(0.0, v), 7.0) * 0.18 + pow(0.5 + 0.5 * sin(c.x * 0.71 + c.y * 0.78 + 2.0 * v), 16.0) * 0.11;
            float causticLight = mix(0.02, 1.0, smoothstep(0.15, 0.85, uPondDaylight)) * (1.0 - 0.42 * uPondOvercast);
            bottom += vec3(0.30, 0.69, 0.51) * lines * causticLight * smoothstep(0.22, 0.73, band) * (1.0 - smoothstep(0.92, 1.0, band));
            bottom = mix(bottom, sand, smoothstep(0.89, 1.007, band) * 0.76);
            vec3 col = mix(bottom, bank, smoothstep(0.976, 1.014, band)) * (0.88 + 0.24 * speck);
            if (uManorWetness > 0.001) {
              col *= mix(1.0, 0.80, uManorWetness * smoothstep(0.98, 1.15, band));
            }
            diffuseColor.rgb *= col;`
          )
          .replace(
            '#include <lights_fragment_end>',
            `#include <lights_fragment_end>
            ${getLocalLightsGlslEval('vPondWorldPos')}`
          )
          .replace(
            '#include <dithering_fragment>',
            `if (uManorMistColor.a > 0.001) {
              float unitM = max(uManorMistOrigin.w, 0.0001);
              float depthView = dot(vPondWorldPos - uManorMistOrigin.xyz, uManorMistViewDir.xyz) / unitM;
              float distMist = smoothstep(220.0, 1580.0, depthView);
              gl_FragColor.rgb = mix(gl_FragColor.rgb, uManorMistColor.rgb, clamp(distMist * uManorMistColor.a, 0.0, 1.0));
            }
            #include <dithering_fragment>`
          );
    };
    terrainMat.customProgramCacheKey = () => 'willowmere-terrain-v1';
    this.disposables.push(terrainMat);

    const mesh = new THREE.Mesh(this.buildLandscapeGeometry(false), terrainMat);
    mesh.name = 'WillowmereTerrain';
    mesh.receiveShadow = true;
    mesh.castShadow = false;
    return mesh;
  }

  private buildWater(): { mesh: THREE.Mesh; mat: THREE.ShaderMaterial } {
    const waterMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: {
        clock: this.landscapeTime,
        mirror: { value: this.reflectionTarget.texture },
        reflectMatrix: { value: this.mirrorMatrix },
        warmth: this.uWarmth,
        uDaylight: this.uDaylight,
        uOvercast: this.uOvercast,
        uRainIntensity: this.uRainIntensity,
        uSunDir: this.uSunDir,
        uSunColor: this.uSunColor,
        uSkyColor: this.uSkyColor,
        uViewDir: this.uViewDir,
        uApplyOutputEncoding: this.uApplyOutputEncoding,
      },
      vertexShader: /* glsl */ `
        attribute float pondRadius;
        varying vec3 waterPoint;
        varying float band;
        varying vec4 reflectUv;
        varying mat3 vPondNormalMat;
        uniform float clock;
        uniform mat4 reflectMatrix;
        void main() {
          band = pondRadius;
          waterPoint = position;
          waterPoint.y = (
            sin(position.x * 1.6 + position.z * 0.48 + clock * 1.22) * 0.012 +
            sin(position.z * 2.35 - position.x * 0.41 - clock * 0.95) * 0.009
          ) * (1.0 - smoothstep(0.89, 1.0, band));
          vec4 worldPos = modelMatrix * vec4(waterPoint, 1.0);
          reflectUv = reflectMatrix * worldPos;
          vPondNormalMat = mat3(modelMatrix);
          gl_Position = projectionMatrix * viewMatrix * worldPos;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float clock;
        uniform sampler2D mirror;
        uniform float warmth;
        uniform float uDaylight;
        uniform float uOvercast;
        uniform float uRainIntensity;
        uniform vec3 uSunDir;
        uniform vec3 uSunColor;
        uniform vec3 uSkyColor;
        uniform vec3 uViewDir;
        uniform float uApplyOutputEncoding;
        varying vec3 waterPoint;
        varying float band;
        varying vec4 reflectUv;
        varying mat3 vPondNormalMat;

        float rainHash(vec2 p) {
          return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
        }

        vec2 rainNormalOffset(vec2 p, float t, float intensity) {
          if (intensity <= 0.01) return vec2(0.0);
          vec2 cell = floor(p * 1.35);
          vec2 f = fract(p * 1.35) - 0.5;
          float h = rainHash(cell);
          float phase = fract(t * (0.75 + 0.5 * h) + h * 7.31);
          float dist = length(f);
          float radius = phase * 0.48;
          float ring = exp(-pow((dist - radius) * 26.0, 2.0)) * (1.0 - phase) * sin((dist - radius) * 48.0);
          vec2 dir = dist > 0.001 ? f / dist : vec2(0.0);
          return dir * ring * 0.055 * intensity;
        }

        void main() {
          vec2 p = waterPoint.xz;
          float a = p.x * 1.6 + p.y * 0.48 + clock * 1.22;
          float b = p.y * 2.35 - p.x * 0.41 - clock * 0.95;
          float c = p.x * 3.1 + p.y * 4.2 + clock * 0.62 + 0.78 * sin(p.y * 1.4 + clock * 0.39);
          float d = p.x * 4.8 - p.y * 3.3 - clock * 1.04;
          vec2 rainOff = rainNormalOffset(p, clock, uRainIntensity) + rainNormalOffset(p + vec2(3.7, -2.1), clock * 1.18, uRainIntensity) * 0.7;
          vec3 localNormal = normalize(vec3(
            0.033 * cos(a) - 0.016 * cos(b) + 0.017 * cos(c) + 0.009 * cos(d) + rainOff.x,
            1.0,
            0.020 * cos(a) + 0.042 * cos(b) + 0.019 * cos(c) - 0.012 * cos(d) + rainOff.y
          ));
          vec3 worldNormal = normalize(vPondNormalMat * localNormal);
          vec3 V = normalize(-uViewDir);
          float fresnel = 0.058 + 0.79 * pow(1.0 - max(dot(worldNormal, V), 0.0), 3.3);
          vec2 uv = reflectUv.xy / max(reflectUv.w, 1e-4) * 0.5 + 0.5 + localNormal.xz * 0.14;
          vec3 reflection = texture2D(mirror, clamp(uv, 0.002, 0.998)).rgb;

          vec3 sunDir = normalize(uSunDir);
          float sunDot = max(dot(worldNormal, normalize(V + sunDir)), 0.0);
          // Smooth organic multi-angle micro-ripple sparkle (eliminates periodic diagonal striping!)
          float w1 = sin(p.x * 2.9 - p.y * 1.7 + clock * 1.35);
          float w2 = sin(p.x * 1.9 + p.y * 3.4 - clock * 1.05);
          float w3 = sin((p.x - p.y) * 4.1 + clock * 0.88);
          float organicSparkle = pow(max(0.0, w1 * w2 * 0.5 + 0.5), 10.0) * (0.4 + 0.6 * max(0.0, w3));
          float clearFactor = 1.0 - 0.68 * uOvercast;
          float glints = (0.34 * pow(sunDot, 72.0) + 0.042 * organicSparkle * mix(0.25, 1.0, uDaylight)) * clearFactor * (1.0 - smoothstep(0.90, 1.001, band));

          vec3 dayWater = mix(vec3(0.015, 0.165, 0.168), vec3(0.115, 0.325, 0.250), smoothstep(0.38, 0.985, band));
          vec3 nightWater = mix(vec3(0.004, 0.018, 0.036), vec3(0.016, 0.045, 0.068), smoothstep(0.38, 0.985, band));
          vec3 waterColor = mix(nightWater, dayWater, smoothstep(0.0, 0.85, uDaylight));
          waterColor = mix(waterColor, uSkyColor * 0.16, uOvercast * 0.35);

          // Blend planar reflection with time-of-day atmospheric sky tint so sunset & morning skies tint the water naturally
          vec3 skyReflect = uSkyColor * mix(0.26, 0.68, uDaylight) + uSunColor * warmth * 0.28;
          vec3 combinedReflect = mix(reflection, max(reflection, skyReflect), 0.38 + warmth * 0.34);

          vec3 hue = mix(waterColor, combinedReflect, clamp(fresnel * 2.15, 0.18, 0.78));
          float nearShore = smoothstep(0.965, 1.0, band);
          float strand = exp(-abs(band - 0.986 + sin(p.x * 2.1 + p.y * 1.7 - clock * 0.68) * 0.0024) * 570.0) *
            smoothstep(0.22, 0.86, sin(p.y * 3.1 + p.x * 0.87) + 0.32 * sin(p.x * 3.8));
          vec3 glintColor = mix(vec3(0.50, 0.70, 0.95), uSunColor * vec3(0.98, 0.98, 0.88), uDaylight);
          hue += glintColor * glints + vec3(0.11, 0.13, 0.09) * mix(0.20, 1.0, uDaylight) * strand;
          hue += uSunColor * (0.14 * warmth * (glints + fresnel * 0.32));

          // Soft warm night reflection on ripples near the eastern path lantern & pier
          float nightAmt = 1.0 - uDaylight;
          if (nightAmt > 0.05) {
            float lampDist = length(p - vec2(4.4, -3.2));
            float lampPool = exp(-lampDist * lampDist * 0.055) * (0.55 + 0.45 * abs(localNormal.x * 9.0 + localNormal.z * 7.0));
            hue += vec3(1.0, 0.58, 0.18) * lampPool * nightAmt * 0.16;
          }

          hue += vec3(0.18, 0.24, 0.28) * length(rainOff) * 1.6 * mix(0.45, 1.0, uDaylight);

          float alpha = mix(0.40, 0.15, smoothstep(0.55, 0.98, band)) + fresnel * 0.50 + glints * 0.28 + strand * 0.18;
          alpha *= 1.0 - 0.22 * nearShore;
          gl_FragColor = vec4(hue, clamp(alpha, 0.15, 0.82));
          if (uApplyOutputEncoding > 0.5) {
            #include <tonemapping_fragment>
            #include <colorspace_fragment>
          }
        }
      `,
    });
    this.disposables.push(waterMat);

    const mesh = new THREE.Mesh(this.buildLandscapeGeometry(true), waterMat);
    mesh.name = 'WillowmereWaterSurface';
    mesh.renderOrder = 2;
    return { mesh, mat: waterMat };
  }

  private createWoodTexture(): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 128;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#c8b69c';
    ctx.fillRect(0, 0, c.width, c.height);
    for (let i = 0; i < 560; i++) {
      const x = this.range(-20, 256);
      const y = this.range(0, 128);
      const l = this.range(10, 171);
      ctx.strokeStyle = i % 3 === 0 ? 'rgba(80,57,39,.18)' : 'rgba(255,238,207,.25)';
      ctx.lineWidth = this.range(0.2, 1.1);
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.bezierCurveTo(
        x + l * 0.3,
        y + this.range(-2, 2),
        x + l * 0.7,
        y + this.range(-3, 3),
        x + l,
        y + this.range(-2, 2)
      );
      ctx.stroke();
    }
    for (const [x, y] of [
      [51, 36],
      [192, 81],
      [118, 109],
    ]) {
      for (let i = 0; i < 6; i++) {
        ctx.strokeStyle = 'rgba(88,62,39,.18)';
        ctx.lineWidth = 0.8;
        ctx.beginPath();
        ctx.ellipse(x, y, 4 + i * 3, 0.8 + i * 1.15, 0.03, 0, TAU);
        ctx.stroke();
      }
    }
    const texture = new THREE.CanvasTexture(c);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = this.maxAnisotropy;
    return texture;
  }

  private buildScenery(): void {
    const rockGeometry = new THREE.IcosahedronGeometry(1, 1);
    const smallRock = new THREE.DodecahedronGeometry(1, 0);
    const stemGeometry = new THREE.CylinderGeometry(1, 1, 1, 6, 1);
    const boxGeometry = new THREE.BoxGeometry(1, 1, 1);
    const stickGeometry = new THREE.CylinderGeometry(1, 1, 1, 10, 1);
    const cattailHeadGeo = new THREE.CapsuleGeometry(0.074, 0.23, 4, 10);
    const fernGeo = (() => {
      const geo = new THREE.BufferGeometry();
      const pos = [0, 0, 0, -0.33, 0.1, 0.48, 0, 0.25, 1, 0.33, 0.1, 0.48, 0, 0.28, 0.55];
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      geo.setIndex([0, 4, 1, 1, 4, 2, 2, 4, 3, 3, 4, 0]);
      geo.computeVertexNormals();
      return geo;
    })();
    this.disposables.push(rockGeometry, smallRock, stemGeometry, boxGeometry, stickGeometry, cattailHeadGeo, fernGeo);

    let matIdx = 0;
    const makeMat = (opts: THREE.MeshStandardMaterialParameters = {}) => {
      const m = new THREE.MeshStandardMaterial({ roughness: 0.9, envMapIntensity: 0.45, ...opts });
      attachLocalLightsToMaterial(m, this.localLights, `pond-prop-${matIdx++}`);
      this.disposables.push(m);
      return m;
    };

    const stoneMat = makeMat({ flatShading: true });
    const mossMat = makeMat({ flatShading: true });
    const propMat = makeMat();
    const flowerMat = makeMat();
    const fernMat = makeMat({ side: THREE.DoubleSide });
    const woodMat = makeMat({ map: this.woodMap, bumpMap: this.woodMap, bumpScale: 0.042, roughness: 0.92 });

    interface BatchEntry {
      matrix: THREE.Matrix4;
      color: THREE.Color;
    }
    const batches = new Map<
      string,
      {
        geometry: THREE.BufferGeometry;
        mat: THREE.Material;
        casts: boolean;
        receives: boolean;
        entries: BatchEntry[];
      }
    >();
    const dummy = new THREE.Object3D();
    const vertical = new THREE.Vector3(0, 1, 0);

    const addInstance = (
      category: string,
      geometry: THREE.BufferGeometry,
      mat: THREE.Material,
      position: THREE.Vector3,
      scale: THREE.Vector3,
      rot: THREE.Quaternion | [number, number, number] | null,
      tint: string | THREE.Color,
      casts = true,
      receives = true
    ) => {
      if (!batches.has(category)) {
        batches.set(category, { geometry, mat, casts, receives, entries: [] });
      }
      const list = batches.get(category)!;
      dummy.position.copy(position);
      dummy.scale.copy(scale);
      if (rot instanceof THREE.Quaternion) {
        dummy.quaternion.copy(rot);
      } else {
        dummy.rotation.set(rot?.[0] ?? 0, rot?.[1] ?? 0, rot?.[2] ?? 0);
      }
      dummy.updateMatrix();
      list.entries.push({
        matrix: dummy.matrix.clone(),
        color: typeof tint === 'string' ? new THREE.Color(tint) : tint.clone(),
      });
    };

    const stem = (
      category: string,
      geo: THREE.BufferGeometry,
      mat: THREE.Material,
      a: THREE.Vector3,
      b: THREE.Vector3,
      r: number,
      tint: string,
      casts = true
    ) => {
      const mid = a.clone().lerp(b, 0.5);
      const d = b.clone().sub(a);
      const length = d.length();
      if (length < 1e-4) return;
      addInstance(
        category,
        geo,
        mat,
        mid,
        new THREE.Vector3(r, length, r),
        new THREE.Quaternion().setFromUnitVectors(vertical, d.normalize()),
        tint,
        casts
      );
    };

    // 1. Shore rocks, mossy hero boulders & submerged pebbles
    const pebble = (x: number, z: number, s: number, kind: 'stone' | 'moss' = 'stone', y = willowmereHeightAt(x, z)) => {
      const sy = s * this.range(0.43, 0.73);
      const sx = s * this.range(0.83, 1.36);
      const sz = s * this.range(0.69, 1.08);
      const rotation: [number, number, number] = [
        this.range(-0.35, 0.35),
        this.range(0, TAU),
        this.range(-0.23, 0.23),
      ];
      const inWater = y < -0.08;
      const tone = inWater
        ? this.pick(['#52776b', '#718777', '#5c7b6b', '#758c79', '#36625b'])
        : this.pick(['#727b6e', '#969685', '#a2a191', '#797f6d', '#868878', '#b4ad94']);
      addInstance(
        s > 0.46 ? 'rocks' : 'pebbles',
        s > 0.46 ? rockGeometry : smallRock,
        stoneMat,
        new THREE.Vector3(x, y + sy * 0.18, z),
        new THREE.Vector3(sx, sy, sz),
        rotation,
        tone,
        s > 0.35
      );
      if (kind === 'moss' && !inWater) {
        addInstance(
          'moss',
          rockGeometry,
          mossMat,
          new THREE.Vector3(x - sx * 0.04, y + sy * 0.63, z),
          new THREE.Vector3(sx * 0.83, sy * 0.49, sz * 0.87),
          rotation,
          this.pick(['#526a29', '#67823c', '#738947', '#637738']),
          s > 0.45
        );
      }
    };

    for (let i = 0; i < 31; i++) {
      const a = (TAU * i) / 31 + this.range(-0.1, 0.1);
      const r = this.range(0.952, 1.075);
      const [x, z] = willowmereXY(a, r);
      if (this.nearPier(x, z) || this.nearWalkway(x, z)) continue;
      const s = this.range(0.32, 0.72) * (i % 5 === 0 ? 1.45 : 1);
      pebble(x, z, s, r > 1.005 ? 'moss' : 'stone');
      for (let j = 0; j < 5; j++) {
        const dx = x + this.range(-0.95, 0.95);
        const dz = z + this.range(-0.7, 0.7);
        if (!this.nearPier(dx, dz) && !this.nearWalkway(dx, dz) && willowmereRadial(dx, dz) < 1.2) {
          pebble(dx, dz, this.range(0.1, 0.3));
        }
      }
    }
    for (let i = 0; i < 120; i++) {
      const [x, z] = willowmereXY(this.range(0, TAU), this.range(0.53, 1.1));
      if (!this.nearPier(x, z) && !this.nearWalkway(x, z)) {
        pebble(x, z, this.range(0.065, 0.24));
      }
    }
    for (const [x, z, s] of [
      [-9.3, -3.2, 1.18],
      [-8.7, -3.9, 0.78],
      [2.9, -8.3, 1.05],
      [3.8, -7.8, 0.74],
      [-7.0, 5.8, 0.92],
      [7.8, -5.0, 0.85],
      [-11.4, 2.5, 1.1],
    ] as Array<[number, number, number]>) {
      pebble(x, z, s, 'moss');
    }

    // 2. Wind-bent shore grass & submerged waterweeds (single merged draw call!)
    const bladeMat = makeMat({ side: THREE.DoubleSide, vertexColors: true, roughness: 0.98 });
    bladeMat.onBeforeCompile = (shader) => {
      shader.uniforms.pondClock = this.landscapeTime;
      shader.vertexShader =
        'attribute float bend; uniform float pondClock;\n' +
        shader.vertexShader.replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
           float sway = sin(pondClock * 1.40 + position.x * 0.61 + position.z * 0.84);
           transformed.x += bend * (0.118 * sway + 0.032 * sin(pondClock * 2.2 + position.z));
           transformed.z += bend * 0.10 * cos(pondClock * 1.28 + position.z * 0.55 - position.x * 0.33);`
        );
    };
    bladeMat.customProgramCacheKey = () => 'willowmere-blades-v1';

    const blades = {
      positions: [] as number[],
      colors: [] as number[],
      bends: [] as number[],
      indices: [] as number[],
    };
    const addBlade = (
      x: number,
      y: number,
      z: number,
      length: number,
      width: number,
      az: number,
      lean: number,
      tone: THREE.Color,
      isWater = false
    ) => {
      const base = blades.positions.length / 3;
      const ca = Math.cos(az);
      const sa = Math.sin(az);
      const shade = new THREE.Color(isWater ? '#265747' : '#304a27');
      for (let i = 0; i <= 5; i++) {
        const t = i / 5;
        const w = width * Math.pow(1 - t, 0.64);
        const side = lean * Math.pow(t, 1.68);
        const cy = y + length * (t - 0.145 * t * t * t);
        const blend = shade.clone().lerp(tone, 0.22 + 0.78 * t);
        for (const sign of [-1, 1]) {
          blades.positions.push(x + ca * side - sa * w * sign, cy, z + sa * side + ca * w * sign);
          blades.colors.push(blend.r, blend.g, blend.b);
          blades.bends.push(length * t * t * (isWater ? 0.84 : 1));
        }
        if (i) {
          const n = base + i * 2;
          blades.indices.push(n - 2, n - 1, n, n, n - 1, n + 1);
        }
      }
    };

    const meadowTones = ['#6e883c', '#82964c', '#778d45', '#a2ab57', '#476e37', '#96a757', '#aab467'].map(
      (c) => new THREE.Color(c)
    );
    const grassClump = (x: number, z: number, size = 1) => {
      const y = willowmereHeightAt(x, z) - 0.018;
      const n = Math.floor(this.range(5, 10));
      for (let i = 0; i < n; i++) {
        addBlade(
          x + this.range(-0.18, 0.18) * size,
          y,
          z + this.range(-0.18, 0.18) * size,
          this.range(0.23, 0.55) * size,
          this.range(0.016, 0.04) * size,
          this.range(0, TAU),
          this.range(0.06, 0.26) * size,
          this.pick(meadowTones)
        );
      }
    };
    // Shoreline grass ring kept neatly around the pond bank (r in 1.01..1.26)
    for (let i = 0; i < 240; i++) {
      const a = this.range(0, TAU);
      const r = this.range(1.012, 1.25);
      const [x, z] = willowmereXY(a, r);
      if (this.nearPier(x, z) || this.nearWalkway(x, z)) continue;
      grassClump(x, z, this.range(0.45, 1.15) * (r < 1.12 ? 1.15 : 0.85));
    }

    // 107 underwater waterweed clumps
    const waterGreens = ['#357b57', '#4b865c', '#588d64', '#6b9d72', '#36866e'].map((c) => new THREE.Color(c));
    for (let i = 0; i < 107; i++) {
      const [x, z] = willowmereXY(this.range(0, TAU), this.range(0.48, 0.975));
      if (x > 3.7 && x < 9 && Math.abs(z - 1.2) < 1.1) continue;
      const y = willowmereHeightAt(x, z);
      const n = Math.floor(this.range(5, 10));
      for (let k = 0; k < n; k++) {
        addBlade(
          x + this.range(-0.16, 0.16),
          y,
          z + this.range(-0.14, 0.14),
          Math.min(-y * 0.92, this.range(0.34, 0.87)),
          this.range(0.04, 0.105),
          this.range(0, TAU),
          this.range(0.16, 0.38),
          this.pick(waterGreens),
          true
        );
      }
    }

    // 3. Shoreline cattails / reeds (13 clusters, GPU instanced into 3 draw calls total!)
    const reedLocations: Array<[number, number]> = [
      [-9.1, 2.73],
      [-8.15, 4.7],
      [-5.7, 6.35],
      [-8.7, -3.1],
      [-5.2, -6.42],
      [-2.5, -7.55],
      [1.7, -7.2],
      [5.4, -5.88],
      [8.4, -4.43],
      [9.1, 4.25],
      [6.0, 6.36],
      [2.35, 7.5],
      [-1.5, 8.12],
    ];
    const cattailStemMat = makeMat({ color: '#6f804c' });
    const cattailHeadMat = makeMat({ color: '#784826', roughness: 1 });
    const stalkGeo = new THREE.CylinderGeometry(0.011, 0.025, 1, 7);
    const tipGeo = new THREE.CylinderGeometry(0.009, 0.013, 0.143, 6);
    this.disposables.push(stalkGeo, tipGeo);

    for (const [cx, cz] of reedLocations) {
      for (let i = 0; i < 10; i++) {
        const x = cx + this.range(-0.6, 0.6);
        const z = cz + this.range(-0.45, 0.45);
        if (this.nearPier(x, z) || this.nearWalkway(x, z) || willowmereRadial(x, z) < 0.87) continue;
        const y = willowmereHeightAt(x, z) - 0.03;
        for (let j = 0; j < 4; j++) {
          addBlade(
            x + this.range(-0.18, 0.18),
            y,
            z + this.range(-0.12, 0.12),
            this.range(0.62, 1.45),
            this.range(0.018, 0.038),
            this.range(0, TAU),
            this.range(0.24, 0.6),
            this.pick(meadowTones)
          );
        }
        if (i % 3 !== 0) continue;
        const h = this.range(1.05, 1.75);
        this.cattails.push({
          x,
          y,
          z,
          h,
          phase: this.range(0, TAU),
          tilt: this.range(-0.14, 0.14),
          index: this.cattails.length,
        });
      }
    }
    if (this.cattails.length > 0) {
      const nCat = this.cattails.length;
      this.cattailStalkInst = new THREE.InstancedMesh(stalkGeo, cattailStemMat, nCat);
      this.cattailHeadInst = new THREE.InstancedMesh(cattailHeadGeo, cattailHeadMat, nCat);
      this.cattailTipInst = new THREE.InstancedMesh(tipGeo, cattailStemMat, nCat);
      this.cattailStalkInst.name = 'WillowmereCattailStalks';
      this.cattailHeadInst.name = 'WillowmereCattailHeads';
      this.cattailTipInst.name = 'WillowmereCattailTips';
      this.decorRoot.add(this.cattailStalkInst, this.cattailHeadInst, this.cattailTipInst);
      this.updateCattailInstances(0);
    }

    const bladeGeo = new THREE.BufferGeometry();
    bladeGeo.setAttribute('position', new THREE.Float32BufferAttribute(blades.positions, 3));
    bladeGeo.setAttribute('color', new THREE.Float32BufferAttribute(blades.colors, 3));
    bladeGeo.setAttribute('bend', new THREE.Float32BufferAttribute(blades.bends, 1));
    bladeGeo.setIndex(blades.indices);
    bladeGeo.computeVertexNormals();
    this.disposables.push(bladeGeo);
    const grasses = new THREE.Mesh(bladeGeo, bladeMat);
    grasses.name = 'WillowmereGrassesAndWaterweeds';
    grasses.receiveShadow = true;
    this.decorRoot.add(grasses);

    // 4. Near-bank ferns & wildflowers (kept around bank r in 1.05..1.25)
    const addFern = (x: number, z: number, scale: number) => {
      const y = willowmereHeightAt(x, z);
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * TAU + this.range(-0.38, 0.38);
        const length = scale * this.range(0.72, 1.15);
        const tone = new THREE.Color(this.pick(['#678641', '#829749', '#557b43', '#7d9548']));
        for (let j = 1; j <= 7; j++) {
          const t = j / 8;
          const s = t * length;
          const h = scale * (0.08 + 0.54 * Math.sin(t * 2.3));
          for (const side of [-1, 1]) {
            const leaflet = scale * (0.27 * Math.sin(t * Math.PI * 0.91) + 0.03) * (1 - t * 0.37);
            addInstance(
              'ferns',
              fernGeo,
              fernMat,
              new THREE.Vector3(x + s * Math.cos(a), y + h, z + s * Math.sin(a)),
              new THREE.Vector3(leaflet * 0.75, leaflet, leaflet),
              [-0.22, Math.PI / 2 - a + side * 0.94, side * -0.24],
              tone,
              false
            );
          }
        }
      }
    };
    for (let i = 0; i < 24; i++) {
      const [x, z] = willowmereXY(this.range(0, TAU), this.range(1.07, 1.24));
      if (!this.nearPier(x, z) && !this.nearWalkway(x, z)) {
        addFern(x, z, this.range(0.45, 0.92));
      }
    }

    const addMeadowFlowers = (cx: number, cz: number, amount: number, tones: string[]) => {
      for (let i = 0; i < amount; i++) {
        const x = cx + this.range(-0.55, 0.55);
        const z = cz + this.range(-0.5, 0.5);
        if (this.nearPier(x, z) || this.nearWalkway(x, z) || willowmereRadial(x, z) > 1.26) continue;
        const y = willowmereHeightAt(x, z);
        if (y < 0) continue;
        const h = this.range(0.2, 0.5);
        const end = new THREE.Vector3(x + this.range(-0.06, 0.06), y + h, z + this.range(-0.07, 0.07));
        stem('flower stems', stemGeometry, propMat, new THREE.Vector3(x, y, z), end, 0.01, '#627742', false);
        const s = this.range(0.038, 0.068);
        const tone = this.pick(tones);
        for (let j = 0; j < 5; j++) {
          const a = (j / 5) * TAU;
          addInstance(
            'petals',
            this.ballGeometry,
            flowerMat,
            new THREE.Vector3(end.x + Math.sin(a) * s, end.y, end.z + Math.cos(a) * s),
            new THREE.Vector3(s * 0.56, s * 0.3, s * 0.79),
            [this.range(-0.22, 0.22), a, 0],
            tone,
            false
          );
        }
        addInstance(
          'pollen',
          this.ballGeometry,
          flowerMat,
          end.clone().add(new THREE.Vector3(0, 0.016, 0)),
          new THREE.Vector3(s * 0.45, s * 0.33, s * 0.45),
          null,
          '#dfa13e',
          false
        );
      }
    };
    for (let i = 0; i < 16; i++) {
      const [x, z] = willowmereXY(this.range(0, TAU), this.range(1.04, 1.22));
      addMeadowFlowers(
        x,
        z,
        Math.floor(this.range(5, 11)),
        i % 4 === 0 ? ['#b8b3d9', '#9b9dca', '#d8cae7'] : ['#f9efcc', '#e9e5c7', '#f0d784']
      );
    }

    // 5. Wooden pier + rope posts + feed bucket (exact Willowmere pier!)
    const beamTones = ['#a67c53', '#94704f', '#af875f', '#ba9160', '#9d7855', '#bf9769'];
    const pier = WILLOWMERE_PIER_LOCAL;
    const addPlank = (
      x: number,
      y: number,
      z: number,
      w: number,
      h: number,
      length: number,
      rot: [number, number, number] | null,
      tone: string
    ) => {
      addInstance('timber', boxGeometry, woodMat, new THREE.Vector3(x, y, z), new THREE.Vector3(w, h, length), rot, tone);
    };
    for (let i = 0; i < 19; i++) {
      const x = pier.start + 0.16 + i * 0.302;
      addPlank(
        x,
        pier.y + this.range(-0.011, 0.013),
        pier.z,
        this.range(1.92, 2.03),
        0.13,
        0.284,
        [0, Math.PI / 2 + this.range(-0.013, 0.013), 0],
        this.pick(beamTones)
      );
      for (const side of [-1, 1]) {
        for (const dx of [-0.078, 0.077]) {
          addInstance(
            'nails',
            this.ballGeometry,
            propMat,
            new THREE.Vector3(x + dx, pier.y + 0.07, pier.z + side * 0.735),
            new THREE.Vector3(0.023, 0.013, 0.023),
            null,
            '#5a4d3f',
            false
          );
        }
      }
    }
    for (const dz of [-0.71, 0.71]) {
      addPlank((pier.start + pier.end) * 0.5, 0.43, pier.z + dz, 5.91, 0.2, 0.15, null, '#87613e');
    }
    const postPositions: THREE.Vector3[] = [];
    for (const x of [5.86, 7.88, 10.35, 11.56]) {
      for (const side of [-1, 1]) {
        const z = pier.z + side * 0.95;
        const bottom = Math.min(willowmereHeightAt(x, z) - 0.18, -0.15);
        const top = x < 10.7 ? 1.12 + this.range(-0.035, 0.045) : 0.88;
        addPlank(
          x,
          (bottom + top) / 2,
          z,
          0.174,
          top - bottom,
          0.182,
          [0, this.range(-0.05, 0.05), 0],
          this.pick(beamTones)
        );
        addPlank(x, top - 0.02, z, 0.209, 0.073, 0.212, [0, 0.08, 0], '#ac855d');
        if (side === -1 && x < 10.5) postPositions.push(new THREE.Vector3(x, top - 0.2, z));
      }
    }

    const ropeMat = makeMat({ color: '#9e8155' });
    const wrapMat = makeMat({ color: '#a68c62' });
    for (let i = 1; i < postPositions.length; i++) {
      const start = postPositions[i - 1];
      const end = postPositions[i];
      const curve = new THREE.QuadraticBezierCurve3(
        start,
        start.clone().lerp(end, 0.5).add(new THREE.Vector3(0, -0.24, 0)),
        end
      );
      const tubeGeo = new THREE.TubeGeometry(curve, 14, 0.025, 6, false);
      this.disposables.push(tubeGeo);
      this.decorRoot.add(new THREE.Mesh(tubeGeo, ropeMat));
    }
    const torusGeo = new THREE.TorusGeometry(0.114, 0.016, 5, 12);
    this.disposables.push(torusGeo);
    for (const post of postPositions) {
      for (let i = 0; i < 3; i++) {
        addInstance(
          'rope wraps',
          torusGeo,
          wrapMat,
          new THREE.Vector3(post.x, post.y + i * 0.025 - 0.024, post.z),
          new THREE.Vector3(1, 1, 1),
          [Math.PI / 2, 0, 0],
          '#a68c62',
          false
        );
      }
    }

    // Wooden feed bucket on pier
    const bucketX = 9.74;
    const bucketZ = 2.14;
    const bucketY = pier.y + 0.31;
    const bucketMat = makeMat({ map: this.woodMap, color: '#a9865e', side: THREE.DoubleSide });
    const bucketGeo = new THREE.CylinderGeometry(0.249, 0.174, 0.46, 14, 1, true);
    this.disposables.push(bucketGeo);
    const bucketBody = new THREE.Mesh(bucketGeo, bucketMat);
    bucketBody.position.set(bucketX, bucketY, bucketZ);
    bucketBody.castShadow = true;
    this.decorRoot.add(bucketBody);

    const hoopMat = makeMat({ color: '#5a634f', metalness: 0.36 });
    for (const [dy, r] of [
      [-0.14, 0.204],
      [0.21, 0.247],
    ]) {
      const hoopGeo = new THREE.CylinderGeometry(r, r, 0.057, 16, 1, true);
      this.disposables.push(hoopGeo);
      const hoop = new THREE.Mesh(hoopGeo, hoopMat);
      hoop.position.set(bucketX, bucketY + dy, bucketZ);
      this.decorRoot.add(hoop);
    }
    const grainMat = makeMat({ color: '#c19653' });
    const grainDiskGeo = new THREE.CylinderGeometry(0.223, 0.223, 0.03, 14, 1);
    this.disposables.push(grainDiskGeo);
    const grains = new THREE.Mesh(grainDiskGeo, grainMat);
    grains.position.set(bucketX, bucketY + 0.164, bucketZ);
    this.decorRoot.add(grains);

    for (let i = 0; i < 38; i++) {
      const a = this.range(0, TAU);
      const r = Math.sqrt(this.random()) * 0.205;
      addInstance(
        'feed grains in bucket',
        this.ballGeometry,
        propMat,
        new THREE.Vector3(bucketX + Math.cos(a) * r, bucketY + 0.182, bucketZ + Math.sin(a) * r),
        new THREE.Vector3(0.029, 0.013, 0.021),
        [0, a, 0],
        this.pick(['#d8a961', '#b88348', '#edbe73']),
        false
      );
    }
    const handleCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(bucketX - 0.25, bucketY + 0.08, bucketZ),
      new THREE.Vector3(bucketX - 0.24, bucketY + 0.28, bucketZ + 0.12),
      new THREE.Vector3(bucketX, bucketY + 0.49, bucketZ + 0.11),
      new THREE.Vector3(bucketX + 0.23, bucketY + 0.29, bucketZ + 0.065),
      new THREE.Vector3(bucketX + 0.25, bucketY + 0.09, bucketZ),
    ]);
    const handleGeo = new THREE.TubeGeometry(handleCurve, 18, 0.014, 6, false);
    const handleMat = makeMat({ color: '#525749' });
    this.disposables.push(handleGeo);
    this.decorRoot.add(new THREE.Mesh(handleGeo, handleMat));

    // 6. Driftwood logs along shore
    for (const [x, z, a, L] of [
      [-9.2, 5.1, -0.25, 1.23],
      [3.8, 6.9, 1.26, 1.21],
      [-6.3, -4.63, 0.71, 1.9],
    ]) {
      const f = new THREE.Vector3(x, willowmereHeightAt(x, z) + 0.055, z);
      const ex = x + Math.cos(a) * L;
      const ez = z + Math.sin(a) * L;
      const e = new THREE.Vector3(ex, willowmereHeightAt(ex, ez) + 0.04, ez);
      stem('driftwood', stickGeometry, woodMat, f, e, 0.15, '#79745c');
      for (let i = 0; i < 3; i++) {
        const left = f.clone().lerp(e, this.range(0.16, 0.9));
        stem(
          'driftwood',
          stickGeometry,
          woodMat,
          left,
          left.clone().add(new THREE.Vector3(this.range(-0.23, 0.23), this.range(0.11, 0.18), this.range(-0.24, 0.21))),
          0.037,
          '#93866a'
        );
      }
    }

    // 7. Floating notched lily pads & blossoms (GPU instanced into 4 draw calls total!)
    const padGeometry = (() => {
      const p = [0, 0.018, 0];
      const c = [0.31, 0.43, 0.12];
      const idx: number[] = [];
      for (let i = 0; i <= 29; i++) {
        const a = 0.21 + (i / 29) * (TAU - 0.43);
        const r = 1 + 0.038 * Math.sin(a * 8.3) + 0.032 * Math.cos(a * 5.0);
        p.push(Math.cos(a) * r, -0.018 + 0.029 * Math.sin(a * 3.2), Math.sin(a) * r);
        c.push(0.39 + 0.058 * Math.sin(i * 4.2), 0.58 + 0.04 * Math.cos(i * 3.2), 0.19 + 0.034 * Math.sin(i));
        if (i) idx.push(0, i + 1, i);
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
      g.setAttribute('color', new THREE.Float32BufferAttribute(c, 3));
      g.setIndex(idx);
      g.computeVertexNormals();
      return g;
    })();
    const veinGeo = new THREE.CylinderGeometry(0.006, 0.008, 0.77, 4);
    this.disposables.push(padGeometry, veinGeo);

    const padMat = makeMat({ vertexColors: true, color: '#7d9a49', side: THREE.DoubleSide, roughness: 0.53 });
    const padVeinMat = makeMat({ color: '#87a85e', roughness: 0.86 });
    const lilyPetalMat = makeMat({ color: '#ffffff' });
    const lilyPetalColors = ['#f0d9cd', '#f4e6d5', '#dbb2ad'].map((c) => new THREE.Color(c));
    const lilyCenterMat = makeMat({ color: '#dab659' });

    // Precompute local matrices for 8 pad veins, 14 blossom petals, and blossom center
    this.veinLocalMats.length = 0;
    for (let i = 0; i < 8; i++) {
      const a = 0.42 + (i / 8) * 5.74;
      const d = new THREE.Vector3(Math.cos(a), 0, Math.sin(a));
      dummy.position.copy(d.clone().multiplyScalar(0.42));
      dummy.position.y = 0.024;
      dummy.scale.set(1, 1, 1);
      dummy.quaternion.setFromUnitVectors(vertical, d);
      dummy.updateMatrix();
      this.veinLocalMats.push(dummy.matrix.clone());
    }
    this.petalLocalMats.length = 0;
    for (let layer = 0; layer < 2; layer++) {
      const n = layer === 0 ? 8 : 6;
      for (let i = 0; i < n; i++) {
        const angle = (i / n) * TAU + layer * 0.3;
        const radius = layer === 0 ? 0.27 : 0.15;
        dummy.position.set(-0.14 + Math.cos(angle) * radius, 0.058 + 0.13 + layer * 0.078, 0.06 + Math.sin(angle) * radius);
        dummy.scale.set(0.105, 0.058, 0.245 - layer * 0.066);
        dummy.rotation.set(-0.38 - layer * 0.38, angle - Math.PI / 2, 0, 'YXZ');
        dummy.updateMatrix();
        this.petalLocalMats.push(dummy.matrix.clone());
      }
    }
    dummy.position.set(-0.14, 0.058 + 0.24, 0.06);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(0.1, 0.07, 0.1);
    dummy.updateMatrix();
    this.centerLocalMat.copy(dummy.matrix);

    const petalColorsPerInstance: THREE.Color[] = [];
    for (const [cx, cz, n] of [
      [-5.8, 3.47, 11],
      [-6.4, -3.36, 9],
      [3.8, -4.86, 8],
      [-1.2, 5.85, 5],
      [7.07, -2.61, 5],
    ]) {
      for (let i = 0; i < n; i++) {
        const angle = i * 2.399;
        const r = Math.sqrt(i) * this.range(0.35, 0.52);
        const x = cx + Math.cos(angle) * r;
        const z = cz + Math.sin(angle) * r;
        if (willowmereRadial(x, z) < 0.982) {
          const hasFlower = i === 1 || i === 7;
          const padIndex = this.floatingPlants.length;
          const petalStart = petalColorsPerInstance.length;
          if (hasFlower) {
            for (let p = 0; p < 14; p++) {
              petalColorsPerInstance.push(this.pick(lilyPetalColors));
            }
          }
          const centerIndex = hasFlower ? Math.floor(petalStart / 14) : -1;
          this.floatingPlants.push({
            x,
            z,
            rotY: this.range(0, TAU),
            scale: this.range(0.19, 0.43),
            phase: this.range(0, TAU),
            hasFlower,
            padIndex,
            veinStart: padIndex * 8,
            petalStart,
            centerIndex,
          });
        }
      }
    }

    const totalPads = this.floatingPlants.length;
    if (totalPads > 0) {
      this.lilyPadInst = new THREE.InstancedMesh(padGeometry, padMat, totalPads);
      this.lilyVeinInst = new THREE.InstancedMesh(veinGeo, padVeinMat, totalPads * 8);
      this.lilyPadInst.name = 'WillowmereLilyPads';
      this.lilyVeinInst.name = 'WillowmereLilyVeins';
      this.lilyPadInst.receiveShadow = true;
      this.decorRoot.add(this.lilyPadInst, this.lilyVeinInst);
      if (petalColorsPerInstance.length > 0) {
        this.lilyPetalInst = new THREE.InstancedMesh(this.ballGeometry, lilyPetalMat, petalColorsPerInstance.length);
        this.lilyCenterInst = new THREE.InstancedMesh(
          this.ballGeometry,
          lilyCenterMat,
          Math.floor(petalColorsPerInstance.length / 14)
        );
        this.lilyPetalInst.name = 'WillowmereLilyPetals';
        this.lilyCenterInst.name = 'WillowmereLilyCenters';
        for (let i = 0; i < petalColorsPerInstance.length; i++) {
          this.lilyPetalInst.setColorAt(i, petalColorsPerInstance[i]);
        }
        if (this.lilyPetalInst.instanceColor) this.lilyPetalInst.instanceColor.needsUpdate = true;
        this.decorRoot.add(this.lilyPetalInst, this.lilyCenterInst);
      }
      this.updateFloatingPlantInstances(0);
    }

    // Build InstancedMeshes for all static scenery categories
    for (const [cat, batch] of batches) {
      if (batch.entries.length === 0) continue;
      const mesh = new THREE.InstancedMesh(batch.geometry, batch.mat, batch.entries.length);
      mesh.name = `WillowmereBatch_${cat}`;
      batch.entries.forEach(({ matrix, color }, i) => {
        mesh.setMatrixAt(i, matrix);
        mesh.setColorAt(i, color);
      });
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      mesh.castShadow = batch.casts;
      mesh.receiveShadow = batch.receives;
      this.batchRoot.add(mesh);
    }

    // 8. Daytime dragonflies
    const dragonBody = makeMat({ color: '#284c3a', metalness: 0.2 });
    const dragonWing = makeMat({
      color: '#e3f1ce',
      transparent: true,
      opacity: 0.49,
      depthWrite: false,
      side: THREE.DoubleSide,
      roughness: 0.27,
    });
    for (let i = 0; i < 4; i++) {
      const root = new THREE.Group();
      const body = new THREE.Mesh(this.ballGeometry, dragonBody);
      body.scale.set(0.16, 0.032, 0.033);
      root.add(body);
      const wings: Array<[number, THREE.Group]> = [];
      for (const side of [-1, 1]) {
        for (const x of [-0.051, 0.025]) {
          const hinge = new THREE.Group();
          hinge.position.x = x;
          const wing = new THREE.Mesh(this.ballGeometry, dragonWing);
          wing.scale.set(0.061, 0.008, 0.123);
          wing.position.z = side * 0.105;
          hinge.add(wing);
          root.add(hinge);
          wings.push([side, hinge]);
        }
      }
      this.decorRoot.add(root);
      this.dragonflies.push({ root, wings, index: i });
    }
  }

  private buildFishGeometry(spec: SpeciesDef, kind: number): THREE.BufferGeometry {
    const P: number[] = [];
    const C: number[] = [];
    const U: number[] = [];
    const S: number[] = [];
    const indices: number[] = [];

    const vertex = (x: number, y: number, z: number, c: THREE.Color, u = 0, v = 0, skin = 0): number => {
      P.push(x, y, z);
      C.push(c.r, c.g, c.b);
      U.push(u, v);
      S.push(skin);
      return S.length - 1;
    };

    const dorsal = new THREE.Color(spec.top);
    const flank = new THREE.Color(spec.side);
    const belly = new THREE.Color(spec.belly);
    const finColor = new THREE.Color(spec.fin);
    const [start] = spec.profile[0];
    const [end] = spec.profile[spec.profile.length - 1];

    for (let i = 0; i <= 36; i++) {
      const t = i / 36;
      const x = mix(start, end, t);
      const [, ry, rz] = profileAt(spec.profile, x);
      for (let j = 0; j <= 30; j++) {
        const a = (j / 30) * TAU;
        const h = Math.cos(a);
        const y = ry * h;
        const z = rz * Math.sin(a);
        const tone =
          h > 0
            ? flank.clone().lerp(dorsal, Math.pow(h, 2.3) * 0.87)
            : flank.clone().lerp(belly, Math.pow(-h, 1.64));
        if (kind === 2) {
          const bar = Math.pow(0.5 + 0.5 * Math.cos(x * 39 - y * 6), 6);
          tone.multiplyScalar(1 - 0.37 * bar * smooth(-0.55, -0.39, x) * (1 - smooth(0.25, 0.45, x)) * smooth(-0.83, -0.19, h));
        }
        const sheen = 0.91 + 0.1 * Math.exp(-Math.pow((h - 0.27) * 2.6, 2));
        const id = vertex(x, y, z, tone.multiplyScalar(sheen), t, j / 30, (1 - smooth(0.64, 0.85, t)) * smooth(0, 0.14, t));
        if (i && j) indices.push(id - 32, id - 31, id - 1, id - 1, id - 31, id);
      }
    }

    const sheet = (
      outline: Array<[number, number, number]>,
      root: [number, number, number],
      palette: THREE.Color,
      rayCount = 7,
      stripe = false
    ) => {
      const rootTone = palette.clone().lerp(belly, 0.13);
      const origin = vertex(root[0], root[1], root[2], rootTone);
      outline.forEach(([x, y, z], i) => {
        const brightness = (i % 2 === 0 ? 0.8 : 0.67) * (stripe && i % 3 === 0 ? 0.67 : 1);
        const outer = vertex(x, y, z, palette.clone().multiplyScalar(brightness));
        if (i) indices.push(origin, outer - 1, outer);
      });
      for (let k = 0; k < rayCount; k++) {
        const f = ((k + 0.47) / rayCount) * (outline.length - 1);
        const i = Math.floor(f);
        const t = f - i;
        const endPt = outline[i].map((v, j) => mix(v, outline[i + 1][j], t)) as [number, number, number];
        const rAt = root.map((v, j) => mix(v, endPt[j], 0.12)) as [number, number, number];
        const eAt = root.map((v, j) => mix(v, endPt[j], 0.93)) as [number, number, number];
        const rayTone = palette.clone().lerp(belly, 0.25);
        for (const side of [-1, 1]) {
          const a = vertex(rAt[0], rAt[1], rAt[2] + side * 0.0024, rayTone);
          const b = vertex(eAt[0], eAt[1], eAt[2] + side * 0.0024, rayTone);
          const c = vertex(eAt[0] + 0.006, eAt[1] - 0.004, eAt[2] + side * 0.0024, rayTone);
          indices.push(a, b, c);
        }
      }
    };

    const tail = (
      kind === 2
        ? [
            [-0.56, 0.073],
            [-0.8, 0.208],
            [-0.99, 0.203],
            [-1.027, 0.125],
            [-1.036, 0.03],
            [-1.03, -0.072],
            [-0.984, -0.168],
            [-0.85, -0.174],
            [-0.56, -0.063],
          ]
        : kind === 1
          ? [
              [-0.55, 0.056],
              [-0.81, 0.197],
              [-0.965, 0.22],
              [-0.987, 0.158],
              [-0.889, 0.067],
              [-0.824, 0.005],
              [-0.9, -0.078],
              [-0.978, -0.158],
              [-0.928, -0.206],
              [-0.81, -0.157],
              [-0.55, -0.056],
            ]
          : [
              [-0.57, 0.055],
              [-0.79, 0.19],
              [-1.025, 0.291],
              [-1.05, 0.261],
              [-0.98, 0.128],
              [-0.858, 0.006],
              [-0.98, -0.151],
              [-1.01, -0.247],
              [-0.95, -0.24],
              [-0.78, -0.14],
              [-0.57, -0.05],
            ]
    ).map(([x, y]) => [x, y, 0] as [number, number, number]);

    sheet(tail, [-0.62, 0, 0], finColor, 12, kind === 2);
    sheet(
      spec.dorsal.map(([x, y]) => [x, y, 0] as [number, number, number]),
      [kind === 0 ? -0.07 : -0.14, kind === 0 ? 0.14 : 0.19, 0],
      finColor,
      kind === 0 ? 7 : 13
    );
    const anal =
      kind === 2
        ? [
            [-0.53, -0.09],
            [-0.5, -0.204],
            [-0.37, -0.272],
            [-0.22, -0.285],
            [-0.12, -0.22],
          ]
        : [
            [-0.48, -0.071],
            [-0.44, -0.173],
            [-0.34, -0.221],
            [-0.25, -0.198],
            [-0.2, -0.152],
          ];
    sheet(
      anal.map(([x, y]) => [x, y, 0] as [number, number, number]),
      [-0.34, -0.124, 0],
      finColor,
      7
    );

    for (const sign of [-1, 1]) {
      const flip = (outline: Array<[number, number, number]>) =>
        outline.map(([x, y, z]) => [x, y, z * sign] as [number, number, number]);
      sheet(
        flip([
          [0.31, -0.035, 0.09],
          [0.13, -0.105, 0.23],
          [0.003, -0.146, 0.255],
          [-0.052, -0.162, 0.23],
          [-0.013, -0.162, 0.154],
          [0.16, -0.125, 0.087],
        ]),
        [0.24, -0.061, 0.098 * sign],
        finColor,
        8
      );
      sheet(
        flip([
          [0.05, -0.13, 0.061],
          [-0.015, -0.193, 0.097],
          [-0.13, -0.26, 0.152],
          [-0.21, -0.243, 0.121],
          [-0.16, -0.171, 0.057],
        ]),
        [-0.025, -0.165, 0.075 * sign],
        finColor,
        5
      );
    }

    const detailSphere = (center: [number, number, number], radius: [number, number, number], tint: string) => {
      const pos = this.ballGeometry.attributes.position;
      const offset = S.length;
      const tone = new THREE.Color(tint);
      for (let i = 0; i < pos.count; i++) {
        vertex(
          center[0] + pos.getX(i) * radius[0],
          center[1] + pos.getY(i) * radius[1],
          center[2] + pos.getZ(i) * radius[2],
          tone
        );
      }
      const ballIndex = this.ballGeometry.index!.array;
      for (let i = 0; i < ballIndex.length; i++) indices.push(ballIndex[i] + offset);
    };

    for (const sign of [-1, 1]) {
      const eyex = kind === 0 ? 0.462 : 0.438;
      const eyey = kind === 0 ? 0.049 : 0.057;
      const z = profileAt(spec.profile, eyex)[2] * 0.92 * sign;
      detailSphere([eyex, eyey, z], [0.041, 0.036, 0.019], kind === 1 ? '#ba9e64' : '#abb082');
      detailSphere([eyex + 0.006, eyey, z + sign * 0.016], [0.024, 0.026, 0.01], '#171f1c');
      detailSphere([eyex + 0.014, eyey + 0.009, z + sign * 0.024], [0.008, 0.007, 0.003], '#e2e8d3');
      for (let i = 0; i < 13; i++) {
        const pa = i / 12;
        const x = 0.335 - 0.06 * Math.sin(pa * Math.PI) + 0.026 * (1 - pa);
        const y = mix(0.104, -0.106, pa);
        const [, ry, rz] = profileAt(spec.profile, x);
        const gz = Math.sqrt(Math.max(0.09, 1 - (y / ry) ** 2)) * rz * sign;
        const tone = flank.clone().lerp(dorsal, 0.73);
        const a = vertex(x, y, gz + sign * 0.003, tone);
        const b = vertex(x + 0.007, y, gz + sign * 0.005, tone);
        if (i) indices.push(a - 2, a, b, a - 2, b, b - 2);
      }
      detailSphere([end - 0.004, -0.015, 0.022 * sign], [0.016, 0.008, 0.023], '#555c43');
    }

    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(C, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(U, 2));
    g.setAttribute('skinMark', new THREE.Float32BufferAttribute(S, 1));
    g.setIndex(indices);
    g.computeVertexNormals();
    return g;
  }

  private createFishMaterial(wave: { value: THREE.Vector2 }): THREE.MeshStandardMaterial {
    return createWillowmereFishMaterial(wave);
  }

  private createFallbackInitialFish(): PondFishData[] {
    const fish: PondFishData[] = [];
    for (let i = 0; i < 9; i++) {
      const round = Math.floor(i / 3);
      fish.push({
        id: i + 1,
        kind: (i % 3) as 0 | 1 | 2,
        age: round === 2 ? 2 : 7 + round,
        growth: round === 2 ? 0.28 + this.random() * 0.15 : 0.66 + this.random() * 0.16,
        born: 1,
        ate: 0,
        streak: 0,
        build: this.range(0.92, 1.095),
      });
    }
    return fish;
  }

  private cruisePoint(depthBias: number): THREE.Vector3 {
    const [x, z] = willowmereXY(this.range(0, TAU), this.range(0.16, 0.88));
    const y = Math.max(willowmereHeightAt(x, z) + 0.36, -(0.25 + depthBias * 0.85 + this.range(0, 0.22)));
    return new THREE.Vector3(x, y, z);
  }

  private addFishActor(data: PondFishData, school = false): void {
    const root = new THREE.Group();
    const body = new THREE.Group();
    const wave = { value: new THREE.Vector2(this.range(0, TAU), 0.13) };
    const mat = this.createFishMaterial(wave);
    const mesh = new THREE.Mesh(this.fishModels[data.kind] ?? this.fishModels[0], mat);
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    body.add(mesh);
    root.add(body);
    this.fishRoot.add(root);

    const bias = this.range(0.05, 0.66);
    const start: [number, number, number] =
      data.born === 1 && data.id <= 9
        ? INITIAL_POSITIONS[data.id - 1]
        : school
          ? [-3.7 + this.range(-0.58, 0.55), this.range(-0.49, -0.28), -3.5 + this.range(-0.58, 0.55)]
          : (this.cruisePoint(bias).toArray() as [number, number, number]);
    root.position.fromArray(start);
    const scale = fishBodyScale(data);
    root.scale.setScalar(scale);

    const target = this.cruisePoint(bias);
    const heading = Math.atan2(target.z - start[2], target.x - start[0]) + this.range(-0.3, 0.3);
    root.rotation.y = -heading;

    this.actors.push({
      data: { ...data },
      root,
      body,
      mesh,
      mat,
      wave,
      bias,
      target,
      heading,
      scale,
      velocity: this.range(0.29, 0.52),
      vertical: 0,
      pace: this.range(0.63, 1.08),
      phase: this.range(0, TAU),
      turnHold: this.range(0, 2),
      pellet: null,
    });
  }

  private removeFishActor(actor: FishActor): void {
    if (actor.pellet) {
      actor.pellet.actor = null;
      actor.pellet = null;
    }
    this.fishRoot.remove(actor.root);
    actor.mat.dispose();
  }

  private syncFishList(serverFish: PondFishData[]): void {
    const incomingIds = new Set(serverFish.map((f) => f.id));
    // Remove harvested/missing fish
    for (let i = this.actors.length - 1; i >= 0; i--) {
      if (!incomingIds.has(this.actors[i].data.id)) {
        this.removeFishActor(this.actors[i]);
        this.actors.splice(i, 1);
      }
    }

    const byId = new Map<number, FishActor>();
    for (const actor of this.actors) {
      byId.set(actor.data.id, actor);
    }

    const hadActors = this.actors.length > 0;
    for (const f of serverFish) {
      const existing = byId.get(f.id);
      if (existing) {
        existing.data.age = f.age;
        existing.data.growth = f.growth;
        existing.data.born = f.born;
        existing.data.streak = f.streak;
        existing.data.build = f.build;
        // Preserve local ate=1 while client-to-server flush is still in flight
        if (f.ate === 1 || (!this.pendingAtePlayer.has(f.id) && !this.pendingAteAi.has(f.id))) {
          existing.data.ate = f.ate;
        }
      } else {
        this.addFishActor(f, hadActors && f.age === 0);
      }
    }
  }

  syncFromBackend(snapshot: PondSnapshot | null | undefined): void {
    if (!snapshot || !Array.isArray(snapshot.fish)) return;
    this.syncFishList(snapshot.fish);

    // Trigger 3D pellets if a new AI feed event arrived from the backend
    const lf = snapshot.last_feed;
    if (lf && lf.id && lf.id !== this.lastBackendFeedId) {
      const isFirstSync = this.lastBackendFeedId === '';
      this.lastBackendFeedId = lf.id;
      if (!isFirstSync && lf.source === 'ai' && this.pellets.length === 0) {
        this.scatterFeed(null, 'ai');
      }
    }
  }

  /**
   * Launch feed pellets visually from a world-space point (e.g. AI resident's hand on the pier).
   */
  scatterFeedFromWorldPoint(worldLaunch: THREE.Vector3 | null, source: 'player' | 'ai' = 'ai'): void {
    let launchLocal: THREE.Vector3 | null = null;
    if (worldLaunch) {
      this.group.updateMatrixWorld(true);
      this.invWorldMatrix.copy(this.group.matrixWorld).invert();
      launchLocal = worldLaunch.clone().applyMatrix4(this.invWorldMatrix);
    }
    this.scatterFeed(null, source, launchLocal);
  }

  /**
   * Scatter feed either at a clicked local water coordinate (direct=5 pellets)
   * or from the wooden pier / resident's hand (full ration = actors.length pellets).
   */
  scatterFeed(
    locationLocal: THREE.Vector3 | null = null,
    source: 'player' | 'ai' = 'player',
    customLaunchLocal: THREE.Vector3 | null = null
  ): number {
    if (this.actors.length === 0) return 0;
    const direct = locationLocal !== null;
    const center = locationLocal ?? new THREE.Vector3(3.65, 0, 1.65);
    const count = direct ? Math.min(5, this.actors.length) : this.actors.length;
    const offsets = this.range(0, TAU);

    for (let i = 0; i < count; i++) {
      const a = i * 2.39996 + offsets;
      const r = direct && i === 0 ? 0 : Math.sqrt((i + 0.38) / count) * (direct ? 1.02 : 2.05);
      const destination = new THREE.Vector3(center.x + Math.cos(a) * r, 0.042, center.z + Math.sin(a) * r * 0.79);
      const radius = willowmereRadial(destination.x, destination.z);
      if (radius > 0.943) {
        destination.x *= 0.943 / radius;
        destination.z *= 0.943 / radius;
      }
      const mesh = new THREE.Mesh(this.pelletGeo, this.pick(this.pelletMats));
      if (direct) {
        mesh.position.copy(destination);
        mesh.position.y = 0.68;
      } else if (customLaunchLocal) {
        mesh.position.copy(customLaunchLocal);
      } else {
        mesh.position.set(WILLOWMERE_PIER_LOCAL.start + 0.35, 1.15, WILLOWMERE_PIER_LOCAL.z - 0.15);
      }
      mesh.scale.set(this.range(0.73, 1.1), 0.61, this.range(0.8, 1.17));
      mesh.renderOrder = 5;
      mesh.visible = false;
      this.surfaceEffects.add(mesh);
      this.pellets.push({
        actor: null,
        destination,
        mesh,
        launch: mesh.position.clone(),
        age: -i * 0.042,
        flight: direct ? this.range(0.29, 0.43) : this.range(0.56, 0.86),
        awareness: this.range(0.13, 0.4),
        landed: false,
        direct,
        source,
      });
    }
    this.assignPellets();
    return count;
  }

  /**
   * Handle a user click on the canvas: clicking the pier opens the on-demand pond status sheet;
   * clicking pond water scatters feed right at the clicked spot.
   */
  tryHandleClick(clientX: number, clientY: number, camera: THREE.Camera, domElement: HTMLElement): 'pier' | 'water' | null {
    const rect = domElement.getBoundingClientRect();
    if (clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom) {
      return null;
    }
    const ndc = new THREE.Vector2(
      (2 * (clientX - rect.left)) / rect.width - 1,
      1 - (2 * (clientY - rect.top)) / rect.height
    );
    this.raycaster.setFromCamera(ndc, camera);

    this.group.updateMatrixWorld(true);
    this.invWorldMatrix.copy(this.group.matrixWorld).invert();
    const localRay = this.raycaster.ray.clone().applyMatrix4(this.invWorldMatrix);

    // 1. Check wooden pier + feed bucket click -> open on-demand Pond Info sheet
    if (localRay.intersectsBox(this.pierLocalBox)) {
      this.callbacks.onPierClicked?.();
      return 'pier';
    }

    // 2. Check open water surface click -> scatter feed pellets where clicked
    const hit = localRay.intersectPlane(this.localWaterPlane, new THREE.Vector3());
    if (hit && willowmereRadial(hit.x, hit.z) < 0.96) {
      this.scatterFeed(hit, 'player');
      this.callbacks.onWaterFed?.([Number(hit.x.toFixed(2)), Number(hit.z.toFixed(2))]);
      return 'water';
    }

    return null;
  }

  private wake(x: number, z: number, radius = 0.5, strength = 0.29): void {
    if (willowmereRadial(x, z) > 0.969) return;
    const mat = new THREE.MeshBasicMaterial({
      color: '#e5f6d8',
      transparent: true,
      opacity: strength,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(this.wakeGeometry, mat);
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set(x, 0.028, z);
    mesh.scale.setScalar(0.03);
    mesh.renderOrder = 4;
    this.surfaceEffects.add(mesh);
    this.wakes.push({ mesh, mat, life: 0, radius, strength });
  }

  private assignPellets(): void {
    const idle = this.actors.filter((actor) => !actor.pellet);
    for (const pellet of this.pellets) {
      if (!idle.length) break;
      if (pellet.actor) continue;
      let nearest = 0;
      for (let i = 1; i < idle.length; i++) {
        const a = idle[i];
        const b = idle[nearest];
        if (
          a.data.ate < b.data.ate ||
          (a.data.ate === b.data.ate &&
            a.root.position.distanceToSquared(pellet.destination) <
              b.root.position.distanceToSquared(pellet.destination))
        ) {
          nearest = i;
        }
      }
      const [actor] = idle.splice(nearest, 1);
      pellet.actor = actor;
      actor.pellet = pellet;
      actor.turnHold = 0;
    }
  }

  private consumePellet(pellet: PelletActor): boolean {
    const { actor, destination } = pellet;
    if (!actor) return false;
    actor.target = this.cruisePoint(actor.bias);
    actor.turnHold = this.range(0.12, 0.48);
    this.wake(destination.x, destination.z, 0.48, 0.54);
    this.wake(destination.x, destination.z, 0.31, 0.32);
    if (actor.data.ate) return false;
    actor.data.ate = 1;
    if (pellet.source === 'ai') {
      this.pendingAteAi.add(actor.data.id);
    } else {
      this.pendingAtePlayer.add(actor.data.id);
    }
    this.ateFlushTimer = 0.25;
    return true;
  }

  private updatePellets(dt: number, now: number): void {
    if (this.pellets.length === 0) return;
    let cleared = false;
    for (let i = this.pellets.length - 1; i >= 0; i--) {
      const pellet = this.pellets[i];
      pellet.age += dt;
      const t = pellet.age / pellet.flight;
      if (t < 0) continue;
      const { mesh, destination, actor } = pellet;
      mesh.visible = true;
      if (t < 1) {
        mesh.position.copy(pellet.launch).lerp(destination, t);
        if (!pellet.direct) {
          mesh.position.y += Math.sin(t * Math.PI) * (0.65 + pellet.flight * 0.47);
        }
        mesh.rotation.z = t * 4;
        continue;
      }
      if (!pellet.landed) {
        this.wake(destination.x, destination.z, 0.3, 0.46);
        pellet.landed = true;
      }
      mesh.position.copy(destination);
      mesh.position.y = 0.035 + Math.sin(now * 3 + pellet.flight * 7) * 0.009;
      let bitten = false;
      if (actor) {
        const { root, body, heading, scale } = actor;
        const pitch = body.rotation.z;
        const reach = Math.cos(pitch) * scale * 0.61;
        const mouthX = root.position.x + Math.cos(heading) * reach;
        const mouthY = root.position.y + Math.sin(pitch) * scale * 0.61;
        const mouthZ = root.position.z + Math.sin(heading) * reach;
        bitten = mouthY > -0.25 && Math.hypot(mouthX - destination.x, mouthZ - destination.z) < 0.26;
        if (bitten) this.consumePellet(pellet);
      }
      if (bitten || pellet.age > 27) {
        if (actor) actor.pellet = null;
        this.surfaceEffects.remove(mesh);
        this.pellets.splice(i, 1);
        cleared = true;
      }
    }
    if (cleared && this.pellets.length > 0) this.assignPellets();
  }

  private updateFishSwimming(dt: number, now: number): void {
    for (const fish of this.actors) {
      const { root, body, pellet, bias } = fish;
      const p = root.position;
      const seeking = Boolean(pellet && pellet.age >= pellet.awareness);
      let target = seeking && pellet ? pellet.destination : fish.target;
      let dx = target.x - p.x;
      let dz = target.z - p.z;
      let dist = Math.hypot(dx, dz);
      fish.turnHold -= dt;
      if (!seeking && dist < 0.62 && fish.turnHold <= 0) {
        fish.target = this.cruisePoint(bias);
        target = fish.target;
        dx = target.x - p.x;
        dz = target.z - p.z;
        dist = Math.hypot(dx, dz);
        fish.turnHold = this.range(0.55, 1.25);
      }
      let wanted = Math.atan2(dz, dx);
      if (!seeking) {
        wanted += 0.095 * Math.sin(now * 0.68 + fish.phase);
        const ahead = willowmereRadial(p.x + Math.cos(fish.heading) * 0.9, p.z + Math.sin(fish.heading) * 0.9);
        if (ahead > 0.94 && willowmereRadial(p.x, p.z) > 0.865) {
          wanted = Math.atan2(-p.z, -p.x);
        }
      }
      const turn = deltaAngle(fish.heading, wanted);
      const maxTurn = (seeking ? 2.78 : 1.55) * dt;
      fish.heading += clamp(turn * (seeking ? 4.1 : 2.2) * dt, -maxTurn, maxTurn);
      const targetScale = fishBodyScale(fish.data);
      fish.scale = mix(fish.scale, targetScale, damp(1.7, dt));
      root.scale.setScalar(fish.scale);

      const cruise =
        (0.52 + 0.32 * fish.pace) * mix(0.84, 1.13, fish.data.growth) + 0.105 * Math.sin(now * 0.91 + fish.phase);
      const stoppingRadius = fish.scale * 0.6;
      const approach = mix(0.35, 2.85, smooth(stoppingRadius, stoppingRadius + 2.2, dist));
      let wantedSpeed = (seeking ? approach : cruise) * (1 - 0.76 * smooth(0.22, 2.0, Math.abs(turn)));
      if (seeking && dist < stoppingRadius + 0.31) {
        wantedSpeed = clamp((dist - stoppingRadius) * 3.3, -0.62, 0.86) * (1 - smooth(0.23, 1.0, Math.abs(turn)));
      }
      fish.velocity = mix(fish.velocity, wantedSpeed, damp(seeking ? 5.5 : 2.7, dt));
      const fx = Math.cos(fish.heading);
      const fz = Math.sin(fish.heading);
      const nx = p.x + fx * fish.velocity * dt;
      const nz = p.z + fz * fish.velocity * dt;
      if (willowmereRadial(nx, nz) < 0.955) {
        p.x = nx;
        p.z = nz;
      }

      const depth = seeking ? mix(-0.51, -0.1, 1 - smooth(0.3, 2.8, dist)) : target.y;
      const floorY = willowmereHeightAt(p.x, p.z);
      const level = clamp(depth + Math.sin(now * 1.21 + fish.phase) * 0.045, floorY + 0.23, -0.075);
      const vy = clamp((level - p.y) * (seeking ? 5.6 : 1.85), -0.69, 1.18);
      fish.vertical = mix(fish.vertical, vy, damp(6, dt));
      p.y = clamp(p.y + fish.vertical * dt, floorY + 0.2, -0.07);

      root.rotation.y = -fish.heading;
      const pitch = clamp(Math.atan2(fish.vertical, 0.65 + fish.velocity), -0.43, 0.39);
      body.rotation.z = mix(body.rotation.z, pitch, damp(5, dt));
      body.rotation.x = mix(
        body.rotation.x,
        clamp(turn * 0.26, -0.5, 0.5) + 0.13 * Math.sin(now * 1.55 + fish.phase),
        damp(8, dt)
      );
      fish.wave.value.x += dt * (4.0 + fish.velocity * 5.0) * (1.09 - fish.data.growth * 0.19);
      fish.wave.value.y = mix(
        fish.wave.value.y,
        0.135 + fish.velocity * 0.11 + Math.min(Math.abs(turn), 1.5) * 0.066,
        damp(5, dt)
      );
    }
  }

  update(dt: number, env: PondEnvironmentInput): void {
    const safeDt = clamp(dt, 0, 0.06);
    this.simTime += safeDt;
    const now = this.simTime;

    // Update shared lighting, weather, and output encoding uniforms
    this.landscapeTime.value = now * (this.reducedMotion ? 0.31 : 1.0);
    this.uDaylight.value = env.daylight;
    this.uOvercast.value = env.overcast;
    this.uRainIntensity.value = env.rainIntensity;
    this.uWarmth.value = env.warmth;
    this.uSunDir.value.copy(env.sunDir).normalize();
    this.uSunColor.value.copy(env.sunColor);
    this.uSkyColor.value.copy(env.skyColor);
    this.uViewDir.value.copy(env.viewDir).normalize();
    this.uApplyOutputEncoding.value = env.postEnabled ? 0.0 : 1.0;

    // Animate fish, pellets, wakes
    this.updateFishSwimming(safeDt, now);
    this.updatePellets(safeDt, now);

    // Flush batched fish-ate confirmations to backend
    if (this.ateFlushTimer > 0) {
      this.ateFlushTimer -= safeDt;
      if (this.ateFlushTimer <= 0) {
        if (this.pendingAtePlayer.size > 0) {
          const ids = Array.from(this.pendingAtePlayer);
          this.pendingAtePlayer.clear();
          this.callbacks.onFishAte?.(ids, 'player');
        }
        if (this.pendingAteAi.size > 0) {
          const ids = Array.from(this.pendingAteAi);
          this.pendingAteAi.clear();
          this.callbacks.onFishAte?.(ids, 'ai');
        }
      }
    }

    // Subtle organic surface ripples
    if (now >= this.rippleAt) {
      const [x, z] = willowmereXY(this.range(0, TAU), this.range(0.36, 0.87));
      this.wake(x, z, this.range(0.28, 0.57), this.range(0.14, 0.28));
      this.rippleAt = now + this.range(1.1, 2.7);
    }

    // Sway cattails, bob lily pads, flutter dragonflies (GPU instanced!)
    this.updateCattailInstances(now);
    this.updateFloatingPlantInstances(now);
    const showDragonflies =
      !this.reducedMotion && env.nightFactor < 0.35 && env.rainIntensity < 0.35 && this.quality !== 'low';
    for (const { root, wings, index } of this.dragonflies) {
      root.visible = showDragonflies;
      if (!showDragonflies) continue;
      const t = now * (0.48 + index * 0.073) + index * 2.76;
      const xc = index < 2 ? -5.3 : 5.8;
      const zc = index % 2 === 0 ? 3.9 : -3.8;
      root.position.set(xc + Math.cos(t) * 1.82, 0.64 + Math.sin(t * 2.24) * 0.29, zc + Math.sin(t * 1.04) * 1.6);
      root.rotation.y = -Math.atan2(Math.cos(t * 1.04) * 1.59, -Math.sin(t) * 1.82);
      for (const [sign, wing] of wings) {
        wing.rotation.x = sign * Math.sin(now * 56 + index) * 0.86;
      }
    }

    for (let i = this.wakes.length - 1; i >= 0; i--) {
      const ring = this.wakes[i];
      ring.life += safeDt;
      const t = ring.life / 1.25;
      ring.mat.opacity = ring.strength * (1 - t) * (1 - t);
      ring.mesh.scale.setScalar(ring.radius * (0.11 + t * 0.89));
      if (t >= 1) {
        this.surfaceEffects.remove(ring.mesh);
        ring.mat.dispose();
        this.wakes.splice(i, 1);
      }
    }
  }

  private updateCattailInstances(now: number): void {
    if (!this.cattailStalkInst || !this.cattailHeadInst || !this.cattailTipInst) return;
    const d = this.animDummy;
    const sub = this.animSubDummy;
    for (const c of this.cattails) {
      d.position.set(c.x, c.y, c.z);
      d.rotation.set(0, 0, c.tilt + 0.051 * Math.sin(now * 1.35 + c.phase));
      d.scale.set(1, 1, 1);
      d.updateMatrix();

      sub.position.set(0, c.h * 0.5, 0);
      sub.rotation.set(0, 0, 0);
      sub.scale.set(1, c.h, 1);
      sub.updateMatrix();
      this.animMat.multiplyMatrices(d.matrix, sub.matrix);
      this.cattailStalkInst.setMatrixAt(c.index, this.animMat);

      sub.position.set(0, c.h - 0.09, 0);
      sub.scale.set(1, 1, 1);
      sub.updateMatrix();
      this.animMat.multiplyMatrices(d.matrix, sub.matrix);
      this.cattailHeadInst.setMatrixAt(c.index, this.animMat);

      sub.position.set(0, c.h + 0.12, 0);
      sub.updateMatrix();
      this.animMat.multiplyMatrices(d.matrix, sub.matrix);
      this.cattailTipInst.setMatrixAt(c.index, this.animMat);
    }
    this.cattailStalkInst.instanceMatrix.needsUpdate = true;
    this.cattailHeadInst.instanceMatrix.needsUpdate = true;
    this.cattailTipInst.instanceMatrix.needsUpdate = true;
  }

  private updateFloatingPlantInstances(now: number): void {
    if (!this.lilyPadInst || !this.lilyVeinInst) return;
    const d = this.animDummy;
    for (const fp of this.floatingPlants) {
      d.position.set(fp.x, 0.035 + 0.015 * Math.sin(now * 1.4 + fp.phase), fp.z);
      d.rotation.set(
        0.031 * Math.sin(now * 0.95 + fp.phase),
        fp.rotY,
        0.037 * Math.cos(now * 0.84 + fp.phase)
      );
      d.scale.setScalar(fp.scale);
      d.updateMatrix();
      this.lilyPadInst.setMatrixAt(fp.padIndex, d.matrix);
      for (let v = 0; v < 8; v++) {
        this.animMat.multiplyMatrices(d.matrix, this.veinLocalMats[v]);
        this.lilyVeinInst.setMatrixAt(fp.veinStart + v, this.animMat);
      }
      if (fp.hasFlower && this.lilyPetalInst && this.lilyCenterInst) {
        for (let p = 0; p < 14; p++) {
          this.animMat.multiplyMatrices(d.matrix, this.petalLocalMats[p]);
          this.lilyPetalInst.setMatrixAt(fp.petalStart + p, this.animMat);
        }
        this.animMat.multiplyMatrices(d.matrix, this.centerLocalMat);
        this.lilyCenterInst.setMatrixAt(fp.centerIndex, this.animMat);
      }
    }
    this.lilyPadInst.instanceMatrix.needsUpdate = true;
    this.lilyVeinInst.instanceMatrix.needsUpdate = true;
    if (this.lilyPetalInst) this.lilyPetalInst.instanceMatrix.needsUpdate = true;
    if (this.lilyCenterInst) this.lilyCenterInst.instanceMatrix.needsUpdate = true;
  }

  /**
   * Renders offscreen planar water reflection using the main scene, main renderer,
   * and a mirrored camera synced to either the manor's OrthographicCamera or the
   * main-menu / crane-shot PerspectiveCamera.
   */
  renderReflection(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    mainCamera: THREE.OrthographicCamera | THREE.PerspectiveCamera,
    lookTarget: THREE.Vector3,
    extraHidden: THREE.Object3D[] = []
  ): void {
    const isPersp = (mainCamera as THREE.PerspectiveCamera).isPerspectiveCamera === true;
    const cameraModeChanged = this.lastReflectWasPersp !== isPersp;
    // Stagger planar reflection updates onto non-shadow frames (stride 6/8/10, offset 1)
    // so reflection NEVER collides with directional shadow-map updates (interval 3/4/6 on offset 0)!
    // Force an immediate update when switching camera projection mode so reflections never lag.
    const stride = this.quality === 'high' ? 6 : this.quality === 'medium' ? 8 : 10;
    const frameTick = this.reflectFrame++;
    if (!cameraModeChanged && frameTick % stride !== 1) return;
    this.lastReflectWasPersp = isPersp;

    const waterY = WILLOWMERE_TRANSFORM.waterY;
    let cam: THREE.OrthographicCamera | THREE.PerspectiveCamera;
    if (isPersp) {
      const pMain = mainCamera as THREE.PerspectiveCamera;
      const pCam = this.reflectionPerspCamera;
      pCam.fov = pMain.fov;
      pCam.aspect = pMain.aspect;
      pCam.near = pMain.near;
      pCam.far = pMain.far;
      pCam.zoom = pMain.zoom;
      pCam.position.set(pMain.position.x, 2 * waterY - pMain.position.y, pMain.position.z);
      pCam.up.set(pMain.up.x, -pMain.up.y, pMain.up.z);
      pCam.lookAt(lookTarget.x, 2 * waterY - lookTarget.y, lookTarget.z);
      pCam.updateProjectionMatrix();
      pCam.updateMatrixWorld(true);
      cam = pCam;
    } else {
      const oMain = mainCamera as THREE.OrthographicCamera;
      const oCam = this.reflectionCamera;
      oCam.left = oMain.left;
      oCam.right = oMain.right;
      oCam.top = oMain.top;
      oCam.bottom = oMain.bottom;
      oCam.near = oMain.near;
      oCam.far = oMain.far;
      oCam.zoom = oMain.zoom;
      oCam.position.set(oMain.position.x, 2 * waterY - oMain.position.y, oMain.position.z);
      oCam.up.set(oMain.up.x, -oMain.up.y, oMain.up.z);
      oCam.lookAt(lookTarget.x, 2 * waterY - lookTarget.y, lookTarget.z);
      oCam.updateProjectionMatrix();
      oCam.updateMatrixWorld(true);
      cam = oCam;
    }
    this.mirrorMatrix.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);

    const prevWaterVis = this.waterMesh.visible;
    const prevFxVis = this.surfaceEffects.visible;
    const prevFishVis = this.fishRoot.visible;
    const prevHiddenVis = extraHidden.map((o) => o.visible);
    this.waterMesh.visible = false;
    this.surfaceEffects.visible = false;
    this.fishRoot.visible = false;
    for (const obj of extraHidden) obj.visible = false;

    const prevAutoShadow = renderer.shadowMap.autoUpdate;
    const prevClipPlanes = renderer.clippingPlanes;
    const prevTarget = renderer.getRenderTarget();

    this.localLights.setReflectionPassMode(true);
    try {
      renderer.shadowMap.autoUpdate = false;
      renderer.clippingPlanes = [this.mirrorClip];
      renderer.setRenderTarget(this.reflectionTarget);
      renderer.clear();
      renderer.render(scene, cam);
    } finally {
      this.localLights.setReflectionPassMode(false);
      renderer.setRenderTarget(prevTarget);
      renderer.clippingPlanes = prevClipPlanes;
      renderer.shadowMap.autoUpdate = prevAutoShadow;

      this.waterMesh.visible = prevWaterVis;
      this.surfaceEffects.visible = prevFxVis;
      this.fishRoot.visible = prevFishVis;
      for (let i = 0; i < extraHidden.length; i++) extraHidden[i].visible = prevHiddenVis[i];
    }
  }

  getDiagnostics(): {
    fishCount: number;
    activePellets: number;
    activeWakes: number;
    fishPositions: Array<{ id: number; kind: number; r: number; y: number; scale: number; ate: number }>;
  } {
    return {
      fishCount: this.actors.length,
      activePellets: this.pellets.length,
      activeWakes: this.wakes.length,
      fishPositions: this.actors.map((a) => ({
        id: a.data.id,
        kind: a.data.kind,
        r: Number(willowmereRadial(a.root.position.x, a.root.position.z).toFixed(3)),
        y: Number(a.root.position.y.toFixed(3)),
        scale: Number(a.scale.toFixed(3)),
        ate: a.data.ate,
      })),
    };
  }

  dispose(): void {
    this.reflectionTarget.dispose();
    for (const actor of this.actors) {
      actor.mat.dispose();
    }
    this.actors.length = 0;
    for (const w of this.wakes) {
      w.mat.dispose();
    }
    this.wakes.length = 0;
    for (const d of this.disposables) {
      d.dispose();
    }
    this.disposables.length = 0;
  }
}
