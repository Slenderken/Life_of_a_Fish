import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

export interface YellowRaincoatHandle {
  readonly group: THREE.Group;
  visible: boolean;
  readonly hoodUp: boolean;
  setHood: (up: boolean) => void;
  animate: (swayValue: number, seatedEase?: number) => void;
  dispose: () => void;
}

const TAU = Math.PI * 2;
const BIND_SCALE = 50.207995;
const ORIGIN = new THREE.Vector3(145.1796875, 67.219467, -187.975616);
const DESIGN_TO_BIND = new THREE.Matrix4().set(
  0, 0.819192 * BIND_SCALE, -0.573516 * BIND_SCALE, ORIGIN.x,
  0, 0.573516 * BIND_SCALE, 0.819192 * BIND_SCALE, ORIGIN.y,
  BIND_SCALE, 0, 0, ORIGIN.z,
  0, 0, 0, 1
);
const BIND_TO_DESIGN = DESIGN_TO_BIND.clone().invert();
const HOOD_RAISED = 'Raised storm hood';
const HOOD_FOLDED = 'Folded storm hood';

const v = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const wLerp = THREE.MathUtils.lerp;
const wClamp = THREE.MathUtils.clamp;
const wSmooth = THREE.MathUtils.smoothstep;

function profile(rows: number[][], p: number): number[] {
  const i = rows.findIndex((row) => row[0] >= p);
  if (i <= 0) return rows[i < 0 ? rows.length - 1 : 0].slice(1);
  const a = rows[i - 1];
  const b = rows[i];
  const w = (p - a[0]) / (b[0] - a[0]);
  return a.slice(1).map((n, j) => wLerp(n, b[j + 1], w));
}

function softProfile(rows: number[][], p: number): number[] {
  const i = rows.findIndex((row) => row[0] >= p);
  if (i <= 0) return rows[i < 0 ? rows.length - 1 : 0].slice(1);
  const left = rows[i - 1];
  const right = rows[i];
  const prev = rows[Math.max(0, i - 2)];
  const next = rows[Math.min(i + 1, rows.length - 1)];
  const width = right[0] - left[0];
  const t = (p - left[0]) / width;
  const t2 = t * t;
  const t3 = t2 * t;
  return left.slice(1).map((y, k) => {
    const b = right[k + 1];
    const a = prev[k + 1];
    const c = next[k + 1];
    const m0 = ((b - a) / (right[0] - prev[0])) * width;
    const m1 = ((c - y) / (next[0] - left[0])) * width;
    return (2 * t3 - 3 * t2 + 1) * y + (t3 - 2 * t2 + t) * m0 + (-2 * t3 + 3 * t2) * b + (t3 - t2) * m1;
  });
}

const BODY_PROFILE: number[][] = [
  [0.291, 0.078, 0.017, 0.065, 0.058], [0.32, 0.107, 0.014, 0.073, 0.08],
  [0.351, 0.113, 0.015, 0.077, 0.073], [0.382, 0.105, 0.021, 0.081, 0.073],
  [0.41, 0.093, 0.029, 0.073, 0.067],  [0.442, 0.081, 0.034, 0.06, 0.058],
  [0.472, 0.076, 0.031, 0.066, 0.055], [0.506, 0.082, 0.028, 0.074, 0.062],
  [0.534, 0.099, 0.024, 0.074, 0.065], [0.553, 0.108, 0.016, 0.074, 0.06],
  [0.567, 0.104, 0.014, 0.064, 0.058], [0.583, 0.075, 0.015, 0.055, 0.051],
  [0.599, 0.042, 0.026, 0.046, 0.047], [0.614, 0.031, 0.026, 0.041, 0.033],
  [0.621, 0.03, 0.028, 0.037, 0.032],
];

const ARM_PROFILE: number[][] = [
  [0.067, 0.558, -0.007, 0.044, 0.04],  [0.092, 0.567, -0.004, 0.041, 0.044],
  [0.115, 0.565, -0.004, 0.037, 0.044], [0.148, 0.565, -0.006, 0.036, 0.041],
  [0.184, 0.565, -0.009, 0.035, 0.039], [0.218, 0.562, -0.008, 0.034, 0.037],
  [0.258, 0.56, -0.006, 0.032, 0.035],  [0.281, 0.56, -0.006, 0.034, 0.036],
  [0.309, 0.556, -0.004, 0.031, 0.036], [0.324, 0.555, -0.002, 0.027, 0.033],
];

const LEG_PROFILE: number[][] = [
  [0.043, 0.044, 0.058, 0.009, 0.037, 0.064], [0.065, 0.043, 0.053, 0.009, 0.036, 0.048],
  [0.085, 0.042, 0.054, 0.007, 0.034, 0.037], [0.112, 0.044, 0.057, 0.008, 0.039, 0.038],
  [0.16, 0.044, 0.056, 0.005, 0.047, 0.05],   [0.197, 0.046, 0.052, 0.008, 0.047, 0.051],
  [0.23, 0.046, 0.05, 0.016, 0.048, 0.052],   [0.266, 0.05, 0.056, 0.016, 0.052, 0.059],
  [0.303, 0.055, 0.054, 0.016, 0.059, 0.065], [0.344, 0.056, 0.057, 0.012, 0.062, 0.076],
  [0.376, 0.052, 0.055, 0.012, 0.057, 0.074],
];

