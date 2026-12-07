import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { EstateAssets } from './EstateAssets';
import { QualityLevel } from '../types/world';

/**
 * Exact 43-vertex split-rail cedar fence polygon surveyed from Estate.glb
 * (converted from layout units * 0.01 to Three.js world meters).
 * Guarantees zero trees or shrubs ever intrude inside the fenced estate.
 */
const ESTATE_FENCE_POLY: ReadonlyArray<[number, number]> = [
  [12.33, 2.75], [11.10, 4.17], [9.66, 5.38], [8.57, 6.00], [7.98, 6.21], [7.36, 6.28], [6.73, 6.23],
  [5.52, 5.89], [4.42, 5.30], [2.40, 3.81], [1.43, 3.01], [0.63, 2.05], [0.00, 0.96], [-0.50, -0.19],
  [-0.89, -1.38], [-0.99, -2.00], [-0.96, -2.63], [-0.58, -3.82], [0.10, -4.87], [1.12, -5.59],
  [1.71, -5.79], [2.34, -5.80], [2.96, -5.70], [4.13, -5.27], [5.10, -4.48], [5.63, -4.16],
  [6.23, -4.27], [7.32, -4.89], [8.27, -5.71], [9.50, -7.12], [10.50, -7.89], [11.56, -8.55],
  [12.16, -8.74], [12.78, -8.72], [13.33, -8.42], [14.74, -7.18], [15.52, -6.20], [16.04, -5.06],
  [16.17, -3.81], [16.02, -2.57], [15.62, -1.38], [15.02, -0.28], [13.84, 1.18],
];

const ESTATE_CENTER_X = 8.0;
const ESTATE_CENTER_Z = -3.5;

// Deterministic PRNG (Mulberry32) so woodland layout is 100% reproducible
function createRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Smooth deterministic 2D value noise & FBM for organic woodland clumping & ridge hills
function hash2(ix: number, iz: number): number {
  let n = Math.imul(ix, 374761393) + Math.imul(iz, 668265263);
  n = (n ^ (n >>> 13)) >>> 0;
  n = Math.imul(n, 1274126177) >>> 0;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

function noise2(x: number, z: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uz = fz * fz * (3 - 2 * fz);
  const a = hash2(ix, iz);
  const b = hash2(ix + 1, iz);
  const c = hash2(ix, iz + 1);
  const d = hash2(ix + 1, iz + 1);
  return a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz;
}

function fbm2(x: number, z: number): number {
  return (
    noise2(x, z) * 0.56 +
    noise2(x * 2.07 + 17.3, z * 2.07 - 9.4) * 0.29 +
    noise2(x * 4.21 - 5.8, z * 4.21 + 23.1) * 0.15
  );
}

function pointInPolygon(x: number, z: number, poly: ReadonlyArray<[number, number]>): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i];
    const [xj, zj] = poly[j];
    const intersect = zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function distToSegment(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const vx = bx - ax;
  const vz = bz - az;
  const wx = px - ax;
  const wz = pz - az;
  const lenSq = vx * vx + vz * vz;
  const t = lenSq > 1e-9 ? Math.max(0, Math.min(1, (wx * vx + wz * vz) / lenSq)) : 0;
  const dx = px - (ax + t * vx);
  const dz = pz - (az + t * vz);
  return Math.hypot(dx, dz);
}

function signedDistOutsideFence(x: number, z: number): number {
  let minD = Infinity;
  for (let i = 0, j = ESTATE_FENCE_POLY.length - 1; i < ESTATE_FENCE_POLY.length; j = i++) {
    const d = distToSegment(
      x,
      z,
      ESTATE_FENCE_POLY[j][0],
      ESTATE_FENCE_POLY[j][1],
      ESTATE_FENCE_POLY[i][0],
      ESTATE_FENCE_POLY[i][1]
    );
    if (d < minD) minD = d;
  }
  return pointInPolygon(x, z, ESTATE_FENCE_POLY) ? -minD : minD;
}

/**
 * Keeps the front garden gate stepping-stone path inviting and clear of tree trunks,
 * and keeps the title-screen perspective camera position & immediate foreground unobstructed.
 */
function isInProtectedCorridor(x: number, z: number, extraMargin = 0): boolean {
  // Stepping-stone trail emerging from garden gate [13.08, 1.96] toward SE woodland edge [16.4, 6.2]
  const trailD = distToSegment(x, z, 12.95, 1.85, 16.4, 6.3);
  if (trailD < 1.75 + extraMargin) return true;
  // Immediate title-screen camera eye clearance [12.05, 4.05]
  if (Math.hypot(x - 12.05, z - 4.05) < 2.2 + extraMargin) return true;
  return false;
}

/**
 * Shared height function for the distant rolling wooded foothills (r > 92..178)
 * so both the ridge terrain mesh and horizon crest trees sit tightly grounded.
 */
function sampleFoothillHeight(x: number, z: number): number {
  const dx = x - ESTATE_CENTER_X;
  const dz = z - ESTATE_CENTER_Z;
  const r = Math.hypot(dx, dz);
  if (r <= 90) return 0;

  // Smooth rise from flat forest floor at r=90 up to undulating hills peaking around r=138..162
  const rise = THREE.MathUtils.smoothstep(r, 90, 140);
  const outerTaper = 1.0 - THREE.MathUtils.smoothstep(r, 166, 184) * 0.35;
  const angle = Math.atan2(dz, dx);

  // Broad natural mountain-ridge harmonics + multi-octave FBM valleys/saddles
  const macro =
    0.55 +
    0.26 * Math.sin(angle * 3.0 + 0.65) +
    0.19 * Math.cos(angle * 5.0 - 1.2) +
    0.14 * Math.sin(angle * 8.0 + 2.1);
  const detail = fbm2(x * 0.022 + 3.4, z * 0.022 - 7.8);

  // Slightly taller scenic forested hills behind the cottage (NW/W/N) for rich title-screen depth
  const backBoost = 1.0 + 0.35 * Math.max(0, -Math.cos(angle - 0.55));
  return Math.max(0, (rise * outerTaper) * (4.2 + 9.2 * macro * (0.62 + 0.72 * detail)) * backBoost);
}

interface ExtractedPart {
  geometry: THREE.BufferGeometry;
  material: THREE.Material;
  isFoliage: boolean;
}

interface TreeArchetype {
  id: string;
  parts: ExtractedPart[];
  height: number;
  radius: number;
  isAutumn: boolean;
  isTall: boolean;
  weight: number;
}

interface TreePlacement {
  x: number;
  y: number;
  z: number;
  scaleXZ: number;
  scaleY: number;
  rotY: number;
  leanX: number;
  leanZ: number;
  archetypeIdx: number;
  castShadow: boolean;
}

/**
 * Spatial hash grid for fast O(1) minimum-spacing checks across thousands of trees/shrubs.
 */
class SpatialGrid {
  private readonly cellSize: number;
  private readonly cells = new Map<string, Array<[number, number, number]>>();

  constructor(cellSize: number) {
    this.cellSize = cellSize;
  }

  add(x: number, z: number, radius: number): void {
    const cx = Math.floor(x / this.cellSize);
    const cz = Math.floor(z / this.cellSize);
    const key = `${cx},${cz}`;
    let list = this.cells.get(key);
    if (!list) {
      list = [];
      this.cells.set(key, list);
    }
    list.push([x, z, radius]);
  }

