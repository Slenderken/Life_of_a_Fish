import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { EstateAssets } from './EstateAssets';
import { attachLocalLightsToMaterial } from '../environment/LocalLightSystem';
import { QualityLevel } from '../types/world';

// Exact fireplace & hearthside architectural datums measured from Estate.glb (in layout units, 1 unit = 0.01 m)
const FLOOR_Y = 48.54;
const HEARTH_TOP_Y = 55.65;
const FIREBOX_BACK_X = 120.25;
const FIREBOX_FRONT_X = 130.7;
const FIREBOX_CENTER_Z = -300.5;
const FIREBOX_MIN_Z = -318.6;
const FIREBOX_MAX_Z = -282.4;
const FIREBOX_LINTEL_Y = 96.4;

// Hearthside firewood pile alcove (right / -Z side of stone fireplace, cleanly between hearth Z=-335.3 and loft post Z=-358.1)
const PILE_CENTER_Z = -346.4;
const PILE_BACK_X = 117.6;

type SplitKind = 'wedge' | 'half' | 'chunk' | 'round';

interface SplitLogSpec {
  seed: number;
  kind: SplitKind;
  radius: number;
  length: number;
  spanRad?: number;
  taper?: number;
  bowY?: number;
  bowZ?: number;
  roll: number;
  pitch: number;
  yaw: number;
  colorShift: number; // -0.15 .. +0.15 per-log wood tone variation
}

interface BuiltLogParts {
  bark: THREE.BufferGeometry;
  split: THREE.BufferGeometry;
  cap: THREE.BufferGeometry;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
}

export interface HearthFlickerState {
  intensity: number; // ~0.78 .. 1.22 organic non-repeating flicker multiplier
  colorTemp: number; // 0 (deep amber-orange) .. 1 (bright golden-yellow flare)
  offsetX: number; // subtle world-meter jitter synced to flame sway
  offsetY: number;
  offsetZ: number;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function valueNoise2D(x: number, y: number, seed: number): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const xf = x - xi;
  const yf = y - yi;
  const u = xf * xf * (3 - 2 * xf);
  const v = yf * yf * (3 - 2 * yf);
  const hash = (ix: number, iy: number): number => {
    let h = Math.imul(ix, 374761393) ^ Math.imul(iy, 668265263) ^ Math.imul(seed, 1442695041);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  };
  const a = hash(xi, yi);
  const b = hash(xi + 1, yi);
  const c = hash(xi, yi + 1);
  const d = hash(xi + 1, yi + 1);
  return (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v;
}

function fbm2D(x: number, y: number, seed: number, octaves = 4): number {
  let sum = 0;
  let amp = 0.5;
  let freq = 1.0;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += amp * valueNoise2D(x * freq, y * freq, seed + i * 97);
    norm += amp;
    amp *= 0.5;
    freq *= 2.07;
  }
  return sum / norm;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
}

/**
 * Bake procedural PBR texture pair (sRGB albedo + linear bump) on an offscreen canvas.
 */
function makeTexturePair(
  size: number,
  anisotropy: number,
  repeatWrap: boolean,
  fill: (x: number, y: number, u: number, v: number) => [number, number, number, number]
): { map: THREE.CanvasTexture; bumpMap: THREE.CanvasTexture } {
  const colCanvas = document.createElement('canvas');
  colCanvas.width = size;
  colCanvas.height = size;
  const colCtx = colCanvas.getContext('2d')!;
  const colImg = colCtx.createImageData(size, size);

  const bumpCanvas = document.createElement('canvas');
  bumpCanvas.width = size;
  bumpCanvas.height = size;
  const bumpCtx = bumpCanvas.getContext('2d')!;
  const bumpImg = bumpCtx.createImageData(size, size);

  const cd = colImg.data;
  const bd = bumpImg.data;
  for (let y = 0; y < size; y++) {
    const v = y / (size - 1);
    for (let x = 0; x < size; x++) {
      const u = x / (size - 1);
      const [r, g, b, h] = fill(x, y, u, v);
      const idx = (y * size + x) * 4;
      cd[idx] = Math.round(clamp01(r) * 255);
      cd[idx + 1] = Math.round(clamp01(g) * 255);
      cd[idx + 2] = Math.round(clamp01(b) * 255);
      cd[idx + 3] = 255;

      const bh = Math.round(clamp01(h) * 255);
      bd[idx] = bh;
      bd[idx + 1] = bh;
      bd[idx + 2] = bh;
      bd[idx + 3] = 255;
    }
  }
  colCtx.putImageData(colImg, 0, 0);
  bumpCtx.putImageData(bumpImg, 0, 0);

  const map = new THREE.CanvasTexture(colCanvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = anisotropy;
  map.wrapS = repeatWrap ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  map.wrapT = repeatWrap ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  map.needsUpdate = true;

  const bumpMap = new THREE.CanvasTexture(bumpCanvas);
  bumpMap.colorSpace = THREE.NoColorSpace;
  bumpMap.anisotropy = anisotropy;
  bumpMap.wrapS = map.wrapS;
  bumpMap.wrapT = map.wrapT;
  bumpMap.needsUpdate = true;

  return { map, bumpMap };
}

/**
 * Generates a single hand-split firewood log with 3 distinct material sub-meshes:
 * - bark (outer curved furrowed arc)
 * - split (cleaved flat/wavy inner wood faces)
 * - cap (front & back cut ends with pith-centered growth rings)
 */
function buildSplitLog(spec: SplitLogSpec): BuiltLogParts {
  const rng = mulberry32(spec.seed);
  const R = spec.radius;
  const L = spec.length;
  const taper = spec.taper ?? (rng() - 0.5) * 0.14;
  const bowY = spec.bowY ?? (rng() - 0.5) * 0.42;
  const bowZ = spec.bowZ ?? (rng() - 0.5) * 0.42;

  interface Pt2 {
    z: number;
    y: number;
    barkNext: boolean;
  }
  const profile: Pt2[] = [];

  const barkRadiusAt = (ang: number): number => {
    const n1 = Math.sin(ang * 3.0 + spec.seed * 0.17) * 0.055;
    const n2 = Math.cos(ang * 7.0 + spec.seed * 0.41) * 0.035;
    const n3 = Math.sin(ang * 13.0 + spec.seed * 0.73) * 0.018;
    return R * (1.0 + n1 + n2 + n3);
  };

  if (spec.kind === 'round') {
    const segs = 14;
    const ovalZ = 0.90 + rng() * 0.20;
    const ovalY = 0.90 + rng() * 0.20;
    for (let i = 0; i < segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      const rad = barkRadiusAt(a);
      profile.push({ z: Math.cos(a) * rad * ovalZ, y: Math.sin(a) * rad * ovalY, barkNext: true });
    }
  } else if (spec.kind === 'half') {
    const span = spec.spanRad ?? lerp(2.7, 3.3, rng());
    const startA = -span * 0.5;
    const barkSegs = 9;
    for (let i = 0; i <= barkSegs; i++) {
      const a = startA + (i / barkSegs) * span;
      const rad = barkRadiusAt(a);
      profile.push({ z: Math.cos(a) * rad, y: Math.sin(a) * rad, barkNext: i < barkSegs });
    }
    const pEnd = profile[profile.length - 1];
    const pStart = profile[0];
    const splitDepthOffset = (rng() - 0.45) * R * 0.22;
    const midChordCount = 3;
    for (let i = 1; i <= midChordCount; i++) {
      const t = i / (midChordCount + 1);
      const wave = (rng() - 0.5) * R * 0.11 + Math.sin(t * Math.PI) * splitDepthOffset;
      const mz = lerp(pEnd.z, pStart.z, t) + wave;
      const my = lerp(pEnd.y, pStart.y, t) + (rng() - 0.5) * R * 0.08;
      profile.push({ z: mz, y: my, barkNext: false });
    }
  } else if (spec.kind === 'chunk') {
    const span = spec.spanRad ?? lerp(1.5, 2.15, rng());
    const startA = -span * 0.5;
    const barkSegs = 7;
    for (let i = 0; i <= barkSegs; i++) {
      const a = startA + (i / barkSegs) * span;
      const rad = barkRadiusAt(a);
      profile.push({ z: Math.cos(a) * rad, y: Math.sin(a) * rad, barkNext: i < barkSegs });
    }
    const innerR = R * lerp(0.16, 0.34, rng());
    const endA = startA + span;
    const innerEndA = endA - 0.12;
    const innerStartA = startA + 0.12;
    const pEnd = profile[profile.length - 1];
    const iEndZ = Math.cos(innerEndA) * innerR;
    const iEndY = Math.sin(innerEndA) * innerR;
    profile.push({
      z: lerp(pEnd.z, iEndZ, 0.5) + (rng() - 0.5) * R * 0.07,
      y: lerp(pEnd.y, iEndY, 0.5) + (rng() - 0.5) * R * 0.07,
      barkNext: false,
    });
    profile.push({ z: iEndZ, y: iEndY, barkNext: false });
    const iStartZ = Math.cos(innerStartA) * innerR;
    const iStartY = Math.sin(innerStartA) * innerR;
    profile.push({ z: iStartZ, y: iStartY, barkNext: false });
    const pStart = profile[0];
    profile.push({
      z: lerp(iStartZ, pStart.z, 0.5) + (rng() - 0.5) * R * 0.07,
      y: lerp(iStartY, pStart.y, 0.5) + (rng() - 0.5) * R * 0.07,
      barkNext: false,
    });
  } else {
    const span = spec.spanRad ?? lerp(1.15, 1.95, rng());
    const startA = -span * 0.5;
    const barkSegs = 7;
    for (let i = 0; i <= barkSegs; i++) {
      const a = startA + (i / barkSegs) * span;
      const rad = barkRadiusAt(a);
      profile.push({ z: Math.cos(a) * rad, y: Math.sin(a) * rad, barkNext: i < barkSegs });
    }
    const apexShiftZ = (rng() - 0.35) * R * 0.15;
    const apexShiftY = (rng() - 0.5) * R * 0.14;
    const bevel = R * 0.09;
    const pEnd = profile[profile.length - 1];
    const pStart = profile[0];
    const dEndZ = apexShiftZ - pEnd.z;
    const dEndY = apexShiftY - pEnd.y;
    const dEndLen = Math.hypot(dEndZ, dEndY) || 1;
    profile.push({
      z: lerp(pEnd.z, apexShiftZ, 0.52) + (rng() - 0.5) * R * 0.08,
      y: lerp(pEnd.y, apexShiftY, 0.52) + (rng() - 0.5) * R * 0.08,
      barkNext: false,
    });
    profile.push({
      z: apexShiftZ - (dEndZ / dEndLen) * bevel,
      y: apexShiftY - (dEndY / dEndLen) * bevel,
      barkNext: false,
    });
    const dStartZ = apexShiftZ - pStart.z;
    const dStartY = apexShiftY - pStart.y;
    const dStartLen = Math.hypot(dStartZ, dStartY) || 1;
    profile.push({
      z: apexShiftZ - (dStartZ / dStartLen) * bevel,
      y: apexShiftY - (dStartY / dStartLen) * bevel,
      barkNext: false,
    });
    profile.push({
      z: lerp(apexShiftZ, pStart.z, 0.48) + (rng() - 0.5) * R * 0.08,
      y: lerp(apexShiftY, pStart.y, 0.48) + (rng() - 0.5) * R * 0.08,
      barkNext: false,
    });
  }

  let cx = 0;
  let cy = 0;
  for (const p of profile) {
    cx += p.z;
    cy += p.y;
  }
  cx /= profile.length;
  cy /= profile.length;

  const rotMat = new THREE.Matrix4().makeRotationFromEuler(
    new THREE.Euler(spec.roll, spec.yaw, spec.pitch, 'YXZ')
  );

  const slices = 5;
  const endTiltFront = (rng() - 0.5) * 0.07;
  const endTiltBack = (rng() - 0.5) * 0.07;
  const twistTotal = (rng() - 0.5) * 0.14;

  const rings: Array<Array<THREE.Vector3>> = [];
  for (let s = 0; s <= slices; s++) {
    const t = s / slices;
    const xBase = (t - 0.5) * L;
    const sc = 1.0 + taper * (t - 0.5);
    const bY = Math.sin(t * Math.PI) * bowY;
    const bZ = Math.sin(t * Math.PI) * bowZ;
    const tw = (t - 0.5) * twistTotal;
    const ct = Math.cos(tw);
    const st = Math.sin(tw);
    const ring: THREE.Vector3[] = [];
    for (let i = 0; i < profile.length; i++) {
      const pz = (profile[i].z - cx) * sc;
      const py = (profile[i].y - cy) * sc;
      const furrow = profile[i].barkNext
        ? (valueNoise2D(t * 4.5, i * 1.3, spec.seed) - 0.5) * R * 0.08
        : (valueNoise2D(t * 3.0, i * 1.1, spec.seed + 31) - 0.5) * R * 0.03;
      const rz = pz * ct - py * st + bZ + furrow;
      const ry = pz * st + py * ct + bY + furrow * 0.6;
      const endTilt = lerp(endTiltBack, endTiltFront, t);
      const rx = xBase + rz * endTilt;
      ring.push(new THREE.Vector3(rx, ry, rz).applyMatrix4(rotMat));
    }
    rings.push(ring);
  }

  const tone = 1.0 + spec.colorShift;
  const colR = clamp01(tone * (1.0 + (rng() - 0.5) * 0.08));
  const colG = clamp01(tone * (1.0 + (rng() - 0.5) * 0.07));
  const colB = clamp01(tone * (1.0 + (rng() - 0.5) * 0.06));

  interface GeoAccum {
    pos: number[];
    uv: number[];
    col: number[];
  }
  const makeAccum = (): GeoAccum => ({ pos: [], uv: [], col: [] });
  const barkAcc = makeAccum();
  const splitAcc = makeAccum();
  const capAcc = makeAccum();

  const pushTri = (
    acc: GeoAccum,
    a: THREE.Vector3,
    b: THREE.Vector3,
    c: THREE.Vector3,
    ua: [number, number],
    ub: [number, number],
    uc: [number, number],
    shade = 1.0
  ) => {
    acc.pos.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
    acc.uv.push(ua[0], ua[1], ub[0], ub[1], uc[0], uc[1]);
    const r = clamp01(colR * shade);
    const g = clamp01(colG * shade);
    const bl = clamp01(colB * shade);
    acc.col.push(r, g, bl, r, g, bl, r, g, bl);
  };

  const n = profile.length;
  const uvOffsetU = rng();
  const uvOffsetV = rng();
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const isBark = profile[i].barkNext;
    const acc = isBark ? barkAcc : splitAcc;
    const edgeLen = Math.hypot(profile[j].z - profile[i].z, profile[j].y - profile[i].y);
    const v0 = uvOffsetV + (i / n) * 1.1;
    const v1 = v0 + Math.max(0.08, edgeLen / (R * 3.4));

    for (let s = 0; s < slices; s++) {
      const u0 = uvOffsetU + (s / slices) * (L / 13.0);
      const u1 = uvOffsetU + ((s + 1) / slices) * (L / 13.0);
      const p00 = rings[s][i];
      const p10 = rings[s + 1][i];
      const p11 = rings[s + 1][j];
      const p01 = rings[s][j];
      pushTri(acc, p00, p10, p11, [u0, v0], [u1, v0], [u1, v1], 1.0);
      pushTri(acc, p00, p11, p01, [u0, v0], [u1, v1], [u0, v1], 1.0);
    }
  }

  const uvScale = 0.44 / Math.max(R, 0.5);
  const uvForProfileIdx = (idx: number): [number, number] => [
    0.5 + profile[idx].z * uvScale,
    0.5 + profile[idx].y * uvScale,
  ];
  const centerUv: [number, number] = [0.5 + cx * uvScale, 0.5 + cy * uvScale];

  const frontRing = rings[slices];
  const frontCenter = new THREE.Vector3();
  for (const v of frontRing) frontCenter.add(v);
  frontCenter.divideScalar(n);

  const backRing = rings[0];
  const backCenter = new THREE.Vector3();
  for (const v of backRing) backCenter.add(v);
  backCenter.divideScalar(n);

  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const uvi = uvForProfileIdx(i);
    const uvj = uvForProfileIdx(j);
    pushTri(capAcc, frontCenter, frontRing[j], frontRing[i], centerUv, uvj, uvi, 1.04);
    pushTri(capAcc, backCenter, backRing[i], backRing[j], centerUv, uvi, uvj, 0.90);
  }

  const finalize = (acc: GeoAccum): THREE.BufferGeometry => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(acc.pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(acc.uv, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(acc.col, 3));
    g.computeVertexNormals();
    return g;
  };

  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const ring of rings) {
    for (const v of ring) {
      if (v.y < minY) minY = v.y;
      if (v.y > maxY) maxY = v.y;
      if (v.z < minZ) minZ = v.z;
      if (v.z > maxZ) maxZ = v.z;
    }
  }

  return {
    bark: finalize(barkAcc),
    split: finalize(splitAcc),
    cap: finalize(capAcc),
    minY,
    maxY,
    minZ,
    maxZ,
  };
}