const HOOD_PROFILE: number[][] = [
  [0.605, 0.234, -0.109, 0.213, 2.86], [0.64, 0.262, -0.095, 0.228, 2.47],
  [0.686, 0.292, -0.078, 0.256, 2.27], [0.73, 0.334, -0.065, 0.279, 2.15],
  [0.771, 0.353, -0.06, 0.287, 2.11],  [0.812, 0.343, -0.064, 0.279, 2.12],
  [0.855, 0.313, -0.068, 0.271, 2.14], [0.902, 0.284, -0.065, 0.262, 2.18],
  [0.948, 0.256, -0.057, 0.245, 2.23], [0.994, 0.228, -0.044, 0.223, 2.26],
  [1.036, 0.199, -0.02, 0.195, 2.3],   [1.077, 0.173, 0.004, 0.167, 2.33],
  [1.114, 0.143, 0.028, 0.133, 2.34],  [1.143, 0.108, 0.039, 0.103, 2.32],
  [1.158, 0.074, 0.048, 0.073, 2.29],  [1.166, 0.041, 0.052, 0.05, 2.29],
  [1.17, 0.011, 0.055, 0.018, 2.29],   [1.171, 0.001, 0.054, 0.003, 2.29],
];

function fittedBody(y: number, a: number, ease = 0, fold = 0): THREE.Vector3 {
  const [rx, cz, front, back] = profile(BODY_PROFILE, y);
  const c = Math.cos(a);
  const s = Math.sin(a);
  const pleat = fold * (Math.sin(6 * a + y * 29) + 0.36 * Math.sin(11 * a - y * 42));
  return v(-0.005 + s * (rx + ease + pleat), y, cz + c * ((c >= 0 ? front : back) + ease + pleat));
}

function fittedArm(x: number, a: number, side: number, ease = 0, fold = 0): THREE.Vector3 {
  const [cy, cz, ry, rz] = profile(ARM_PROFILE, x);
  const pleat = fold * Math.sin(5 * a - x * 65) * Math.sin(Math.PI * wClamp((x - 0.09) / 0.23, 0, 1));
  return v(side * x, cy + Math.cos(a) * (ry + ease + pleat), cz + Math.sin(a) * (rz + ease + pleat));
}

function fittedLeg(y: number, a: number, side: number, ease = 0, fold = 0): THREE.Vector3 {
  const [l, r, cz, rx, rz] = profile(LEG_PROFILE, y);
  const pleat = fold * (Math.sin(5 * a + y * 36) + 0.4 * Math.cos(9 * a + y * 62));
  const x = wClamp(Math.sin(a) * (rx + ease + pleat), -0.079, 0.079);
  const center = side > 0 ? l : -r;
  return v(center + x, y, cz + Math.cos(a) * (rz + ease + pleat));
}

function fabricMaterial(color: string, grain = 'cotton'): THREE.MeshPhysicalMaterial {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const g = canvas.getContext('2d')!;
  g.fillStyle = color;
  g.fillRect(0, 0, size, size);
  let seed = 301;
  const random = () => {
    seed = (seed * 1664525 + 0x3c6ef35f) >>> 0;
    return seed / 4294967296;
  };
  const bump = document.createElement('canvas');
  bump.width = bump.height = size;
  const n = bump.getContext('2d')!;
  const img = n.createImageData(size, size);
  const colors = g.getImageData(0, 0, size, size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      const grainNoise = (random() - 0.5) * 0.57;
      const weave = 0.16 * Math.cos((x + (grain === 'denim' ? y * 1.3 : 0)) * (TAU / 4));
      const value = wClamp(0.53 + grainNoise + weave + 0.12 * Math.sin(y * (TAU / 4)), 0, 1);
      img.data.set([value * 255, value * 255, value * 255, 255], i);
      for (let k = 0; k < 3; k++) colors.data[i + k] *= 0.91 + value * 0.17;
    }
  }
  g.putImageData(colors, 0, 0);
  n.putImageData(img, 0, 0);

  const mkMap = (image: HTMLCanvasElement, space: THREE.ColorSpace) => {
    const t = new THREE.CanvasTexture(image);
    t.colorSpace = space;
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(2.4, 1.75);
    t.anisotropy = 4;
    return t;
  };

  return new THREE.MeshPhysicalMaterial({
    map: mkMap(canvas, THREE.SRGBColorSpace),
    bumpMap: mkMap(bump, THREE.NoColorSpace),
    bumpScale: 0.00049,
    roughness: 0.87,
    sheen: 0.54,
    sheenRoughness: 0.87,
    sheenColor: new THREE.Color(color).lerp(new THREE.Color('white'), 0.36),
    side: THREE.DoubleSide,
  });
}

function solidMaterial(color: string, roughness = 0.71, metalness = 0): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ color, roughness, metalness, side: THREE.DoubleSide });
}

function coatedShell(
  color: string,
  { roughness = 0.44, clearcoat = 0.27, clearcoatRoughness = 0.36, specularIntensity = 0.68 } = {}
): THREE.MeshPhysicalMaterial {
  return new THREE.MeshPhysicalMaterial({
    color,
    roughness,
    metalness: 0,
    clearcoat,
    clearcoatRoughness,
    specularIntensity,
    side: THREE.DoubleSide,
  });
}

