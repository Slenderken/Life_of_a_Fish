import * as THREE from 'three';

export const MAX_CABIN_LOCAL_LIGHTS = 8;
export const MAX_OUTDOOR_LOCAL_LIGHTS = 8;
export const TOTAL_LOCAL_LIGHTS = MAX_CABIN_LOCAL_LIGHTS + MAX_OUTDOOR_LOCAL_LIGHTS;

export interface LocalLightUniforms {
  uLocalLightPosRange: { value: THREE.Vector4[] };
  uLocalLightColDecay: { value: THREE.Vector4[] };
  uLocalLightFlags: { value: THREE.Vector4 }; // x=cabinActive, y=outdoorActive, z=inReflection, w=reserved
  uCabinLightMin: { value: THREE.Vector3 };
  uCabinLightMax: { value: THREE.Vector3 };
  uOutdoorLightMin: { value: THREE.Vector3 };
  uOutdoorLightMax: { value: THREE.Vector3 };
}

export interface LocalLightSlot {
  index: number;
  zone: 'cabin' | 'outdoor';
  position: THREE.Vector3;
  color: THREE.Color;
  intensity: number;
  range: number;
  decay: number;
  active: boolean;
  /** Whether this light is close enough to the pond to contribute to the planar water reflection pass. */
  reflectInPond: boolean;
}

/**
 * Spatially-Culled Hybrid PBR Local Light System.
 *
 * Replaces stock Three.js unrolled forward PointLight loops (which evaluate all N lights' full GGX BRDF
 * on 100% of screen fragments with no radius early-out and trigger full shader recompiles whenever light
 * count changes) with a fixed-size, zero-recompile uniform rig featuring:
 *   1. Global active fast-exit (0 GPU cost in clear daylight).
 *   2. Tight dynamic per-zone world-space AABB rejection (cabin vs outdoor courtyard — skips all 8 cabin
 *      lights on ~75% of pixels and all outdoor lights on forest & cabin pixels in 1 test).
 *   3. Per-light squared-radius early-out BEFORE sqrt, pow, view-transform, or Three.js RE_Direct GGX BRDF.
 *   4. Full Three.js RE_Direct PBR evaluation (normal-aware Lambert + roughness-coupled GGX specular +
 *      wet-surface reflections + dynamic fireplace flicker + character lighting).
 */
export class LocalLightSystem {
  readonly uniforms: LocalLightUniforms;
  readonly slots: LocalLightSlot[] = [];

  private nextCabinIndex = 0;
  private nextOutdoorIndex = MAX_CABIN_LOCAL_LIGHTS;

  constructor() {
    const posRange: THREE.Vector4[] = [];
    const colDecay: THREE.Vector4[] = [];
    for (let i = 0; i < TOTAL_LOCAL_LIGHTS; i++) {
      posRange.push(new THREE.Vector4(0, 0, 0, 0));
      colDecay.push(new THREE.Vector4(0, 0, 0, 1.8));
    }
    this.uniforms = {
      uLocalLightPosRange: { value: posRange },
      uLocalLightColDecay: { value: colDecay },
      uLocalLightFlags: { value: new THREE.Vector4(0, 0, 0, 0) },
      uCabinLightMin: { value: new THREE.Vector3(1e5, 1e5, 1e5) },
      uCabinLightMax: { value: new THREE.Vector3(-1e5, -1e5, -1e5) },
      uOutdoorLightMin: { value: new THREE.Vector3(1e5, 1e5, 1e5) },
      uOutdoorLightMax: { value: new THREE.Vector3(-1e5, -1e5, -1e5) },
    };
  }

  registerLight(opts: {
    zone: 'cabin' | 'outdoor';
    position: THREE.Vector3;
    color: THREE.Color;
    range: number;
    decay: number;
    reflectInPond?: boolean;
  }): LocalLightSlot {
    let index: number;
    if (opts.zone === 'cabin') {
      if (this.nextCabinIndex >= MAX_CABIN_LOCAL_LIGHTS) {
        throw new Error(`Exceeded MAX_CABIN_LOCAL_LIGHTS (${MAX_CABIN_LOCAL_LIGHTS})`);
      }
      index = this.nextCabinIndex++;
    } else {
      if (this.nextOutdoorIndex >= TOTAL_LOCAL_LIGHTS) {
        throw new Error(`Exceeded MAX_OUTDOOR_LOCAL_LIGHTS (${MAX_OUTDOOR_LOCAL_LIGHTS})`);
      }
      index = this.nextOutdoorIndex++;
    }

    const slot: LocalLightSlot = {
      index,
      zone: opts.zone,
      position: opts.position.clone(),
      color: opts.color.clone(),
      intensity: 0,
      range: opts.range,
      decay: opts.decay,
      active: false,
      reflectInPond: Boolean(opts.reflectInPond),
    };
    this.slots.push(slot);
    return slot;
  }