  hasOverlap(x: number, z: number, radius: number): boolean {
    const cx = Math.floor(x / this.cellSize);
    const cz = Math.floor(z / this.cellSize);
    const reach = Math.ceil((radius + this.cellSize) / this.cellSize);
    for (let dx = -reach; dx <= reach; dx++) {
      for (let dz = -reach; dz <= reach; dz++) {
        const list = this.cells.get(`${cx + dx},${cz + dz}`);
        if (!list) continue;
        for (let i = 0; i < list.length; i++) {
          const [ox, oz, or] = list[i];
          const minDist = radius + or;
          const ddx = x - ox;
          const ddz = z - oz;
          if (ddx * ddx + ddz * ddz < minDist * minDist) return true;
        }
      }
    }
    return false;
  }
}

function colorizeGeometry(geo: THREE.BufferGeometry, colorFn: (x: number, y: number, z: number) => THREE.Color): THREE.BufferGeometry {
  const nonIdx = geo.index ? geo.toNonIndexed() : geo.clone();
  nonIdx.computeVertexNormals();
  const pos = nonIdx.attributes.position;
  const colors = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const c = colorFn(pos.getX(i), pos.getY(i), pos.getZ(i));
    colors[i * 3] = c.r;
    colors[i * 3 + 1] = c.g;
    colors[i * 3 + 2] = c.b;
  }
  nonIdx.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  // Ensure uniform attributes for mergeGeometries (strip UV if unneeded)
  if (nonIdx.attributes.uv) nonIdx.deleteAttribute('uv');
  return nonIdx;
}

function displaceLowPoly(
  geo: THREE.BufferGeometry,
  seed: number,
  amp: number,
  squashY = 1.0,
  flattenBottomY: number | null = null
): THREE.BufferGeometry {
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i);
    let y = pos.getY(i);
    let z = pos.getZ(i);
    const n =
      Math.sin(x * 3.7 + seed * 1.9) * Math.cos(z * 3.3 - seed * 1.3) * 0.55 +
      Math.sin((x + y + z) * 5.1 + seed * 2.7) * 0.45;
    const scale = 1.0 + n * amp;
    x *= scale;
    y *= scale * squashY;
    z *= scale;
    if (flattenBottomY !== null && y < flattenBottomY) {
      y = flattenBottomY + (y - flattenBottomY) * 0.18;
    }
    pos.setXYZ(i, x, y, z);
  }
  pos.needsUpdate = true;
  geo.computeVertexNormals();
  return geo;
}

/**
 * Multi-tier instanced surrounding forest system for 《鱼生有事 · Life of a Fish》.
 *
 * - Tier 1 (Inner & Mid Woodland, 1.3..38m outside fence): Reuses the exact authored low-poly
 *   tree species & diorama materials from Estate.glb via InstancedMesh, with shadow casting
 *   limited strictly to the inner shadow frustum perimeter.
 * - Tier 2 (Woodland Floor Understory): Multi-lobe low-poly shrubs, young conifer saplings,
 *   woodland fern clumps, and mossy forest boulders filling lower trunk gaps organically.
 * - Tier 3 (Continuous Far Forest & Wooded Foothills, 34..178m): Ultra-lightweight faceted
 *   low-poly distant tree silhouettes (3 species, 1 draw call each) + undulating distant
 *   forested ridge hills & crest trees ensuring 100% seamless coverage at maximum zoom-out
 *   (zoom=3.6 + pan) and every rotated perspective viewing angle.
 */