function buildSurface(
  fn: (u: number, w: number) => THREE.Vector3,
  uCount = 36,
  vCount = 22,
  thickness = 0.003,
  reverse = false,
  wrap = false
): THREE.BufferGeometry {
  const p: number[] = [];
  const uv: number[] = [];
  const indices: number[] = [];
  const s = uCount + 1;
  const count = s * (vCount + 1);
  for (let j = 0; j <= vCount; j++) {
    for (let i = 0; i <= uCount; i++) {
      const u = i / uCount;
      const w = j / vCount;
      p.push(...fn(u, w).toArray());
      uv.push(u, w);
    }
  }
  const tri = (a: number, b: number, c: number) => indices.push(a, reverse ? c : b, reverse ? b : c);
  for (let j = 0; j < vCount; j++) {
    for (let i = 0; i < uCount; i++) {
      const a = j * s + i;
      tri(a, a + 1, a + s);
      tri(a + 1, a + s + 1, a + s);
    }
  }
  const front = new THREE.BufferGeometry();
  front.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
  front.setIndex(indices);
  front.computeVertexNormals();
  const normals = front.attributes.normal;
  if (wrap) {
    for (let j = 0; j <= vCount; j++) {
      const a = j * s;
      const b = a + uCount;
      const n = v().fromBufferAttribute(normals, a).add(v().fromBufferAttribute(normals, b)).normalize();
      normals.setXYZ(a, n.x, n.y, n.z);
      normals.setXYZ(b, n.x, n.y, n.z);
    }
  }
  if (!thickness) {
    front.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    return front;
  }
  for (let i = 0; i < count; i++) {
    const n = v().fromBufferAttribute(normals, i);
    const k = i * 3;
    p.push(p[k] - n.x * thickness, p[k + 1] - n.y * thickness, p[k + 2] - n.z * thickness);
    uv.push(uv[i * 2], uv[i * 2 + 1]);
  }
  const frontCount = indices.length;
  for (let i = 0; i < frontCount; i += 3) {
    indices.push(indices[i] + count, indices[i + 2] + count, indices[i + 1] + count);
  }
  const edge = (a: number, b: number) => {
    tri(b, a, a + count);
    tri(b, a + count, b + count);
  };
  for (let i = 0; i < uCount; i++) {
    edge(i, i + 1);
    edge(vCount * s + i + 1, vCount * s + i);
  }
  if (!wrap) {
    for (let j = 0; j < vCount; j++) {
      edge((j + 1) * s, j * s);
      edge(j * s + uCount, (j + 1) * s + uCount);
    }
  }
  front.dispose();
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  if (wrap) {
    for (const offset of [0, count]) {
      for (let j = 0; j <= vCount; j++) {
        const a = offset + j * s;
        const b = a + uCount;
        const n = v()
          .fromBufferAttribute(geo.attributes.normal, a)
          .add(v().fromBufferAttribute(geo.attributes.normal, b))
          .normalize();
        geo.attributes.normal.setXYZ(a, n.x, n.y, n.z);
        geo.attributes.normal.setXYZ(b, n.x, n.y, n.z);
      }
    }
  }
  return geo;
}

const tubePath = (pts: THREE.Vector3[], r = 0.002, sides = 7) =>
  new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), Math.max(5, pts.length * 3), r, sides, false);
const samplePts = (fn: (t: number) => THREE.Vector3, n = 24) =>
  Array.from({ length: n + 1 }, (_, i) => fn(i / n));
const shapeBall = (center: THREE.Vector3, rx: number, ry: number, rz: number, dx = 0) =>
  new THREE.SphereGeometry(1, 14, 10).scale(rx, ry, rz).rotateZ(dx).translate(...center.toArray());

/**
 * Procedural yellow waxed raincoat outfit ("rain-on-pier": hooded yellow coat, flap pockets,
 * bronze snaps, storm trousers, tall amber deck rain boots) skinned directly onto Whale.glb's skeleton.
 */