  /**
   * Synchronizes all registered static & dynamic local light slots into GPU uniforms
   * and recomputes tight active zone AABBs so inactive/distant zones cost zero ALU.
   */
  commit(): { activeCount: number; cabinActive: number; outdoorActive: number } {
    const posArr = this.uniforms.uLocalLightPosRange.value;
    const colArr = this.uniforms.uLocalLightColDecay.value;
    const cMin = this.uniforms.uCabinLightMin.value.set(1e5, 1e5, 1e5);
    const cMax = this.uniforms.uCabinLightMax.value.set(-1e5, -1e5, -1e5);
    const oMin = this.uniforms.uOutdoorLightMin.value.set(1e5, 1e5, 1e5);
    const oMax = this.uniforms.uOutdoorLightMax.value.set(-1e5, -1e5, -1e5);

    let cabinActive = 0;
    let outdoorActive = 0;

    for (const s of this.slots) {
      const pVec = posArr[s.index];
      const cVec = colArr[s.index];
      const isOn = s.active && s.intensity > 0.015 && s.range > 0.01;
      if (!isOn) {
        pVec.set(0, 0, 0, 0);
        cVec.set(0, 0, 0, s.decay);
        continue;
      }

      const r = s.range;
      // Encode sign of rangeSq: positive = always evaluate; negative = also reflect in pond pass!
      // Both give identical abs(w) = r*r in main pass, while reflection pass skips positive-only indoor lights.
      const r2 = r * r;
      pVec.set(s.position.x, s.position.y, s.position.z, s.reflectInPond ? -r2 : r2);
      cVec.set(s.color.r * s.intensity, s.color.g * s.intensity, s.color.b * s.intensity, s.decay);

      if (s.zone === 'cabin') {
        cabinActive++;
        cMin.x = Math.min(cMin.x, s.position.x - r);
        cMin.y = Math.min(cMin.y, s.position.y - r);
        cMin.z = Math.min(cMin.z, s.position.z - r);
        cMax.x = Math.max(cMax.x, s.position.x + r);
        cMax.y = Math.max(cMax.y, s.position.y + r);
        cMax.z = Math.max(cMax.z, s.position.z + r);
      } else {
        outdoorActive++;
        oMin.x = Math.min(oMin.x, s.position.x - r);
        oMin.y = Math.min(oMin.y, s.position.y - r);
        oMin.z = Math.min(oMin.z, s.position.z - r);
        oMax.x = Math.max(oMax.x, s.position.x + r);
        oMax.y = Math.max(oMax.y, s.position.y + r);
        oMax.z = Math.max(oMax.z, s.position.z + r);
      }
    }

    this.uniforms.uLocalLightFlags.value.x = cabinActive > 0 ? 1.0 : 0.0;
    this.uniforms.uLocalLightFlags.value.y = outdoorActive > 0 ? 1.0 : 0.0;
    return { activeCount: cabinActive + outdoorActive, cabinActive, outdoorActive };
  }

  setReflectionPassMode(inReflection: boolean): void {
    this.uniforms.uLocalLightFlags.value.z = inReflection ? 1.0 : 0.0;
  }

  getActiveCount(): number {
    let n = 0;
    for (const s of this.slots) {
      if (s.active && s.intensity > 0.015 && s.range > 0.01) n++;
    }
    return n;
  }
}

/**
 * Binds LocalLightUniforms onto a Three.js shader uniforms map.
 */
export function bindLocalLightUniforms(
  targetUniforms: Record<string, { value: unknown }>,
  u: LocalLightUniforms
): void {
  targetUniforms.uLocalLightPosRange = u.uLocalLightPosRange;
  targetUniforms.uLocalLightColDecay = u.uLocalLightColDecay;
  targetUniforms.uLocalLightFlags = u.uLocalLightFlags;
  targetUniforms.uCabinLightMin = u.uCabinLightMin;
  targetUniforms.uCabinLightMax = u.uCabinLightMax;
  targetUniforms.uOutdoorLightMin = u.uOutdoorLightMin;
  targetUniforms.uOutdoorLightMax = u.uOutdoorLightMax;
}

/**
 * Shared GLSL declarations for spatially-culled local PBR lights.
 * Must be placed in fragment shader header (before main()).
 */
export function getLocalLightsGlslHeader(): string {
  return /* glsl */ `
    uniform vec4 uLocalLightPosRange[${TOTAL_LOCAL_LIGHTS}];
    uniform vec4 uLocalLightColDecay[${TOTAL_LOCAL_LIGHTS}];
    uniform vec4 uLocalLightFlags;
    uniform vec3 uCabinLightMin;
    uniform vec3 uCabinLightMax;
    uniform vec3 uOutdoorLightMin;
    uniform vec3 uOutdoorLightMax;

    bool manorInBox3(vec3 p, vec3 bMin, vec3 bMax) {
      return p.x >= bMin.x && p.x <= bMax.x &&
             p.y >= bMin.y && p.y <= bMax.y &&
             p.z >= bMin.z && p.z <= bMax.z;
    }
  `;
}

