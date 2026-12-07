import * as THREE from 'three';
import { GLTFLoader, GLTF } from 'three/addons/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { ChoresData, LayoutData, MaterialRecord, ModelsManifest } from '../types/world';
import { PondWaterHandle } from './PondWaterOptics';
import { getWillowmereGroundCutoutGlsl } from './WillowmerePond';
import {
  bindLocalLightUniforms,
  getLocalLightsGlslEval,
  getLocalLightsGlslHeader,
  LocalLightSystem,
} from '../environment/LocalLightSystem';
import type { FixtureZoneId, IndoorZoneId } from '../environment/IndoorLightingController';

export const SCENE_SCALE = 0.01; // Exact Unity FBX scale (1 layout unit = 0.01 Three.js meter)

export interface GlobalDioramaUniforms {
  uManorInteriorMin: { value: THREE.Vector3 };
  uManorInteriorMax: { value: THREE.Vector3 };
  uManorPorchMin: { value: THREE.Vector3 };
  uManorPorchMax: { value: THREE.Vector3 };
  uManorShedMin: { value: THREE.Vector3 };
  uManorShedMax: { value: THREE.Vector3 };
  uManorNightFactor: { value: number };
  uManorIsMoon: { value: number };
  uManorWetness: { value: number };
  uManorWetUnit: { value: number };
  uManorMistColor: { value: THREE.Vector4 };
  uManorMistOrigin: { value: THREE.Vector4 };
  uManorMistViewDir: { value: THREE.Vector4 };
  uManorMistSunTint: { value: THREE.Vector4 };
  uManorSunDir: { value: THREE.Vector3 };
  uManorSunColor: { value: THREE.Color };
  uManorTime: { value: number };
  uManorWindStrength: { value: number };
  uManorDappleStrength: { value: number };
  uManorBounceColor: { value: THREE.Color };
  uManorBounceIntensity: { value: number };
  uManorShadowTint: { value: THREE.Color };
  uManorWarmth: { value: number };
  uManorIndoorLightLevel: { value: number };
}

export interface DioramaSurfaceParams {
  worldVarStrength: number;
  worldVarScale: number;
  worldVarWarm: THREE.Color;
  worldVarCool: THREE.Color;
  subsurfaceWarmth: number;
  interiorMode: number; // -1 outdoor, 0 box-classified, +1 indoor
  windSway: number; // 0 = rigid, 0.5..1.0 = tree/foliage breeze sway
  isGround?: boolean;
  pondCutout?: boolean;
  poseAlphaUniform?: { value: number };
}

function isLegacyPondName(rawName: string): boolean {
  if (!rawName) return false;
  // GLTFLoader sanitizes spaces to underscores and appends _1/_2 for multi-primitive meshes
  const n = rawName.toLowerCase().replace(/[_\s]+/g, ' ').trim();
  return (
    n.includes('pond surface') ||
    n.includes('shallow pond basin') ||
    n.includes('broken water glints') ||
    n.startsWith('cedar deck board') ||
    n.startsWith('cross member') ||
    n.startsWith('long support beam') ||
    n.startsWith('deck nail') ||
    n.startsWith('squared deck post') ||
    n.startsWith('flat landing slab') ||
    n.startsWith('low shore stone') ||
    n.startsWith('notched lily pad') ||
    n.includes('single pond lily blossom') ||
    n.startsWith('shore grass') ||
    n.startsWith('short rush cluster')
  );
}

function isLegacyPondObject(obj: THREE.Object3D, stopRoot: THREE.Object3D): boolean {
  let cur: THREE.Object3D | null = obj;
  while (cur && cur !== stopRoot) {
    if (isLegacyPondName(cur.name)) return true;
    cur = cur.parent;
  }
  return false;
}

export class EstateAssets {
  readonly layout: LayoutData;
  readonly manifest: ModelsManifest;
  readonly chores: ChoresData;

  readonly gltfs: Record<string, GLTF> = {};
  readonly globals: GlobalDioramaUniforms;
  readonly localLights = new LocalLightSystem();

  origin = new THREE.Vector3();
  basisX = new THREE.Vector3(SCENE_SCALE, 0, 0);
  basisY = new THREE.Vector3(0, SCENE_SCALE, 0);
  basisZ = new THREE.Vector3(0, 0, SCENE_SCALE);
  unit = SCENE_SCALE;

  pondWater: PondWaterHandle | null = null;
  readonly softGlowTex: THREE.CanvasTexture;

  private readonly materials = new Map<string, THREE.Material>();
  private readonly emissiveLanterns: Array<{
    mat: THREE.MeshStandardMaterial;
    baseColor: THREE.Color;
    baseIntensity: number;
    isIndoor: boolean;
    zone: FixtureZoneId;
  }> = [];
  private monitorMat: THREE.MeshStandardMaterial | null = null;
  private readonly tmpWarmWindowEmissive = new THREE.Color('#ff9d3b');
  private readonly tmpDayGlass = new THREE.Color();
  private readonly tmpNightGlass = new THREE.Color('#ffcf86');
  private readonly windowGlassMats: Array<{
    mat: THREE.MeshPhysicalMaterial;
    kind: 'attic' | 'tall' | 'backdrop';
  }> = [];
  private readonly windDepthMaterials = new Map<string, THREE.MeshDepthMaterial>();
  private readonly maxAnisotropy: number;
  private readonly baseQuatInv = new THREE.Quaternion();

  private constructor(
    layout: LayoutData,
    manifest: ModelsManifest,
    chores: ChoresData,
    gltfs: Record<string, GLTF>,
    maxAnisotropy: number
  ) {
    this.layout = layout;
    this.manifest = manifest;
    this.chores = chores;
    this.gltfs = gltfs;
    this.maxAnisotropy = maxAnisotropy;
    this.softGlowTex = this.createSoftGlowTexture();

    this.globals = {
      uManorInteriorMin: { value: new THREE.Vector3() },
      uManorInteriorMax: { value: new THREE.Vector3() },
      uManorPorchMin: { value: new THREE.Vector3() },
      uManorPorchMax: { value: new THREE.Vector3() },
      uManorShedMin: { value: new THREE.Vector3() },
      uManorShedMax: { value: new THREE.Vector3() },
      uManorNightFactor: { value: 0 },
      uManorIsMoon: { value: 0 },
      uManorWetness: { value: 0 },
      uManorWetUnit: { value: SCENE_SCALE },
      uManorMistColor: { value: new THREE.Vector4(0, 0, 0, 0) },
      uManorMistOrigin: { value: new THREE.Vector4(0, 0, 0, SCENE_SCALE) },
      uManorMistViewDir: { value: new THREE.Vector4(-0.612, -0.5, -0.612, 0) },
      uManorMistSunTint: { value: new THREE.Vector4(1, 0.88, 0.72, 0) },
      uManorSunDir: { value: new THREE.Vector3(0.4, 0.7, 0.4).normalize() },
      uManorSunColor: { value: new THREE.Color('#ffe5be') },
      uManorTime: { value: 0 },
      uManorWindStrength: { value: 1.0 },
      uManorDappleStrength: { value: 0.75 },
      uManorBounceColor: { value: new THREE.Color('#8ea852') },
      uManorBounceIntensity: { value: 0.28 },
      uManorShadowTint: { value: new THREE.Color('#385e86') },
      uManorWarmth: { value: 0 },
      uManorIndoorLightLevel: { value: 1 },
    };
  }

  private static async fetchJson<T>(url: string): Promise<T> {
    const res = await fetch(url);
    if (!res.ok) {
      throw new Error(`Failed to load ${url}: HTTP ${res.status}`);
    }
    return (await res.json()) as T;
  }

  static async loadAll(
    renderer: THREE.WebGLRenderer,
    onProgress?: (pct: number, label: string) => void
  ): Promise<EstateAssets> {
    onProgress?.(5, '正在读取庄园布局与动画清单…');
    const [layout, manifest, chores] = await Promise.all([
      EstateAssets.fetchJson<LayoutData>('./data/Layout.json'),
      EstateAssets.fetchJson<ModelsManifest>('./data/Models.json'),
      EstateAssets.fetchJson<ChoresData>('./data/Chores.json'),
    ]);

    const assetNames = ['Estate', 'Details', 'Whale', 'Rocket', 'Swing', 'Fish', 'ChoreProps', 'CabinRoof'];
    const loadedCounts = { done: 0 };
    const loader = new GLTFLoader();
    const gltfs: Record<string, GLTF> = {};

    await Promise.all(
      assetNames.map(async (name) => {
        const gltf = await loader.loadAsync(`./models/${name}.glb`);
        gltfs[name] = gltf;
        loadedCounts.done++;
        const pct = 12 + Math.round((loadedCounts.done / assetNames.length) * 84);
        onProgress?.(pct, `已加载模型 ${name}.glb (${loadedCounts.done}/${assetNames.length})`);
      })
    );

    const maxAniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    return new EstateAssets(layout, manifest, chores, gltfs, maxAniso);
  }

  private createSoftGlowTexture(): THREE.CanvasTexture {
    const size = 128;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d')!;
    const img = ctx.createImageData(size, size);
    const data = img.data;
    const half = (size - 1) * 0.5;

    // Smooth dual-Gaussian radial falloff with C1-continuous zero-slope outer feather:
    // completely eliminates the hard circular rim caused by linear Canvas radial gradients.
    for (let y = 0; y < size; y++) {
      const dy = (y - half) / half;
      for (let x = 0; x < size; x++) {
        const dx = (x - half) / half;
        const r2 = dx * dx + dy * dy;
        const r = Math.sqrt(r2);
        let a = 0;
        if (r < 0.96) {
          const core = Math.exp(-r2 * 15.0);
          const halo = Math.exp(-r2 * 5.2);
          const edgeT = Math.min(1, Math.max(0, (0.96 - r) / 0.42));
          const feather = edgeT * edgeT * (3 - 2 * edgeT);
          a = (core * 0.52 + halo * 0.48) * feather;
        }
        const idx = (y * size + x) * 4;
        data[idx] = 255;
        data[idx + 1] = Math.round(255 - r * 14);
        data[idx + 2] = Math.round(255 - r * 36);
        data[idx + 3] = Math.round(Math.min(1, Math.max(0, a)) * 255);
      }
    }
    ctx.putImageData(img, 0, 0);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    return tex;
  }