export class SurroundingForest {
  readonly group = new THREE.Group();

  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];
  private readonly farInstancedMeshes: THREE.InstancedMesh[] = [];
  private readonly understoryMeshes: THREE.InstancedMesh[] = [];
  private readonly innerShadowMeshes: THREE.InstancedMesh[] = [];
  private readonly reflectionHidden: THREE.Object3D[] = [];
  private totalTrees = 0;
  private totalUnderstory = 0;
  private totalFarTrees = 0;

  constructor(estateRoot: THREE.Object3D, assets: EstateAssets) {
    this.group.name = 'SurroundingWoodlandForest';

    estateRoot.updateMatrixWorld(true);
    const { archetypes, existingTrees } = this.extractEstateTreeData(estateRoot);

    const rng = createRng(20261207);
    const treeGrid = new SpatialGrid(2.6);
    for (const [ex, ez, er] of existingTrees) {
      treeGrid.add(ex, ez, er);
    }

    // 1. Tier 1: Authored GLB trees (Hero backdrop + dense inner/mid woodland rings)
    if (archetypes.length > 0) {
      this.buildAuthoredWoodlandTier(archetypes, treeGrid, assets, rng);
    }

    // 2. Tier 2: Forest floor understory (shrubs, saplings, fern clumps, mossy boulders)
    this.buildUnderstoryTier(treeGrid, existingTrees, assets, rng);

    // 3. Tier 3: Continuous far woodland canopy blanket + rolling wooded horizon foothills
    this.buildFarForestAndFoothills(assets, rng);
  }

  /** Objects too distant or low to contribute to the small pond reflection RT; hidden during planar reflection pass. */
  getReflectionHiddenObjects(): ReadonlyArray<THREE.Object3D> {
    return this.reflectionHidden;
  }

  getStats(): { innerMidTrees: number; understory: number; farTrees: number; drawCalls: number } {
    let calls = 0;
    this.group.traverse((o) => {
      if ((o as THREE.Mesh).isMesh && o.visible) calls++;
    });
    return {
      innerMidTrees: this.totalTrees,
      understory: this.totalUnderstory,
      farTrees: this.totalFarTrees,
      drawCalls: calls,
    };
  }

  setQuality(level: QualityLevel): void {
    // On low quality, disable shadows on added inner ring trees to keep shadow-pass super lean
    const allowInnerShadows = level !== 'low';
    for (const im of this.innerShadowMeshes) {
      im.castShadow = allowInnerShadows;
    }
    // Keep 100% horizon coverage at every quality tier; only reduce tiny fern/understory density if low
    for (const im of this.understoryMeshes) {
      if (im.name === 'WoodlandFerns') {
        im.visible = level !== 'low';
      }
    }
  }

  private extractEstateTreeData(estateRoot: THREE.Object3D): {
    archetypes: TreeArchetype[];
    existingTrees: Array<[number, number, number]>;
  } {
    const existingTrees: Array<[number, number, number]> = [];
    const archetypeMap = new Map<string, TreeArchetype>();
    const tmpPos = new THREE.Vector3();
    const tmpScale = new THREE.Vector3();
    const tmpQuat = new THREE.Quaternion();
    const tmpBox = new THREE.Box3();
    const tmpSize = new THREE.Vector3();

    estateRoot.traverse((node) => {
      if (!/^tree_\d+/i.test(node.name)) return;
      // Only inspect top-level tree_* root nodes (skip child sub-meshes named tree_0018_1)
      if (node.parent && /^tree_\d+/i.test(node.parent.name)) return;

      node.matrixWorld.decompose(tmpPos, tmpQuat, tmpScale);
      const avgScale = (Math.abs(tmpScale.x) + Math.abs(tmpScale.y) + Math.abs(tmpScale.z)) / 3;
      existingTrees.push([tmpPos.x, tmpPos.z, Math.max(0.75, avgScale * 0.95)]);

      const meshes: THREE.Mesh[] = [];
      if ((node as THREE.Mesh).isMesh) {
        meshes.push(node as THREE.Mesh);
      } else {
        node.traverse((ch) => {
          if ((ch as THREE.Mesh).isMesh) meshes.push(ch as THREE.Mesh);
        });
      }
      if (meshes.length === 0) return;

      // Build signature by geometry vertex count + material names to deduplicate the 10 species
      const sigParts: string[] = [];
      for (const m of meshes) {
        const vc = m.geometry?.attributes?.position?.count ?? 0;
        const mName = Array.isArray(m.material)
          ? m.material.map((mm) => mm.name).join('+')
          : m.material?.name ?? '';
        sigParts.push(`${vc}:${mName}`);
      }
      const sig = sigParts.join('|');
      if (archetypeMap.has(sig)) return;

      const invNodeMat = node.matrixWorld.clone().invert();
      const parts: ExtractedPart[] = [];
      let isAutumn = false;
      tmpBox.makeEmpty();

      for (const m of meshes) {
        const mats = Array.isArray(m.material) ? m.material : [m.material];
        const relMat = new THREE.Matrix4().multiplyMatrices(invNodeMat, m.matrixWorld);
        const geo = m.geometry.clone();
        if (!relMat.equals(new THREE.Matrix4())) {
          geo.applyMatrix4(relMat);
        }
        geo.computeBoundingBox();
        if (geo.boundingBox) tmpBox.union(geo.boundingBox);

        const mat = mats[0];
        if (!mat) continue;
        const matLower = (mat.name || '').toLowerCase();
        const isFoliage =
          matLower.includes('green') ||
          matLower.includes('orange') ||
          matLower.includes('foliage') ||
          matLower.includes('leaf') ||
          Boolean((mat as THREE.MeshStandardMaterial).userData?.dioramaSpec?.surface?.windSway > 0.2);

        if (matLower.includes('orange') || matLower.includes('055') || matLower.includes('057')) {
          isAutumn = true;
        }
        // Also inspect linear color warmth for golden autumn canopies
        const std = mat as THREE.MeshStandardMaterial;
        if (std.color && std.color.r > 0.22 && std.color.r > std.color.g * 1.25 && std.color.b < 0.14) {
          isAutumn = true;
        }

        this.geometries.push(geo);
        parts.push({ geometry: geo, material: mat, isFoliage });
      }

      if (parts.length === 0) return;
      tmpBox.getSize(tmpSize);
      // Keep the 4 cleanest, lightest distinct archetypes (< 1950 tris, always allowing 1 autumn accent)
      // to minimize draw calls and multi-pass vertex load while preserving species diversity near the estate.
      let totalTris = 0;
      for (const p of parts) {
        const idx = p.geometry.index;
        totalTris += idx ? idx.count / 3 : (p.geometry.attributes.position?.count ?? 0) / 3;
      }
      if (totalTris > 1950) return;
      const hasAutumnAlready = Array.from(archetypeMap.values()).some((a) => a.isAutumn);
      if (archetypeMap.size >= 4 && !(isAutumn && !hasAutumnAlready)) return;
      if (archetypeMap.size >= 5) return;

      archetypeMap.set(sig, {
        id: node.name,
        parts,
        height: Math.max(2.0, tmpSize.y),
        radius: Math.max(0.7, Math.max(tmpSize.x, tmpSize.z) * 0.5),
        isAutumn,
        isTall: tmpSize.y >= 3.3,
        weight: isAutumn ? 0.32 : tmpSize.y >= 3.4 ? 1.25 : 1.0,
      });
    });

    return { archetypes: Array.from(archetypeMap.values()), existingTrees };
  }

  private pickArchetype(archetypes: TreeArchetype[], rng: () => number, preferTall: boolean, allowAutumn: boolean): number {
    let totalW = 0;
    const weights = archetypes.map((a) => {
      let w = a.weight;
      if (a.isAutumn && !allowAutumn) w *= 0.15;
      if (preferTall && a.isTall) w *= 1.85;
      if (!preferTall && !a.isTall) w *= 1.3;
      totalW += w;
      return w;
    });
    let r = rng() * totalW;
    for (let i = 0; i < weights.length; i++) {
      r -= weights[i];
      if (r <= 0) return i;
    }
    return 0;
  }

  private buildAuthoredWoodlandTier(
    archetypes: TreeArchetype[],
    treeGrid: SpatialGrid,
    assets: EstateAssets,
    rng: () => number
  ): void {
    const placements: TreePlacement[] = [];

    const tryPlace = (
      x: number,
      z: number,
      minFenceDist: number,
      minTrunkSpacing: number,
      scaleMin: number,
      scaleMax: number,
      preferTall: boolean,
      allowAutumn: boolean
    ): boolean => {
      const sd = signedDistOutsideFence(x, z);
      if (sd < minFenceDist) return false;
      if (isInProtectedCorridor(x, z, 0.35)) return false;
      if (treeGrid.hasOverlap(x, z, minTrunkSpacing)) return false;

      const archIdx = this.pickArchetype(archetypes, rng, preferTall, allowAutumn);
      const baseScale = scaleMin + rng() * (scaleMax - scaleMin);
      const aspectJitter = 0.9 + rng() * 0.22;
      const distFromCenter = Math.hypot(x - ESTATE_CENTER_X, z - ESTATE_CENTER_Z);

      treeGrid.add(x, z, minTrunkSpacing);
      placements.push({
        x,
        y: -0.04,
        z,
        scaleXZ: baseScale * (0.94 + rng() * 0.14),
        scaleY: baseScale * aspectJitter,
        rotY: rng() * Math.PI * 2,
        leanX: (rng() - 0.5) * 0.085,
        leanZ: (rng() - 0.5) * 0.085,
        archetypeIdx: archIdx,
        // Restrict shadow casting strictly to trees inside the directional shadow box (shadowHalf = 17.2)
        castShadow: distFromCenter < 18.2,
      });
      return true;
    };

    // Pass A: Hero Title-Screen & Cottage Backdrop Groves (close-to-mid behind house & roof, r=8..24)
    // Heavy authored GLB trees stay concentrated where the camera sees them up close!
    for (let attempt = 0; attempt < 900; attempt++) {
      const angle = Math.PI * 0.65 + rng() * (Math.PI * 1.18);
      const u = rng();
      const radius = 8.0 + Math.pow(u, 0.88) * 16.5;
      const x = 4.0 + Math.cos(angle) * radius;
      const z = -2.0 + Math.sin(angle) * radius;

      const groveDensity = fbm2(x * 0.095 + 2.1, z * 0.095 - 4.7);
      if (groveDensity < 0.20 && rng() > 0.45) continue;

      const isDeepBack = radius > 13.5;
      const spacing = isDeepBack ? 1.55 : 1.32;
      const scaleMin = isDeepBack ? 0.96 : 0.72;
      const scaleMax = isDeepBack ? 1.44 : 1.24;
      tryPlace(x, z, 1.32, spacing, scaleMin, scaleMax, isDeepBack || rng() < 0.62, rng() < 0.42);
    }

    // Pass B: Close 360-degree Inner Perimeter Ring (r=8.5..24, FBM-warped feathering into lightweight Tier 3 silhouettes)
    for (let attempt = 0; attempt < 1500; attempt++) {
      const angle = rng() * Math.PI * 2;
      const edgeWarp = (fbm2(Math.cos(angle) * 2.1 + 4.3, Math.sin(angle) * 2.1 - 7.9) - 0.5) * 7.5;
      const maxR = 23.5 + edgeWarp;
      const u = rng();
      const radius = 8.5 + Math.sqrt(u) * Math.max(4.0, maxR - 8.5);
      const x = ESTATE_CENTER_X + Math.cos(angle) * radius;
      const z = ESTATE_CENTER_Z + Math.sin(angle) * radius;

      const clump = fbm2(x * 0.088 - 11.4, z * 0.088 + 6.2);
      if (clump < 0.22 && rng() > 0.45) continue;

      const outerBias = THREE.MathUtils.smoothstep(radius, 12, 23);
      const spacing = THREE.MathUtils.lerp(1.36, 1.82, outerBias);
      const scaleMin = THREE.MathUtils.lerp(0.68, 0.88, outerBias);
      const scaleMax = THREE.MathUtils.lerp(1.16, 1.36, outerBias);

      const isFrontSE = x > 5.5 && z > 4.2 && radius < 16.5;
      tryPlace(
        x,
        z,
        isFrontSE ? 1.65 : 1.30,
        spacing,
        isFrontSE ? 0.60 : scaleMin,
        isFrontSE ? 1.00 : scaleMax,
        !isFrontSE && (outerBias > 0.35 || rng() < 0.55),
        rng() < 0.36
      );
    }

    this.totalTrees = placements.length;

    // Emit compact InstancedMeshes grouped by (archetype, shadowFlag)
    const dummy = new THREE.Object3D();
    const windDepthMat = assets.getWindDepthMaterial(1.0);

    for (let archIdx = 0; archIdx < archetypes.length; archIdx++) {
      const arch = archetypes[archIdx];
      const shadowList = placements.filter((p) => p.archetypeIdx === archIdx && p.castShadow);
      const midList = placements.filter((p) => p.archetypeIdx === archIdx && !p.castShadow);

      for (const [list, castShadow, label] of [
        [shadowList, true, 'InnerShadow'],
        [midList, false, 'MidWood'],
      ] as const) {
        if (list.length === 0) continue;

        for (let pIdx = 0; pIdx < arch.parts.length; pIdx++) {
          const part = arch.parts[pIdx];
          const im = new THREE.InstancedMesh(part.geometry, part.material, list.length);
          im.name = `Forest_${label}_${arch.id}_p${pIdx}`;
          im.castShadow = castShadow;
          im.receiveShadow = true;
          im.frustumCulled = false; // Span surrounds entire estate; avoid false culling
          if (castShadow && part.isFoliage) {
            im.customDepthMaterial = windDepthMat;
          }

          for (let i = 0; i < list.length; i++) {
            const tr = list[i];
            dummy.position.set(tr.x, tr.y, tr.z);
            dummy.rotation.set(tr.leanX, tr.rotY, tr.leanZ);
            dummy.scale.set(tr.scaleXZ, tr.scaleY, tr.scaleXZ);
            dummy.updateMatrix();
            im.setMatrixAt(i, dummy.matrix);
          }
          im.instanceMatrix.needsUpdate = true;
          im.computeBoundingSphere();
          im.frustumCulled = true;
          this.group.add(im);
          if (castShadow) {
            this.innerShadowMeshes.push(im);
          } else {
            // Mid-ring trees beyond 18m do not contribute visibly to the small pond reflection
            this.reflectionHidden.push(im);
          }
        }
      }
    }
  }

  private buildUnderstoryTier(
    treeGrid: SpatialGrid,
    existingTrees: Array<[number, number, number]>,
    assets: EstateAssets,
    rng: () => number
  ): void {
    const dummy = new THREE.Object3D();
    const tmpColor = new THREE.Color();

    // 1. Multi-lobe faceted low-poly Woodland Shrubs (fills trunk gaps & fence exterior softly!)
    const shrubGeo = this.createShrubGeometry();
    const shrubMat = this.createWoodlandMaterial(assets, {
      color: '#ffffff',
      roughness: 0.92,
      windSway: 0.55,
      subsurfaceWarmth: 0.45,
      worldVarStrength: 0.34,
      vertexColors: true,
    });

    const shrubPalette = [
      new THREE.Color('#3b522f'), // deep spruce olive
      new THREE.Color('#4a6234'), // rich meadow sage
      new THREE.Color('#334b35'), // shaded pine green
      new THREE.Color('#5a6a38'), // sunlit moss olive
      new THREE.Color('#6b5e34'), // subtle warm forest fern-ochre
    ];

    const shrubTransforms: Array<{ pos: THREE.Vector3; rot: THREE.Euler; scale: THREE.Vector3; color: THREE.Color }> = [];
    const shrubGrid = new SpatialGrid(1.1);

    const tryAddShrub = (x: number, z: number, minFenceDist: number, scaleMin: number, scaleMax: number) => {
      const sd = signedDistOutsideFence(x, z);
      if (sd < minFenceDist) return;
      if (isInProtectedCorridor(x, z, -0.35)) return;
      if (shrubGrid.hasOverlap(x, z, 0.52)) return;
      shrubGrid.add(x, z, 0.52);

      const s = scaleMin + rng() * (scaleMax - scaleMin);
      const sx = s * (0.85 + rng() * 0.45);
      const sy = s * (0.72 + rng() * 0.42);
      const sz = s * (0.85 + rng() * 0.45);
      const base = shrubPalette[Math.floor(rng() * shrubPalette.length)];
      const col = base.clone().offsetHSL((rng() - 0.5) * 0.03, (rng() - 0.5) * 0.08, (rng() - 0.5) * 0.07);
      shrubTransforms.push({
        pos: new THREE.Vector3(x, -0.05, z),
        rot: new THREE.Euler((rng() - 0.5) * 0.14, rng() * Math.PI * 2, (rng() - 0.5) * 0.14),
        scale: new THREE.Vector3(sx, sy, sz),
        color: col,
      });
    };

    // Cluster shrubs organically around existing Estate tree bases & outside the split-rail fence
    for (const [tx, tz] of existingTrees) {
      const clusterCount = 1 + Math.floor(rng() * 3);
      for (let k = 0; k < clusterCount; k++) {
        const a = rng() * Math.PI * 2;
        const d = 0.65 + rng() * 1.45;
        tryAddShrub(tx + Math.cos(a) * d, tz + Math.sin(a) * d, 0.78, 0.55, 1.25);
      }
    }

    // Extra dense low shrubbery behind the house (title-screen horizon trunk-gap filler!)
    for (let i = 0; i < 420; i++) {
      const angle = Math.PI * 0.62 + rng() * Math.PI * 1.22;
      const r = 6.5 + rng() * 24.0;
      const x = 4.5 + Math.cos(angle) * r;
      const z = -1.8 + Math.sin(angle) * r;
      tryAddShrub(x, z, 0.85, 0.68, 1.52);
    }

    // General outer woodland shrubs (360° around perimeter out to radius 32)
    for (let i = 0; i < 460; i++) {
      const angle = rng() * Math.PI * 2;
      const r = 8.5 + Math.sqrt(rng()) * 25.0;
      const x = ESTATE_CENTER_X + Math.cos(angle) * r;
      const z = ESTATE_CENTER_Z + Math.sin(angle) * r;
      if (fbm2(x * 0.16, z * 0.16) < 0.34) continue;
      tryAddShrub(x, z, 0.88, 0.58, 1.38);
    }

    if (shrubTransforms.length > 0) {
      const im = new THREE.InstancedMesh(shrubGeo, shrubMat, shrubTransforms.length);
      im.name = 'WoodlandShrubs';
      im.castShadow = false;
      im.receiveShadow = true;
      im.frustumCulled = false;
      for (let i = 0; i < shrubTransforms.length; i++) {
        const t = shrubTransforms[i];
        dummy.position.copy(t.pos);
        dummy.rotation.copy(t.rot);
        dummy.scale.copy(t.scale);
        dummy.updateMatrix();
        im.setMatrixAt(i, dummy.matrix);
        im.setColorAt(i, t.color);
      }
      im.instanceMatrix.needsUpdate = true;
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
      im.computeBoundingSphere();
      im.frustumCulled = true;
      this.group.add(im);
      this.understoryMeshes.push(im);
      this.reflectionHidden.push(im);
      this.totalUnderstory += shrubTransforms.length;
    }

    // 2. Young Conifer Saplings & Small Understory Trees (bridges vertical heights 0.9..2.2m)
    const saplingGeo = this.createFarSpruceGeometry(3);
    const saplingMat = this.createWoodlandMaterial(assets, {
      color: '#ffffff',
      roughness: 0.90,
      windSway: 0.85,
      subsurfaceWarmth: 0.55,
      worldVarStrength: 0.30,
      vertexColors: true,
    });
    const saplingPalette = [
      new THREE.Color('#426142'),
      new THREE.Color('#39563c'),
      new THREE.Color('#4e693c'),
      new THREE.Color('#5a7242'),
    ];
    const saplingList: Array<{ x: number; z: number; s: number; sy: number; rotY: number; col: THREE.Color }> = [];
    for (let i = 0; i < 650; i++) {
      const angle = rng() * Math.PI * 2;
      const r = 8.2 + Math.sqrt(rng()) * 29.0;
      const x = ESTATE_CENTER_X + Math.cos(angle) * r;
      const z = ESTATE_CENTER_Z + Math.sin(angle) * r;
      const sd = signedDistOutsideFence(x, z);
      if (sd < 1.15 || isInProtectedCorridor(x, z, 0.2)) continue;
      if (treeGrid.hasOverlap(x, z, 0.72)) continue;
      treeGrid.add(x, z, 0.72);
      const s = 0.34 + rng() * 0.34;
      const col = saplingPalette[Math.floor(rng() * saplingPalette.length)]
        .clone()
        .offsetHSL((rng() - 0.5) * 0.025, (rng() - 0.5) * 0.06, (rng() - 0.5) * 0.06);
      saplingList.push({ x, z, s, sy: s * (0.9 + rng() * 0.35), rotY: rng() * Math.PI * 2, col });
      if (saplingList.length >= 240) break;
    }

    if (saplingList.length > 0) {
      const im = new THREE.InstancedMesh(saplingGeo, saplingMat, saplingList.length);
      im.name = 'WoodlandSaplings';
      im.castShadow = false;
      im.receiveShadow = true;
      im.frustumCulled = false;
      for (let i = 0; i < saplingList.length; i++) {
        const sp = saplingList[i];
        dummy.position.set(sp.x, -0.04, sp.z);
        dummy.rotation.set((rng() - 0.5) * 0.08, sp.rotY, (rng() - 0.5) * 0.08);
        dummy.scale.set(sp.s, sp.sy, sp.s);
        dummy.updateMatrix();
        im.setMatrixAt(i, dummy.matrix);
        im.setColorAt(i, sp.col);
      }
      im.instanceMatrix.needsUpdate = true;
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
      im.computeBoundingSphere();
      im.frustumCulled = true;
      this.group.add(im);
      this.understoryMeshes.push(im);
      this.reflectionHidden.push(im);
      this.totalUnderstory += saplingList.length;
    }

    // 3. Subtle Woodland Fern / Undergrowth Clumps
    const fernGeo = this.createFernClumpGeometry();
    const fernMat = this.createWoodlandMaterial(assets, {
      color: '#ffffff',
      roughness: 0.92,
      windSway: 0.45,
      subsurfaceWarmth: 0.50,
      worldVarStrength: 0.25,
      vertexColors: true,
    });
    const fernList: Array<{ x: number; z: number; s: number; rotY: number; col: THREE.Color }> = [];
    for (let i = 0; i < 620; i++) {
      const angle = rng() * Math.PI * 2;
      const r = 8.0 + Math.sqrt(rng()) * 21.0;
      const x = ESTATE_CENTER_X + Math.cos(angle) * r;
      const z = ESTATE_CENTER_Z + Math.sin(angle) * r;
      const sd = signedDistOutsideFence(x, z);
      if (sd < 0.55 || isInProtectedCorridor(x, z, -0.45)) continue;
      if (fbm2(x * 0.28 + 9.2, z * 0.28 - 3.1) < 0.36) continue;
      tmpColor.set('#556b38').offsetHSL((rng() - 0.5) * 0.04, (rng() - 0.5) * 0.1, (rng() - 0.5) * 0.1);
      fernList.push({ x, z, s: 0.55 + rng() * 0.85, rotY: rng() * Math.PI * 2, col: tmpColor.clone() });
      if (fernList.length >= 340) break;
    }
    if (fernList.length > 0) {
      const im = new THREE.InstancedMesh(fernGeo, fernMat, fernList.length);
      im.name = 'WoodlandFerns';
      im.castShadow = false;
      im.receiveShadow = true;
      im.frustumCulled = false;
      for (let i = 0; i < fernList.length; i++) {
        const f = fernList[i];
        dummy.position.set(f.x, -0.02, f.z);
        dummy.rotation.set(0, f.rotY, 0);
        dummy.scale.set(f.s, f.s * (0.75 + rng() * 0.45), f.s);
        dummy.updateMatrix();
        im.setMatrixAt(i, dummy.matrix);
        im.setColorAt(i, f.col);
      }
      im.instanceMatrix.needsUpdate = true;
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
      im.computeBoundingSphere();
      im.frustumCulled = true;
      this.group.add(im);
      this.understoryMeshes.push(im);
      this.reflectionHidden.push(im);
      this.totalUnderstory += fernList.length;
    }

    // 4. Mossy Low-Poly Forest Boulders (clustered organically in small outcrops outside the fence)
    const rockGeo = this.createBoulderGeometry();
    const rockMat = this.createWoodlandMaterial(assets, {
      color: '#ffffff',
      roughness: 0.94,
      windSway: 0,
      subsurfaceWarmth: 0,
      worldVarStrength: 0.22,
      vertexColors: true,
    });
    const rockList: Array<{ x: number; z: number; sx: number; sy: number; sz: number; rotY: number; col: THREE.Color }> = [];
    for (let groupIdx = 0; groupIdx < 36; groupIdx++) {
      const angle = rng() * Math.PI * 2;
      const r = 9.5 + rng() * 20.0;
      const gx = ESTATE_CENTER_X + Math.cos(angle) * r;
      const gz = ESTATE_CENTER_Z + Math.sin(angle) * r;
      if (signedDistOutsideFence(gx, gz) < 1.1 || isInProtectedCorridor(gx, gz, 0.2)) continue;
      const count = 1 + Math.floor(rng() * 3);
      for (let k = 0; k < count; k++) {
        const bx = gx + (rng() - 0.5) * 1.4;
        const bz = gz + (rng() - 0.5) * 1.4;
        if (signedDistOutsideFence(bx, bz) < 0.85) continue;
        const base = 0.24 + rng() * 0.42;
        const col = new THREE.Color('#777d74').offsetHSL((rng() - 0.5) * 0.04, 0, (rng() - 0.5) * 0.12);
        rockList.push({
          x: bx,
          z: bz,
          sx: base * (1.0 + rng() * 0.65),
          sy: base * (0.52 + rng() * 0.45),
          sz: base * (0.9 + rng() * 0.6),
          rotY: rng() * Math.PI * 2,
          col,
        });
      }
    }
    if (rockList.length > 0) {
      const im = new THREE.InstancedMesh(rockGeo, rockMat, rockList.length);
      im.name = 'WoodlandBoulders';
      im.castShadow = false;
      im.receiveShadow = true;
      im.frustumCulled = false;
      for (let i = 0; i < rockList.length; i++) {
        const rk = rockList[i];
        dummy.position.set(rk.x, -0.05, rk.z);
        dummy.rotation.set((rng() - 0.5) * 0.2, rk.rotY, (rng() - 0.5) * 0.2);
        dummy.scale.set(rk.sx, rk.sy, rk.sz);
        dummy.updateMatrix();
        im.setMatrixAt(i, dummy.matrix);
        im.setColorAt(i, rk.col);
      }
      im.instanceMatrix.needsUpdate = true;
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
      im.computeBoundingSphere();
      im.frustumCulled = true;
      this.group.add(im);
      this.understoryMeshes.push(im);
      this.reflectionHidden.push(im);
      this.totalUnderstory += rockList.length;
    }
  }

  private buildFarForestAndFoothills(assets: EstateAssets, rng: () => number): void {
    const dummy = new THREE.Object3D();

    // Three ultra-lightweight stylized low-poly distant species (~48-56 tris each, 1 draw call each!)
    const spruceGeo = this.createFarSpruceGeometry(3);
    const spireGeo = this.createFarSpruceGeometry(4, true);
    const broadleafGeo = this.createFarBroadleafGeometry();

    const farTreeMat = this.createWoodlandMaterial(assets, {
      color: '#ffffff',
      roughness: 0.92,
      windSway: 0.65,
      subsurfaceWarmth: 0.42,
      worldVarStrength: 0.26,
      vertexColors: true,
    });

    // Harmonious palette matched to Estate.glb's spruce/olive/moss/autumn-gold canopies
    const coniferPalette = [
      new THREE.Color('#3b553b'), // deep pine
      new THREE.Color('#456144'), // classic spruce
      new THREE.Color('#4e643a'), // mossy woodland green
      new THREE.Color('#364d3b'), // shaded blue-spruce
      new THREE.Color('#5a6b3d'), // sunlit olive pine
    ];
    const broadleafPalette = [
      new THREE.Color('#526738'), // lush woodland olive
      new THREE.Color('#445c36'), // deep forest oak
      new THREE.Color('#647440'), // warm meadow canopy
      new THREE.Color('#4b6345'), // sage pine-oak
      new THREE.Color('#8e7a42'), // golden autumn accent
      new THREE.Color('#7a6a38'), // muted ochre accent
    ];

    type FarItem = { x: number; y: number; z: number; sx: number; sy: number; rotY: number; col: THREE.Color };
    const spruceItems: FarItem[] = [];
    const spireItems: FarItem[] = [];
    const broadleafItems: FarItem[] = [];

    // Continuous lightweight woodland blanket starting at r=19 (FBM-interleaved with close GLB trees
    // across r=19..26) and stretching unbroken to r=146 with only ~50 tris per tree!
    const rings: Array<{ rMin: number; rMax: number; spacing: number; scaleMin: number; scaleMax: number }> = [
      { rMin: 18.5, rMax: 32, spacing: 2.35, scaleMin: 0.78, scaleMax: 1.18 },
      { rMin: 32, rMax: 58, spacing: 2.85, scaleMin: 0.92, scaleMax: 1.42 },
      { rMin: 58, rMax: 96, spacing: 3.75, scaleMin: 1.12, scaleMax: 1.72 },
      { rMin: 96, rMax: 146, spacing: 5.6, scaleMin: 1.42, scaleMax: 2.08 },
    ];

    for (const ring of rings) {
      const stepR = ring.spacing * 0.94;
      for (let r = ring.rMin; r < ring.rMax; r += stepR) {
        const circum = 2 * Math.PI * r;
        const count = Math.max(18, Math.round(circum / ring.spacing));
        const angleOffset = rng() * Math.PI * 2;
        for (let k = 0; k < count; k++) {
          const baseA = angleOffset + (k / count) * Math.PI * 2;
          const jitterA = ((rng() - 0.5) * 0.84) / Math.max(count / (2 * Math.PI), 4);
          const jitterR = (rng() - 0.5) * stepR * 0.84;
          const rr = r + jitterR;
          const aa = baseA + jitterA;
          const x = ESTATE_CENTER_X + Math.cos(aa) * rr;
          const z = ESTATE_CENTER_Z + Math.sin(aa) * rr;

          // Never intrude inside or close to the fenced estate or entry path
          if (rr < 28 && (signedDistOutsideFence(x, z) < 2.1 || isInProtectedCorridor(x, z, 0.4))) continue;

          // Organic FBM feathering at the inner transition zone (r=18..27) so Tier 1 & Tier 3 interleave seamlessly
          const edgeWarp = (fbm2(Math.cos(aa) * 2.1 + 4.3, Math.sin(aa) * 2.1 - 7.9) - 0.5) * 7.5;
          const innerKeep = THREE.MathUtils.smoothstep(rr, 17.5 + edgeWarp * 0.5, 26.5 + edgeWarp * 0.5);
          if (innerKeep < 0.99 && rng() > innerKeep) continue;

          // Subtle natural density breathing without ever opening bare terrain patches
          const grove = fbm2(x * 0.042 + 7.3, z * 0.042 - 12.1);
          if (grove < 0.16 && rng() < 0.35) continue;

          const y = sampleFoothillHeight(x, z) - 0.12;
          const s = ring.scaleMin + rng() * (ring.scaleMax - ring.scaleMin);
          const heightWave = 0.86 + grove * 0.36 + rng() * 0.18;
          const sx = s * (0.94 + rng() * 0.28);
          const sy = s * heightWave;
          const rotY = rng() * Math.PI * 2;

          // Harmonious species mix matching Estate.glb (~48% cozy broadleaf, ~36% soft spruce, ~16% slender spire)
          const speciesField = fbm2(x * 0.032 - 19.5, z * 0.032 + 14.8);
          const roll = rng();
          const broadleafChance = THREE.MathUtils.lerp(0.32, 0.66, speciesField);
          if (roll < broadleafChance) {
            // Broadleaf grove with tasteful muted autumn gold accents (~15%)
            const isGold = rng() < 0.15;
            const paletteIdx = isGold ? 4 + Math.floor(rng() * 2) : Math.floor(rng() * 4);
            const col = broadleafPalette[paletteIdx]
              .clone()
              .offsetHSL((rng() - 0.5) * 0.025, (rng() - 0.5) * 0.07, (rng() - 0.5) * 0.07);
            broadleafItems.push({ x, y, z, sx: sx * 1.08, sy: sy * 0.96, rotY, col });
          } else if (roll < broadleafChance + 0.36) {
            const col = coniferPalette[Math.floor(rng() * coniferPalette.length)]
              .clone()
              .offsetHSL((rng() - 0.5) * 0.02, (rng() - 0.5) * 0.06, (rng() - 0.5) * 0.07);
            spruceItems.push({ x, y, z, sx: sx * 1.08, sy: sy * 0.92, rotY, col });
          } else {
            const col = coniferPalette[Math.floor(rng() * coniferPalette.length)]
              .clone()
              .offsetHSL((rng() - 0.5) * 0.02, (rng() - 0.5) * 0.05, (rng() - 0.5) * 0.07);
            spireItems.push({ x, y, z, sx: sx * 0.94, sy: sy * 1.02, rotY, col });
          }
        }
      }
    }

    const emitFarLayer = (name: string, geo: THREE.BufferGeometry, items: FarItem[]) => {
      if (items.length === 0) return;
      const im = new THREE.InstancedMesh(geo, farTreeMat, items.length);
      im.name = name;
      im.castShadow = false;
      im.receiveShadow = false;
      im.frustumCulled = false;
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        dummy.position.set(it.x, it.y, it.z);
        dummy.rotation.set(0, it.rotY, 0);
        dummy.scale.set(it.sx, it.sy, it.sx);
        dummy.updateMatrix();
        im.setMatrixAt(i, dummy.matrix);
        im.setColorAt(i, it.col);
      }
      im.instanceMatrix.needsUpdate = true;
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
      im.computeBoundingSphere();
      im.frustumCulled = true;
      this.group.add(im);
      this.farInstancedMeshes.push(im);
      this.reflectionHidden.push(im);
      this.totalFarTrees += items.length;
    };

    emitFarLayer('FarWoodlandSpruce', spruceGeo, spruceItems);
    emitFarLayer('FarWoodlandSpire', spireGeo, spireItems);
    emitFarLayer('FarWoodlandBroadleaf', broadleafGeo, broadleafItems);

    // 4. Rolling Distant Wooded Foothill Ridge Mesh (r=90..180, single low-poly draw call)
    // Eliminates any flat horizon line from perspective/title/rotated views!
    const ridgeGeo = this.createFoothillRidgeGeometry();
    const ridgeMat = this.createWoodlandMaterial(assets, {
      color: '#ffffff',
      roughness: 0.96,
      windSway: 0,
      subsurfaceWarmth: 0.12,
      worldVarStrength: 0.24,
      vertexColors: true,
    });
    const ridgeMesh = new THREE.Mesh(ridgeGeo, ridgeMat);
    ridgeMesh.name = 'DistantWoodedFoothills';
    ridgeMesh.castShadow = false;
    ridgeMesh.receiveShadow = false;
    ridgeMesh.frustumCulled = true;
    this.group.add(ridgeMesh);
    this.reflectionHidden.push(ridgeMesh);
  }

  private createWoodlandMaterial(
    assets: EstateAssets,
    opts: {
      color: string;
      roughness: number;
      windSway: number;
      subsurfaceWarmth: number;
      worldVarStrength: number;
      vertexColors?: boolean;
    }
  ): THREE.MeshStandardMaterial {
    const mat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(opts.color),
      roughness: opts.roughness,
      metalness: 0.0,
      flatShading: true,
      vertexColors: Boolean(opts.vertexColors),
      envMapIntensity: 0.44,
    });
    assets.injectDioramaShader(mat, {
      worldVarStrength: opts.worldVarStrength,
      worldVarScale: 0.022 / assets.unit,
      worldVarWarm: new THREE.Color().setRGB(1.12, 1.07, 0.85),
      worldVarCool: new THREE.Color().setRGB(0.80, 0.92, 0.95),
      subsurfaceWarmth: opts.subsurfaceWarmth,
      interiorMode: -1,
      windSway: opts.windSway,
    });
    this.materials.push(mat);
    return mat;
  }

  /** Multi-lobe faceted low-poly woodland shrub grounded cleanly at y=0. */
  private createShrubGeometry(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    const lobes: Array<[number, number, number, number, number]> = [
      [0.0, 0.34, 0.0, 0.46, 1.1],
      [0.34, 0.24, 0.16, 0.34, 2.3],
      [-0.30, 0.26, 0.20, 0.36, 3.7],
      [0.08, 0.25, -0.32, 0.35, 5.1],
      [-0.24, 0.22, -0.22, 0.28, 6.4],
    ];
    const tmpC = new THREE.Color();
    for (const [lx, ly, lz, rad, seed] of lobes) {
      const g = displaceLowPoly(new THREE.IcosahedronGeometry(rad, 1), seed, 0.19, 0.78, -0.02);
      g.translate(lx, ly, lz);
      parts.push(
        colorizeGeometry(g, (_x, y) => {
          const h = THREE.MathUtils.clamp(y / 0.75, 0, 1);
          const shade = THREE.MathUtils.lerp(0.68, 1.08, h);
          return tmpC.setRGB(shade, shade, shade);
        })
      );
      g.dispose();
    }
    const merged = mergeGeometries(parts, false);
    for (const p of parts) p.dispose();
    if (!merged) throw new Error('Failed to merge shrub geometry');
    this.geometries.push(merged);
    return merged;
  }

  /** Stylized low-poly woodland fern rosette (7 curved fronds radiating from root). */
  private createFernClumpGeometry(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    const tmpC = new THREE.Color();
    const frondCount = 7;
    for (let i = 0; i < frondCount; i++) {
      const a = (i / frondCount) * Math.PI * 2 + (i % 2) * 0.22;
      const len = 0.42 + (i % 3) * 0.09;
      const h = 0.22 + (i % 2) * 0.09;
      // Arched diamond frond built from 2 angled triangles (4 vertices, 2 faces)
      const g = new THREE.BufferGeometry();
      const hw = 0.095;
      const verts = new Float32Array([
        0, 0.02, 0,
        -hw, h * 0.92, len * 0.48,
        hw, h * 0.92, len * 0.48,
        -hw, h * 0.92, len * 0.48,
        0, h * 0.35, len,
        hw, h * 0.92, len * 0.48,
      ]);
      g.setAttribute('position', new THREE.BufferAttribute(verts, 3));
      g.rotateY(a);
      parts.push(
        colorizeGeometry(g, (x, y, z) => {
          const d = THREE.MathUtils.clamp(Math.hypot(x, z) / 0.55, 0, 1);
          const shade = THREE.MathUtils.lerp(0.64, 1.12, d * 0.7 + THREE.MathUtils.clamp(y / 0.3, 0, 1) * 0.3);
          return tmpC.setRGB(shade, shade, shade);
        })
      );
      g.dispose();
    }
    const merged = mergeGeometries(parts, false);
    for (const p of parts) p.dispose();
    if (!merged) throw new Error('Failed to merge fern geometry');
    this.geometries.push(merged);
    return merged;
  }

  /** Angular faceted low-poly forest boulder with flattened underside. */
  private createBoulderGeometry(): THREE.BufferGeometry {
    const g = displaceLowPoly(new THREE.DodecahedronGeometry(0.62, 0), 4.2, 0.24, 0.72, -0.05);
    g.translate(0, 0.24, 0);
    const tmpC = new THREE.Color();
    const out = colorizeGeometry(g, (_x, y) => {
      // Subtle mossy warm-green crown top over cool granite grey underside
      const top = THREE.MathUtils.smoothstep(y, 0.18, 0.58);
      return tmpC.setRGB(
        THREE.MathUtils.lerp(0.72, 0.88, top),
        THREE.MathUtils.lerp(0.74, 0.96, top),
        THREE.MathUtils.lerp(0.74, 0.78, top)
      );
    });
    g.dispose();
    this.geometries.push(out);
    return out;
  }

  /**
   * Lightweight faceted low-poly conifer (3 or 4 irregular stacked tiers + tapered trunk).
   * Single merged geometry (~48-56 tris) with vertex-baked trunk color and vertical crown AO.
   */
  private createFarSpruceGeometry(tiers: number, slender = false): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    const trunkH = slender ? 1.15 : 0.95;
    const trunk = new THREE.CylinderGeometry(0.09, 0.16, trunkH, 5, 1);
    trunk.translate(0, trunkH * 0.5, 0);
    const barkCol = new THREE.Color('#4a3c2f');
    parts.push(colorizeGeometry(trunk, () => barkCol));
    trunk.dispose();

    const tmpC = new THREE.Color();
    const totalCrownH = slender ? 3.25 : 2.75;
    const baseY = trunkH * 0.72;

    for (let t = 0; t < tiers; t++) {
      const frac = t / tiers;
      // Broader, cozier spruce silhouette matching Estate.glb's stylized pines (less needle-spiky!)
      const rad = (slender ? 1.04 : 1.34) * (1.0 - frac * 0.52);
      const topRad = t === tiers - 1 ? 0.04 : rad * 0.24;
      const h = (totalCrownH / tiers) * (1.36 - frac * 0.10);
      const cone = new THREE.CylinderGeometry(topRad, rad, h, 7, 1);
      // Slight irregular facet twist per tier so it feels hand-carved rather than rigid
      cone.rotateY(t * 0.55);
      const pos = cone.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        const vx = pos.getX(i);
        const vy = pos.getY(i);
        const vz = pos.getZ(i);
        const jitter = 1.0 + Math.sin(vx * 4.3 + t * 2.1) * 0.11 + Math.cos(vz * 3.9 - t) * 0.09;
        pos.setXYZ(i, vx * jitter, vy, vz * jitter);
      }
      pos.needsUpdate = true;
      const tierY = baseY + frac * totalCrownH * 0.74 + h * 0.45;
      cone.translate(0, tierY, 0);

      parts.push(
        colorizeGeometry(cone, (_x, y) => {
          const hNorm = THREE.MathUtils.clamp((y - baseY) / totalCrownH, 0, 1);
          const shade = THREE.MathUtils.lerp(0.68, 1.12, hNorm);
          return tmpC.setRGB(shade, shade, shade);
        })
      );
      cone.dispose();
    }

    const merged = mergeGeometries(parts, false);
    for (const p of parts) p.dispose();
    if (!merged) throw new Error('Failed to merge far spruce geometry');
    this.geometries.push(merged);
    return merged;
  }

  /**
   * Lightweight faceted low-poly broadleaf woodland tree (tapered trunk + 3 irregular crown lobes).
   * Single merged geometry (~56 tris) matching Estate.glb's rounded faceted canopy style.
   */
  private createFarBroadleafGeometry(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    const trunk = new THREE.CylinderGeometry(0.11, 0.19, 1.55, 5, 1);
    trunk.translate(0, 0.78, 0);
    const barkCol = new THREE.Color('#5a4b3c');
    parts.push(colorizeGeometry(trunk, () => barkCol));
    trunk.dispose();

    const lobes: Array<[number, number, number, number, number]> = [
      [0.0, 2.55, 0.0, 1.12, 1.7],
      [0.52, 2.05, 0.34, 0.78, 3.1],
      [-0.48, 2.15, -0.28, 0.82, 4.9],
    ];
    const tmpC = new THREE.Color();
    for (const [lx, ly, lz, rad, seed] of lobes) {
      const g = displaceLowPoly(new THREE.IcosahedronGeometry(rad, 0), seed, 0.16, 1.06, null);
      g.translate(lx, ly, lz);
      parts.push(
        colorizeGeometry(g, (_x, y) => {
          const hNorm = THREE.MathUtils.clamp((y - 1.2) / 2.6, 0, 1);
          const shade = THREE.MathUtils.lerp(0.66, 1.12, hNorm);
          return tmpC.setRGB(shade, shade, shade);
        })
      );
      g.dispose();
    }

    const merged = mergeGeometries(parts, false);
    for (const p of parts) p.dispose();
    if (!merged) throw new Error('Failed to merge far broadleaf geometry');
    this.geometries.push(merged);
    return merged;
  }

  /**
   * Continuous low-poly rolling forested foothill ring from r=90 to r=182 around the estate,
   * rising smoothly behind the far forest so no hard flat world edge is ever visible.
   */
  private createFoothillRidgeGeometry(): THREE.BufferGeometry {
    const segA = 72;
    const segR = 9;
    const rMin = 90;
    const rMax = 182;

    const positions: number[] = [];
    const colors: number[] = [];
    const indices: number[] = [];

    const valleyCol = new THREE.Color('#344a32');
    const midCol = new THREE.Color('#3e573e');
    const crestCol = new THREE.Color('#4c6654');
    const tmpC = new THREE.Color();

    for (let ir = 0; ir <= segR; ir++) {
      const tR = ir / segR;
      const r = THREE.MathUtils.lerp(rMin, rMax, tR);
      for (let ia = 0; ia <= segA; ia++) {
        const a = (ia / segA) * Math.PI * 2;
        const x = ESTATE_CENTER_X + Math.cos(a) * r;
        const z = ESTATE_CENTER_Z + Math.sin(a) * r;
        const y = ir === 0 ? -0.15 : sampleFoothillHeight(x, z);
        positions.push(x, y, z);

        const hNorm = THREE.MathUtils.clamp(y / 14.0, 0, 1);
        tmpC.copy(valleyCol).lerp(midCol, THREE.MathUtils.clamp(hNorm * 1.4, 0, 1)).lerp(crestCol, Math.max(0, hNorm - 0.35));
        colors.push(tmpC.r, tmpC.g, tmpC.b);
      }
    }

    const stride = segA + 1;
    for (let ir = 0; ir < segR; ir++) {
      for (let ia = 0; ia < segA; ia++) {
        const a = ir * stride + ia;
        const b = a + 1;
        const c = (ir + 1) * stride + ia;
        const d = c + 1;
        indices.push(a, c, b, b, c, d);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geo.setIndex(indices);
    const nonIdx = geo.toNonIndexed();
    nonIdx.computeVertexNormals();
    geo.dispose();
    this.geometries.push(nonIdx);
    return nonIdx;
  }

  dispose(): void {
    for (const g of this.geometries) g.dispose();
    for (const m of this.materials) m.dispose();
    this.geometries.length = 0;
    this.materials.length = 0;
  }
}