function mergeOrEmpty(geos: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const valid = geos.filter((g) => g.attributes.position && g.attributes.position.count > 0);
  if (valid.length === 0) {
    const empty = new THREE.BufferGeometry();
    empty.setAttribute('position', new THREE.Float32BufferAttribute([], 3));
    empty.setAttribute('normal', new THREE.Float32BufferAttribute([], 3));
    empty.setAttribute('uv', new THREE.Float32BufferAttribute([], 2));
    empty.setAttribute('color', new THREE.Float32BufferAttribute([], 3));
    return empty;
  }
  const merged = mergeGeometries(valid, false);
  for (const g of valid) g.dispose();
  return merged;
}

/**
 * Complete cozy wood-burning fireplace & hand-stacked hearthside firewood pile:
 *  - Compact triangular stack of 16 chunky, uniquely sculpted split logs beside the stone fireplace
 *  - Deep soot-blackened masonry firebox interior catching genuine internal flame-core bounce light
 *  - Sculpted dark wood-ash mound & molten pulsing ember coal bed + 26 3D charred ember chunks
 *  - 6 chunky angled, leaning & overlapping split burning logs with active alligator-char & glowing fissures
 *  - Multi-layer sculpted 3D organic flame tongues (vivid yellow-white core -> rich fire orange -> deep red tips)
 *  - Swirling convective rising sparks & subtle flue heat wisps
 *  - Zero-alloc per-frame update exposing synchronized hearth flicker to LightingAndPost
 */
export class ManorFireplace {
  readonly group = new THREE.Group();
  readonly flickerState: HearthFlickerState = {
    intensity: 1.0,
    colorTemp: 0.5,
    offsetX: 0,
    offsetY: 0,
    offsetZ: 0,
  };

  private readonly assets: EstateAssets;
  private readonly disposables: Array<{ dispose: () => void }> = [];

  private readonly firewoodCoreGroup = new THREE.Group();
  private readonly firewoodExtraGroup = new THREE.Group();

  // Shared live shader uniforms updated per frame (zero allocations)
  private readonly uTime = { value: 0 };
  private readonly uFirePower = { value: 1.0 };
  private readonly uEmberPower = { value: 1.0 };
  private readonly uFlicker = { value: 1.0 };
  private readonly uEmberPulse = { value: 1.0 };
  private readonly uFireLightPos = { value: new THREE.Vector3() };

  private flamePrimaryMesh!: THREE.Mesh;
  private flameAdditiveMesh!: THREE.Mesh;
  private qualityAllowsWisps = true;

  // Spark particle pool
  private readonly sparkMesh: THREE.InstancedMesh;
  private readonly sparkCount = 34;
  private activeSparkCount = 34;
  private readonly sparkSeeds: Array<{
    phase: number;
    speed: number;
    baseX: number;
    baseZ: number;
    swirlAmp: number;
    swirlFreq: number;
    driftX: number;
    driftZ: number;
    size: number;
    maxRise: number;
  }> = [];
  private readonly sparkDummy = new THREE.Object3D();
  private readonly sparkColor = new THREE.Color();
  private readonly sparkColHot = new THREE.Color('#fff4b8');
  private readonly sparkColMid = new THREE.Color('#ff7210');
  private readonly sparkColCool = new THREE.Color('#a81a02');

  // Subtle flue wisps
  private readonly wispMesh: THREE.InstancedMesh;
  private readonly wispCount = 5;
  private readonly wispDummy = new THREE.Object3D();

  private readonly barkMat: THREE.MeshStandardMaterial;
  private readonly splitMat: THREE.MeshStandardMaterial;
  private readonly capMat: THREE.MeshStandardMaterial;

  constructor(assets: EstateAssets, renderer: THREE.WebGLRenderer) {
    this.assets = assets;
    this.group.name = 'ManorFireplaceSystem';
    this.group.position.copy(assets.origin);

    const u = assets.unit;
    this.uFireLightPos.value.set(
      (FIREBOX_BACK_X + 6.8) * u,
      (HEARTH_TOP_Y + 9.2) * u,
      FIREBOX_CENTER_Z * u
    );

    const aniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());

    // 1. Bake procedural PBR wood, bark, end-grain, dark soot firebrick & ash textures once
    const barkTex = this.createBarkTextures(aniso);
    const splitTex = this.createSplitWoodTextures(aniso);
    const capTex = this.createEndGrainTextures(aniso);
    const sootTex = this.createSootBrickTextures(aniso);
    const ashTex = this.createAshBedTextures(aniso);

    // 2. Dry firewood pile PBR materials (receives spatially-culled cabin LocalLightSystem!)
    this.barkMat = new THREE.MeshStandardMaterial({
      map: barkTex.map,
      bumpMap: barkTex.bumpMap,
      bumpScale: 0.011,
      roughness: 0.94,
      metalness: 0.0,
      vertexColors: true,
      envMapIntensity: 0.34,
    });
    attachLocalLightsToMaterial(this.barkMat, assets.localLights, 'fp-bark-v2');

    this.splitMat = new THREE.MeshStandardMaterial({
      map: splitTex.map,
      bumpMap: splitTex.bumpMap,
      bumpScale: 0.0045,
      roughness: 0.82,
      metalness: 0.0,
      vertexColors: true,
      envMapIntensity: 0.38,
    });
    attachLocalLightsToMaterial(this.splitMat, assets.localLights, 'fp-split-v2');

    this.capMat = new THREE.MeshStandardMaterial({
      map: capTex.map,
      bumpMap: capTex.bumpMap,
      bumpScale: 0.005,
      roughness: 0.84,
      metalness: 0.0,
      vertexColors: true,
      envMapIntensity: 0.36,
    });
    attachLocalLightsToMaterial(this.capMat, assets.localLights, 'fp-cap-v2');
    this.disposables.push(this.barkMat, this.splitMat, this.capMat);

    // 3. Build hand-stacked triangular firewood pile beside the fireplace (Reference Image 1)
    this.buildFirewoodPile();

    // 4. Build deep soot-lined firebox interior, dark ash & glowing ember bed + 3D coals (Reference Image 2)
    this.buildFireboxInteriorAndAshBed(sootTex, ashTex);

    // 5. Build 6 chunky actively burning split logs with alligator-char & glowing ember fissures
    this.buildBurningLogs(barkTex, splitTex, capTex);

    // 6. Build multi-layered 3D sculpted organic flame tongues (vivid orange/gold/yellow-white)
    this.buildOrganicFlames();