  /**
   * Instantiate one of the 7 Unity models at exact Unity scale (`SCENE_SCALE = 0.01`),
   * applying Models.json PBR + Diorama shader rules identically to Unity's EstateAssets.Model().
   */
  instantiateModel(name: string, parent: THREE.Object3D, options?: {
    poseAlphaUniform?: { value: number };
    quiltAlphaUniform?: { value: number };
  }): THREE.Group {
    const gltf = this.gltfs[name];
    if (!gltf) throw new Error(`Missing loaded GLTF asset: ${name}`);

    const root = new THREE.Group();
    root.name = `${name}__AssetRoot`;
    const cloned = name === 'Whale' ? SkeletonUtils.clone(gltf.scene) : gltf.scene.clone(true);
    cloned.scale.setScalar(SCENE_SCALE);
    root.add(cloned);
    parent.add(root);

    const records = new Map<string, MaterialRecord>();
    for (const rec of this.manifest[name]?.materials ?? []) {
      records.set(rec.name, rec);
    }

    const pondMeshes: THREE.Mesh[] = [];

    root.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      if (obj instanceof THREE.SkinnedMesh) {
        obj.frustumCulled = false; // Prevent culling when meal/sleep clips displace bones from rest pose
      }
      const quiltPart = name === 'Whale' && (obj.name === 'Quilt' || obj.parent?.name === 'Quilt');
      if (name === 'Whale' && !quiltPart && Object.keys(obj.geometry.morphAttributes).length > 0) {
        obj.geometry.morphAttributes = {};
        obj.morphTargetInfluences = undefined;
        obj.morphTargetDictionary = undefined;
      }
      const lowerMesh = obj.name.toLowerCase().replace(/[_\s]+/g, ' ').trim();
      if (name === 'Estate' && isLegacyPondObject(obj, root)) {
        // Removed so Willowmere Pond replaces the legacy pond & dock without overlap
        obj.visible = false;
        obj.castShadow = false;
        obj.receiveShadow = false;
        return;
      }
      if (name === 'Estate' && lowerMesh === 'ground') {
        // Estate.glb's Ground mesh has an elliptical hole baked in for the old pond basin.
        // Replace it with a continuous expansive flat plane (420x420 world units)
        // so only Willowmere Pond's organic shader cutout opens the terrain and no world edge ever shows.
        const flatGround = new THREE.PlaneGeometry(42000, 42000, 1, 1);
        flatGround.rotateX(-Math.PI / 2);
        obj.geometry = flatGround;
      }
      const origMats = Array.isArray(obj.material) ? obj.material : [obj.material];
      const nextMats: THREE.Material[] = [];
      let isWaterMesh = lowerMesh.includes('pond surface');
      let isTransparentOrBackdrop = false;

      for (const m of origMats) {
        if (!m) continue;
        const rec = records.get(m.name);
        if (!rec) {
          nextMats.push(m);
          continue;
        }
        const lo = rec.original.toLowerCase();
        if (lo.includes('pond') && (lo.includes('water') || lo.includes('teal reflection'))) {
          isWaterMesh = true;
        }
        if (lo.includes('window backdrop') || lo.includes('window glass') || lo.includes('attic glass')) {
          isTransparentOrBackdrop = true;
        }
        const srcMap = (m as THREE.MeshStandardMaterial).map ?? null;
        const alpha = quiltPart ? options?.quiltAlphaUniform : options?.poseAlphaUniform;
        nextMats.push(this.convertMaterial(rec, srcMap, alpha));
      }

      // Repair corrupted/degenerate UVs baked into Estate.glb's CabinSurfaces shingle primitive (Fish_Estate_118),
      // notably the right-hand porch roof slab (x=15.04..17.34) and upper main roof slope, matching CabinRoof.glb's
      // exact shingle UV mapping (u = x / 8.20, continuous v along roof slope) across the x=15.04 seam.
      if (name === 'Estate' && origMats.length === 1 && origMats[0]?.name === 'Fish_Estate_118') {
        const uvAttr = obj.geometry.getAttribute('uv');
        const posAttr = obj.geometry.getAttribute('position');
        if (uvAttr && posAttr) {
          let hasBadUv = false;
          for (let i = 0; i < uvAttr.count; i++) {
            const uVal = uvAttr.getX(i);
            const vVal = uvAttr.getY(i);
            if (!Number.isFinite(uVal) || !Number.isFinite(vVal) || Math.abs(uVal) > 100 || Math.abs(vVal) > 100) {
              hasBadUv = true;
              break;
            }
          }
          if (hasBadUv) {
            const repairedGeo = obj.geometry.clone();
            const rPos = repairedGeo.getAttribute('position');
            const newUvs = new Float32Array(rPos.count * 2);
            for (let i = 0; i < rPos.count; i++) {
              const px = rPos.getX(i);
              const py = rPos.getY(i);
              const pz = rPos.getZ(i);
              const u = px / 8.2;
              const v =
                py < 5.2
                  ? 0.9916 + (pz - 7.615) * (0.718 / 2.995)
                  : 1.0 + Math.hypot(Math.abs(pz - 3.825), Math.max(0, 10.946 - py)) / 4.34;
              newUvs[i * 2] = u;
              newUvs[i * 2 + 1] = v;
            }
            repairedGeo.setAttribute('uv', new THREE.BufferAttribute(newUvs, 2));
            obj.geometry = repairedGeo;
          }
        }
      }

      if (isWaterMesh) {
        pondMeshes.push(obj);
        obj.castShadow = false;
        obj.receiveShadow = false;
      } else {
        obj.material = Array.isArray(obj.material) ? nextMats : nextMats[0];
        obj.castShadow = !isTransparentOrBackdrop;
        obj.receiveShadow = !isTransparentOrBackdrop;
        // Hide window backdrop meshes completely so glass opens out to the forest
        if (nextMats.length === 1 && nextMats[0].userData.isWindowBackdrop) {
          obj.visible = false;
        }
      }
    });

    root.updateMatrixWorld(true);

    if (name === 'Estate') {
      this.calibrate(root);
      this.stripLegacyFireboxLogs(root);
      // Hide legacy static chopping stump so WoodChoppingStation's stylized low-poly stump & splitting logs own the spot.
      root.traverse((node) => {
        const norm = node.name.toLowerCase().replace(/[_\s]+/g, ' ').trim();
        if (norm === 'workshop chopping block' || norm.startsWith('workshop chopping block')) {
          node.visible = false;
        }
      });
      // Legacy pond meshes are hidden above; WillowmerePond owns the basin, water, and reflection.
      for (const pm of pondMeshes) {
        pm.visible = false;
      }
      // Publish exact enclosed cutaway cabin interior bounds matching Unity's ManorView.cs
      const cabinA = this.point(new THREE.Vector3(108, 17, -442));
      const cabinB = this.point(new THREE.Vector3(374, 330, 92));
      this.globals.uManorInteriorMin.value.copy(cabinA).min(cabinB);
      this.globals.uManorInteriorMax.value.copy(cabinA).max(cabinB);
    }

    if (name === 'Details') {
      this.attachFixtureGlow(root);
    }

    return root;
  }

  /**
   * Removes ONLY the two legacy stubby unlit logs baked inside Estate.glb's fireplace cavity
   * (`CabinSurfaces` furniture-timber primitive in layout box X:121..129, Y:55.5..65.5, Z:-315..-284)
   * so ManorFireplace's procedural burning logs & embers sit cleanly with zero interpenetration.
   */
  private stripLegacyFireboxLogs(estateRoot: THREE.Object3D): void {
    const u = this.unit;
    const minX = 121.0 * u;
    const maxX = 129.0 * u;
    const minY = 55.5 * u;
    const maxY = 65.5 * u;
    const minZ = -315.0 * u;
    const maxZ = -284.0 * u;
    const vA = new THREE.Vector3();
    const vB = new THREE.Vector3();
    const vC = new THREE.Vector3();

    const inFireboxLogs = (v: THREE.Vector3): boolean =>
      v.x >= minX && v.x <= maxX && v.y >= minY && v.y <= maxY && v.z >= minZ && v.z <= maxZ;

    estateRoot.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      if (!obj.name.startsWith('CabinSurfaces')) return;
      const geo = obj.geometry as THREE.BufferGeometry;
      const pos = geo.attributes.position as THREE.BufferAttribute | undefined;
      const idx = geo.index;
      if (!pos || !idx) return;

      const matWorld = obj.matrixWorld;
      let removed = 0;
      const kept: number[] = [];
      for (let i = 0; i < idx.count; i += 3) {
        const ia = idx.getX(i);
        const ib = idx.getX(i + 1);
        const ic = idx.getX(i + 2);
        vA.fromBufferAttribute(pos, ia).applyMatrix4(matWorld);
        vB.fromBufferAttribute(pos, ib).applyMatrix4(matWorld);
        vC.fromBufferAttribute(pos, ic).applyMatrix4(matWorld);
        if (inFireboxLogs(vA) && inFireboxLogs(vB) && inFireboxLogs(vC)) {
          removed++;
        } else {
          kept.push(ia, ib, ic);
        }
      }
      if (removed > 0) {
        const nextGeo = geo.clone();
        nextGeo.setIndex(kept);
        obj.geometry = nextGeo;
      }
    });
  }

  /**
   * Calibrate coordinate basis directly from the 4 FBX->GLB reference markers (`FISH_Origin`,
   * `FISH_WorldX`, `FISH_WorldY`, `FISH_WorldZ`) identically to Unity's EstateAssets.Calibrate().
   */
  private calibrate(estate: THREE.Object3D): void {
    estate.updateMatrixWorld(true);
    const getPos = (markerName: string): THREE.Vector3 => {
      const node = estate.getObjectByName(markerName);
      if (!node) throw new Error(`Missing coordinate calibration marker: ${markerName}`);
      return node.getWorldPosition(new THREE.Vector3());
    };
    this.origin.copy(getPos('FISH_Origin'));
    this.basisX.copy(getPos('FISH_WorldX')).sub(this.origin).divideScalar(100);
    this.basisY.copy(getPos('FISH_WorldY')).sub(this.origin).divideScalar(100);
    this.basisZ.copy(getPos('FISH_WorldZ')).sub(this.origin).divideScalar(100);
    this.unit = this.basisY.length();
    this.globals.uManorWetUnit.value = this.unit;

    // Precompute reference rotation basis (matching Unity's LookRotation(z, y))
    const baseMat = new THREE.Matrix4().makeBasis(
      this.basisX.clone().normalize(),
      this.basisY.clone().normalize(),
      this.basisZ.clone().normalize()
    );
    this.baseQuatInv.setFromRotationMatrix(baseMat).invert();

    const orthoErr = Math.abs(this.basisX.clone().normalize().dot(this.basisY.clone().normalize()));
    if (this.unit <= 0 || orthoErr > 0.001) {
      throw new Error(`Coordinate markers failed orthogonality check (unit=${this.unit}, dot=${orthoErr})`);
    }
  }

  static vec(arr: [number, number, number] | number[]): THREE.Vector3 {
    return new THREE.Vector3(arr[0] ?? 0, arr[1] ?? 0, arr[2] ?? 0);
  }

  direction(v: THREE.Vector3 | [number, number, number]): THREE.Vector3 {
    const vx = Array.isArray(v) ? v[0] : v.x;
    const vy = Array.isArray(v) ? v[1] : v.y;
    const vz = Array.isArray(v) ? v[2] : v.z;
    return new THREE.Vector3()
      .addScaledVector(this.basisX, vx)
      .addScaledVector(this.basisY, vy)
      .addScaledVector(this.basisZ, vz);
  }

  point(v: THREE.Vector3 | [number, number, number]): THREE.Vector3 {
    return this.origin.clone().add(this.direction(v));
  }

  /** Inverse of point(): convert a world-space position back to layout coordinates. */
  toLayout(world: THREE.Vector3): THREE.Vector3 {
    const d = world.clone().sub(this.origin);
    const u2 = this.unit * this.unit;
    return new THREE.Vector3(
      d.dot(this.basisX) / u2,
      d.dot(this.basisY) / u2,
      d.dot(this.basisZ) / u2
    );
  }

  /**
   * Build a world-space quaternion aligning local +Z to `direction(forward)` and local +Y to `direction(up)`,
   * matching Unity's `Quaternion.LookRotation(Direction(forward), Direction(up)) * Inverse(LookRotation(z, y))`.
   */
  rotation(forward: THREE.Vector3, up: THREE.Vector3): THREE.Quaternion {
    const f = this.direction(forward).normalize();
    const u = this.direction(up).normalize();
    const r = new THREE.Vector3().crossVectors(u, f);
    if (r.lengthSq() < 1e-8) {
      r.set(1, 0, 0);
    } else {
      r.normalize();
    }
    const trueUp = new THREE.Vector3().crossVectors(f, r).normalize();
    const m = new THREE.Matrix4().makeBasis(r, trueUp, f);
    return new THREE.Quaternion().setFromRotationMatrix(m).multiply(this.baseQuatInv);
  }

  yaw(radians: number): THREE.Quaternion {
    return this.rotation(new THREE.Vector3(Math.sin(radians), 0, Math.cos(radians)), new THREE.Vector3(0, 1, 0));
  }

  colorMaterial(key: string, hex: string, opacity = 1): THREE.MeshStandardMaterial {
    const existing = this.materials.get(key);
    if (existing instanceof THREE.MeshStandardMaterial) return existing;
    const mat = new THREE.MeshStandardMaterial({
      name: key,
      color: new THREE.Color(hex),
      roughness: opacity < 0.999 ? 0.18 : 0.85,
      metalness: 0.0,
      transparent: opacity < 0.999,
      opacity,
      side: THREE.DoubleSide,
    });
    if (opacity >= 0.999) {
      this.injectDioramaShader(mat, {
        worldVarStrength: 0,
        worldVarScale: 0.014,
        worldVarWarm: new THREE.Color(1, 1, 1),
        worldVarCool: new THREE.Color(1, 1, 1),
        subsurfaceWarmth: 0,
        interiorMode: 0,
        windSway: 0,
        isGround: false,
      });
    }
    this.materials.set(key, mat);
    return mat;
  }

  setNightGlow(outdoorGlow: number, indoorGlow = outdoorGlow): void {
    for (const entry of this.emissiveLanterns) {
      const w = entry.isIndoor ? indoorGlow : outdoorGlow;
      entry.mat.emissive.copy(entry.baseColor);
      entry.mat.emissiveIntensity = entry.baseIntensity * w;
    }
  }

  /**
   * Synchronizes emissive lamp shades, diffusers, and bulbs per functional zone.
   * Lamps in switched-off zones drop cleanly to emissiveIntensity = 0.
   */
  setZoneNightGlow(outdoorGlow: number, indoorZones: Record<IndoorZoneId, number>): void {
    for (const entry of this.emissiveLanterns) {
      const w = entry.zone === 'outdoor' ? outdoorGlow : (indoorZones[entry.zone] ?? 0);
      entry.mat.emissive.copy(entry.baseColor);
      entry.mat.emissiveIntensity = w > 0.004 ? entry.baseIntensity * w : 0;
    }
  }

  setMonitorGlow(level: number): void {
    if (!this.monitorMat) return;
    this.monitorMat.emissiveIntensity = level > 0.004 ? 0.56 * level : 0;
  }

  /**
   * Updates cabin window glass appearance smoothly across day, sunset, and night,
   * synchronized per window group with the rooms behind them.
   */
  setWindowGlow(windowGlow: number, skyHorizon: THREE.Color, nightFactor: number): void {
    this.setZoneWindowGlow(windowGlow, windowGlow, windowGlow, skyHorizon, nightFactor);
  }

  setZoneWindowGlow(
    atticGlow: number,
    tallGlow: number,
    kitchenGlow: number,
    skyHorizon: THREE.Color,
    nightFactor: number
  ): void {
    const warmWindowEmissive = this.tmpWarmWindowEmissive;
    const dayGlass = this.tmpDayGlass.set('#8cb8d6').lerp(skyHorizon, 0.55);
    const nightGlass = this.tmpNightGlass;

    for (const entry of this.windowGlassMats) {
      const roofFade = typeof entry.mat.userData.roofAlpha === 'number' ? entry.mat.userData.roofAlpha : 1.0;
      if (entry.kind === 'attic') {
        const g = atticGlow;
        entry.mat.color.copy(dayGlass).lerp(nightGlass, g * 0.92);
        entry.mat.emissive.copy(warmWindowEmissive);
        entry.mat.emissiveIntensity = g > 0.004 ? g * 1.48 * roofFade : 0;
        entry.mat.opacity = THREE.MathUtils.lerp(0.32, 0.88, g) * roofFade;
        entry.mat.roughness = THREE.MathUtils.lerp(0.10, 0.24, g);
      } else if (entry.kind === 'backdrop') {
        const g = kitchenGlow;
        entry.mat.color.copy(nightGlass);
        entry.mat.emissive.copy(warmWindowEmissive);
        entry.mat.emissiveIntensity = g > 0.004 ? g * 0.62 * roofFade : 0;
        entry.mat.opacity = g * 0.26 * roofFade;
      } else {
        const g = tallGlow;
        entry.mat.color.copy(dayGlass).lerp(nightGlass, g * 0.72);
        entry.mat.emissive.copy(warmWindowEmissive);
        entry.mat.emissiveIntensity = g > 0.004 ? g * 0.64 * roofFade : 0;
        entry.mat.opacity = THREE.MathUtils.lerp(0.18, 0.34, g) * roofFade;
        entry.mat.roughness = THREE.MathUtils.lerp(0.07, 0.14, nightFactor);
      }
    }
  }

  private classifyFixtureZone(lowerName: string): FixtureZoneId {
    if (
      lowerName.includes('path lantern') ||
      lowerName.includes('gate lantern') ||
      lowerName.includes('workshop')
    ) {
      return 'outdoor';
    }
    if (lowerName.includes('kitchen task')) return 'kitchen';
    if (lowerName.includes('dining table lamp') || lowerName.includes('fish pendant')) return 'dining';
    if (lowerName.includes('bedside')) return 'bedroom';
    if (lowerName.includes('chandelier')) return 'living';
    if (lowerName.includes('loft reading')) return 'reading';
    if (lowerName.includes('computer desk')) return 'desk';
    return 'living';
  }

  private attachFixtureGlow(details: THREE.Object3D): void {
    const bulbMats = new Map<FixtureZoneId, THREE.MeshStandardMaterial>();
    const getBulbMaterial = (zone: FixtureZoneId): THREE.MeshStandardMaterial => {
      const existing = bulbMats.get(zone);
      if (existing) return existing;
      const bulbMat = new THREE.MeshStandardMaterial({
        name: `Fish_Details_WarmBulb_${zone}`,
        color: new THREE.Color(1.0, 0.9, 0.68),
        roughness: 0.9,
        metalness: 0.0,
        emissive: new THREE.Color('#ffb84d'),
        emissiveIntensity: 0,
      });
      bulbMat.userData.isStaticEmissive = true;
      bulbMat.userData.lanternZone = zone;
      this.materials.set(bulbMat.name, bulbMat);
      this.emissiveLanterns.push({
        mat: bulbMat,
        baseColor: new THREE.Color('#ffae42'),
        baseIntensity: 2.35,
        isIndoor: zone !== 'outdoor',
        zone,
      });
      bulbMats.set(zone, bulbMat);
      return bulbMat;
    };

    const bulbGeo = new THREE.SphereGeometry(1, 12, 10);
    const openShades: Array<{ mesh: THREE.Mesh; zone: FixtureZoneId }> = [];
    let fixtureIdx = 0;

    details.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      // GLTFLoader sanitizes spaces to underscores (e.g. `Path lantern glass` -> `Path_lantern_glass`)
      const lower = obj.name.toLowerCase().replace(/[_\s]+/g, ' ').trim();
      const zone = this.classifyFixtureZone(lower);
      const isOutdoorLantern = zone === 'outdoor';
      const isDiffuser =
        lower.includes('diffuser') ||
        lower.includes('lantern glass') ||
        lower.includes('dining table lamp shade');
      const isOpenShade =
        lower.includes('kitchen task shade') ||
        lower.includes('bedside shade') ||
        lower.includes('loft reading shade') ||
        lower.includes('chandelier shade') ||
        lower.includes('fish pendant shade');

      if (isDiffuser && obj.material instanceof THREE.MeshStandardMaterial) {
        const mat = obj.material.clone();
        mat.name = `${obj.name}_Glow`;
        const bucket = isOutdoorLantern ? 'diffuserOut' : 'diffuserIn';
        mat.userData = {
          ...obj.material.userData,
          lanternBucket: bucket,
          lanternZone: zone,
          isStaticEmissive: true,
        };
        this.materials.set(`${mat.name}_${++fixtureIdx}`, mat);
        obj.material = mat;
        this.emissiveLanterns.push({
          mat,
          baseColor: new THREE.Color(isOutdoorLantern ? '#ffae42' : '#ffb44c'),
          baseIntensity: isOutdoorLantern ? 2.35 : 1.72,
          isIndoor: !isOutdoorLantern,
          zone,
        });
      } else if (isOpenShade && obj.material instanceof THREE.MeshStandardMaterial) {
        const shadeMat = obj.material.clone();
        shadeMat.name = `${obj.name}_ShadeGlow`;
        shadeMat.userData = {
          ...obj.material.userData,
          lanternBucket: 'openShade',
          lanternZone: zone,
          isStaticEmissive: true,
        };
        this.materials.set(`${shadeMat.name}_${++fixtureIdx}`, shadeMat);
        obj.material = shadeMat;
        this.emissiveLanterns.push({
          mat: shadeMat,
          baseColor: new THREE.Color('#ffbe5c'),
          baseIntensity: 1.65,
          isIndoor: true,
          zone,
        });
        openShades.push({ mesh: obj, zone });
      }
    });

    details.updateMatrixWorld(true);
    for (const { mesh: shade, zone } of openShades) {
      const box = new THREE.Box3().setFromObject(shade);
      const size = box.getSize(new THREE.Vector3());
      if (size.lengthSq() <= 1e-6) continue;
      const center = box.getCenter(new THREE.Vector3());
      const extents = size.multiplyScalar(0.5);
      const radius = THREE.MathUtils.clamp(Math.min(extents.x, extents.z) * 0.62, 0.8 * this.unit, 3.6 * this.unit);
      const bulb = new THREE.Mesh(bulbGeo, getBulbMaterial(zone));
      bulb.name = `${shade.name}_Bulb`;
      bulb.position.copy(center).add(new THREE.Vector3(0, -extents.y * 0.52, 0));
      bulb.scale.setScalar(radius);
      bulb.castShadow = false;
      bulb.receiveShadow = false;
      details.add(bulb);
    }
  }

  /**
   * Instantiate the restored original cottage roof + matching near-side exterior walls (`CabinRoof.glb`)
   * aligned 1:1 with `Estate.glb`'s `CabinSurfaces` world transform.
   */
  instantiateCabinRoof(
    cabinAnchor: THREE.Object3D,
    parent: THREE.Object3D,
    alphaUniform: { value: number }
  ): {
    root: THREE.Group;
    opaqueMeshes: THREE.Mesh[];
    glassMaterials: THREE.MeshPhysicalMaterial[];
  } {
    const gltf = this.gltfs['CabinRoof'];
    if (!gltf) throw new Error('Missing loaded GLTF asset: CabinRoof');

    cabinAnchor.updateMatrixWorld(true);
    const root = new THREE.Group();
    root.name = 'CabinRoof__AssetRoot';
    cabinAnchor.matrixWorld.decompose(root.position, root.quaternion, root.scale);

    const cloned = gltf.scene.clone(true);
    root.add(cloned);
    parent.add(root);

    const records = new Map<string, MaterialRecord>();
    for (const rec of this.manifest['Estate']?.materials ?? []) {
      records.set(rec.name, rec);
    }

    const opaqueMeshes: THREE.Mesh[] = [];
    const glassMaterials: THREE.MeshPhysicalMaterial[] = [];
    const roofGlassCache = new Map<string, THREE.MeshPhysicalMaterial>();

    const getRoofGlass = (kind: 'attic' | 'tall'): THREE.MeshPhysicalMaterial => {
      const key = `CabinRoof_Glass_${kind}`;
      const cached = roofGlassCache.get(key);
      if (cached) return cached;
      const mat = new THREE.MeshPhysicalMaterial({
        name: key,
        color: new THREE.Color(0.76, 0.88, 0.96),
        roughness: 0.08,
        metalness: 0.04,
        transparent: true,
        opacity: kind === 'attic' ? 0.34 : 0.22,
        clearcoat: 0.95,
        clearcoatRoughness: 0.08,
        emissive: new THREE.Color('#ff9d3b'),
        emissiveIntensity: 0,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      mat.userData.roofAlpha = 1.0;
      this.windowGlassMats.push({ mat, kind });
      this.materials.set(key, mat);
      roofGlassCache.set(key, mat);
      glassMaterials.push(mat);
      return mat;
    };

    root.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      const origMats = Array.isArray(obj.material) ? obj.material : [obj.material];
      const nextMats: THREE.Material[] = [];
      let isGlassOnly = true;

      for (const m of origMats) {
        if (!m) continue;
        if (m.name === 'CabinRoof_AtticGlass') {
          nextMats.push(getRoofGlass('attic'));
          continue;
        }
        if (m.name === 'CabinRoof_WindowGlass') {
          nextMats.push(getRoofGlass('tall'));
          continue;
        }
        isGlassOnly = false;
        const rec = records.get(m.name);
        if (rec) {
          const srcMap = (m as THREE.MeshStandardMaterial).map ?? null;
          nextMats.push(
            this.convertMaterial(rec, srcMap, alphaUniform, {
              cacheTag: 'roof',
              forceOutdoor: true,
            })
          );
        } else if (m instanceof THREE.MeshStandardMaterial) {
          const cacheKey = `CabinRoof_Custom__${m.name}`;
          let customMat = this.materials.get(cacheKey) as THREE.MeshStandardMaterial | undefined;
          if (!customMat) {
            const isPlaster = m.name === 'CabinRoof_WarmPlaster';
            const isStone = m.name === 'CabinRoof_Fieldstone';
            const isFoliage = m.name === 'CabinRoof_FlowerFoliage';
            const isLantern = m.name === 'CabinRoof_PorchLanternGlow';
            const isCopper = m.name === 'CabinRoof_CopperPatina';

            customMat = new THREE.MeshStandardMaterial({
              name: m.name,
              color: m.color.clone(),
              map: m.map ?? null,
              roughness: isCopper ? 0.44 : isLantern ? 0.22 : Math.max(0.76, m.roughness),
              metalness: isCopper ? 0.35 : m.metalness,
              side: THREE.DoubleSide,
              envMapIntensity: isCopper ? 0.72 : 0.48,
            });
            this.injectDioramaShader(customMat, {
              worldVarStrength: isStone ? 0.24 : isPlaster ? 0.14 : isFoliage ? 0.26 : 0.06,
              worldVarScale: (isStone ? 0.032 : 0.016) / SCENE_SCALE,
              worldVarWarm: isPlaster
                ? new THREE.Color(1.04, 1.01, 0.94)
                : new THREE.Color(1.09, 1.04, 0.90),
              worldVarCool: isPlaster
                ? new THREE.Color(0.92, 0.94, 0.96)
                : new THREE.Color(0.85, 0.91, 0.92),
              subsurfaceWarmth: isFoliage ? 0.36 : 0,
              interiorMode: -1,
              windSway: 0,
              isGround: false,
              poseAlphaUniform: alphaUniform,
            });
            if (isLantern) {
              customMat.userData.lanternBucket = 'diffuserOut';
              customMat.userData.lanternZone = 'outdoor';
              customMat.userData.isStaticEmissive = true;
              this.emissiveLanterns.push({
                mat: customMat,
                baseColor: new THREE.Color('#ffae42'),
                baseIntensity: 2.35,
                isIndoor: false,
                zone: 'outdoor',
              });
            }
            this.materials.set(cacheKey, customMat);
          }
          nextMats.push(customMat);
        } else {
          nextMats.push(m);
        }
      }

      obj.material = Array.isArray(obj.material) ? nextMats : nextMats[0];
      obj.castShadow = !isGlassOnly;
      obj.receiveShadow = !isGlassOnly;
      if (!isGlassOnly) {
        opaqueMeshes.push(obj);
      }
    });

    root.updateMatrixWorld(true);
    return { root, opaqueMeshes, glassMaterials };
  }

  private convertMaterial(
    record: MaterialRecord,
    srcMap: THREE.Texture | null,
    poseAlphaUniform?: { value: number },
    extra?: { cacheTag?: string; forceOutdoor?: boolean }
  ): THREE.Material {
    const suffix = extra?.cacheTag ? `__${extra.cacheTag}` : poseAlphaUniform ? '__posed' : '';
    const cacheKey = `${record.name}${suffix}`;
    const cached = this.materials.get(cacheKey);
    if (cached) return cached;

    const lower = record.original.toLowerCase();
    const [r, g, b, a] = record.color;

    const isWindowBackdrop = lower.includes('window backdrop');
    const isWindowGlass = lower.includes('window glass') || lower.includes('attic glass');
    const isTransparent = a < 0.999 || isWindowGlass || isWindowBackdrop;

    if (isWindowBackdrop) {
      const mat = new THREE.MeshPhysicalMaterial({
        name: record.name,
        color: new THREE.Color('#ffcf86'),
        roughness: 0.14,
        metalness: 0.0,
        transparent: true,
        opacity: 0.0,
        emissive: new THREE.Color('#ff9d3b'),
        emissiveIntensity: 0,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      this.windowGlassMats.push({ mat, kind: 'backdrop' });
      this.materials.set(cacheKey, mat);
      return mat;
    }

    if (isWindowGlass) {
      const isAttic = lower.includes('attic glass');
      const mat = new THREE.MeshPhysicalMaterial({
        name: record.name,
        color: new THREE.Color(0.76, 0.88, 0.96),
        roughness: 0.08,
        metalness: 0.04,
        transparent: true,
        opacity: isAttic ? 0.34 : 0.20,
        clearcoat: 0.95,
        clearcoatRoughness: 0.08,
        emissive: new THREE.Color('#ff9d3b'),
        emissiveIntensity: 0,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      this.windowGlassMats.push({ mat, kind: isAttic ? 'attic' : 'tall' });
      this.materials.set(cacheKey, mat);
      return mat;
    }

    const baseColor = new THREE.Color();
    if (record.texture.length === 0) {
      // Models.json stores Blender Principled BSDF Linear RGB!
      baseColor.setRGB(
        THREE.MathUtils.clamp(r, 0, 1),
        THREE.MathUtils.clamp(g, 0, 1),
        THREE.MathUtils.clamp(b, 0, 1),
        THREE.LinearSRGBColorSpace
      );
    } else {
      baseColor.setRGB(1, 1, 1);
    }

    let smoothness = record.smoothness ?? 0.14;
    const metallic = record.metallic ?? 0.0;
    if (!lower.includes('metal') && !lower.includes('porthole') && !lower.includes('alloy') && !lower.includes('iron')) {
      smoothness = Math.min(smoothness, 0.22);
    }

    const surface: DioramaSurfaceParams = {
      worldVarStrength: 0,
      worldVarScale: 0.014,
      worldVarWarm: new THREE.Color(1.07, 1.04, 0.91),
      worldVarCool: new THREE.Color(0.86, 0.94, 0.92),
      subsurfaceWarmth: 0,
      interiorMode: 0,
      windSway: 0,
      isGround: false,
      poseAlphaUniform,
    };

    // Strict indoor vs outdoor material classification matching EstateAssets.cs
    if (extra?.forceOutdoor) {
      surface.interiorMode = -1;
    } else if (
      lower.includes('terrace') ||
      lower.includes('cut floor fascia') ||
      lower.includes('shingle') ||
      lower.includes('roof') ||
      lower.includes('foundation mortar') ||
      lower.includes('meadow') ||
      lower.includes('garden') ||
      lower.includes('pond') ||
      lower.includes('path') ||
      lower.includes('courtyard') ||
      lower.includes('outdoor') ||
      lower.includes('deck') ||
      lower.includes('watering can') ||
      lower.includes('flower border')
    ) {
      surface.interiorMode = -1;
    } else if (
      lower.includes('honey oak') ||
      lower.includes('oak stair') ||
      lower.includes('upright timber') ||
      lower.includes('furniture timber') ||
      lower.includes('sage cabinetry') ||
      lower.includes('terracotta masonry') ||
      lower.includes('book cloth') ||
      lower.includes('cream joinery') ||
      lower.includes('unbleached linen') ||
      lower.includes('quilt swatch') ||
      lower.includes('dim blue monitor') ||
      lower.includes('stove and ironwork') ||
      lower.includes('computer') ||
      lower.includes('furnishing') ||
      lower.includes('tall window')
    ) {
      surface.interiorMode = 1;
    }

    const isTreeCrownMat =
      lower === 'orange' ||
      lower === 'lightorange' ||
      lower.startsWith('green') ||
      lower.startsWith('darkgreen');

    if (lower.includes('meadow') || lower.includes('grass fading') || lower.includes('damp soil into grass')) {
      smoothness = 0.05;
      surface.worldVarStrength = 0.72;
      surface.worldVarScale = 0.010 / SCENE_SCALE;
      surface.worldVarWarm.setRGB(1.11, 1.08, 0.87);
      surface.worldVarCool.setRGB(0.76, 0.92, 0.83);
      surface.subsurfaceWarmth = 0.20;
      surface.isGround = true;
      surface.pondCutout = true;
    } else if (
      isTreeCrownMat ||
      lower.includes('foliage') ||
      lower.includes('leaf') ||
      lower.includes('lily') ||
      lower.includes('reed') ||
      lower.includes('grass')
    ) {
      smoothness = 0.09;
      surface.worldVarStrength = 0.44;
      surface.worldVarScale = 0.022 / SCENE_SCALE;
      surface.worldVarWarm.setRGB(1.14, 1.07, 0.84);
      surface.worldVarCool.setRGB(0.79, 0.91, 0.95);
      surface.subsurfaceWarmth = isTreeCrownMat ? 0.62 : 0.48;
      surface.windSway = isTreeCrownMat ? 1.0 : 0.45;
      surface.interiorMode = -1;
    }

    if (srcMap) {
      srcMap.colorSpace = THREE.SRGBColorSpace;
      srcMap.anisotropy = this.maxAnisotropy;
    }

    const mat = new THREE.MeshStandardMaterial({
      name: record.name,
      color: baseColor,
      map: srcMap,
      roughness: isTransparent ? Math.min(1 - smoothness, 0.28) : THREE.MathUtils.clamp(1 - smoothness, 0.08, 0.96),
      metalness: metallic,
      transparent: isTransparent,
      opacity: isTransparent ? a : 1.0,
      alphaTest: record.cutoff >= 0 ? record.cutoff : 0,
      side: THREE.DoubleSide,
      envMapIntensity: isTransparent ? 0.9 : 0.48,
    });

    if (!isTransparent) {
      this.injectDioramaShader(mat, surface);
    }

    const worldVarKey =
      surface.worldVarStrength > 0.001
        ? `${surface.worldVarStrength.toFixed(2)}_${surface.worldVarScale.toFixed(2)}_${surface.subsurfaceWarmth.toFixed(2)}`
        : '0';
    mat.userData.dioramaSpec = {
      surface,
      worldVarKey,
      isTransparent,
      isStaticEmissive: false,
      originalLower: lower,
    };

    if (lower.includes('lantern') && lower.includes('glass')) {
      mat.userData.lanternBucket = 'diffuserOut';
      mat.userData.lanternZone = 'outdoor';
      mat.userData.dioramaSpec.isStaticEmissive = true;
      this.emissiveLanterns.push({
        mat,
        baseColor: new THREE.Color('#ff9f34'),
        baseIntensity: 2.15,
        isIndoor: false,
        zone: 'outdoor',
      });
    } else if (lower.includes('dim blue monitor')) {
      mat.emissive.set('#4682a8');
      mat.emissiveIntensity = 0.38;
      mat.userData.dioramaSpec.isStaticEmissive = true;
      this.monitorMat = mat;
    }

    this.materials.set(cacheKey, mat);
    return mat;
  }

  /**
   * Merge static world hierarchies (Estate / Details) by material & PBR vertex-color buckets.
   * Collapses ~1,040 static draw calls down to ~25 merged meshes while preserving exact
   * diorama shader behavior, textures, lantern emissives, and crisp shadows.
   */
  batchStaticRoot(root: THREE.Object3D): { before: number; after: number } {
    root.updateMatrixWorld(true);
    const invRoot = root.matrixWorld.clone().invert();
    const tmpLocalMat = new THREE.Matrix4();

    const isDetailsRoot = root.name.toLowerCase().startsWith('details');
    const tinyShadowCutoff = 18 * this.unit;
    const tmpBox = new THREE.Box3();
    const tmpSize = new THREE.Vector3();

    const shouldPruneShadow = (meshName: string, matOrigLower: string): boolean => {
      const m = meshName.toLowerCase();
      return (
        m.includes('manor grass') ||
        m.includes('meadow') ||
        m.includes('footpath') ||
        m.includes('stepping') ||
        m.includes('stone path') ||
        m.includes('gate to porch') ||
        m.includes('deck nail') ||
        m.includes('pond bed') ||
        m.includes('pond bottom') ||
        m.includes('pond bank') ||
        m.includes('landing slab') ||
        m.includes('broken water glints') ||
        m.includes('lily') ||
        m.includes('pebble') ||
        m.includes('gravel') ||
        m.includes('rug') ||
        m.includes('carpet') ||
        m.includes('doormat') ||
        matOrigLower.includes('meadow') ||
        matOrigLower.includes('grass fading') ||
        matOrigLower.includes('damp soil') ||
        matOrigLower.includes('path stone') ||
        matOrigLower.includes('terrace flagstone') ||
        matOrigLower.includes('flagstone') ||
        matOrigLower.includes('courtyard gravel') ||
        matOrigLower.includes('pond bed') ||
        matOrigLower.includes('pond gravel') ||
        matOrigLower.includes('lily')
      );
    };

    interface Bucket {
      geos: THREE.BufferGeometry[];
      material: THREE.Material;
      castShadow: boolean;
      receiveShadow: boolean;
      renderOrder: number;
      useVertexColor: boolean;
      needsUv: boolean;
    }

    const buckets = new Map<string, Bucket>();
    const toRemove: THREE.Mesh[] = [];
    let mergedMeshCount = 0;

    const getOrCreateFlatMat = (srcMat: THREE.MeshStandardMaterial, key: string): THREE.MeshStandardMaterial => {
      const cacheKey = `batched_flat__${key}`;
      const cached = this.materials.get(cacheKey);
      if (cached instanceof THREE.MeshStandardMaterial) return cached;

      const spec = srcMat.userData?.dioramaSpec;
      const bMat = new THREE.MeshStandardMaterial({
        name: cacheKey,
        color: new THREE.Color(1, 1, 1),
        vertexColors: true,
        roughness: srcMat.roughness,
        metalness: srcMat.metalness,
        alphaTest: srcMat.alphaTest,
        side: srcMat.side,
        envMapIntensity: srcMat.envMapIntensity,
      });
      if (spec?.surface && !spec.isTransparent) {
        this.injectDioramaShader(bMat, spec.surface);
        bMat.userData.windSway = spec.surface.windSway ?? 0;
      }
      this.materials.set(cacheKey, bMat);
      return bMat;
    };

    const getOrCreateLanternMat = (
      srcMat: THREE.MeshStandardMaterial,
      lanternKind: 'diffuserIn' | 'diffuserOut' | 'openShade',
      zone: FixtureZoneId
    ): THREE.MeshStandardMaterial => {
      const cacheKey = `batched_lantern__${lanternKind}__${zone}`;
      const cached = this.materials.get(cacheKey);
      if (cached instanceof THREE.MeshStandardMaterial) return cached;

      const isIndoor = zone !== 'outdoor';
      const baseHex = lanternKind === 'diffuserOut' ? '#ffae42' : lanternKind === 'diffuserIn' ? '#ffb44c' : '#ffbe5c';
      const baseInt = lanternKind === 'diffuserOut' ? 2.35 : lanternKind === 'diffuserIn' ? 1.72 : 1.65;

      const bMat = new THREE.MeshStandardMaterial({
        name: cacheKey,
        color: new THREE.Color(1, 1, 1),
        vertexColors: true,
        roughness: srcMat.roughness,
        metalness: srcMat.metalness,
        side: srcMat.side,
        envMapIntensity: srcMat.envMapIntensity,
        emissive: new THREE.Color(baseHex),
        emissiveIntensity: 0,
      });
      const spec = srcMat.userData?.dioramaSpec;
      if (spec?.surface) {
        this.injectDioramaShader(bMat, spec.surface);
      }
      this.emissiveLanterns.push({
        mat: bMat,
        baseColor: new THREE.Color(baseHex),
        baseIntensity: baseInt,
        isIndoor,
        zone,
      });
      this.materials.set(cacheKey, bMat);
      return bMat;
    };

    const prepareSlice = (
      srcGeo: THREE.BufferGeometry,
      localMat: THREE.Matrix4,
      groupStart: number | null,
      groupCount: number | null,
      needsUv: boolean,
      vertexColor: THREE.Color | null
    ): THREE.BufferGeometry | null => {
      const posAttr = srcGeo.attributes.position;
      if (!posAttr || posAttr.count === 0) return null;

      // Always build clean indexed geometry for consistent mergeGeometries attributes
      let work: THREE.BufferGeometry;
      if (groupStart !== null && groupCount !== null) {
        work = new THREE.BufferGeometry();
        if (srcGeo.index) {
          const srcIdx = srcGeo.index.array;
          const subIdx = new Uint32Array(groupCount);
          // Remap vertices cleanly to compact slice
          const vertMap = new Map<number, number>();
          const keptVerts: number[] = [];
          for (let i = 0; i < groupCount; i++) {
            const oldVi = srcIdx[groupStart + i];
            let newVi = vertMap.get(oldVi);
            if (newVi === undefined) {
              newVi = keptVerts.length;
              vertMap.set(oldVi, newVi);
              keptVerts.push(oldVi);
            }
            subIdx[i] = newVi;
          }
          const vc = keptVerts.length;
          const posArr = new Float32Array(vc * 3);
          const normAttr = srcGeo.attributes.normal;
          const normArr = normAttr ? new Float32Array(vc * 3) : null;
          const uvAttr = needsUv ? srcGeo.attributes.uv : null;
          const uvArr = needsUv ? new Float32Array(vc * 2) : null;
          for (let i = 0; i < vc; i++) {
            const oi = keptVerts[i];
            posArr[i * 3] = posAttr.getX(oi);
            posArr[i * 3 + 1] = posAttr.getY(oi);
            posArr[i * 3 + 2] = posAttr.getZ(oi);
            if (normArr && normAttr) {
              normArr[i * 3] = normAttr.getX(oi);
              normArr[i * 3 + 1] = normAttr.getY(oi);
              normArr[i * 3 + 2] = normAttr.getZ(oi);
            }
            if (uvArr && uvAttr) {
              uvArr[i * 2] = uvAttr.getX(oi);
              uvArr[i * 2 + 1] = uvAttr.getY(oi);
            }
          }
          work.setAttribute('position', new THREE.BufferAttribute(posArr, 3));
          if (normArr) work.setAttribute('normal', new THREE.BufferAttribute(normArr, 3));
          if (uvArr) work.setAttribute('uv', new THREE.BufferAttribute(uvArr, 2));
          work.setIndex(new THREE.BufferAttribute(subIdx, 1));
        } else {
          const vc = groupCount;
          const posArr = new Float32Array(vc * 3);
          const normAttr = srcGeo.attributes.normal;
          const normArr = normAttr ? new Float32Array(vc * 3) : null;
          const uvAttr = needsUv ? srcGeo.attributes.uv : null;
          const uvArr = needsUv ? new Float32Array(vc * 2) : null;
          const subIdx = new Uint32Array(vc);
          for (let i = 0; i < vc; i++) {
            const oi = groupStart + i;
            posArr[i * 3] = posAttr.getX(oi);
            posArr[i * 3 + 1] = posAttr.getY(oi);
            posArr[i * 3 + 2] = posAttr.getZ(oi);
            if (normArr && normAttr) {
              normArr[i * 3] = normAttr.getX(oi);
              normArr[i * 3 + 1] = normAttr.getY(oi);
              normArr[i * 3 + 2] = normAttr.getZ(oi);
            }
            if (uvArr && uvAttr) {
              uvArr[i * 2] = uvAttr.getX(oi);
              uvArr[i * 2 + 1] = uvAttr.getY(oi);
            }
            subIdx[i] = i;
          }
          work.setAttribute('position', new THREE.BufferAttribute(posArr, 3));
          if (normArr) work.setAttribute('normal', new THREE.BufferAttribute(normArr, 3));
          if (uvArr) work.setAttribute('uv', new THREE.BufferAttribute(uvArr, 2));
          work.setIndex(new THREE.BufferAttribute(subIdx, 1));
        }
      } else {
        work = new THREE.BufferGeometry();
        const vc = posAttr.count;
        work.setAttribute('position', posAttr.clone());
        if (srcGeo.attributes.normal) {
          work.setAttribute('normal', srcGeo.attributes.normal.clone());
        }
        if (needsUv) {
          if (srcGeo.attributes.uv) {
            work.setAttribute('uv', srcGeo.attributes.uv.clone());
          } else {
            work.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(vc * 2), 2));
          }
        }
        if (srcGeo.index) {
          const idxArr = new Uint32Array(srcGeo.index.count);
          for (let i = 0; i < srcGeo.index.count; i++) idxArr[i] = srcGeo.index.getX(i);
          work.setIndex(new THREE.BufferAttribute(idxArr, 1));
        } else {
          const idxArr = new Uint32Array(vc);
          for (let i = 0; i < vc; i++) idxArr[i] = i;
          work.setIndex(new THREE.BufferAttribute(idxArr, 1));
        }
      }

      work.applyMatrix4(localMat);
      if (localMat.determinant() < 0 && work.index) {
        const arr = work.index.array as Uint32Array;
        for (let i = 0; i < arr.length; i += 3) {
          const tmp = arr[i + 1];
          arr[i + 1] = arr[i + 2];
          arr[i + 2] = tmp;
        }
      }
      if (!work.attributes.normal) {
        work.computeVertexNormals();
      }
      if (vertexColor) {
        const vc = work.attributes.position.count;
        const colArr = new Float32Array(vc * 3);
        const r = vertexColor.r;
        const g = vertexColor.g;
        const b = vertexColor.b;
        for (let i = 0; i < vc; i++) {
          colArr[i * 3] = r;
          colArr[i * 3 + 1] = g;
          colArr[i * 3 + 2] = b;
        }
        work.setAttribute('color', new THREE.BufferAttribute(colArr, 3));
      }
      return work;
    };

    const visit = (obj: THREE.Object3D, parentVisible: boolean): void => {
      const vis = parentVisible && obj.visible;
      if (!vis) return;
      if (obj instanceof THREE.Mesh && !(obj instanceof THREE.SkinnedMesh)) {
        if (obj.material === this.pondWater?.material) return;
        const geo = obj.geometry;
        if (!geo || !geo.attributes.position) return;

        tmpLocalMat.copy(invRoot).multiply(obj.matrixWorld);
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        const groups =
          Array.isArray(obj.material) && geo.groups.length > 0
            ? geo.groups
            : [{ start: 0, count: geo.index ? geo.index.count : geo.attributes.position.count, materialIndex: 0 }];

        let tinyDetailsProp = false;
        if (isDetailsRoot && obj.castShadow) {
          if (!geo.boundingBox) geo.computeBoundingBox();
          if (geo.boundingBox) {
            tmpBox.copy(geo.boundingBox).applyMatrix4(obj.matrixWorld);
            tmpBox.getSize(tmpSize);
            if (Math.max(tmpSize.x, tmpSize.y, tmpSize.z) < tinyShadowCutoff) {
              tinyDetailsProp = true;
            }
          }
        }

        let anyAdded = false;
        for (const grp of groups) {
          const mat = mats[grp.materialIndex ?? 0];
          if (!mat || mat.userData?.isWindowBackdrop) continue;

          const spec = mat.userData?.dioramaSpec;
          const origLower: string = spec?.originalLower ?? '';
          const prunedShadow = tinyDetailsProp || shouldPruneShadow(obj.name, origLower);
          const castShadow = obj.castShadow && !prunedShadow && !mat.userData?.lanternBucket;
          const receiveShadow = obj.receiveShadow;

          let bucketKey: string;
          let targetMat: THREE.Material;
          let useVertexColor = false;
          let needsUv = false;
          let vColor: THREE.Color | null = null;

          const isEmissiveMat =
            mat instanceof THREE.MeshStandardMaterial &&
            (Boolean(spec?.isStaticEmissive) ||
              Boolean(mat.userData?.isStaticEmissive) ||
              (mat.emissiveIntensity > 0 &&
                (mat.emissive.r > 0.001 || mat.emissive.g > 0.001 || mat.emissive.b > 0.001)));

          if (mat instanceof THREE.MeshStandardMaterial && mat.map) {
            bucketKey = `tex|${mat.uuid}|${castShadow ? 1 : 0}|${receiveShadow ? 1 : 0}`;
            targetMat = mat;
            needsUv = true;
          } else if (mat instanceof THREE.MeshStandardMaterial && mat.userData?.lanternBucket) {
            const lk = mat.userData.lanternBucket as 'diffuserIn' | 'diffuserOut' | 'openShade';
            const lz = (mat.userData.lanternZone as FixtureZoneId) ?? (lk === 'diffuserOut' ? 'outdoor' : 'living');
            bucketKey = `lantern|${lk}|${lz}|${receiveShadow ? 1 : 0}`;
            targetMat = getOrCreateLanternMat(mat, lk, lz);
            useVertexColor = true;
            vColor = mat.color;
          } else if (
            mat instanceof THREE.MeshStandardMaterial &&
            !mat.transparent &&
            !isEmissiveMat
          ) {
            const rB = Math.round(mat.roughness * 10);
            const mB = Math.round(mat.metalness * 4);
            const im = spec?.surface?.interiorMode ?? 0;
            const wv = spec?.worldVarKey ?? '0';
            const pc = spec?.surface?.pondCutout ? 1 : 0;
            const ws = Math.round((spec?.surface?.windSway ?? 0) * 10);
            const ig = spec?.surface?.isGround ? 1 : 0;
            const flatKey = `r${rB}_m${mB}_im${im}_wv${wv}_pc${pc}_ws${ws}_ig${ig}_at${mat.alphaTest}`;
            bucketKey = `flat|${flatKey}|${castShadow ? 1 : 0}|${receiveShadow ? 1 : 0}`;
            targetMat = getOrCreateFlatMat(mat, flatKey);
            useVertexColor = true;
            vColor = mat.color;
          } else {
            bucketKey = `misc|${mat.uuid}|${castShadow ? 1 : 0}|${receiveShadow ? 1 : 0}|ro${obj.renderOrder}`;
            targetMat = mat;
            needsUv = Boolean((mat as THREE.MeshStandardMaterial).map);
          }

          const sliced = prepareSlice(
            geo,
            tmpLocalMat,
            Array.isArray(obj.material) && geo.groups.length > 0 ? grp.start : null,
            Array.isArray(obj.material) && geo.groups.length > 0 ? grp.count : null,
            needsUv,
            vColor
          );
          if (!sliced) continue;

          let bucket = buckets.get(bucketKey);
          if (!bucket) {
            bucket = {
              geos: [],
              material: targetMat,
              castShadow,
              receiveShadow,
              renderOrder: obj.renderOrder,
              useVertexColor,
              needsUv,
            };
            buckets.set(bucketKey, bucket);
          }
          bucket.geos.push(sliced);
          anyAdded = true;
        }

        if (anyAdded) {
          toRemove.push(obj);
          mergedMeshCount++;
        }
        return;
      }

      for (const ch of obj.children) visit(ch, vis);
    };

    visit(root, true);

    if (buckets.size === 0) return { before: 0, after: 0 };

    // Remove replaced original meshes cleanly
    const disposedGeos = new Set<THREE.BufferGeometry>();
    for (const m of toRemove) {
      m.parent?.remove(m);
      disposedGeos.add(m.geometry);
    }
    for (const g of disposedGeos) {
      g.dispose();
    }

    // Add one merged static Mesh per bucket directly under root
    const batchGroup = new THREE.Group();
    batchGroup.name = `${root.name}_StaticBatches`;
    let batchCount = 0;
    for (const [key, bucket] of buckets) {
      if (bucket.geos.length === 0) continue;
      const merged = bucket.geos.length === 1 ? bucket.geos[0] : mergeGeometries(bucket.geos, false);
      if (!merged) continue;
      if (bucket.geos.length > 1) {
        for (const g of bucket.geos) g.dispose();
      }
      merged.computeBoundingSphere();
      const mesh = new THREE.Mesh(merged, bucket.material);
      mesh.name = `Batch_${batchCount++}_${key.slice(0, 20)}`;
      mesh.castShadow = bucket.castShadow;
      mesh.receiveShadow = bucket.receiveShadow;
      const windSway =
        (bucket.material.userData?.windSway as number | undefined) ??
        (bucket.material.userData?.dioramaSpec?.surface?.windSway as number | undefined) ??
        0;
      if (bucket.castShadow && windSway > 0.001) {
        mesh.customDepthMaterial = this.getWindDepthMaterial(windSway);
      }
      mesh.renderOrder = bucket.renderOrder;
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      batchGroup.add(mesh);
    }
    root.add(batchGroup);
    root.updateMatrixWorld(true);
    return { before: mergedMeshCount, after: batchCount };
  }

  /**
   * Shared customDepthMaterial for wind-swaying tree crowns so cast shadows sway in lockstep
   * with the foliage vertices in real time.
   */
  public getWindDepthMaterial(windSway: number): THREE.MeshDepthMaterial {
    const key = `wind_depth_${windSway.toFixed(2)}`;
    const cached = this.windDepthMaterials.get(key);
    if (cached) return cached;

    const globals = this.globals;
    const depthMat = new THREE.MeshDepthMaterial({
      depthPacking: THREE.RGBADepthPacking,
      side: THREE.DoubleSide,
    });
    depthMat.onBeforeCompile = (shader) => {
      shader.uniforms.uManorTime = globals.uManorTime;
      shader.uniforms.uManorWindStrength = globals.uManorWindStrength;
      shader.uniforms.uWindSway = { value: windSway };
      shader.vertexShader =
        `
        uniform float uManorTime;
        uniform float uManorWindStrength;
        uniform float uWindSway;
        ` +
        shader.vertexShader.replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
          {
            vec4 swayLocal = vec4(transformed, 1.0);
            float scaleRef = max(length(modelMatrix[0].xyz), 1e-4);
            #ifdef USE_INSTANCING
              swayLocal = instanceMatrix * swayLocal;
              scaleRef *= max(length(instanceMatrix[0].xyz), 1e-4);
            #endif
            vec4 swayWp = modelMatrix * swayLocal;
            float swayMask = smoothstep(0.42, 3.2, swayWp.y) * uWindSway;
            if (swayMask > 0.001) {
              float invScale = 1.0 / scaleRef;
              float tW = uManorTime * (0.92 + 0.36 * uManorWindStrength);
              float phase = swayWp.x * 0.58 + swayWp.z * 0.49;
              float gust = sin(tW * 0.72 + phase) * 0.65 + sin(tW * 1.48 - swayWp.x * 0.95 + swayWp.z * 0.85) * 0.35;
              float flutter = sin(tW * 2.35 + swayWp.x * 2.1 + swayWp.y * 1.6) * 0.20;
              float amp = (0.042 + 0.026 * uManorWindStrength) * swayMask * invScale;
              transformed.x += (gust + flutter) * amp;
              transformed.z += (gust * 0.65 - flutter * 0.55) * amp;
              transformed.y += sin(tW * 1.25 + phase) * amp * 0.14;
            }
          }`
        );
    };
    depthMat.customProgramCacheKey = () => `manor-wind-depth-v2-${windSway.toFixed(2)}`;
    this.windDepthMaterials.set(key, depthMat);
    return depthMat;
  }

  /**
   * Injects art-directed countryside diorama shader rules onto stock MeshStandardMaterial
   * while preserving full Three.js PBR shadows, PointLights, PMREM IBL, and skinning:
   * - Gentle wind-swaying tree crowns (synchronized with customDepthMaterial shadows)
   * - Sun-projected dappled canopy light & slow meadow cloud-light play
   * - Physically coherent reflected meadow bounce & warm cabin interior bounce
   * - Backlit & wrap-lit sunlit foliage translucency (SSS)
   * - Indirect-only ground-contact & canopy self-occlusion for crisp 3D depth
   * - Directional sun-scattered atmospheric depth (aerial perspective)
   */
  public injectDioramaShader(mat: THREE.MeshStandardMaterial, s: DioramaSurfaceParams): void {
    const globals = this.globals;
    const poseUniform = s.poseAlphaUniform ?? { value: 1.0 };
    const windSwayVal = s.windSway ?? 0;
    const isGroundVal = s.isGround ? 1.0 : 0.0;

    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uManorInteriorMin = globals.uManorInteriorMin;
      shader.uniforms.uManorInteriorMax = globals.uManorInteriorMax;
      shader.uniforms.uManorPorchMin = globals.uManorPorchMin;
      shader.uniforms.uManorPorchMax = globals.uManorPorchMax;
      shader.uniforms.uManorShedMin = globals.uManorShedMin;
      shader.uniforms.uManorShedMax = globals.uManorShedMax;
      shader.uniforms.uManorNightFactor = globals.uManorNightFactor;
      shader.uniforms.uManorIsMoon = globals.uManorIsMoon;
      shader.uniforms.uManorWetness = globals.uManorWetness;
      shader.uniforms.uManorWetUnit = globals.uManorWetUnit;
      shader.uniforms.uManorMistColor = globals.uManorMistColor;
      shader.uniforms.uManorMistOrigin = globals.uManorMistOrigin;
      shader.uniforms.uManorMistViewDir = globals.uManorMistViewDir;
      shader.uniforms.uManorMistSunTint = globals.uManorMistSunTint;
      shader.uniforms.uManorSunDir = globals.uManorSunDir;
      shader.uniforms.uManorSunColor = globals.uManorSunColor;
      shader.uniforms.uManorTime = globals.uManorTime;
      shader.uniforms.uManorWindStrength = globals.uManorWindStrength;
      shader.uniforms.uManorDappleStrength = globals.uManorDappleStrength;
      shader.uniforms.uManorBounceColor = globals.uManorBounceColor;
      shader.uniforms.uManorBounceIntensity = globals.uManorBounceIntensity;
      shader.uniforms.uManorShadowTint = globals.uManorShadowTint;
      shader.uniforms.uManorWarmth = globals.uManorWarmth;
      shader.uniforms.uManorIndoorLightLevel = globals.uManorIndoorLightLevel;
      bindLocalLightUniforms(shader.uniforms, this.localLights.uniforms);

      shader.uniforms.uWorldVarStrength = { value: s.worldVarStrength };
      shader.uniforms.uWorldVarScale = { value: s.worldVarScale };
      shader.uniforms.uWorldVarWarm = { value: s.worldVarWarm };
      shader.uniforms.uWorldVarCool = { value: s.worldVarCool };
      shader.uniforms.uSubsurfaceWarmth = { value: s.subsurfaceWarmth };
      shader.uniforms.uInteriorMode = { value: s.interiorMode };
      shader.uniforms.uWindSway = { value: windSwayVal };
      shader.uniforms.uIsGround = { value: isGroundVal };
      shader.uniforms.uPoseAlpha = poseUniform;

      shader.vertexShader =
        `
        varying vec3 vManorWorldPos;
        varying vec3 vManorWorldNormal;
        uniform float uManorTime;
        uniform float uManorWindStrength;
        uniform float uWindSway;
        ` +
        shader.vertexShader
          .replace(
            '#include <begin_vertex>',
            `#include <begin_vertex>
            if (uWindSway > 0.001) {
              vec4 swayLocal = vec4(transformed, 1.0);
              float scaleRef = max(length(modelMatrix[0].xyz), 1e-4);
              #ifdef USE_INSTANCING
                swayLocal = instanceMatrix * swayLocal;
                scaleRef *= max(length(instanceMatrix[0].xyz), 1e-4);
              #endif
              vec4 swayWp = modelMatrix * swayLocal;
              float swayMask = smoothstep(0.42, 3.2, swayWp.y) * uWindSway;
              if (swayMask > 0.001) {
                float invScale = 1.0 / scaleRef;
                float tW = uManorTime * (0.92 + 0.36 * uManorWindStrength);
                float phase = swayWp.x * 0.58 + swayWp.z * 0.49;
                float gust = sin(tW * 0.72 + phase) * 0.65 + sin(tW * 1.48 - swayWp.x * 0.95 + swayWp.z * 0.85) * 0.35;
                float flutter = sin(tW * 2.35 + swayWp.x * 2.1 + swayWp.y * 1.6) * 0.20;
                float amp = (0.042 + 0.026 * uManorWindStrength) * swayMask * invScale;
                transformed.x += (gust + flutter) * amp;
                transformed.z += (gust * 0.65 - flutter * 0.55) * amp;
                transformed.y += sin(tW * 1.25 + phase) * amp * 0.14;
              }
            }`
          )
          .replace(
            '#include <worldpos_vertex>',
            `#include <worldpos_vertex>
            vec4 manorWp = vec4(transformed, 1.0);
            vec3 manorObjNorm = objectNormal;
            #ifdef USE_INSTANCING
              manorWp = instanceMatrix * manorWp;
              manorObjNorm = mat3(instanceMatrix) * manorObjNorm;
            #endif
            manorWp = modelMatrix * manorWp;
            vManorWorldPos = manorWp.xyz;
            vManorWorldNormal = normalize(mat3(modelMatrix) * manorObjNorm + vec3(1e-5));`
          );

      shader.fragmentShader =
        `
        varying vec3 vManorWorldPos;
        varying vec3 vManorWorldNormal;
        uniform vec3 uManorInteriorMin;
        uniform vec3 uManorInteriorMax;
        uniform vec3 uManorPorchMin;
        uniform vec3 uManorPorchMax;
        uniform vec3 uManorShedMin;
        uniform vec3 uManorShedMax;
        uniform float uManorNightFactor;
        uniform float uManorIsMoon;
        uniform float uManorWetness;
        uniform float uManorWetUnit;
        uniform vec4 uManorMistColor;
        uniform vec4 uManorMistOrigin;
        uniform vec4 uManorMistViewDir;
        uniform vec4 uManorMistSunTint;
        uniform vec3 uManorSunDir;
        uniform vec3 uManorSunColor;
        uniform float uManorTime;
        uniform float uManorWindStrength;
        uniform float uManorDappleStrength;
        uniform vec3 uManorBounceColor;
        uniform float uManorBounceIntensity;
        uniform vec3 uManorShadowTint;
        uniform float uManorWarmth;
        uniform float uManorIndoorLightLevel;
        uniform float uWorldVarStrength;
        uniform float uWorldVarScale;
        uniform vec3 uWorldVarWarm;
        uniform vec3 uWorldVarCool;
        uniform float uSubsurfaceWarmth;
        uniform float uInteriorMode;
        uniform float uWindSway;
        uniform float uIsGround;
        uniform float uPoseAlpha;
        ${getLocalLightsGlslHeader()}

        float manorHash21(vec2 p) {
          p = fract(p * vec2(123.34, 456.21));
          p += dot(p, p + 45.32);
          return fract(p.x * p.y);
        }
        float manorNoise2D(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(manorHash21(i), manorHash21(i + vec2(1.0, 0.0)), f.x),
            mix(manorHash21(i + vec2(0.0, 1.0)), manorHash21(i + vec2(1.0, 1.0)), f.x),
            f.y
          );
        }
        float manorFbm2(vec2 p) {
          float v = manorNoise2D(p) * 0.62;
          v += manorNoise2D(p * 2.13 + vec2(13.7, 7.9)) * 0.28;
          v += manorNoise2D(p * 4.45 - vec2(5.1, 19.3)) * 0.10;
          return v;
        }
        float manorBoxMask(vec3 p, vec3 bMin, vec3 bMax, float margin) {
          vec3 dMin = smoothstep(bMin, bMin + margin, p);
          vec3 dMax = smoothstep(bMax, bMax - margin, p);
          return dMin.x * dMin.y * dMin.z * dMax.x * dMax.y * dMax.z;
        }
        ${s.pondCutout ? getWillowmereGroundCutoutGlsl() : ''}
        ` +
        shader.fragmentShader
          .replace(
            '#include <color_fragment>',
            `#include <color_fragment>
            ${s.pondCutout ? 'if (willowmereGroundRadial(vManorWorldPos.xz) < 1.022) discard;' : ''}
            if (uPoseAlpha < 0.999) {
              float thresh = fract(52.9829189 * fract(dot(floor(gl_FragCoord.xy), vec2(0.06711056, 0.00583715))));
              if (uPoseAlpha < thresh) discard;
            }
            if (uWorldVarStrength > 0.001) {
              vec2 wp = vManorWorldPos.xz * uWorldVarScale;
              float n1 = manorFbm2(wp);
              float n2 = manorNoise2D(wp * 3.8 + vec2(17.3, 9.1));
              float patchVal = clamp(n1 * 0.72 + n2 * 0.28, 0.0, 1.0);
              vec3 vTint = mix(uWorldVarCool, uWorldVarWarm, patchVal);
              diffuseColor.rgb *= mix(vec3(1.0), vTint, uWorldVarStrength);
              if (uIsGround > 0.5) {
                // Subtle painterly meadow micro-grain + richer mossy shaded woodland floor outside the clearing
                float micro = manorNoise2D(vManorWorldPos.xz * 2.6 + vec2(3.1, 8.7));
                float clearingDist = length((vManorWorldPos.xz - vec2(8.0, -2.5)) * vec2(0.095, 0.118));
                float forestEdge = smoothstep(0.74, 1.38, clearingDist);
                float deepWood = smoothstep(1.32, 2.85, clearingDist);
                float floorVar = manorFbm2(vManorWorldPos.xz * 0.14 + vec2(4.2, -7.1));
                diffuseColor.rgb *= mix(0.95, 1.05, micro);
                diffuseColor.rgb *= mix(vec3(1.0), vec3(0.74, 0.84, 0.73), forestEdge * 0.72);
                diffuseColor.rgb *= mix(vec3(1.0), mix(vec3(0.58, 0.68, 0.56), vec3(0.76, 0.80, 0.62), floorVar), deepWood * 0.68);
              }
            }
            float manorInteriorMask = 0.0;
            if (uInteriorMode > 0.5) {
              manorInteriorMask = 1.0;
            } else if (uInteriorMode > -0.5) {
              manorInteriorMask = manorBoxMask(vManorWorldPos, uManorInteriorMin, uManorInteriorMax, 0.018);
            }
            float manorOutdoorWet = 0.0;
            float manorWetPatch = 0.0;
            if (uManorWetness > 0.001 && uLocalLightFlags.z < 0.5) {
              float margin = max(uManorWetUnit * 10.0, 0.012);
              float porchMask = manorBoxMask(vManorWorldPos, uManorPorchMin, uManorPorchMax, margin);
              float shedMask  = manorBoxMask(vManorWorldPos, uManorShedMin, uManorShedMax, margin);
              float dryShelter = max(manorInteriorMask, max(porchMask, shedMask));
              manorOutdoorWet = uManorWetness * (1.0 - dryShelter);
              if (manorOutdoorWet > 0.001) {
                float invU = 1.0 / max(uManorWetUnit, 0.0001);
                vec2 wpWet = vManorWorldPos.xz * (0.016 * invU);
                manorWetPatch = clamp(manorNoise2D(wpWet) * 0.65 + manorNoise2D(wpWet * 2.6 + vec2(11.7, 23.1)) * 0.35, 0.0, 1.0);
                diffuseColor.rgb *= mix(1.0, 0.76, manorOutdoorWet * (0.68 + 0.32 * manorWetPatch));
              }
            }`
          )
          .replace(
            '#include <roughnessmap_fragment>',
            `#include <roughnessmap_fragment>
            if (uIsGround > 0.5) {
              float grassMicroR = manorNoise2D(vManorWorldPos.xz * 1.9 + vec2(4.2, 11.3));
              roughnessFactor = clamp(roughnessFactor + (grassMicroR - 0.5) * 0.08, 0.72, 0.98);
            }
            if (manorOutdoorWet > 0.001) {
              vec3 wNorm = normalize(vManorWorldNormal + vec3(1e-5)) * (gl_FrontFacing ? 1.0 : -1.0);
              float isFoliage = smoothstep(0.32, 0.48, uSubsurfaceWarmth);
              float upMask = smoothstep(0.55, 0.92, wNorm.y);
              float puddle = smoothstep(0.30, 0.76, manorWetPatch);
              float targetRough = mix(0.24, 0.84, isFoliage);
              roughnessFactor = mix(roughnessFactor, min(roughnessFactor, targetRough), manorOutdoorWet * upMask * (0.30 + 0.70 * puddle));
            }`
          )
          .replace(
            '#include <lights_fragment_end>',
            `#include <lights_fragment_end>
            // 0. Spatially-culled hybrid local PBR lights (exact RE_Direct + range early-out, zero shader recompiles!)
            ${getLocalLightsGlslEval('vManorWorldPos')}

            vec3 wNormL = normalize(vManorWorldNormal + vec3(1e-5)) * (gl_FrontFacing ? 1.0 : -1.0);
            vec3 sDirL = normalize(uManorSunDir + vec3(1e-5));
            float outdoorMask = 1.0 - manorInteriorMask;

            // 1. Analytical ground-contact & foliage canopy self-occlusion (INDIRECT ONLY, never kills direct sun!)
            if (uIsGround < 0.5) {
              float groundContact = smoothstep(0.0, 0.24, max(0.0, vManorWorldPos.y));
              float upFace = smoothstep(0.35, 0.85, wNormL.y);
              float contactAO = mix(0.76, 1.0, max(groundContact, upFace * 0.85));
              reflectedLight.indirectDiffuse *= contactAO;
            }
            if (uWindSway > 0.25) {
              // Sculpted tree canopy internal depth: cool rich interior crevices vs sunlit crown tops
              float crownH = smoothstep(0.35, 3.1, vManorWorldPos.y);
              float crownUp = clamp(wNormL.y * 0.5 + 0.5, 0.0, 1.0);
              float canopyAO = mix(0.68, 1.06, crownH * 0.55 + crownUp * 0.45);
              reflectedLight.indirectDiffuse *= canopyAO;
            }

            // 2. Dappled tree-canopy sunlight & gently drifting countryside cloud-light modulation
            if (outdoorMask > 0.01 && uManorIsMoon < 0.5 && uManorDappleStrength > 0.001 && uLocalLightFlags.z < 0.5) {
              vec2 sunProj = vManorWorldPos.xz - sDirL.xz * (vManorWorldPos.y / max(sDirL.y, 0.28));
              // Broad, slow drifting sunlit meadow waves
              vec2 cloudUv = sunProj * 0.08 + vec2(uManorTime * 0.024, -uManorTime * 0.015);
              float cloudWave = manorFbm2(cloudUv);
              float cloudMod = mix(0.89, 1.10, smoothstep(0.22, 0.78, cloudWave));

              // Finer dappled leaf-light shimmer drifting gently with swaying tree crowns
              float swayDriftX = sin(uManorTime * 0.85 + sunProj.x * 0.72) * 0.09;
              float swayDriftZ = cos(uManorTime * 0.72 + sunProj.y * 0.64) * 0.08;
              vec2 leafUv = sunProj * 0.72 + vec2(swayDriftX, swayDriftZ);
              float leafN1 = manorNoise2D(leafUv);
              float leafN2 = manorNoise2D(leafUv * 2.15 + vec2(6.4, 13.2));
              float leafPattern = leafN1 * 0.58 + leafN2 * 0.42;

              // Modulate sunlit meadow & forest-edge foliage smoothly
              float clearingDistD = length((vManorWorldPos.xz - vec2(8.5, -2.5)) * vec2(0.090, 0.112));
              float canopyZone = clamp(smoothstep(0.36, 1.05, clearingDistD) + step(0.25, uWindSway) * 0.45, 0.0, 1.0);
              float leafMod = mix(1.0, mix(0.76, 1.18, smoothstep(0.26, 0.76, leafPattern)), canopyZone * 0.82);

              float directLum = dot(reflectedLight.directDiffuse, vec3(0.299, 0.587, 0.114));
              float totalDapple = mix(1.0, cloudMod * leafMod, uManorDappleStrength * outdoorMask);
              reflectedLight.directDiffuse *= totalDapple;

              // Genuine dappled sunlight shafts piercing through tree-canopy shadows onto grass & paths!
              // Strictly excluded from solid cabin / porch / shed roofs so only tree shadows get leaf flecks.
              if (wNormL.y > 0.68 && vManorWorldPos.y < 0.35 && directLum < 0.24) {
                float underCabin = manorBoxMask(vManorWorldPos, uManorInteriorMin - vec3(0.75, 0.6, 0.75), uManorInteriorMax + vec3(0.85, 0.4, 0.85), 0.15);
                float underPorch = manorBoxMask(vManorWorldPos, uManorPorchMin - vec3(0.4, 0.5, 0.4), uManorPorchMax + vec3(0.4, 0.4, 0.4), 0.12);
                float underShed  = manorBoxMask(vManorWorldPos, uManorShedMin - vec3(0.35, 0.5, 0.35), uManorShedMax + vec3(0.35, 0.4, 0.35), 0.12);
                float solidRoofMask = clamp(max(underCabin, max(underPorch, underShed)), 0.0, 1.0);
                float inTreeShadow = (1.0 - smoothstep(0.02, 0.22, directLum)) * (1.0 - solidRoofMask);
                float fleck = smoothstep(0.56, 0.84, leafPattern) * smoothstep(0.35, 0.75, leafN2);
                float fleckEnergy = fleck * inTreeShadow * uManorDappleStrength * outdoorMask * (1.0 - uManorNightFactor);
                reflectedLight.directDiffuse += diffuseColor.rgb * uManorSunColor * (fleckEnergy * 0.78);
              }
            }

            // 3. Physically coherent reflected meadow bounce light (warms tree undersides, eaves & fence rails)
            if (outdoorMask > 0.01 && uManorBounceIntensity > 0.001) {
              float bounceFacing = clamp(1.0 - wNormL.y * 0.78, 0.0, 1.0);
              float heightDecay = smoothstep(4.2, 0.05, vManorWorldPos.y);
              float sunSide = clamp(dot(wNormL, sDirL) * 0.45 + 0.55, 0.15, 1.0);
              float bounceAmt = bounceFacing * heightDecay * sunSide * uManorBounceIntensity * outdoorMask;
              reflectedLight.indirectDiffuse += diffuseColor.rgb * uManorBounceColor * bounceAmt * 0.72;
            }

            // 4. Translucent sunlit foliage scattering (golden morning / afternoon backlit leaf glow)
            if (uSubsurfaceWarmth > 0.001 && uManorIsMoon < 0.5) {
              vec3 viewDirW = normalize(cameraPosition - vManorWorldPos + vec3(1e-5));
              float sunWrap = clamp(dot(wNormL, sDirL) * 0.5 + 0.5, 0.0, 1.0);
              float backLit = pow(clamp(dot(viewDirW, -sDirL), 0.0, 1.0), 2.8);
              float crownBias = smoothstep(0.15, 2.3, vManorWorldPos.y) * 0.55 + 0.45;
              float upBias = clamp(wNormL.y * 0.45 + 0.55, 0.0, 1.0);
              vec3 sssTint = mix(uManorSunColor, uManorSunColor * vec3(1.06, 1.16, 0.58), 0.48);
              float sssEnergy = (sunWrap * upBias * 0.18 + backLit * (0.22 + 0.24 * uManorWarmth)) * crownBias * uSubsurfaceWarmth * (1.0 - uManorNightFactor);
              reflectedLight.directDiffuse += diffuseColor.rgb * sssTint * sssEnergy;
            }

            // 5. Crisp cool moonlight rim shimmer on tree crowns & roofs at night
            if (outdoorMask > 0.01 && uManorIsMoon > 0.5 && uManorNightFactor > 0.2) {
              vec3 viewDirM = normalize(cameraPosition - vManorWorldPos + vec3(1e-5));
              float moonRim = pow(1.0 - clamp(abs(dot(wNormL, viewDirM)), 0.0, 1.0), 2.6);
              float moonFacing = clamp(dot(wNormL, sDirL) * 0.65 + 0.35, 0.0, 1.0);
              float topMask = smoothstep(0.35, 2.6, vManorWorldPos.y);
              reflectedLight.indirectDiffuse += diffuseColor.rgb * uManorSunColor * (moonRim * moonFacing * topMask * 0.14 * uManorNightFactor * outdoorMask);
            }

            // 6. Activity-aware cabin interior GI at dusk & night:
            //    - Lit rooms: warm cozy timber GI (preserves classic warm sanctuary look).
            //    - Dark/sleeping house: subtle cool-moonlit sheltered interior ambient so the
            //      house feels genuinely resting while silhouettes and moonlight stay legible.
            float manorIndoorNight = manorInteriorMask * uManorNightFactor;
            if (manorIndoorNight > 0.001) {
              float upGrad = clamp(wNormL.y * 0.5 + 0.5, 0.0, 1.0);
              vec3 warmGI = mix(vec3(0.042, 0.019, 0.007), vec3(0.125, 0.062, 0.022), upGrad) * 2.15;
              vec3 sleepGI = mix(vec3(0.014, 0.020, 0.036), vec3(0.032, 0.048, 0.078), upGrad);
              vec3 targetInteriorGI = mix(sleepGI, warmGI, uManorIndoorLightLevel);
              reflectedLight.indirectDiffuse = mix(reflectedLight.indirectDiffuse, diffuseColor.rgb * targetInteriorGI, manorIndoorNight * 0.88);
              if (uManorIsMoon > 0.5) {
                float moonSuppress = mix(0.36, 0.72, uManorIndoorLightLevel);
                reflectedLight.directDiffuse *= (1.0 - manorIndoorNight * moonSuppress);
              }
            }`
          )
          .replace(
            '#include <dithering_fragment>',
            `if (uManorMistColor.a > 0.001) {
              float unitM = max(uManorMistOrigin.w, 0.0001);
              float depthView = dot(vManorWorldPos - uManorMistOrigin.xyz, uManorMistViewDir.xyz) / unitM;
              float distMist = smoothstep(140.0, 1540.0, depthView);
              // Radial woodland atmospheric depth so distant forest steps back cleanly from any camera rotation or wide zoom
              float radialDist = length(vManorWorldPos.xz - vec2(8.0, -3.5));
              float radialMist = smoothstep(24.0, 118.0, radialDist) * 0.86;
              float farHorizonMist = smoothstep(92.0, 172.0, radialDist);
              float combinedDist = max(distMist, radialMist);
              // Ground-hugging valley mist: thicker among pine trunks, clearer above tall treetops
              float heightSoft = 1.0 - smoothstep(60.0, 460.0, vManorWorldPos.y / unitM) * 0.42;
              // Gentle directional sun-scatter warming toward the sunward half of the valley
              vec3 horizFromCenter = normalize(vec3(vManorWorldPos.x - uManorMistOrigin.x, 0.0, vManorWorldPos.z - uManorMistOrigin.z) + vec3(1e-5));
              vec3 sunHoriz = normalize(vec3(uManorSunDir.x, 0.0, uManorSunDir.z) + vec3(1e-5));
              float sunScatter = smoothstep(-0.35, 0.95, dot(horizFromCenter, sunHoriz)) * uManorMistSunTint.a;
              vec3 finalMistCol = mix(uManorMistColor.rgb, uManorMistSunTint.rgb, clamp(sunScatter, 0.0, 0.75));
              float mistAmt = clamp(max(combinedDist * heightSoft * uManorMistColor.a, farHorizonMist * 0.78) * (1.0 - manorInteriorMask), 0.0, 0.82);
              gl_FragColor.rgb = mix(gl_FragColor.rgb, finalMistCol, mistAmt);
            }
            #include <dithering_fragment>`
          );
    };

    mat.customProgramCacheKey = () =>
      `manor-diorama-v2-${s.interiorMode}-${s.worldVarStrength > 0 ? 1 : 0}-${s.poseAlphaUniform ? 1 : 0}-${s.pondCutout ? 1 : 0}-${windSwayVal > 0 ? 1 : 0}-${isGroundVal}`;
  }

  dispose(): void {
    this.pondWater?.dispose();
    this.softGlowTex.dispose();
    for (const mat of this.materials.values()) {
      mat.dispose();
    }
    for (const mat of this.windDepthMaterials.values()) {
      mat.dispose();
    }
    this.materials.clear();
    this.windDepthMaterials.clear();
  }
}