/**
 * Shared GLSL snippet to be injected inside `#include <lights_fragment_end>` of any
 * Three.js MeshStandardMaterial / MeshPhysicalMaterial.
 *
 * Uses Three.js's exact `RE_Direct` (physical Lambert + GGX specular + multi-scattering)
 * and exact `getDistanceAttenuation` windowed falloff, while skipping 100% of out-of-zone
 * and out-of-range lights BEFORE sqrt, pow, or BRDF evaluation.
 */
export function getLocalLightsGlslEval(worldPosVar: string): string {
  return /* glsl */ `
    if (uLocalLightFlags.x + uLocalLightFlags.y > 0.5) {
      bool isReflPass = uLocalLightFlags.z > 0.5;
      IncidentLight manorLocalInc;
      // Zone A: Cabin interior, hearth, aquarium & window spills (indices 0..${MAX_CABIN_LOCAL_LIGHTS - 1})
      if (uLocalLightFlags.x > 0.5 && manorInBox3(${worldPosVar}, uCabinLightMin, uCabinLightMax)) {
        for (int li = 0; li < ${MAX_CABIN_LOCAL_LIGHTS}; li++) {
          vec4 pr = uLocalLightPosRange[li];
          if (pr.w == 0.0) continue;
          if (isReflPass && pr.w > 0.0) continue;
          float rangeSq = abs(pr.w);
          vec3 toL = pr.xyz - ${worldPosVar};
          float d2 = dot(toL, toL);
          if (d2 >= rangeSq) continue;
          float dist = sqrt(max(d2, 1e-6));
          float ratio2 = d2 / rangeSq;
          float win = max(0.0, 1.0 - ratio2 * ratio2);
          vec4 cd = uLocalLightColDecay[li];
          float atten = (win * win) / max(pow(dist, cd.w), 0.01);
          manorLocalInc.direction = normalize(mat3(viewMatrix) * (toL / dist));
          manorLocalInc.color = cd.rgb * atten;
          manorLocalInc.visible = true;
          RE_Direct(manorLocalInc, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight);
        }
      }
      // Zone B: Outdoor courtyard, path, gate & workshop lamps (indices ${MAX_CABIN_LOCAL_LIGHTS}..${TOTAL_LOCAL_LIGHTS - 1})
      if (uLocalLightFlags.y > 0.5 && manorInBox3(${worldPosVar}, uOutdoorLightMin, uOutdoorLightMax)) {
        for (int li = ${MAX_CABIN_LOCAL_LIGHTS}; li < ${TOTAL_LOCAL_LIGHTS}; li++) {
          vec4 pr = uLocalLightPosRange[li];
          if (pr.w == 0.0) continue;
          if (isReflPass && pr.w > 0.0) continue;
          float rangeSq = abs(pr.w);
          vec3 toL = pr.xyz - ${worldPosVar};
          float d2 = dot(toL, toL);
          if (d2 >= rangeSq) continue;
          float dist = sqrt(max(d2, 1e-6));
          float ratio2 = d2 / rangeSq;
          float win = max(0.0, 1.0 - ratio2 * ratio2);
          vec4 cd = uLocalLightColDecay[li];
          float atten = (win * win) / max(pow(dist, cd.w), 0.01);
          manorLocalInc.direction = normalize(mat3(viewMatrix) * (toL / dist));
          manorLocalInc.color = cd.rgb * atten;
          manorLocalInc.visible = true;
          RE_Direct(manorLocalInc, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight);
        }
      }
    }
  `;
}

/**
 * Helper to attach spatially-culled local PBR lights onto any standalone MeshStandardMaterial
 * (such as WillowmerePond rocks, wooden pier, cattails, or procedural scenery props).
 */
export function attachLocalLightsToMaterial(
  mat: THREE.MeshStandardMaterial,
  localLights: LocalLightSystem,
  cacheSuffix: string
): void {
  const prevCompile = mat.onBeforeCompile;
  mat.onBeforeCompile = (shader, renderer) => {
    if (prevCompile) prevCompile(shader, renderer);
    bindLocalLightUniforms(shader.uniforms, localLights.uniforms);
    if (!shader.vertexShader.includes('vLocalLightWorldPos')) {
      shader.vertexShader =
        `varying vec3 vLocalLightWorldPos;\n` +
        shader.vertexShader.replace(
          '#include <worldpos_vertex>',
          `#include <worldpos_vertex>
          vec4 llWp = vec4(transformed, 1.0);
          #ifdef USE_INSTANCING
            llWp = instanceMatrix * llWp;
          #endif
          vLocalLightWorldPos = (modelMatrix * llWp).xyz;`
        );
    }
    shader.fragmentShader =
      `varying vec3 vLocalLightWorldPos;\n` +
      getLocalLightsGlslHeader() +
      shader.fragmentShader.replace(
        '#include <lights_fragment_end>',
        `#include <lights_fragment_end>\n${getLocalLightsGlslEval('vLocalLightWorldPos')}`
      );
  };
  mat.customProgramCacheKey = () => `manor-local-lights-v1-${cacheSuffix}`;
}