    // 7. Build rising convective sparks & subtle dark flue heat wisps
    const { sparks, wisps } = this.buildSparksAndWisps();
    this.sparkMesh = sparks;
    this.wispMesh = wisps;
  }

  private createBarkTextures(aniso: number) {
    // Organic broken furrowed oak bark (warped ridged FBM, ZERO regular zebra stripes!)
    const pair = makeTexturePair(256, aniso, true, (_x, _y, u, v) => {
      const warpU = fbm2D(u * 5.0, v * 5.0, 17, 3) * 0.35;
      const warpV = fbm2D(u * 4.0 + 3.1, v * 7.0, 41, 3) * 0.28;
      // Broken plates elongated along u (log length)
      const nPlate = fbm2D((u + warpU) * 5.5, (v + warpV) * 16.0, 61, 4);
      const nCrack = Math.abs(fbm2D((u + warpU * 0.7) * 9.0, (v + warpV) * 26.0, 89, 3) - 0.5) * 2.0;
      const micro = fbm2D(u * 24.0, v * 32.0, 113, 3);
      const crevice = smoothstep(0.14, 0.56, nCrack);
      const h = clamp01(nPlate * 0.55 + crevice * 0.30 + micro * 0.15);
      // Weathered grey-brown oak bark ridges + deep umber bark fissures (matching Ref 1!)
      const ashy = smoothstep(0.60, 0.88, nPlate) * crevice;
      const r = lerp(0.13, 0.34, h) + ashy * 0.10;
      const g = lerp(0.10, 0.28, h) + ashy * 0.09;
      const b = lerp(0.075, 0.22, h) + ashy * 0.08;
      return [r, g, b, h];
    });
    this.disposables.push(pair.map, pair.bumpMap);
    return pair;
  }

  private createSplitWoodTextures(aniso: number) {
    const pair = makeTexturePair(256, aniso, true, (_x, _y, u, v) => {
      // Bright, warm freshly-split blonde/oatmeal/honey heartwood with fine wood fibers (Ref 1!)
      const warp = fbm2D(u * 3.0, v * 5.5, 103, 3) * 1.1;
      const fibers = fbm2D(u * 5.0, v * 38.0 + warp, 127, 4);
      const broad = fbm2D(u * 2.0, v * 8.0, 151, 3);
      const streak = smoothstep(0.22, 0.82, fibers);
      const h = clamp01(streak * 0.58 + broad * 0.42);
      const r = lerp(0.66, 0.88, h) * lerp(0.93, 1.05, broad);
      const g = lerp(0.49, 0.72, h) * lerp(0.91, 1.04, broad);
      const b = lerp(0.32, 0.52, h) * lerp(0.89, 1.02, broad);
      return [r, g, b, h];
    });
    this.disposables.push(pair.map, pair.bumpMap);
    return pair;
  }

  private createEndGrainTextures(aniso: number) {
    const pair = makeTexturePair(256, aniso, false, (_x, _y, u, v) => {
      const dx = u - 0.5;
      const dy = v - 0.5;
      const dist = Math.hypot(dx, dy);
      const ang = Math.atan2(dy, dx);
      // Natural fine organic growth rings radiating from pith (0.5, 0.5)
      const wobble = (fbm2D(u * 6.0, v * 6.0, 211, 3) - 0.5) * 0.04;
      const rDist = dist + wobble;
      const ringWave = Math.sin(rDist * 76.0);
      const latewood = smoothstep(0.50, 0.94, ringWave);
      // Warm honey-tan heartwood smoothly lightening into pale creamy sapwood (Ref 1!)
      const sapwood = smoothstep(0.16, 0.36, rDist);
      const rayNoise = fbm2D(Math.cos(ang) * 4.2 + 5.0, Math.sin(ang) * 4.2 + 5.0, 241, 3);
      const checkLine =
        smoothstep(0.81, 0.89, rayNoise) * smoothstep(0.03, 0.16, rDist) * (1.0 - smoothstep(0.34, 0.46, rDist));
      const saw = (fbm2D(u * 22.0, v * 4.0, 263, 2) - 0.5) * 0.045;
      const barkRim = smoothstep(0.42, 0.47, rDist);

      let r = lerp(0.64, 0.84, sapwood) - latewood * 0.11 + saw;
      let g = lerp(0.46, 0.67, sapwood) - latewood * 0.10 + saw;
      let b = lerp(0.30, 0.47, sapwood) - latewood * 0.08 + saw;

      const pithDark = 1.0 - smoothstep(0.0, 0.04, rDist);
      r -= pithDark * 0.14;
      g -= pithDark * 0.12;
      b -= pithDark * 0.09;

      r *= 1.0 - checkLine * 0.48;
      g *= 1.0 - checkLine * 0.48;
      b *= 1.0 - checkLine * 0.48;

      r = lerp(r, 0.21, barkRim);
      g = lerp(g, 0.16, barkRim);
      b = lerp(b, 0.12, barkRim);

      const h = clamp01(0.62 - latewood * 0.18 - checkLine * 0.40 + saw * 1.6 + barkRim * 0.15);
      return [r, g, b, h];
    });
    this.disposables.push(pair.map, pair.bumpMap);
    return pair;
  }

  private createSootBrickTextures(aniso: number) {
    // Deep, dramatic soot-blackened firebrick interior (like Reference Image 2!)
    const pair = makeTexturePair(256, aniso, true, (_x, _y, u, v) => {
      const rows = 9.0;
      const cols = 4.5;
      const ry = v * rows;
      const rowIdx = Math.floor(ry);
      const rx = u * cols + (rowIdx % 2) * 0.5;
      const fx = rx - Math.floor(rx);
      const fy = ry - rowIdx;
      const mortarX = smoothstep(0.0, 0.055, fx) * smoothstep(0.0, 0.055, 1.0 - fx);
      const mortarY = smoothstep(0.0, 0.09, fy) * smoothstep(0.0, 0.09, 1.0 - fy);
      const brickMask = mortarX * mortarY;
      const grain = fbm2D(u * 16.0, v * 16.0, 307, 4);
      const sootPlume = fbm2D(u * 4.5 + 1.2, v * 4.0, 349, 3);
      // Heavy velvety soot darkening upwards & across the upper smoke throat
      const soot = smoothstep(0.10, 0.78, v + (sootPlume - 0.45) * 0.34);
      const baseR = lerp(0.045, 0.125, brickMask) * lerp(1.0, 0.18, soot);
      const baseG = lerp(0.035, 0.088, brickMask) * lerp(1.0, 0.15, soot);
      const baseB = lerp(0.030, 0.068, brickMask) * lerp(1.0, 0.14, soot);
      const varMul = lerp(0.76, 1.22, grain);
      const h = clamp01(brickMask * 0.65 + grain * 0.35);
      return [baseR * varMul, baseG * varMul, baseB * varMul, h];
    });
    this.disposables.push(pair.map, pair.bumpMap);
    return pair;
  }

  private createAshBedTextures(aniso: number) {
    const pair = makeTexturePair(256, aniso, false, (_x, _y, u, v) => {
      const dx = (u - 0.5) * 2.0;
      const dy = (v - 0.5) * 2.0;
      const rad = Math.hypot(dx * 0.90, dy * 1.12);
      const rubble = fbm2D(u * 18.0, v * 18.0, 401, 4);
      const fine = fbm2D(u * 44.0, v * 44.0, 439, 3);
      // Dark charred charcoal bed in center -> soft dusty grey wood-ash rim (NOT bright sand!)
      const ashRim = smoothstep(0.38, 0.95, rad + (rubble - 0.5) * 0.28);
      const charChunk = smoothstep(0.48, 0.76, rubble);
      const r = lerp(0.035, 0.19, ashRim) * lerp(1.0, 0.42, charChunk) + fine * 0.035;
      const g = lerp(0.030, 0.175, ashRim) * lerp(1.0, 0.40, charChunk) + fine * 0.032;
      const b = lerp(0.028, 0.165, ashRim) * lerp(1.0, 0.38, charChunk) + fine * 0.030;
      const h = clamp01(rubble * 0.65 + fine * 0.35);
      return [r, g, b, h];
    });
    this.disposables.push(pair.map, pair.bumpMap);
    return pair;
  }

  /**
   * Builds a compact, chunky, hand-stacked triangular firewood pile right beside the stone fireplace
   * (Reference Image 1), with 16 varied split logs showing bright pale split wood faces,
   * weathered oak bark, concentric end-grain growth rings, and believable resting contacts.
   */
  private buildFirewoodPile(): void {
    const u = this.assets.unit;

    interface PileEntry {
      spec: SplitLogSpec;
      relZ: number;
      baseYOffset: number;
      frontXShift: number;
      isExtra?: boolean;
    }

    // Compact, chunky split logs (radius 3.2..4.1, length 15.5..17.8) stacked neatly within
    // Z = -356.8 .. -335.8 (between stone hearth and walnut post, ZERO clipping!)
    // Many logs rotated so BOTH pale split wood faces AND rough bark faces are clearly visible!
    const entries: PileEntry[] = [
      // --- TIER 0: Wide base resting flush on oak floorboards (5 chunky pieces) ---
      {
        // Outer (-Z) wedge leaning inward, pale split face angled upward
        spec: { seed: 111, kind: 'wedge', radius: 3.65, length: 16.4, spanRad: 1.52, roll: -1.18, pitch: 0.015, yaw: 0.035, colorShift: 0.04 },
        relZ: -7.5, baseYOffset: 0.0, frontXShift: 0.9,
      },
      {
        // Small unsplit round branch billet tucked into lower-left pocket (Ref 1 signature!)
        spec: { seed: 112, kind: 'round', radius: 2.15, length: 15.8, roll: 0.4, pitch: -0.01, yaw: -0.03, colorShift: 0.02 },
        relZ: -3.7, baseYOffset: 0.0, frontXShift: 0.3,
      },
      {
        // Broad half-round base log resting bark-down with pale split flat top
        spec: { seed: 113, kind: 'half', radius: 3.55, length: 17.2, spanRad: 2.86, roll: -1.52, pitch: 0.012, yaw: 0.02, colorShift: 0.06 },
        relZ: 0.25, baseYOffset: 0.0, frontXShift: 1.4,
      },
      {
        // Chunky split wedge angled right
        spec: { seed: 114, kind: 'chunk', radius: 3.45, length: 16.6, spanRad: 1.72, roll: 0.85, pitch: -0.012, yaw: -0.03, colorShift: -0.05 },
        relZ: 4.3, baseYOffset: 0.0, frontXShift: 0.7,
      },
      {
        // Hearth-side (+Z) flared split wedge sitting right next to the stone hearth base
        spec: { seed: 115, kind: 'wedge', radius: 3.35, length: 16.2, spanRad: 1.58, roll: -2.28, pitch: 0.016, yaw: -0.04, colorShift: 0.03 },
        relZ: 7.75, baseYOffset: 0.0, frontXShift: 1.2,
      },

      // --- TIER 1: Lower-mid interlocking layer resting in base saddles (4 chunky pieces) ---
      {
        // Left-side half-split log showing lighter cleaved side facing out
        spec: { seed: 211, kind: 'half', radius: 3.35, length: 16.8, spanRad: 2.72, roll: -2.05, pitch: 0.01, yaw: 0.025, colorShift: 0.08 },
        relZ: -5.2, baseYOffset: 3.85, frontXShift: 0.8,
      },
      {
        // Prominent bright split chunk nestled in center-left
        spec: { seed: 212, kind: 'chunk', radius: 3.65, length: 17.5, spanRad: 1.80, roll: -0.65, pitch: -0.014, yaw: -0.02, colorShift: 0.11 },
        relZ: -1.1, baseYOffset: 4.05, frontXShift: 1.6,
      },
      {
        // Compact round-ish billet nestled right-of-center (Ref 1 signature round end!)
        spec: { seed: 213, kind: 'round', radius: 2.45, length: 16.9, roll: 1.0, pitch: -0.01, yaw: 0.02, colorShift: 0.04 },
        relZ: 3.05, baseYOffset: 4.15, frontXShift: 1.1,
      },
      {
        // Hearth-side angled wedge with pale split flank catching warm firelight!
        spec: { seed: 214, kind: 'wedge', radius: 3.2, length: 16.1, spanRad: 1.48, roll: -0.32, pitch: 0.015, yaw: -0.04, colorShift: 0.09 },
        relZ: 6.25, baseYOffset: 3.65, frontXShift: 1.3,
      },

      // --- TIER 2: Upper-mid narrowing pyramid layer (4 logs) ---
      {
        // Left shoulder split wedge (bark-up on outer slope)
        spec: { seed: 311, kind: 'wedge', radius: 3.25, length: 16.4, spanRad: 1.50, roll: 1.35, pitch: -0.012, yaw: 0.03, colorShift: -0.04 },
        relZ: -3.55, baseYOffset: 8.15, frontXShift: 1.0,
      },
      {
        // Bright pale blonde triangular split wedge right in the middle (signature bright wedge of Ref 1!)
        spec: { seed: 312, kind: 'wedge', radius: 3.45, length: 17.1, spanRad: 1.24, roll: -0.88, pitch: 0.018, yaw: -0.025, colorShift: 0.14 },
        relZ: 0.15, baseYOffset: 8.55, frontXShift: 1.7,
      },
      {
        // Right-side chunky split piece with light cleaved face tilted upward
        spec: { seed: 313, kind: 'chunk', radius: 3.15, length: 16.3, spanRad: 1.75, roll: -1.95, pitch: -0.015, yaw: 0.035, colorShift: 0.05 },
        relZ: 3.9, baseYOffset: 7.95, frontXShift: 0.9,
      },

      // --- TIER 3: Iconic triangular capstone trio (Ref 1 hero top logs!) ---
      {
        // Left peak shoulder wedge (rough bark outer curve)
        spec: { seed: 411, kind: 'wedge', radius: 3.0, length: 16.0, spanRad: 1.56, roll: 1.58, pitch: 0.014, yaw: -0.03, colorShift: -0.03 },
        relZ: -2.45, baseYOffset: 12.15, frontXShift: 0.9, isExtra: true,
      },
      {
        // Hero broad U-shaped half-round capstone sitting BARK-DOWN with wide pale split top (Ref 1!)
        spec: { seed: 412, kind: 'half', radius: 3.65, length: 17.6, spanRad: 3.10, roll: -1.56, pitch: -0.01, yaw: 0.02, colorShift: 0.12 },
        relZ: 0.6, baseYOffset: 13.0, frontXShift: 1.9, isExtra: true,
      },
      {
        // Right peak round-ish split billet tucked cleanly against the top half-log
        spec: { seed: 413, kind: 'round', radius: 2.55, length: 16.5, roll: -0.45, pitch: 0.015, yaw: 0.03, colorShift: 0.04 },
        relZ: 4.15, baseYOffset: 11.45, frontXShift: 1.4, isExtra: true,
      },
    ];

    const coreBark: THREE.BufferGeometry[] = [];
    const coreSplit: THREE.BufferGeometry[] = [];
    const coreCap: THREE.BufferGeometry[] = [];
    const extraBark: THREE.BufferGeometry[] = [];
    const extraSplit: THREE.BufferGeometry[] = [];
    const extraCap: THREE.BufferGeometry[] = [];

    for (const e of entries) {
      const built = buildSplitLog(e.spec);
      const posX = PILE_BACK_X + e.spec.length * 0.5 + e.frontXShift;
      const posY = FLOOR_Y + e.baseYOffset - built.minY;
      const posZ = PILE_CENTER_Z + e.relZ;

      const xform = new THREE.Matrix4()
        .makeScale(u, u, u)
        .multiply(new THREE.Matrix4().makeTranslation(posX, posY, posZ));

      built.bark.applyMatrix4(xform);
      built.split.applyMatrix4(xform);
      built.cap.applyMatrix4(xform);

      if (e.isExtra) {
        extraBark.push(built.bark);
        extraSplit.push(built.split);
        extraCap.push(built.cap);
      } else {
        coreBark.push(built.bark);
        coreSplit.push(built.split);
        coreCap.push(built.cap);
      }
    }

    const addMergedTriplet = (
      parent: THREE.Group,
      bArr: THREE.BufferGeometry[],
      sArr: THREE.BufferGeometry[],
      cArr: THREE.BufferGeometry[],
      prefix: string
    ) => {
      const items: Array<[string, THREE.BufferGeometry, THREE.Material]> = [
        [`${prefix}_Bark`, mergeOrEmpty(bArr), this.barkMat],
        [`${prefix}_Split`, mergeOrEmpty(sArr), this.splitMat],
        [`${prefix}_Caps`, mergeOrEmpty(cArr), this.capMat],
      ];
      for (const [name, geo, mat] of items) {
        const mesh = new THREE.Mesh(geo, mat);
        mesh.name = name;
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        parent.add(mesh);
        this.disposables.push(geo);
      }
    };

    this.firewoodCoreGroup.name = 'FirewoodPileCore';
    this.firewoodExtraGroup.name = 'FirewoodPileCapstone';
    addMergedTriplet(this.firewoodCoreGroup, coreBark, coreSplit, coreCap, 'FirewoodCore');
    addMergedTriplet(this.firewoodExtraGroup, extraBark, extraSplit, extraCap, 'FirewoodTop');
    this.group.add(this.firewoodCoreGroup, this.firewoodExtraGroup);
  }

  /**
   * Shared internal firebox firelight GLSL helper: illuminates firebox brick, ash, and burning logs
   * strictly from the actual internal flame core (bounded smooth falloff so nothing ever blows out!),
   * creating dramatic deep-soot contrast around the glowing heart just like Reference Image 2.
   */
  private getInternalFireBounceGlsl(strength: number): string {
    return /* glsl */ `
      vec3 fpToLight = uFpLightPos - vFpWorldPos;
      float fpDistSq = dot(fpToLight, fpToLight);
      float fpDist = sqrt(max(fpDistSq, 1e-5));
      vec3 fpLDir = fpToLight / fpDist;
      float fpNdotL = clamp(dot(normalize(vFpWorldNorm), fpLDir) * 0.72 + 0.28, 0.0, 1.0);
      // Physically bounded inverse-square falloff (radius softening = 0.018 m^2) prevents close-range whiteout
      float fpAtten = 1.0 / (1.0 + fpDistSq * 58.0);
      vec3 fpBounceCol = mix(vec3(1.0, 0.24, 0.02), vec3(1.18, 0.56, 0.11), clamp((uFpFlicker - 0.75) * 2.2, 0.0, 1.0));
      totalEmissiveRadiance += diffuseColor.rgb * fpBounceCol * (fpNdotL * fpAtten * uFpFlicker * uFpPower * ${strength.toFixed(2)});
    `;
  }

  /**
   * Builds the deep soot-blackened firebox interior walls, sculpted dark ash & molten ember bed,
   * and 26 irregular 3D charred ember coal nuggets.
   * NOTE: Intentionally does NOT attach room LocalLightSystem so the close hearth spill light
   * never washes out the deep dark interior contrast or glowing red embers!
   */
  private buildFireboxInteriorAndAshBed(
    sootTex: { map: THREE.CanvasTexture; bumpMap: THREE.CanvasTexture },
    ashTex: { map: THREE.CanvasTexture; bumpMap: THREE.CanvasTexture }
  ): void {
    const u = this.assets.unit;

    // 1. Soot-blackened firebrick firebox liner
    const boxW = FIREBOX_MAX_Z - FIREBOX_MIN_Z; // 36.2
    const boxH = FIREBOX_LINTEL_Y - HEARTH_TOP_Y; // 40.75
    const boxDepth = FIREBOX_FRONT_X - FIREBOX_BACK_X; // 10.45

    const linerGeos: THREE.BufferGeometry[] = [];
    const backPlane = new THREE.PlaneGeometry(boxW, boxH, 1, 1);
    backPlane.rotateY(Math.PI / 2);
    backPlane.translate(FIREBOX_BACK_X, HEARTH_TOP_Y + boxH * 0.5, FIREBOX_CENTER_Z);
    linerGeos.push(backPlane);

    const leftCheek = new THREE.PlaneGeometry(boxDepth + 0.6, boxH, 1, 1);
    leftCheek.rotateY(Math.PI + 0.12);
    leftCheek.translate(FIREBOX_BACK_X + boxDepth * 0.5, HEARTH_TOP_Y + boxH * 0.5, FIREBOX_MAX_Z - 0.8);
    linerGeos.push(leftCheek);

    const rightCheek = new THREE.PlaneGeometry(boxDepth + 0.6, boxH, 1, 1);
    rightCheek.rotateY(-0.12);
    rightCheek.translate(FIREBOX_BACK_X + boxDepth * 0.5, HEARTH_TOP_Y + boxH * 0.5, FIREBOX_MIN_Z + 0.8);
    linerGeos.push(rightCheek);

    const topSoffit = new THREE.PlaneGeometry(boxDepth + 1.0, boxW, 1, 1);
    topSoffit.rotateX(Math.PI / 2);
    topSoffit.translate(FIREBOX_BACK_X + boxDepth * 0.5, FIREBOX_LINTEL_Y, FIREBOX_CENTER_Z);
    linerGeos.push(topSoffit);

    const linerGeo = mergeGeometries(linerGeos, false);
    for (const g of linerGeos) g.dispose();
    linerGeo.scale(u, u, u);

    const sootMat = new THREE.MeshStandardMaterial({
      map: sootTex.map,
      bumpMap: sootTex.bumpMap,
      bumpScale: 0.008,
      roughness: 0.96,
      metalness: 0.0,
      envMapIntensity: 0.06,
    });
    this.injectSootLinerShader(sootMat);

    const linerMesh = new THREE.Mesh(linerGeo, sootMat);
    linerMesh.name = 'FireboxSootLiner';
    linerMesh.castShadow = false;
    linerMesh.receiveShadow = true;
    this.group.add(linerMesh);
    this.disposables.push(linerGeo, sootMat);

    // 2. Sculpted dark ash mound + molten pulsing glowing ember coal bed (organic elliptical footprint, zero square rim!)
    const bedW = 34.0;
    const bedD = 13.4;
    const bedGeo = new THREE.PlaneGeometry(bedD, bedW, 24, 32);
    bedGeo.rotateX(-Math.PI / 2);
    const posAttr = bedGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < posAttr.count; i++) {
      let lx = posAttr.getX(i);
      let lz = posAttr.getZ(i);
      const nx = lx / (bedD * 0.5);
      const nz = lz / (bedW * 0.5);
      // Morph square plane into a natural organic oval tucked neatly inside the firebox hearth
      const sqR = Math.hypot(nx, nz);
      const edgeNoise = 0.88 + 0.14 * fbm2D(nx * 2.8 + 5.2, nz * 2.8 + 1.9, 509, 3);
      if (sqR > 0.001) {
        const clampedR = Math.min(sqR, edgeNoise);
        const scaleBack = clampedR / sqR;
        // Keep back edge (-X) snug against the back firebrick wall while rounding the front & sides organically
        if (nx > -0.35 || Math.abs(nz) > 0.72) {
          lx *= scaleBack;
          lz *= scaleBack;
        }
      }
      const r2 = (lx / (bedD * 0.5)) ** 2 * 0.92 + (lz / (bedW * 0.5)) ** 2 * 0.88;
      const mound = Math.max(0, 1.0 - smoothstep(0.14, 0.94, r2));
      const lump = fbm2D(lx * 0.36 + 4.1, lz * 0.36 + 9.2, 521, 3);
      const yOff = mound * (2.2 + lump * 1.55) - smoothstep(0.82, 1.0, r2) * 0.28;
      posAttr.setXYZ(i, lx, yOff, lz);
    }
    bedGeo.computeVertexNormals();
    bedGeo.translate(FIREBOX_BACK_X + bedD * 0.5 + 0.05, HEARTH_TOP_Y + 0.06, FIREBOX_CENTER_Z);
    bedGeo.scale(u, u, u);

    const ashMat = new THREE.MeshStandardMaterial({
      map: ashTex.map,
      bumpMap: ashTex.bumpMap,
      bumpScale: 0.01,
      roughness: 0.97,
      metalness: 0.0,
      envMapIntensity: 0.08,
    });
    this.injectAshEmberShader(ashMat);

    const bedMesh = new THREE.Mesh(bedGeo, ashMat);
    bedMesh.name = 'FireboxAshEmberBed';
    bedMesh.castShadow = false;
    bedMesh.receiveShadow = true;
    this.group.add(bedMesh);
    this.disposables.push(bedGeo, ashMat);

    // 3. 26 irregular 3D charred ember coal chunks nestled into the hot bed
    const rng = mulberry32(609);
    const coalGeos: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 26; i++) {
      const rad = lerp(0.95, 2.05, rng());
      const g = new THREE.DodecahedronGeometry(rad, 0);
      const pa = g.attributes.position as THREE.BufferAttribute;
      const sx = lerp(0.75, 1.48, rng());
      const sy = lerp(0.42, 0.76, rng());
      const sz = lerp(0.75, 1.55, rng());
      for (let k = 0; k < pa.count; k++) {
        const vx = pa.getX(k) * sx;
        const vy = pa.getY(k) * sy;
        const vz = pa.getZ(k) * sz;
        const jitter = 0.84 + 0.32 * valueNoise2D(vx * 1.7 + i * 3.1, vz * 1.7 + vy * 2.3, 617);
        pa.setXYZ(k, vx * jitter, vy * jitter, vz * jitter);
      }
      g.computeVertexNormals();
      g.rotateX(rng() * Math.PI);
      g.rotateY(rng() * Math.PI);
      g.rotateZ(rng() * Math.PI);

      const ang = rng() * Math.PI * 2;
      const dist = Math.pow(rng(), 0.62);
      const cx = FIREBOX_BACK_X + 6.8 + Math.cos(ang) * dist * 5.8;
      const cz = FIREBOX_CENTER_Z + Math.sin(ang) * dist * 14.2;
      const centerHeat = clamp01(1.0 - dist * 0.68);
      const cy = HEARTH_TOP_Y + 0.65 + centerHeat * 1.45 + rng() * 0.45;
      g.translate(cx, cy, cz);

      const nonIdx = g.toNonIndexed();
      g.dispose();
      const cnt = nonIdx.attributes.position.count;
      const cols = new Float32Array(cnt * 3);
      for (let k = 0; k < cnt; k++) {
        cols[k * 3] = centerHeat;
        cols[k * 3 + 1] = rng();
        cols[k * 3 + 2] = 1.0;
      }
      nonIdx.setAttribute('color', new THREE.BufferAttribute(cols, 3));
      coalGeos.push(nonIdx);
    }

    const mergedCoals = mergeGeometries(coalGeos, false);
    for (const g of coalGeos) g.dispose();
    mergedCoals.scale(u, u, u);

    const coalMat = new THREE.MeshStandardMaterial({
      color: '#120b09',
      roughness: 0.96,
      metalness: 0.0,
      envMapIntensity: 0.05,
    });
    this.injectCoalChunkShader(coalMat);

    const coalMesh = new THREE.Mesh(mergedCoals, coalMat);
    coalMesh.name = 'FireboxEmberCoals';
    coalMesh.castShadow = false;
    coalMesh.receiveShadow = true;
    this.group.add(coalMesh);
    this.disposables.push(mergedCoals, coalMat);
  }

  private injectSootLinerShader(mat: THREE.MeshStandardMaterial): void {
    const uFirePower = this.uFirePower;
    const uFlicker = this.uFlicker;
    const uFireLightPos = this.uFireLightPos;
    const hearthY = HEARTH_TOP_Y * this.assets.unit;
    const lintelY = FIREBOX_LINTEL_Y * this.assets.unit;

    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uFpPower = uFirePower;
      shader.uniforms.uFpFlicker = uFlicker;
      shader.uniforms.uFpLightPos = uFireLightPos;

      shader.vertexShader =
        `varying vec3 vFpWorldPos;\nvarying vec3 vFpWorldNorm;\n` +
        shader.vertexShader.replace(
          '#include <worldpos_vertex>',
          `#include <worldpos_vertex>
          vFpWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
          vFpWorldNorm = normalize(mat3(modelMatrix) * normal);`
        );

      shader.fragmentShader =
        `uniform float uFpPower;\nuniform float uFpFlicker;\nuniform vec3 uFpLightPos;\nvarying vec3 vFpWorldPos;\nvarying vec3 vFpWorldNorm;\n` +
        shader.fragmentShader.replace(
          '#include <emissivemap_fragment>',
          /* glsl */ `
          #include <emissivemap_fragment>
          // Deep soot smoke plume darkens upper flue & top corners, while lower/mid firebrick
          // immediately behind the flames catches warm glowing amber-copper fire bounce (Reference Image 2!)
          float hFrac = clamp((vFpWorldPos.y - ${hearthY.toFixed(4)}) / ${(lintelY - hearthY).toFixed(4)}, 0.0, 1.0);
          float cornerDark = 1.0 - smoothstep(0.32, 0.92, hFrac) * 0.84;
          ${this.getInternalFireBounceGlsl(9.5)}
          totalEmissiveRadiance *= cornerDark;
          `
        );
    };
    mat.customProgramCacheKey = () => 'fp-soot-liner-v2';
  }

  private injectAshEmberShader(mat: THREE.MeshStandardMaterial): void {
    const uTime = this.uTime;
    const uFirePower = this.uFirePower;
    const uEmberPower = this.uEmberPower;
    const uFlicker = this.uFlicker;
    const uEmberPulse = this.uEmberPulse;
    const uFireLightPos = this.uFireLightPos;
    const fireCenterX = (FIREBOX_BACK_X + 6.8) * this.assets.unit;
    const fireCenterZ = FIREBOX_CENTER_Z * this.assets.unit;

    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uFpTime = uTime;
      shader.uniforms.uFpPower = uFirePower;
      shader.uniforms.uFpEmberPower = uEmberPower;
      shader.uniforms.uFpFlicker = uFlicker;
      shader.uniforms.uFpEmberPulse = uEmberPulse;
      shader.uniforms.uFpLightPos = uFireLightPos;

      shader.vertexShader =
        `varying vec3 vFpWorldPos;\nvarying vec3 vFpWorldNorm;\n` +
        shader.vertexShader.replace(
          '#include <worldpos_vertex>',
          `#include <worldpos_vertex>
          vFpWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
          vFpWorldNorm = normalize(mat3(modelMatrix) * normal);`
        );

      shader.fragmentShader =
        /* glsl */ `
        uniform float uFpTime;
        uniform float uFpPower;
        uniform float uFpEmberPower;
        uniform float uFpFlicker;
        uniform float uFpEmberPulse;
        uniform vec3 uFpLightPos;
        varying vec3 vFpWorldPos;
        varying vec3 vFpWorldNorm;

        float fpHash21(vec2 p) {
          p = fract(p * vec2(123.34, 456.21));
          p += dot(p, p + 45.32);
          return fract(p.x * p.y);
        }
        float fpNoise2(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          float a = fpHash21(i);
          float b = fpHash21(i + vec2(1.0, 0.0));
          float c = fpHash21(i + vec2(0.0, 1.0));
          float d = fpHash21(i + vec2(1.0, 1.0));
          return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
        }
      ` +
        shader.fragmentShader.replace(
          '#include <emissivemap_fragment>',
          /* glsl */ `
          #include <emissivemap_fragment>
          ${this.getInternalFireBounceGlsl(0.95)}
          vec2 bedRel = vec2(
            (vFpWorldPos.x - ${fireCenterX.toFixed(4)}) / 0.072,
            (vFpWorldPos.z - ${fireCenterZ.toFixed(4)}) / 0.165
          );
          float bedDist = length(bedRel);
          float hotZone = 1.0 - smoothstep(0.14, 0.96, bedDist);
          vec2 coalUv = vFpWorldPos.xz * 82.0;
          float nA = fpNoise2(coalUv);
          float nB = fpNoise2(coalUv * 2.3 + vec2(3.7, 9.1));
          float nC = fpNoise2(coalUv * 0.45 + vec2(uFpTime * 0.25, -uFpTime * 0.18));
          // Rich molten crimson-orange glowing coal pockets nestled beneath the burning logs!
          float coalVeins = smoothstep(0.28, 0.74, nA * 0.56 + nB * 0.44);
          float breathe = 0.72 + 0.28 * sin(uFpTime * 2.2 + nC * 6.2831);
          float glow = hotZone * coalVeins * breathe * uFpEmberPulse * uFpEmberPower;
          vec3 emberCol = mix(vec3(0.85, 0.06, 0.004), vec3(1.65, 0.34, 0.015), smoothstep(0.10, 0.58, glow));
          emberCol = mix(emberCol, vec3(2.05, 0.95, 0.16), smoothstep(0.62, 0.96, glow));
          // Warm bed base radiance so the center coal pit visibly glows deep red even between bright veins
          vec3 pitGlow = vec3(0.55, 0.06, 0.005) * pow(hotZone, 1.6) * uFpEmberPulse * uFpEmberPower;
          totalEmissiveRadiance += emberCol * glow * 1.45 + pitGlow;
          `
        );
    };
    mat.customProgramCacheKey = () => 'fp-ash-ember-bed-v3';
  }

  private injectCoalChunkShader(mat: THREE.MeshStandardMaterial): void {
    const uTime = this.uTime;
    const uEmberPower = this.uEmberPower;
    const uEmberPulse = this.uEmberPulse;

    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uFpTime = uTime;
      shader.uniforms.uFpEmberPower = uEmberPower;
      shader.uniforms.uFpEmberPulse = uEmberPulse;
      shader.vertexShader =
        `attribute vec3 color;\nvarying vec3 vCoalHeat;\nvarying vec3 vCoalNorm;\n` +
        shader.vertexShader.replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>\nvCoalHeat = color;\nvCoalNorm = normalize(mat3(modelMatrix) * normal);`
        );
      shader.fragmentShader =
        `uniform float uFpTime;\nuniform float uFpEmberPower;\nuniform float uFpEmberPulse;\nvarying vec3 vCoalHeat;\nvarying vec3 vCoalNorm;\n` +
        shader.fragmentShader.replace(
          '#include <emissivemap_fragment>',
          /* glsl */ `
          #include <emissivemap_fragment>
          float underside = clamp(1.0 - vCoalNorm.y * 0.62, 0.18, 1.0);
          float pulse = 0.72 + 0.28 * sin(uFpTime * (1.8 + vCoalHeat.g * 2.4) + vCoalHeat.g * 12.0);
          float heat = vCoalHeat.r * underside * pulse * uFpEmberPulse * uFpEmberPower;
          vec3 col = mix(vec3(0.75, 0.04, 0.004), vec3(1.68, 0.36, 0.015), smoothstep(0.12, 0.60, heat));
          col = mix(col, vec3(2.1, 0.96, 0.18), smoothstep(0.65, 0.96, heat));
          totalEmissiveRadiance += col * heat * 1.35;
          `
        );
    };
    mat.customProgramCacheKey = () => 'fp-coal-chunks-v3';
  }

  /**
   * Builds 6 chunky, actively burning split logs inside the firebox matching Reference Image 2:
   * thick split oak logs leaning & overlapping at varied angles around an open central flame chimney,
   * with dark matte alligator-charred surfaces and blazing orange-red glowing ember cracks.
   */
  private buildBurningLogs(
    barkTex: { map: THREE.CanvasTexture; bumpMap: THREE.CanvasTexture },
    splitTex: { map: THREE.CanvasTexture; bumpMap: THREE.CanvasTexture },
    capTex: { map: THREE.CanvasTexture; bumpMap: THREE.CanvasTexture }
  ): void {
    const u = this.assets.unit;

    const makeCharredMat = (
      tex: { map: THREE.CanvasTexture; bumpMap: THREE.CanvasTexture },
      roughness: number,
      bumpScale: number,
      suffix: string
    ) => {
      const m = new THREE.MeshStandardMaterial({
        map: tex.map,
        bumpMap: tex.bumpMap,
        bumpScale,
        roughness,
        metalness: 0.0,
        vertexColors: true,
        envMapIntensity: 0.09,
      });
      // Internal firelight + active char/ember-crack shader (NOT washed out by external room light!)
      this.injectBurningWoodShader(m, suffix);
      this.disposables.push(m);
      return m;
    };

    const burnBarkMat = makeCharredMat(barkTex, 0.97, 0.015, 'bark');
    const burnSplitMat = makeCharredMat(splitTex, 0.92, 0.009, 'split');
    const burnCapMat = makeCharredMat(capTex, 0.92, 0.008, 'cap');

    interface BurningLogPlacement {
      spec: SplitLogSpec;
      pos: [number, number, number];
    }

    const placements: BurningLogPlacement[] = [
      // 1. Hero front-center-left leaning split wedge (chunky oak wedge like Ref 2 center-left!)
      {
        spec: {
          seed: 711,
          kind: 'wedge',
          radius: 4.1,
          length: 17.5,
          spanRad: 1.55,
          roll: 0.72,
          pitch: -0.58, // front cut end down in front embers, rear rises into heart of flames!
          yaw: 0.24,
          colorShift: -0.10,
        },
        pos: [128.2, 63.4, -296.2],
      },
      // 2. Hero front-right leaning split half-log (thick charred flank blazing with ember cracks, Ref 2 right!)
      {
        spec: {
          seed: 712,
          kind: 'half',
          radius: 3.85,
          length: 17.2,
          spanRad: 2.75,
          roll: -1.12,
          pitch: -0.46,
          yaw: -0.52,
          colorShift: -0.12,
        },
        pos: [127.8, 62.2, -307.2],
      },
      // 3. Far-left diagonal charred log leaning into the fire throat (Ref 2 far-left!)
      {
        spec: {
          seed: 713,
          kind: 'chunk',
          radius: 3.45,
          length: 16.5,
          spanRad: 1.82,
          roll: 1.85,
          pitch: -0.30,
          yaw: 0.85,
          colorShift: -0.13,
        },
        pos: [125.8, 61.2, -290.6],
      },
      // 4. Heavy rear horizontal base log buried deep in the glowing ember bed
      {
        spec: {
          seed: 714,
          kind: 'half',
          radius: 3.65,
          length: 21.8,
          spanRad: 2.85,
          roll: 1.35,
          pitch: 0.05,
          yaw: 1.52,
          colorShift: -0.15,
        },
        pos: [123.5, 59.5, -301.0],
      },
      // 5. Rear-right leaning brace log framing the back-right of the fire chimney
      {
        spec: {
          seed: 715,
          kind: 'wedge',
          radius: 3.25,
          length: 16.2,
          spanRad: 1.48,
          roll: -0.55,
          pitch: 0.34,
          yaw: -1.16,
          colorShift: -0.12,
        },
        pos: [124.4, 62.6, -310.2],
      },
      // 6. Low charred ember chunk resting across the front-center coal gap
      {
        spec: {
          seed: 716,
          kind: 'chunk',
          radius: 2.35,
          length: 11.4,
          spanRad: 1.65,
          roll: -2.0,
          pitch: 0.04,
          yaw: 1.28,
          colorShift: -0.14,
        },
        pos: [130.4, 58.2, -302.4],
      },
    ];

    const bGeos: THREE.BufferGeometry[] = [];
    const sGeos: THREE.BufferGeometry[] = [];
    const cGeos: THREE.BufferGeometry[] = [];

    for (const p of placements) {
      const built = buildSplitLog(p.spec);
      const safeY = Math.max(p.pos[1], HEARTH_TOP_Y + 0.5 - built.minY);
      const xform = new THREE.Matrix4()
        .makeScale(u, u, u)
        .multiply(new THREE.Matrix4().makeTranslation(p.pos[0], safeY, p.pos[2]));
      built.bark.applyMatrix4(xform);
      built.split.applyMatrix4(xform);
      built.cap.applyMatrix4(xform);
      bGeos.push(built.bark);
      sGeos.push(built.split);
      cGeos.push(built.cap);
    }

    const parts: Array<[string, THREE.BufferGeometry, THREE.Material]> = [
      ['BurningLogs_Bark', mergeOrEmpty(bGeos), burnBarkMat],
      ['BurningLogs_Split', mergeOrEmpty(sGeos), burnSplitMat],
      ['BurningLogs_Caps', mergeOrEmpty(cGeos), burnCapMat],
    ];
    for (const [name, geo, mat] of parts) {
      const mesh = new THREE.Mesh(geo, mat);
      mesh.name = name;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.group.add(mesh);
      this.disposables.push(geo);
    }
  }

  /**
   * Injects active combustion charring, internal flame-core lighting, and alligator-skin glowing ember cracks
   * directly onto the burning logs. Front outer cut faces remain rich darkened/singed oak while inner & lower
   * faces turn matte charcoal black split by blazing crimson-orange ember fissures (Reference Image 2!).
   */
  private injectBurningWoodShader(mat: THREE.MeshStandardMaterial, suffix: string): void {
    const uTime = this.uTime;
    const uFirePower = this.uFirePower;
    const uEmberPower = this.uEmberPower;
    const uFlicker = this.uFlicker;
    const uEmberPulse = this.uEmberPulse;
    const uFireLightPos = this.uFireLightPos;

    const coreX = (FIREBOX_BACK_X + 6.0) * this.assets.unit;
    const coreY = (HEARTH_TOP_Y + 5.6) * this.assets.unit;
    const coreZ = FIREBOX_CENTER_Z * this.assets.unit;
    const frontCutX = (FIREBOX_BACK_X + 12.8) * this.assets.unit;
    const hearthY = HEARTH_TOP_Y * this.assets.unit;

    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uFpTime = uTime;
      shader.uniforms.uFpPower = uFirePower;
      shader.uniforms.uFpEmberPower = uEmberPower;
      shader.uniforms.uFpFlicker = uFlicker;
      shader.uniforms.uFpEmberPulse = uEmberPulse;
      shader.uniforms.uFpLightPos = uFireLightPos;

      shader.vertexShader =
        `varying vec3 vFpWorldPos;\nvarying vec3 vFpWorldNorm;\n` +
        shader.vertexShader.replace(
          '#include <worldpos_vertex>',
          `#include <worldpos_vertex>
          vFpWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
          vFpWorldNorm = normalize(mat3(modelMatrix) * normal);`
        );

      shader.fragmentShader =
        /* glsl */ `
        uniform float uFpTime;
        uniform float uFpPower;
        uniform float uFpEmberPower;
        uniform float uFpFlicker;
        uniform float uFpEmberPulse;
        uniform vec3 uFpLightPos;
        varying vec3 vFpWorldPos;
        varying vec3 vFpWorldNorm;

        vec2 fpHash22(vec2 p) {
          p = vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)));
          return fract(sin(p) * 43758.5453);
        }

        // Voronoi edge distance for authentic alligator-skin charred wood crack patterns
        float fpVoronoiEdge(vec2 x) {
          vec2 n = floor(x);
          vec2 f = fract(x);
          float md1 = 8.0;
          float md2 = 8.0;
          for (int j = -1; j <= 1; j++) {
            for (int i = -1; i <= 1; i++) {
              vec2 g = vec2(float(i), float(j));
              vec2 o = fpHash22(n + g);
              vec2 r = g + o - f;
              float d = dot(r, r);
              if (d < md1) {
                md2 = md1;
                md1 = d;
              } else if (d < md2) {
                md2 = d;
              }
            }
          }
          return sqrt(max(md2, 1e-5)) - sqrt(max(md1, 1e-5));
        }
      ` +
        shader.fragmentShader
          .replace(
            '#include <color_fragment>',
            /* glsl */ `
            #include <color_fragment>
            vec3 fpCore = vec3(${coreX.toFixed(4)}, ${coreY.toFixed(4)}, ${coreZ.toFixed(4)});
            vec3 toCore = fpCore - vFpWorldPos;
            float distCore = length(toCore);
            vec3 dirCore = toCore / max(distCore, 1e-4);
            float faceCore = clamp(dot(normalize(vFpWorldNorm), dirCore) * 0.55 + 0.45, 0.0, 1.0);
            float frontCool = smoothstep(${(frontCutX - 0.030).toFixed(4)}, ${(frontCutX + 0.018).toFixed(4)}, vFpWorldPos.x);
            float heightHeat = 1.0 - smoothstep(${(hearthY + 0.018).toFixed(4)}, ${(hearthY + 0.165).toFixed(4)}, vFpWorldPos.y);
            float proxHeat = 1.0 - smoothstep(0.032, 0.175, distCore);
            float fpCharMask = clamp((proxHeat * 0.62 + heightHeat * 0.44) * (0.58 + 0.42 * faceCore) * (1.0 - frontCool * 0.52), 0.0, 1.0);

            // Singed dark-umber oak -> deep velvety matte charcoal black
            vec3 singedCol = diffuseColor.rgb * vec3(0.32, 0.21, 0.13);
            vec3 charCol = vec3(0.022, 0.016, 0.014);
            diffuseColor.rgb = mix(diffuseColor.rgb * 0.55, singedCol, smoothstep(0.04, 0.36, fpCharMask));
            diffuseColor.rgb = mix(diffuseColor.rgb, charCol, smoothstep(0.30, 0.72, fpCharMask));
            `
          )
          .replace(
            '#include <roughnessmap_fragment>',
            /* glsl */ `
            #include <roughnessmap_fragment>
            roughnessFactor = mix(roughnessFactor, 0.98, smoothstep(0.28, 0.75, fpCharMask));
            `
          )
          .replace(
            '#include <emissivemap_fragment>',
            /* glsl */ `
            #include <emissivemap_fragment>
            // Warm internal flame bounce light on singed wood flanks & edges
            ${this.getInternalFireBounceGlsl(1.65)}

            // Bold alligator-skin charred crack grid visible even at room-level zoom!
            vec2 charUv = vec2(
              vFpWorldPos.x * 78.0 + vFpWorldPos.z * 58.0,
              vFpWorldPos.y * 96.0 + vFpWorldPos.z * 36.0
            );
            float edgeD = fpVoronoiEdge(charUv);
            float crackMask = 1.0 - smoothstep(0.05, 0.30, edgeD);
            float fineCrack = 1.0 - smoothstep(0.04, 0.24, fpVoronoiEdge(charUv * 1.85 + vec2(4.2, 7.8)));
            float fissures = clamp(crackMask * 0.85 + fineCrack * 0.42, 0.0, 1.0);

            float draftWave = 0.72 + 0.28 * sin(uFpTime * 2.5 + vFpWorldPos.z * 28.0 - vFpWorldPos.y * 16.0);
            float heatCore = smoothstep(0.26, 0.86, fpCharMask) * uFpEmberPower * uFpEmberPulse * draftWave;
            float emberEnergy = fissures * heatCore;

            // Intense incandescent red-orange-gold fissures (matching Ref 2's glowing cracked log flanks!)
            vec3 fissureCol = mix(vec3(0.88, 0.05, 0.004), vec3(1.85, 0.42, 0.018), smoothstep(0.08, 0.50, emberEnergy));
            fissureCol = mix(fissureCol, vec3(2.35, 1.15, 0.22), smoothstep(0.56, 0.94, emberEnergy));

            // Glowing coal-contact rim along log undersides resting in the hot bed
            float baseGlow = smoothstep(0.45, 0.92, fpCharMask) * (1.0 - smoothstep(0.0, 0.068, vFpWorldPos.y - ${hearthY.toFixed(4)})) * uFpEmberPower;
            totalEmissiveRadiance += fissureCol * emberEnergy * 1.85 + vec3(0.95, 0.16, 0.01) * baseGlow * 0.65;
            `
          );
    };
    mat.customProgramCacheKey = () => `fp-burning-wood-v3-${suffix}`;
  }

  /**
   * Builds 16 sculpted 3D curved organic flame tongues emerging from between and around the burning logs:
   *  - Rich vibrant fire-orange body, deep fiery crimson-red outer tongues, and bright yellow-white inner heart
   *  - Both tall central flames rising through log gaps AND lively smaller base flames licking the wood!
   */
  private buildOrganicFlames(): void {
    const u = this.assets.unit;

    interface TongueDef {
      x: number;
      y: number;
      z: number;
      width: number;
      height: number;
      yaw: number;
      leanX: number;
      leanZ: number;
      curve: number;
      seed: number;
      speed: number;
      heat: number;
      additive?: boolean;
    }

    const tongues: TongueDef[] = [
      // --- 5 Tall primary central flame plumes rising vigorously through the log chimney (Ref 2!) ---
      { x: 126.2, y: 58.6, z: -300.6, width: 17.5, height: 35.5, yaw: 0.78, leanX: -0.6, leanZ: 0.4, curve: 2.6, seed: 1.13, speed: 1.08, heat: 1.24 },
      { x: 125.6, y: 59.0, z: -301.6, width: 16.0, height: 33.0, yaw: -0.66, leanX: 0.4, leanZ: -0.8, curve: -2.4, seed: 2.71, speed: 1.16, heat: 1.16 },
      { x: 126.8, y: 58.8, z: -297.2, width: 14.5, height: 29.5, yaw: 0.48, leanX: -0.4, leanZ: -0.7, curve: 2.1, seed: 4.37, speed: 1.24, heat: 1.10 },
      { x: 125.8, y: 58.4, z: -304.8, width: 14.8, height: 28.0, yaw: -0.88, leanX: 0.5, leanZ: 0.9, curve: -2.0, seed: 6.19, speed: 1.20, heat: 1.08 },
      { x: 124.6, y: 59.2, z: -299.6, width: 15.2, height: 31.5, yaw: 1.25, leanX: 0.7, leanZ: -0.2, curve: 1.9, seed: 7.83, speed: 1.12, heat: 1.04 },

      // --- 8 Lively mid & base flames emerging from log crevices, flanks & front coal throat ---
      { x: 128.6, y: 57.6, z: -299.2, width: 11.6, height: 20.5, yaw: 0.92, leanX: -0.9, leanZ: -0.3, curve: 1.7, seed: 8.53, speed: 1.34, heat: 1.06 },
      { x: 128.2, y: 57.4, z: -305.4, width: 11.2, height: 19.5, yaw: -0.42, leanX: -0.6, leanZ: 0.8, curve: -1.6, seed: 10.27, speed: 1.30, heat: 0.98 },
      { x: 127.2, y: 57.5, z: -293.4, width: 10.6, height: 18.5, yaw: 1.16, leanX: -0.6, leanZ: -1.0, curve: 1.5, seed: 12.61, speed: 1.38, heat: 0.94 },
      { x: 125.2, y: 57.8, z: -309.2, width: 10.4, height: 17.5, yaw: -1.05, leanX: 0.7, leanZ: 1.2, curve: -1.4, seed: 14.89, speed: 1.42, heat: 0.90 },
      { x: 129.8, y: 57.2, z: -302.2, width: 9.4, height: 15.5, yaw: 0.64, leanX: -1.2, leanZ: 0.2, curve: 1.3, seed: 16.43, speed: 1.50, heat: 0.98 },
      { x: 124.2, y: 58.2, z: -295.4, width: 12.0, height: 24.0, yaw: 1.38, leanX: 0.5, leanZ: -0.5, curve: 1.7, seed: 18.77, speed: 1.15, heat: 1.02 },
      { x: 128.8, y: 57.1, z: -295.2, width: 8.8, height: 14.2, yaw: 0.32, leanX: -0.7, leanZ: -0.4, curve: 1.2, seed: 20.11, speed: 1.46, heat: 0.92 },
      { x: 127.6, y: 57.2, z: -308.0, width: 9.0, height: 14.5, yaw: -0.78, leanX: -0.5, leanZ: 0.9, curve: -1.2, seed: 22.49, speed: 1.44, heat: 0.88 },

      // --- 3 Focused additive hot-core inner licks tucked deep inside the log chimney ---
      { x: 126.4, y: 58.4, z: -300.5, width: 11.8, height: 23.5, yaw: 0.78, leanX: -0.3, leanZ: 0.2, curve: 1.5, seed: 24.31, speed: 1.25, heat: 1.26, additive: true },
      { x: 126.8, y: 58.0, z: -302.4, width: 10.4, height: 19.5, yaw: -0.78, leanX: -0.4, leanZ: 0.3, curve: -1.4, seed: 26.17, speed: 1.36, heat: 1.18, additive: true },
      { x: 127.4, y: 58.0, z: -298.4, width: 9.6, height: 17.8, yaw: 0.28, leanX: -0.5, leanZ: -0.2, curve: 1.3, seed: 28.63, speed: 1.32, heat: 1.15, additive: true },
    ];

    const buildSheet = (t: TongueDef): THREE.BufferGeometry => {
      const segsX = 7;
      const segsY = 16;
      const geo = new THREE.PlaneGeometry(t.width, t.height, segsX, segsY);
      geo.translate(0, t.height * 0.5, 0);

      const pos = geo.attributes.position as THREE.BufferAttribute;
      const uv = geo.attributes.uv as THREE.BufferAttribute;
      const cnt = pos.count;
      const seeds = new Float32Array(cnt * 4);

      for (let i = 0; i < cnt; i++) {
        const vx = pos.getX(i);
        const vy = pos.getY(i);
        const vNorm = uv.getY(i);
        const uCenter = (uv.getX(i) - 0.5) * 2.0;
        const widthTaper = lerp(1.0, 0.44, Math.pow(vNorm, 1.3));
        const cupZ = (1.0 - uCenter * uCenter) * t.curve * (0.45 + 0.55 * Math.sin(vNorm * Math.PI));
        pos.setXYZ(i, vx * widthTaper, vy, cupZ);

        seeds[i * 4] = t.seed;
        seeds[i * 4 + 1] = t.speed;
        seeds[i * 4 + 2] = t.heat;
        seeds[i * 4 + 3] = t.height * u;
      }

      geo.rotateY(t.yaw);
      const p2 = geo.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < p2.count; i++) {
        const vNorm = uv.getY(i);
        const bend = vNorm * vNorm;
        p2.setXYZ(
          i,
          p2.getX(i) + t.leanX * bend + t.x,
          p2.getY(i) + t.y,
          p2.getZ(i) + t.leanZ * bend + t.z
        );
      }

      geo.scale(u, u, u);
      geo.computeVertexNormals();
      geo.setAttribute('aFlameSeed', new THREE.BufferAttribute(seeds, 4));
      return geo;
    };

    const primaryGeos: THREE.BufferGeometry[] = [];
    const additiveGeos: THREE.BufferGeometry[] = [];
    for (const t of tongues) {
      const g = buildSheet(t);
      if (t.additive) additiveGeos.push(g);
      else primaryGeos.push(g);
    }

    const primaryGeo = mergeGeometries(primaryGeos, false);
    for (const g of primaryGeos) g.dispose();
    const additiveGeo = mergeGeometries(additiveGeos, false);
    for (const g of additiveGeos) g.dispose();

    const makeFlameMat = (isAdditive: boolean) =>
      new THREE.ShaderMaterial({
        uniforms: {
          uTime: this.uTime,
          uFirePower: this.uFirePower,
          uFlicker: this.uFlicker,
          uAdditive: { value: isAdditive ? 1.0 : 0.0 },
        },
        vertexShader: /* glsl */ `
          attribute vec4 aFlameSeed;
          uniform float uTime;
          uniform float uFirePower;
          uniform float uFlicker;
          varying vec2 vUv;
          varying vec4 vSeed;
          varying vec3 vWorldNormal;
          varying vec3 vWorldPos;

          void main() {
            vUv = uv;
            vSeed = aFlameSeed;
            float seed = aFlameSeed.x;
            float spd = aFlameSeed.y;
            float h = uv.y;
            float t = uTime * spd;

            float flex = pow(max(0.0001, h), 1.38);
            float swayA = sin(t * 3.1 + seed * 3.7 - h * 4.6);
            float swayB = sin(t * 5.87 + seed * 8.1 - h * 7.6) * 0.52;
            float swayC = cos(t * 9.41 + seed * 2.3 - h * 11.0) * 0.24;
            float swayX = (swayA + swayB + swayC) * 0.020 * flex;
            float swayZ = (cos(t * 2.71 + seed * 5.3 - h * 4.1) + sin(t * 6.53 + seed * 1.9 - h * 8.4) * 0.48) * 0.022 * flex;

            float heightPulse = mix(0.80, 1.12, uFirePower) * (0.90 + 0.14 * sin(t * 4.4 + seed * 5.1) + 0.07 * sin(t * 9.1 + seed * 2.7));
            vec3 pos = position;
            pos.y += (heightPulse - 1.0) * h * aFlameSeed.w * 0.42;
            pos.x += swayX;
            pos.z += swayZ;

            vec4 wp = modelMatrix * vec4(pos, 1.0);
            vWorldPos = wp.xyz;
            vWorldNormal = normalize(mat3(modelMatrix) * normal + vec3(1e-5));
            gl_Position = projectionMatrix * viewMatrix * wp;
          }
        `,
        fragmentShader: /* glsl */ `
          uniform float uTime;
          uniform float uFirePower;
          uniform float uFlicker;
          uniform float uAdditive;
          varying vec2 vUv;
          varying vec4 vSeed;
          varying vec3 vWorldNormal;
          varying vec3 vWorldPos;

          float fHash(vec2 p) {
            p = fract(p * vec2(127.1, 311.7));
            p += dot(p, p + 34.23);
            return fract(p.x * p.y);
          }

          float fNoise(vec2 p) {
            vec2 i = floor(p);
            vec2 f = fract(p);
            f = f * f * (3.0 - 2.0 * f);
            float a = fHash(i);
            float b = fHash(i + vec2(1.0, 0.0));
            float c = fHash(i + vec2(0.0, 1.0));
            float d = fHash(i + vec2(1.0, 1.0));
            return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
          }

          float fFbm(vec2 p) {
            float v = 0.0;
            float a = 0.5;
            mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
            for (int i = 0; i < 4; i++) {
              v += a * fNoise(p);
              p = rot * p * 2.08 + vec2(1.7, 3.1);
              a *= 0.5;
            }
            return v;
          }

          void main() {
            float seed = vSeed.x;
            float spd = vSeed.y;
            float heatBias = vSeed.z;
            float t = uTime * spd;

            vec2 uv = vUv;
            float h = uv.y;
            float xCenter = (uv.x - 0.5) * 2.0;

            // Rich multi-scale upward turbulent convection + domain-warped licking flames
            vec2 warpUv = vec2(uv.x * 2.6 + seed * 0.73, h * 2.2 - t * 1.55);
            float w1 = fFbm(warpUv);
            float w2 = fFbm(vec2(uv.x * 4.8 - seed * 1.19 + w1 * 0.85, h * 4.1 - t * 2.55));

            float lickShift = (w1 - 0.5) * (0.34 + 0.90 * h);
            float dx = abs(xCenter + lickShift);

            float envWidth = mix(0.95, 0.16, pow(max(0.0001, h), 0.88));
            float radial = 1.0 - smoothstep(0.06, max(0.09, envWidth), dx);

            float turb = w1 * 0.52 + w2 * 0.48;
            float baseFade = smoothstep(0.0, 0.12, h);
            float topErode = 1.0 - smoothstep(0.42, 0.98, h + (0.52 - turb) * 0.76);
            float density = radial * baseFade * topErode;

            float tongueMask = smoothstep(0.16, 0.52, density + (turb - 0.44) * 0.58);

            vec3 viewDir = normalize(cameraPosition - vWorldPos + vec3(1e-5));
            float ndv = abs(dot(normalize(vWorldNormal), viewDir));
            float angleSoft = smoothstep(0.05, 0.32, ndv);

            float alpha = tongueMask * angleSoft * smoothstep(0.0, 0.15, uFirePower);
            if (alpha < 0.015) discard;

            // Calibrated in TRUE LINEAR HDR LIGHT SPACE for AgX + OutputPass sRGB encoding!
            // Produces vivid saturated fiery orange-red tongues wrapping a luminous yellow-white heart (Ref 2!)
            float coreShape = (1.0 - smoothstep(0.0, 0.54, dx / max(0.20, envWidth))) * (1.0 - smoothstep(0.04, 0.62, h));
            float temp = clamp((coreShape * 0.72 + density * 0.40 + (w2 - 0.48) * 0.22) * heatBias * (0.86 + 0.18 * uFlicker), 0.0, 1.32);

            vec3 cDeepRed = vec3(1.10, 0.08, 0.002);
            vec3 cOrange  = vec3(2.40, 0.48, 0.008);
            vec3 cGold    = vec3(3.10, 1.38, 0.040);
            vec3 cCore    = vec3(3.60, 2.85, 1.050); // Pure warm yellow-white heart under AgX tone mapping!

            vec3 col = mix(cDeepRed, cOrange, smoothstep(0.06, 0.45, temp));
            col = mix(col, cGold, smoothstep(0.45, 0.80, temp));
            col = mix(col, cCore, smoothstep(0.80, 1.18, temp));

            if (uAdditive > 0.5) {
              float innerAlpha = alpha * smoothstep(0.42, 0.96, temp) * 0.36 * uFirePower;
              gl_FragColor = vec4(col * innerAlpha, innerAlpha);
            } else {
              float finalAlpha = clamp(alpha * mix(0.86, 0.96, smoothstep(0.25, 0.9, temp)) * (0.78 + 0.22 * uFirePower), 0.0, 0.96);
              gl_FragColor = vec4(col, finalAlpha);
            }
          }
        `,
        transparent: true,
        depthWrite: false,
        depthTest: true,
        side: THREE.DoubleSide,
        blending: isAdditive ? THREE.AdditiveBlending : THREE.NormalBlending,
      });

    const primaryMat = makeFlameMat(false);
    const primaryMesh = new THREE.Mesh(primaryGeo, primaryMat);
    primaryMesh.name = 'FireplaceOrganicFlames';
    primaryMesh.renderOrder = 3;
    primaryMesh.frustumCulled = false;

    const additiveMat = makeFlameMat(true);
    const additiveMesh = new THREE.Mesh(additiveGeo, additiveMat);
    additiveMesh.name = 'FireplaceFlameCore';
    additiveMesh.renderOrder = 4;
    additiveMesh.frustumCulled = false;

    this.flamePrimaryMesh = primaryMesh;
    this.flameAdditiveMesh = additiveMesh;
    this.group.add(primaryMesh, additiveMesh);
    this.disposables.push(primaryGeo, primaryMat, additiveGeo, additiveMat);
  }

  /**
   * Builds 34 crisp rising convective sparks (1 InstancedMesh) + 5 subtle dark flue heat wisps.
   */
  private buildSparksAndWisps(): { sparks: THREE.InstancedMesh; wisps: THREE.InstancedMesh } {
    const u = this.assets.unit;
    const rng = mulberry32(907);

    const sparkGeo = new THREE.OctahedronGeometry(0.56 * u, 0);
    sparkGeo.scale(0.62, 2.25, 0.62);

    const sparkMat = new THREE.MeshBasicMaterial({
      color: '#ffffff',
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: true,
    });

    const sparks = new THREE.InstancedMesh(sparkGeo, sparkMat, this.sparkCount);
    sparks.name = 'FireplaceRisingSparks';
    sparks.renderOrder = 5;
    sparks.frustumCulled = false;

    for (let i = 0; i < this.sparkCount; i++) {
      this.sparkSeeds.push({
        phase: rng(),
        speed: lerp(0.30, 0.68, rng()),
        baseX: FIREBOX_BACK_X + lerp(3.4, 10.0, rng()),
        baseZ: FIREBOX_CENTER_Z + (rng() - 0.5) * 19.0,
        swirlAmp: lerp(1.3, 3.8, rng()),
        swirlFreq: lerp(2.2, 5.2, rng()),
        driftX: (rng() - 0.55) * 3.6,
        driftZ: (rng() - 0.5) * 7.8,
        size: lerp(0.50, 1.15, rng()),
        maxRise: lerp(22.0, 36.5, rng()),
      });
      this.sparkDummy.position.set(0, -100, 0);
      this.sparkDummy.scale.setScalar(0.0001);
      this.sparkDummy.updateMatrix();
      sparks.setMatrixAt(i, this.sparkDummy.matrix);
      sparks.setColorAt(i, this.sparkColMid);
    }
    sparks.instanceMatrix.needsUpdate = true;
    if (sparks.instanceColor) sparks.instanceColor.needsUpdate = true;

    const wispGeo = new THREE.PlaneGeometry(11.0 * u, 11.0 * u);
    const wispMat = new THREE.MeshBasicMaterial({
      map: this.assets.softGlowTex,
      color: '#1c100a',
      transparent: true,
      opacity: 0.08,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const wisps = new THREE.InstancedMesh(wispGeo, wispMat, this.wispCount);
    wisps.name = 'FireplaceFlueWisps';
    wisps.renderOrder = 2;
    wisps.frustumCulled = false;

    this.group.add(sparks, wisps);
    this.disposables.push(sparkGeo, sparkMat, wispGeo, wispMat);
    return { sparks, wisps };
  }

  setFirewoodCount(count: number): void {
    this.firewoodExtraGroup.visible = count >= 1;
  }

  setQuality(quality: QualityLevel): void {
    this.activeSparkCount = quality === 'high' ? this.sparkCount : quality === 'medium' ? 22 : 12;
    this.sparkMesh.count = this.activeSparkCount;
    this.qualityAllowsWisps = quality !== 'low';
    this.wispMesh.visible = this.qualityAllowsWisps && this.uFirePower.value > 0.08;
  }

  update(
    elapsedSec: number,
    hearthFlamePower: number,
    _daylight: number,
    hearthEmberPower?: number
  ): HearthFlickerState {
    const u = this.assets.unit;
    const firePower = clamp01(hearthFlamePower);
    const emberPower = clamp01(hearthEmberPower ?? lerp(0.76, 1.0, firePower));

    const slowDraft = Math.sin(elapsedSec * 1.37) * 0.55 + Math.sin(elapsedSec * 2.29 + 1.1) * 0.45;
    const midFlicker = Math.sin(elapsedSec * 5.83 + 0.7) * 0.55 + Math.sin(elapsedSec * 8.91 + 2.4) * 0.45;
    const microPop = Math.sin(elapsedSec * 15.73 + 1.9) * 0.6 + Math.sin(elapsedSec * 23.17 + 0.3) * 0.4;
    const surge = Math.pow(Math.max(0, Math.sin(elapsedSec * 0.83 + Math.sin(elapsedSec * 0.37) * 1.4)), 3.0);

    const flicker = clamp01(0.86 + slowDraft * 0.065 + midFlicker * 0.065 + microPop * 0.032 + surge * 0.14);
    const emberPulse = 0.84 + slowDraft * 0.10 + surge * 0.12 * firePower;

    const swayScale = Math.min(1, firePower * 1.4);
    const swayX = Math.sin(elapsedSec * 3.7 + 0.5) * 1.2 * u * swayScale;
    const swayY = (slowDraft * 1.1 + surge * 2.2) * u * swayScale;
    const swayZ = (Math.sin(elapsedSec * 2.9) * 2.0 + Math.cos(elapsedSec * 6.3) * 0.8) * u * swayScale;

    this.uTime.value = elapsedSec;
    this.uFirePower.value = firePower;
    this.uEmberPower.value = emberPower;
    this.uFlicker.value = flicker;
    this.uEmberPulse.value = emberPulse;
    this.uFireLightPos.value.set(
      (FIREBOX_BACK_X + 6.8) * u + swayX * 0.6,
      (HEARTH_TOP_Y + 9.2) * u + swayY * 0.7,
      FIREBOX_CENTER_Z * u + swayZ * 0.8
    );

    const hasFlames = firePower > 0.015;
    this.flamePrimaryMesh.visible = hasFlames;
    this.flameAdditiveMesh.visible = hasFlames;
    this.sparkMesh.visible = firePower > 0.08;
    this.wispMesh.visible = this.qualityAllowsWisps && firePower > 0.08;

    if (this.sparkMesh.visible) {
      const count = this.activeSparkCount;
      for (let i = 0; i < count; i++) {
        const s = this.sparkSeeds[i];
        const life = (elapsedSec * s.speed + s.phase) % 1.0;
        const cycleIdx = Math.floor(elapsedSec * s.speed + s.phase);
        const activeCycle = Math.sin(cycleIdx * 12.9898 + i * 78.233) > -0.42;

        if (!activeCycle) {
          this.sparkDummy.position.set(0, -10, 0);
          this.sparkDummy.scale.setScalar(0.0001);
          this.sparkDummy.updateMatrix();
          this.sparkMesh.setMatrixAt(i, this.sparkDummy.matrix);
          continue;
        }

        const rise = life * s.maxRise * (0.85 + 0.25 * firePower);
        const yLayout = Math.min(FIREBOX_LINTEL_Y - 1.2, HEARTH_TOP_Y + 3.4 + rise);
        const swirlAngle = elapsedSec * s.swirlFreq + i * 2.1 + life * 5.0;
        const swaySpread = smoothstep(0.0, 0.75, life);
        const xLayout = Math.max(
          FIREBOX_BACK_X + 1.4,
          Math.min(FIREBOX_FRONT_X + 2.5, s.baseX + s.driftX * life + Math.cos(swirlAngle) * s.swirlAmp * 0.45 * swaySpread)
        );
        const zLayout = Math.max(
          FIREBOX_MIN_Z + 2.4,
          Math.min(FIREBOX_MAX_Z - 2.4, s.baseZ + s.driftZ * life + Math.sin(swirlAngle) * s.swirlAmp * swaySpread)
        );

        const env = smoothstep(0.0, 0.10, life) * (1.0 - smoothstep(0.58, 1.0, life));
        const twinkle = 0.72 + 0.28 * Math.sin(elapsedSec * 19.0 + i * 4.7);
        const sc = s.size * env * twinkle * firePower;

        this.sparkDummy.position.set(xLayout * u, yLayout * u, zLayout * u);
        this.sparkDummy.rotation.set(
          Math.sin(swirlAngle) * 0.28,
          0.78,
          -Math.cos(swirlAngle) * 0.25
        );
        this.sparkDummy.scale.set(sc, sc * (1.0 + (1.0 - life) * 0.55), sc);
        this.sparkDummy.updateMatrix();
        this.sparkMesh.setMatrixAt(i, this.sparkDummy.matrix);

        if (life < 0.38) {
          this.sparkColor.copy(this.sparkColHot).lerp(this.sparkColMid, life / 0.38);
        } else {
          this.sparkColor.copy(this.sparkColMid).lerp(this.sparkColCool, (life - 0.38) / 0.62);
        }
        this.sparkColor.multiplyScalar(1.95 * env * twinkle * firePower);
        this.sparkMesh.setColorAt(i, this.sparkColor);
      }
      this.sparkMesh.instanceMatrix.needsUpdate = true;
      if (this.sparkMesh.instanceColor) this.sparkMesh.instanceColor.needsUpdate = true;
    }

    if (this.wispMesh.visible) {
      for (let i = 0; i < this.wispCount; i++) {
        const life = (elapsedSec * (0.18 + i * 0.03) + i * 0.21) % 1.0;
        const wy = HEARTH_TOP_Y + 21.0 + life * 16.5;
        const wx = FIREBOX_BACK_X + 4.8 + Math.sin(elapsedSec * 0.9 + i * 1.9) * 1.4;
        const wz = FIREBOX_CENTER_Z + Math.cos(elapsedSec * 0.7 + i * 2.5) * 6.5;
        const sc = (0.7 + life * 0.8) * Math.sin(life * Math.PI) * firePower;
        this.wispDummy.position.set(wx * u, wy * u, wz * u);
        this.wispDummy.rotation.set(0, 0.78, life * 0.5);
        this.wispDummy.scale.setScalar(Math.max(0.001, sc));
        this.wispMesh.setMatrixAt(i, this.wispDummy.matrix);
      }
      this.wispMesh.instanceMatrix.needsUpdate = true;
    }

    const activeFlameIntensity = 0.84 + (flicker - 0.5) * 0.42 + surge * 0.14;
    const calmEmberIntensity = 0.90 + slowDraft * 0.07;
    this.flickerState.intensity = lerp(calmEmberIntensity, activeFlameIntensity, smoothstep(0.05, 0.45, firePower));
    this.flickerState.colorTemp = clamp01(((flicker - 0.72) * 2.6 + surge * 0.45) * smoothstep(0.05, 0.5, firePower));
    this.flickerState.offsetX = swayX;
    this.flickerState.offsetY = swayY;
    this.flickerState.offsetZ = swayZ;
    return this.flickerState;
  }

  dispose(): void {
    for (const d of this.disposables) {
      d.dispose();
    }
    this.disposables.length = 0;
  }
}