export function createYellowRaincoatOutfit(body: THREE.SkinnedMesh): YellowRaincoatHandle {
  type Batch = { geo: THREE.BufferGeometry; kind: string; flutter: number };
  type Bin = { mat: THREE.Material; batches: Batch[] };

  const parts = new Map<string, Bin[]>();
  const bins = new Map<string, Bin>();
  const addPart = (name: string, geo: THREE.BufferGeometry, mat: THREE.Material, kind = 'torso', flutter = 0) => {
    if (!parts.has(name)) parts.set(name, []);
    const key = `${name}|${mat.uuid}`;
    if (!bins.has(key)) {
      const bin: Bin = { mat, batches: [] };
      bins.set(key, bin);
      parts.get(name)!.push(bin);
    }
    bins.get(key)!.batches.push({ geo, kind, flutter });
  };
  const line = (
    name: string,
    fn: (t: number) => THREE.Vector3,
    mat: THREE.Material,
    kind = 'torso',
    radius = 0.0017,
    n = 22,
    flutter = 0
  ) => addPart(name, tubePath(samplePts(fn, n), radius), mat, kind, flutter);
  const stitches = (
    name: string,
    fn: (t: number) => THREE.Vector3,
    mat: THREE.Material,
    kind = 'torso',
    n = 23,
    rad = 0.00065,
    flutter = 0
  ) => {
    for (let i = 0; i < n; i++) {
      const a = fn((i + 0.16) / n);
      const c = fn((i + 0.76) / n);
      if (a.distanceToSquared(c) > 2e-8) {
        addPart(name, tubePath([a, a.clone().lerp(c, 0.5), c], rad, 5), mat, kind, flutter);
      }
    }
  };
  const addButton = (
    name: string,
    center: THREE.Vector3,
    metal: THREE.Material,
    land: THREE.Material,
    r = 0.006,
    kind = 'torso'
  ) => {
    addPart(name, shapeBall(center, r, r, 0.0031), metal, kind);
    for (const k of [-1, 1]) {
      addPart(name, shapeBall(center.clone().add(v(k * r * 0.32, 0, 0.00285)), r * 0.15, r * 0.15, 0.0008), land, kind);
    }
  };

  const wax = coatedShell('#e1a325');
  const edge = coatedShell('#e8ac32', { roughness: 0.48, clearcoat: 0.19 });
  const inside = coatedShell('#8c9d87', { roughness: 0.69, clearcoat: 0.06 });
  const rubber = coatedShell('#b3772c', { roughness: 0.37, clearcoat: 0.32, clearcoatRoughness: 0.37 });
  const bootRim = coatedShell('#d69b37', { roughness: 0.44, clearcoat: 0.22 });
  const brass = solidMaterial('#8d6440', 0.4, 0.32);
  const seam = solidMaterial('#a7722d');
  const stitching = solidMaterial('#f1c774');

  // 1. Storm trousers
  {
    const mat = fabricMaterial('#526c6a', 'denim');
    const stitch = solidMaterial('#9eaca0');
    const hem = 0.151;
    const bulk = 0.007;
    const waistY = 0.407;
    const waist = (u: number, w: number, extra = 0) => fittedBody(waistY - 0.017 + 0.017 * w, TAU * u, bulk + extra, 0.001);
    addPart('Storm trousers', buildSurface((u, w) => waist(u, w, 0.0038), 44, 7, 0.0033, false, true), inside);
    const fly = (u: number, w: number, offset = 0) =>
      fittedBody(
        wLerp(waistY - 0.077, waistY - 0.008, w),
        (u - 0.5) * (0.31 + 0.46 * Math.sin(w * Math.PI * 0.61)),
        bulk + 0.008 * (1 - w) + 0.005 + offset
      );
    addPart('Storm trousers', buildSurface((u, w) => fly(u, w), 16, 20, 0.0032), mat);
    stitches('Storm trousers', (t) => fly(0.73, 0.12 + t * 0.83, 0.0013), stitch, 'torso', 14);
    line('Storm trousers', (u) => waist(u, 0.14, 0.005), stitch, 'torso', 0.00105, 44);
    for (const side of [-1, 1]) {
      const region = `leg:${side > 0 ? 'L' : 'R'}`;
      const legFn = (u: number, w: number, ext = 0) => {
        const a = TAU * u;
        const join = wSmooth(w, 0.53, 1);
        const base = fittedLeg(wLerp(hem, 0.31, w), a * side, side, bulk + ext, 0.0018);
        const top = fittedBody(waistY - 0.003, a * side, bulk + ext);
        if (a > Math.PI) {
          const inseam = -Math.sin(a);
          const crotch = fittedBody(0.302 + 0.005 * Math.cos(a), 0, bulk + ext * 0.3);
          const fPt = fittedBody(waistY - 0.003, 0, bulk + ext);
          const bPt = fittedBody(waistY - 0.003, Math.PI, bulk + ext);
          top.x = -0.005;
          top.y = wLerp(waistY - 0.003, crotch.y, inseam ** 1.1);
          top.z = wLerp(bPt.z, fPt.z, (1 + Math.cos(a)) * 0.5) + 0.012 * inseam;
        }
        return base.lerp(top, join);
      };
      addPart('Storm trousers', buildSurface((u, w) => legFn(u, w), 40, 38, 0.0033, side < 0, true), mat, region);
      for (const delta of [-0.021, 0.018]) {
        stitches('Storm trousers', (t) => legFn(0.25 + delta, 0.06 + 0.88 * t, 0.0027), stitch, region, 28, 0.00075);
      }
    }
  }

  // 2. Long waxed yellow raincoat + snap placket + pockets + cuffs + collar + raised/folded hood
  {
    const form = (y: number, a: number, offset = 0) => {
      const c = Math.cos(a);
      const s = Math.sin(a);
      const upper = fittedBody(y, a, 0.026 * (1 - 0.85 * wSmooth(y, 0.545, 0.611)) + offset, 0.0018);
      if (y >= 0.418) return upper;
      const [rx, cz, front, back] = profile(
        [
          [0.143, 0.146, 0.024, 0.128, 0.125], [0.188, 0.145, 0.021, 0.123, 0.119],
          [0.235, 0.141, 0.018, 0.116, 0.116], [0.285, 0.137, 0.018, 0.111, 0.113],
          [0.333, 0.132, 0.016, 0.107, 0.104], [0.375, 0.119, 0.022, 0.1, 0.086],
          [0.418, 0.104, 0.028, 0.092, 0.081],
        ],
        y
      );
      const fold =
        (0.0023 + 0.0028 * (1 - wSmooth(y, 0.14, 0.42))) *
        (0.68 * Math.sin(9 * a + y * 16) + 0.37 * Math.cos(15 * a - y * 28));
      return v(-0.005 + s * (rx + offset + fold), y, cz + c * ((c >= 0 ? front : back) + fold + offset)).lerp(
        upper,
        wSmooth(y, 0.351, 0.418)
      );
    };
    const shell = (u: number, w: number, extra = 0) => {
      const a0 = u * TAU;
      const back = Math.abs(a0 - Math.PI);
      const hem = 0.151 + 0.203 * (1 - wSmooth(back, 0.11, 0.63)) ** 1.1 + 0.008 * Math.sin(2 * a0) ** 2;
      const top = 0.608 - 0.024 * Math.max(0, Math.cos(a0)) ** 2;
      const y = wLerp(hem, top, w);
      const gap = 0.016 + 0.125 * (1 - wSmooth(y, 0.15, 0.278));
      return form(y, wLerp(gap, TAU - gap, u), extra);
    };

    const name = 'Long waxed raincoat';
    addPart(name, buildSurface((u, w) => shell(u, w), 72, 60, 0.007), wax, 'coat', 0.21);
    addPart(name, buildSurface((u, w) => shell(u, w * 0.035, 0.0045 + 0.0025 * Math.sin(Math.PI * w)), 72, 7, 0.005), edge, 'coat', 0.21);
    stitches(name, (u) => shell(u, 0.055, 0.0028), stitching, 'coat', 48, 0.00086, 0.21);
    for (const side of [0, 1]) {
      addPart(name, buildSurface((u, w) => shell(wLerp(side, side ? 0.977 : 0.023, u), w, 0.0047), 8, 52, 0.0045, side === 1), edge, 'coat', 0.21);
      line(name, (t) => shell(side, t, 0.0062), edge, 'coat', 0.0029, 40, 0.21);
      stitches(name, (t) => shell(side ? 0.73 : 0.27, 0.07 + 0.76 * t, 0.0018), seam, 'coat', 30, 0.00083, 0.21);
    }

    const placket = (u: number, w: number) =>
      form(wLerp(0.265, 0.578, w), wLerp(-0.035, 0.185, u), 0.007 + 0.003 * Math.sin(Math.PI * u));
    addPart('Snap storm placket', buildSurface(placket, 10, 36, 0.0053), edge, 'coat');
    line('Snap storm placket', (t) => placket(0.93, t).add(v(0, 0, 0.0021)), seam, 'coat', 0.0011, 26);
    for (let i = 0; i < 5; i++) {
      addButton('Bronze snaps', placket(0.51, 0.1 + 0.176 * i).add(v(0, 0, 0.0036)), brass, edge, 0.0062, 'coat');
    }

    for (const side of [-1, 1]) {
      const cx = side * 0.64;
      const py = 0.242;
      const width = 0.65;
      const height = 0.09;
      const base = 0.009;
      const fit = (u: number, w: number, extra = 0) => {
        const a = cx + (u - 0.5) * width * (0.73 + 0.27 * Math.sin(w * Math.PI * 0.5));
        return form(
          py + height * w - 0.012 * (1 - w) * (1 - Math.sin(u * Math.PI)) + 0.004 * w * Math.sin(Math.PI * u),
          a,
          base + extra + 0.005 * Math.sin(Math.PI * u) * Math.sin(Math.PI * w)
        );
      };
      addPart('Box-pleat rain pockets', buildSurface((u, w) => fit(u, w), 16, 12, 0.0047), wax, 'coat');
      addPart('Box-pleat rain pockets', buildSurface((u, w) => fit(u, 0.88 + w * 0.12, 0.0033), 16, 6, 0.0035), edge, 'coat');
      line('Box-pleat rain pockets', (t) => fit(t, 0.96, 0.005), edge, 'coat', 0.0019, 14);
      for (const u of [0.035, 0.966]) stitches('Box-pleat rain pockets', (t) => fit(u, t * 0.94 + 0.021, 0.0028), seam, 'coat', 10);
      stitches('Box-pleat rain pockets', (t) => fit(t, 0.035, 0.0026), seam, 'coat', 12);
      const flap = (u: number, w: number) => fit(u, wLerp(0.69 + 0.105 * (1 - Math.sin(Math.PI * u)), 1.05, w), 0.0073);
      addPart('Box-pleat rain pockets', buildSurface(flap, 16, 9, 0.0049), edge, 'coat');
      line('Box-pleat rain pockets', (t) => flap(t, 0), seam, 'coat', 0.0012, 16);
      addButton('Box-pleat rain pockets', flap(0.5, 0.21).add(v(0, 0, 0.003)), brass, seam, 0.0043, 'coat');
    }

    for (const side of [-1, 1]) {
      const region = `arm:${side > 0 ? 'L' : 'R'}`;
      const start = 0.08;
      const end = 0.318;
      const bulk = 0.0145;
      const cuff = 0.043;
      const fit = (u: number, w: number, extra = 0) =>
        fittedArm(wLerp(start, end, w), TAU * u, side, bulk + extra + 0.0025 * Math.sin(Math.PI * w), 0.0026);
      addPart('Storm cuffs', buildSurface((u, w) => fit(u, w), 32, 22, 0.004, side < 0, true), wax, region);
      const width = cuff / (end - start);
      addPart('Storm cuffs', buildSurface((u, w) => fit(u, 1 - width + width * w, 0.0033 + 0.002 * Math.sin(Math.PI * w)), 32, 7, 0.003, side < 0, true), edge, region);
      line('Storm cuffs', (t) => fit(t, 1 - width, 0.006), seam, region, 0.001, 24);
      stitches('Storm cuffs', (t) => fit(0.58, t * 0.84 + 0.1, 0.0015), seam, region, 14, 0.0006);
    }

    const cForm = (u: number, w: number, extra = 0) => {
      const a = u * TAU;
      return fittedBody(0.617 - 0.023 * Math.max(0, Math.cos(a)) ** 2 - 0.017 * (1 - w), a, 0.014 + extra + 0.005 * Math.sin(w * Math.PI));
    };
    addPart('Soft storm collar', buildSurface((u, w) => cForm(u, w), 44, 7, 0.0038, false, true), edge);
    line('Soft storm collar', (t) => cForm(t, 0.93, 0.0013), inside, 'torso', 0.0019, 40);

    const binding = coatedShell('#b47820', { roughness: 0.5, clearcoat: 0.13 });
    const hoodInside = coatedShell('#bc852a', { roughness: 0.64, clearcoat: 0.07 });
    const raised = (u: number, w: number, lip = 0) => {
      const y = wLerp(0.603, 1.171, w);
      const [rx, cz, rz, maxAngle] = softProfile(HOOD_PROFILE, y);
      const a = (u - 0.5) * 2 * maxAngle;
      const depth = rz + 0.0036 * Math.cos(7 * a + y * 10) * (1 - wSmooth(y, 1.09, 1.17));
      const brim = wSmooth(Math.abs(u - 0.5), 0.267, 0.5) * wSmooth(y, 0.86, 1.085) * (1 - wSmooth(y, 1.117, 1.17));
      const roll = Math.sin(Math.PI * w) ** 1.6;
      const front = cz - Math.cos(a) * (depth + lip) + 0.007 * Math.sin(a * 5) * roll + 0.055 * brim;
      return v(-0.005 + Math.sin(a) * (rx + lip * 0.6), y - 0.059 * brim + lip * 0.38, front);
    };
    addPart(HOOD_RAISED, buildSurface((u, w) => raised(u, w), 54, 60, 0.007, true), wax, 'hood');
    for (const side of [0, 1]) {
      const left = side === 0;
      const expand = (u: number, w: number) =>
        raised(left ? 0.027 * u : 1 - 0.027 * u, w, 0.004 + 0.0027 * Math.sin(u * Math.PI));
      addPart(HOOD_RAISED, buildSurface(expand, 10, 48, 0.006, left), edge, 'hood');
      line(HOOD_RAISED, (t) => raised(side, t, 0.006), binding, 'hood', 0.003, 42);
      stitches(HOOD_RAISED, (t) => raised(left ? 0.046 : 0.954, 0.02 + 0.93 * t, 0.004), stitching, 'hood', 40, 0.00085);
      const facing = (u: number, w: number) => {
        const p = raised(left ? 0.047 * u : 1 - 0.047 * u, w, -0.0043);
        p.z -= 0.011 * Math.sin(u * Math.PI * 0.5);
        return p;
      };
      addPart(HOOD_RAISED, buildSurface(facing, 9, 46, 0.004, !left), hoodInside, 'hood');
    }
    line(HOOD_RAISED, (t) => raised(0.5, 0.05 + 0.939 * t, 0.0039), edge, 'hood', 0.002, 30);
    for (const side of [-1, 1]) {
      stitches(HOOD_RAISED, (t) => raised(0.5 + side * (0.17 - 0.08 * t), 0.15 + 0.73 * t, 0.0024), stitching, 'hood', 30, 0.00075);
    }

    const folded = (u: number, w: number, extra = 0) => {
      const a = wLerp(-2.61, 2.61, u);
      const front = wSmooth(-Math.cos(a), 0.05, 0.92);
      const rise = Math.sin(Math.PI * w) ** 0.78;
      const rx = wLerp(0.127, 0.047, w) + 0.032 * rise;
      const rz = wLerp(0.152, 0.062, w) + 0.032 * rise;
      const y = wLerp(0.531 + 0.039 * front, 0.595 - 0.008 * front, w) + (0.031 + 0.028 * front) * rise;
      return v(-0.005 + Math.sin(a) * (rx + extra), y + extra * 0.7, -0.014 + 0.032 * w - Math.cos(a) * (rz + extra));
    };
    addPart(HOOD_FOLDED, buildSurface((u, w) => folded(u, w), 50, 24, 0.0068, true), wax);
    addPart(HOOD_FOLDED, buildSurface((u, w) => folded(u, 0.69 + 0.31 * w, 0.003), 50, 8, 0.005, true), inside);
    line(HOOD_FOLDED, (u) => folded(u, 0.86, 0.005), edge, 'torso', 0.0051, 35);
    stitches(HOOD_FOLDED, (u) => folded(u, 0.46, 0.0045), stitching, 'torso', 32, 0.0009);
    for (const side of [0, 1]) line(HOOD_FOLDED, (t) => folded(side, t, 0.0038), binding, 'torso', 0.0029, 12);
  }

  // 3. Tall amber deck rain boots
  {
    const soleMat = solidMaterial('#594333');
    const height = 0.164;
    for (const side of [-1, 1]) {
      const sideId = side > 0 ? 'L' : 'R';
      const soleRegion = `sole:${sideId}`;
      const bootRegion = `boot:${sideId}`;
      const center = side > 0 ? 0.043 : -0.05;
      const bootShell = (u: number, y: number, extra = 0) => {
        const [rx, front, back, z] = profile(
          [
            [-0.006, 0.048, 0.067, 0.054, 0.025], [0.012, 0.05, 0.072, 0.054, 0.026],
            [0.027, 0.05, 0.074, 0.054, 0.028],   [0.045, 0.047, 0.071, 0.05, 0.024],
            [0.06, 0.043, 0.059, 0.051, 0.015],   [0.076, 0.038, 0.043, 0.044, 0.009],
            [0.11, 0.042, 0.049, 0.052, 0.009],   [0.15, 0.046, 0.053, 0.055, 0.007],
            [0.18, 0.051, 0.058, 0.058, 0.006],
          ],
          y
        );
        const a = u * TAU;
        const c = Math.cos(a);
        const p = v(center + Math.sin(a) * (rx + extra), y, z + c * ((c > 0 ? front : back) + extra));
        const heel = (1 - wSmooth(y, 0.036, 0.075)) * Math.max(0, -c) ** 1.1;
        p.z -= 0.013 * heel;
        p.x += 0.008 * heel * Math.sin(a);
        if (y > 0.07) return p.lerp(fittedLeg(y, a, side, 0.017 + extra), wSmooth(y, 0.07, 0.106));
        return p;
      };
      addPart('Deck boots', buildSurface((u, w) => bootShell(u, wLerp(-0.001, height, w)), 36, 24, 0.0046, false, true), rubber, bootRegion);
      addPart('Deck boots', buildSurface((u, w) => bootShell(u, wLerp(-0.006, 0.015, w), 0.003 + Math.sin(w * Math.PI) * 0.002), 36, 7, 0.0037, false, true), soleMat, soleRegion);
      addPart(
        'Deck boots',
        buildSurface(
          (u, w) => {
            const pt = bootShell(u, -0.005);
            pt.x = wLerp(center, pt.x, w);
            pt.z = wLerp(0.024, pt.z, w);
            return pt;
          },
          36,
          4,
          0.002,
          true,
          true
        ),
        soleMat,
        soleRegion
      );
      addPart('Deck boots', buildSurface((u, w) => bootShell(u, height - 0.016 + w * 0.016, 0.0045 + 0.003 * Math.sin(Math.PI * w)), 36, 8, 0.0038, false, true), bootRim, bootRegion);
      line('Deck boots', (u) => bootShell(u, 0.017, 0.0025), bootRim, soleRegion, 0.0013, 32);
      line('Deck boots', (t) => bootShell(0.5, 0.017 + t * (height - 0.044), 0.002), bootRim, bootRegion, 0.0017, 16);
      line('Deck boots', (t) => bootShell(0.5 + 0.02 * Math.sin(t * Math.PI), height - 0.013 + 0.027 * t, 0.0016), bootRim, bootRegion, 0.0022, 10);
    }
  }

  // Skin weight generator mapped directly to Whale.glb's skeleton
  const bones = body.skeleton.bones;
  const keys = new Map(bones.map((bone, i) => [bone.name, i]));
  const rest: Record<string, THREE.Vector3> = Object.fromEntries(
    bones.map((bone, i) => [
      bone.name,
      v().setFromMatrixPosition(body.skeleton.boneInverses[i].clone().invert()).applyMatrix4(BIND_TO_DESIGN),
    ])
  );

  const wTorso = (p: THREE.Vector3): Array<[string, number]> => {
    const hip = 1 - wSmooth(p.y, 0.362, 0.457);
    const ribs = wSmooth(p.y, 0.433, 0.53);
    const neck = wSmooth(p.y, 0.568, 0.618) * 0.6;
    return [
      ['Pelvis', hip],
      ['Spine01', (1 - hip) * (1 - ribs)],
      ['Spine02', (1 - hip) * ribs * (1 - neck)],
      ['NeckTwist01', (1 - hip) * ribs * neck],
    ];
  };
  const wSleeve = (p: THREE.Vector3, s: string): Array<[string, number]> => {
    const x = Math.abs(p.x);
    const sh = Math.abs(rest[`${s}_Upperarm`].x);
    const el = Math.abs(rest[`${s}_Forearm`].x);
    const clav = 0.55 * (1 - wSmooth(x, sh - 0.032, sh + 0.056));
    const low = wSmooth(x, el - 0.027, el + 0.032);
    return [
      [`${s}_Clavicle`, clav],
      [`${s}_Upperarm`, (1 - clav) * (1 - low)],
      [`${s}_Forearm`, (1 - clav) * low],
    ];
  };
  const wSole = (p: THREE.Vector3, s: string): Array<[string, number]> => {
    const front = rest[`${s}_ToeBase`].z;
    const toe = 0.83 * wSmooth(p.z, front - 0.011, front + 0.038) * (1 - wSmooth(p.y, 0.041, 0.077));
    return [[`${s}_Foot`, 1 - toe], [`${s}_ToeBase`, toe]];
  };
  const wLeg = (p: THREE.Vector3, s: string, isBoot: boolean): Array<[string, number]> => {
    const [hip, knee, ankle] = ['Thigh', 'Calf', 'Foot'].map((n) => rest[`${s}_${n}`].y);
    const pelvis = wSmooth(p.y, hip - 0.087, hip + 0.02);
    const calf = 1 - wSmooth(p.y, knee - 0.051, knee + 0.045);
    const foot = 1 - wSmooth(p.y, ankle + 0.003, ankle + (isBoot ? 0.072 : 0.051));
    const cross = 0.5 * (1 - wSmooth(Math.abs(p.x + 0.005), 0.001, 0.045)) * wSmooth(p.y, 0.255, 0.299);
    const l = (1 - pelvis) * (1 - calf);
    return [
      ['Pelvis', pelvis],
      [`${s}_Thigh`, l * (1 - cross)],
      [`${s === 'L' ? 'R' : 'L'}_Thigh`, l * cross],
      [`${s}_Calf`, (1 - pelvis) * calf * (1 - foot)],
      ...wSole(p, s).map(([bone, w]): [string, number] => [bone, w * (1 - pelvis) * calf * foot]),
    ];
  };
  const wCoat = (p: THREE.Vector3): Array<[string, number]> => {
    const follow = (1 - wSmooth(p.y, 0.18, 0.418)) * (0.57 + 0.36 * wSmooth(p.z, -0.076, 0.116));
    const left = wSmooth(p.x, -0.093, 0.093);
    return [
      ...wTorso(p).map(([bone, w]): [string, number] => [bone, w * (1 - follow)]),
      ['L_Thigh', follow * left],
      ['R_Thigh', follow * (1 - left)],
    ];
  };
  const wHood = (p: THREE.Vector3): Array<[string, number]> => {
    const join = wSmooth(p.y, 0.59, 0.717);
    return [['Spine02', 1 - join], ['Head', join]];
  };

  const computeWeights = (p: THREE.Vector3, region: string): [number[], number[]] => {
    const [kind, side] = region.split(':');
    const raw =
      kind === 'arm'
        ? wSleeve(p, side)
        : kind === 'sole'
          ? wSole(p, side)
          : kind === 'leg' || kind === 'boot'
            ? wLeg(p, side, kind === 'boot')
            : kind === 'coat'
              ? wCoat(p)
              : kind === 'hood'
                ? wHood(p)
                : wTorso(p);
    const top = raw
      .filter(([, w]) => w > 1e-4)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 4);
    const sum = top.reduce((acc, a) => acc + a[1], 0) || 1;
    while (top.length < 4) top.push(['Root', 0]);
    return [top.map((a) => keys.get(a[0]) ?? 0), top.map((a) => a[1] / sum)];
  };

  const worn = new THREE.Group();
  worn.name = 'YellowRaincoatOutfit';
  const assets: Array<{ name: string; mesh: THREE.SkinnedMesh; mat: THREE.Material }> = [];
  const matrix3 = new THREE.Matrix3().setFromMatrix4(DESIGN_TO_BIND);
  const dv = v();

  for (const [name, binList] of parts) {
    for (const { mat, batches } of binList) {
      const batchesWithSkin: THREE.BufferGeometry[] = [];
      for (const { geo, kind, flutter } of batches) {
        const p = geo.attributes.position;
        const si: number[] = [];
        const sw: number[] = [];
        const sway = new Float32Array(p.count * 3);
        const sitEase = new Float32Array(p.count * 3);
        const pt = v();
        for (let i = 0; i < p.count; i++) {
          pt.fromBufferAttribute(p, i);
          const [j, w] = computeWeights(pt, kind);
          si.push(...j);
          sw.push(...w);
          if (kind === 'coat') {
            const drape = 1 - wSmooth(pt.y, 0.237, 0.414);
            const front = wSmooth(pt.z, -0.105, 0.13);
            sitEase[i * 3] = -0.015 * Math.sign(pt.x) * drape;
            sitEase[i * 3 + 1] = -0.011 * drape;
            sitEase[i * 3 + 2] = (0.009 + 0.025 * front) * drape;
          }
          if (flutter) {
            const phase = pt.y * 36 + pt.x * 20;
            sway[i * 3] = 0.0023 * Math.sin(phase) * flutter;
            sway[i * 3 + 1] = 0.00115 * Math.sin(phase * 0.81) * flutter;
            sway[i * 3 + 2] = (0.0036 + 0.004 * (0.6 + 0.4 * Math.sin(phase))) * flutter;
          }
        }
        geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(si, 4));
        geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(sw, 4));
        geo.morphAttributes.position = [
          new THREE.Float32BufferAttribute(sway, 3),
          new THREE.Float32BufferAttribute(sitEase, 3),
        ];
        geo.morphTargetsRelative = true;
        batchesWithSkin.push(geo);
      }

      const designGeometry = mergeGeometries(batchesWithSkin);
      for (const g of batchesWithSkin) g.dispose();
      if (!designGeometry) continue;
      designGeometry.morphTargetsRelative = true;

      const bindGeom = designGeometry.clone().applyMatrix4(DESIGN_TO_BIND);
      bindGeom.morphTargetsRelative = true;
      const srcMorphs = designGeometry.morphAttributes.position;
      const dstMorphs = bindGeom.morphAttributes.position;
      if (srcMorphs && dstMorphs) {
        dstMorphs.forEach((delta, k) => {
          const srcDelta = srcMorphs[k];
          if (!srcDelta) return;
          for (let i = 0; i < delta.count; i++) {
            dv.fromBufferAttribute(srcDelta, i).applyMatrix3(matrix3);
            delta.setXYZ(i, dv.x, dv.y, dv.z);
          }
        });
      }
      designGeometry.dispose();

      const mesh = new THREE.SkinnedMesh(bindGeom, mat);
      mesh.name = name;
      mesh.bind(body.skeleton, body.bindMatrix);
      mesh.castShadow = true;
      mesh.receiveShadow = false;
      mesh.frustumCulled = false;
      mesh.morphTargetDictionary = { FabricSway: 0, SeatedEase: 1 };
      worn.add(mesh);
      assets.push({ name, mesh, mat });
    }
  }

  let isHoodUp = false;
  const setHood = (up: boolean) => {
    isHoodUp = up;
    for (const { name, mesh } of assets) {
      if (name === HOOD_RAISED) mesh.visible = up;
      if (name === HOOD_FOLDED) mesh.visible = !up;
    }
  };
  setHood(false);
  body.add(worn);

  return {
    group: worn,
    get visible() {
      return worn.visible;
    },
    set visible(val: boolean) {
      worn.visible = val;
    },
    get hoodUp() {
      return isHoodUp;
    },
    setHood,
    animate(swayValue: number, seatedEase = 0) {
      for (const a of assets) {
        if (!a.mesh.morphTargetInfluences) continue;
        a.mesh.morphTargetInfluences[0] = swayValue;
        a.mesh.morphTargetInfluences[1] = seatedEase;
      }
    },
    dispose() {
      worn.removeFromParent();
      const mats = new Set<THREE.Material>();
      for (const a of assets) {
        a.mesh.geometry.dispose();
        mats.add(a.mat);
      }
      for (const m of mats) {
        if (m instanceof THREE.MeshPhysicalMaterial || m instanceof THREE.MeshStandardMaterial) {
          m.map?.dispose();
          m.bumpMap?.dispose();
        }
        m.dispose();
      }
    },
  };
}
