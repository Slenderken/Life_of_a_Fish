import * as THREE from 'three';
import { EstateAssets } from '../world/EstateAssets';
import { QualityLevel, RainLevel } from '../types/world';

interface RainTierConfig {
  density: number;
  fallSpeed: number;
  windX: number;
  windZ: number;
  gustStrength: number;
  lengthMin: number;
  lengthMax: number;
  halfWidth: number;
  opacity: number;
  dripDensity: number;
  dripSpeed: number;
  dripOpacity: number;
  pondRippleIntensity: number;
  pondRippleAlpha: number;
  groundSplashIntensity: number;
  groundSplashAlpha: number;
  wetness: number;
  overcast: number;
  stormFog: number;
}

const PRESETS: Record<RainLevel, RainTierConfig> = {
  clear: {
    density: 0,
    fallSpeed: 980,
    windX: -70,
    windZ: -22,
    gustStrength: 20,
    lengthMin: 18,
    lengthMax: 28,
    halfWidth: 0.72,
    opacity: 0,
    dripDensity: 0,
    dripSpeed: 140,
    dripOpacity: 0,
    pondRippleIntensity: 0,
    pondRippleAlpha: 0,
    groundSplashIntensity: 0,
    groundSplashAlpha: 0,
    wetness: 0,
    overcast: 0,
    stormFog: 0,
  },
  light_rain: {
    density: 0.28,
    fallSpeed: 960,
    windX: -68,
    windZ: -22,
    gustStrength: 26,
    lengthMin: 20,
    lengthMax: 32,
    halfWidth: 1.05,
    opacity: 0.28,
    dripDensity: 0.25,
    dripSpeed: 145,
    dripOpacity: 0.18,
    pondRippleIntensity: 0.34,
    pondRippleAlpha: 0.30,
    groundSplashIntensity: 0.22,
    groundSplashAlpha: 0.16,
    wetness: 0.36,
    overcast: 0.22,
    stormFog: 0.02,
  },
  rain: {
    density: 0.58,
    fallSpeed: 1140,
    windX: -124,
    windZ: -42,
    gustStrength: 56,
    lengthMin: 24,
    lengthMax: 38,
    halfWidth: 1.14,
    opacity: 0.34,
    dripDensity: 0.58,
    dripSpeed: 175,
    dripOpacity: 0.24,
    pondRippleIntensity: 0.68,
    pondRippleAlpha: 0.38,
    groundSplashIntensity: 0.54,
    groundSplashAlpha: 0.22,
    wetness: 0.70,
    overcast: 0.44,
    stormFog: 0.08,
  },
  storm: {
    density: 1.0,
    fallSpeed: 1360,
    windX: -255,
    windZ: -88,
    gustStrength: 130,
    lengthMin: 28,
    lengthMax: 44,
    halfWidth: 1.24,
    opacity: 0.40,
    dripDensity: 1.0,
    dripSpeed: 210,
    dripOpacity: 0.30,
    pondRippleIntensity: 1.0,
    pondRippleAlpha: 0.46,
    groundSplashIntensity: 0.96,
    groundSplashAlpha: 0.28,
    wetness: 1.0,
    overcast: 0.68,
    stormFog: 0.26,
  },
};

function lerpConfig(a: RainTierConfig, b: RainTierConfig, t: number): RainTierConfig {
  const l = THREE.MathUtils.lerp;
  return {
    density: l(a.density, b.density, t),
    fallSpeed: l(a.fallSpeed, b.fallSpeed, t),
    windX: l(a.windX, b.windX, t),
    windZ: l(a.windZ, b.windZ, t),
    gustStrength: l(a.gustStrength, b.gustStrength, t),
    lengthMin: l(a.lengthMin, b.lengthMin, t),
    lengthMax: l(a.lengthMax, b.lengthMax, t),
    halfWidth: l(a.halfWidth, b.halfWidth, t),
    opacity: l(a.opacity, b.opacity, t),
    dripDensity: l(a.dripDensity, b.dripDensity, t),
    dripSpeed: l(a.dripSpeed, b.dripSpeed, t),
    dripOpacity: l(a.dripOpacity, b.dripOpacity, t),
    pondRippleIntensity: l(a.pondRippleIntensity, b.pondRippleIntensity, t),
    pondRippleAlpha: l(a.pondRippleAlpha, b.pondRippleAlpha, t),
    groundSplashIntensity: l(a.groundSplashIntensity, b.groundSplashIntensity, t),
    groundSplashAlpha: l(a.groundSplashAlpha, b.groundSplashAlpha, t),
    wetness: l(a.wetness, b.wetness, t),
    overcast: l(a.overcast, b.overcast, t),
    stormFog: l(a.stormFog, b.stormFog, t),
  };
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

const RAIN_VERT = /* glsl */ `
  attribute vec4 aUv0; // xy = quad uv, z = idx01, w = kind (0=rain, 1=eave drip)
  attribute vec4 aUv1; // x = speedScale, y = lengthScale, z = alphaScale/phase, w = angleJitter

  uniform vec4 uRainCenterAndUnit;
  uniform vec4 uRainVolume;
  uniform vec4 uRainMotion;
  uniform vec4 uRainShape;
  uniform vec4 uRainTime;
  uniform vec3 uShelterCabinMin;
  uniform vec3 uShelterCabinMax;
  uniform vec3 uShelterPorchMin;
  uniform vec3 uShelterPorchMax;
  uniform vec3 uShelterShedMin;
  uniform vec3 uShelterShedMax;
  uniform vec3 uRainViewDir;

  varying vec2 vUv;
  varying float vAlpha;
  varying float vDepth01;
  varying float vIsDrip;

  float insideBox(vec3 p, vec3 bMin, vec3 bMax, float margin) {
    vec3 a = smoothstep(bMin - margin, bMin + margin, p);
    vec3 b = smoothstep(bMax + margin, bMax - margin, p);
    return a.x * a.y * a.z * b.x * b.y * b.z;
  }

  float rayBoxDist(vec3 ro, vec3 rd, vec3 bMin, vec3 bMax, out float span) {
    vec3 safeRd = vec3(
      abs(rd.x) < 1e-5 ? 1e-5 : rd.x,
      abs(rd.y) < 1e-5 ? 1e-5 : rd.y,
      abs(rd.z) < 1e-5 ? 1e-5 : rd.z
    );
    vec3 invD = 1.0 / safeRd;
    vec3 t0 = (bMin - ro) * invD;
    vec3 t1 = (bMax - ro) * invD;
    vec3 tmin = min(t0, t1);
    vec3 tmax = max(t0, t1);
    float tEnter = max(max(tmin.x, tmin.y), tmin.z);
    float tExit  = min(min(tmax.x, tmax.y), tmax.z);
    span = max(0.0, tExit - max(tEnter, 0.0));
    return (tExit >= max(tEnter, 0.0)) ? max(tEnter, 0.0) : -1.0;
  }

  float shelterOcclusion(vec3 p, vec3 viewDir, float unit) {
    float inCabin = insideBox(p, uShelterCabinMin, uShelterCabinMax, 16.0 * unit);
    float inPorch = insideBox(p, uShelterPorchMin, uShelterPorchMax, 10.0 * unit);
    float inShed  = insideBox(p, uShelterShedMin,  uShelterShedMax,  10.0 * unit);
    float direct  = max(inCabin, max(inPorch, inShed));

    float span = 0.0;
    float hitDist = rayBoxDist(p, viewDir, uShelterCabinMin, uShelterCabinMax, span);
    float cutawayMask = 0.0;
    if (hitDist >= 0.0) {
      float edgeSoft = smoothstep(0.0, 42.0 * unit, span);
      float distWeight = mix(1.0, 0.86, smoothstep(420.0 * unit, 920.0 * unit, hitDist));
      cutawayMask = edgeSoft * distWeight;
    }

    float porchSpan = 0.0;
    float porchHit = rayBoxDist(p, viewDir, uShelterPorchMin, uShelterPorchMax, porchSpan);
    if (porchHit >= 0.0 && porchHit < 160.0 * unit) {
      float pSoft = smoothstep(0.0, 26.0 * unit, porchSpan) * (1.0 - smoothstep(80.0 * unit, 160.0 * unit, porchHit));
      cutawayMask = max(cutawayMask, pSoft * 0.85);
    }

    return clamp(max(direct, cutawayMask), 0.0, 1.0);
  }

  void main() {
    float unit = uRainCenterAndUnit.w;
    float isDrip = aUv0.w;
    float idx01 = aUv0.z;
    float t = uRainTime.x;

    float activeFactor = isDrip > 0.5
      ? smoothstep(idx01 - 0.08, idx01 + 0.02, uRainTime.y)
      : smoothstep(idx01 - 0.06, idx01 + 0.02, uRainVolume.w);

    if (activeFactor <= 0.001) {
      gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
      vUv = aUv0.xy;
      vAlpha = 0.0;
      vDepth01 = 0.5;
      vIsDrip = isDrip;
      return;
    }

    vec3 viewForward = normalize(uRainViewDir + vec3(1e-5));
    vec3 headWS;
    vec3 velWS;
    float streakLen;
    float halfW;
    float baseAlpha;
    float depth01 = 0.35;

    if (isDrip > 0.5) {
      float dropSpan = (54.0 + 36.0 * aUv1.y) * unit;
      float speed = max(uRainTime.z * aUv1.x, 1.0 * unit);
      float cycle = fract(aUv1.z - t * (speed / max(dropSpan, 0.001)));
      float rawFall = clamp((1.0 - cycle) * 1.28 - 0.28, 0.0, 1.0);
      float fall = rawFall * rawFall * 0.55 + rawFall * 0.45;
      headWS = position - vec3(0.0, fall * dropSpan, 0.0);
      velWS = vec3(uRainMotion.y * 0.12, -speed, uRainMotion.z * 0.12);
      streakLen = mix(4.5, 10.5, aUv1.y) * unit * (0.35 + 0.65 * rawFall);
      halfW = 0.70 * unit;
      float fadeLife = smoothstep(0.0, 0.14, rawFall) * (1.0 - smoothstep(0.76, 1.0, rawFall));
      baseAlpha = uRainTime.w * fadeLife * activeFactor;
    } else {
      float spanXZ = uRainVolume.x;
      float spanY  = uRainVolume.y;
      float baseY  = uRainVolume.z;
      float speed  = max(uRainMotion.x * aUv1.x, 10.0 * unit);

      float gustWave = sin(t * 0.85 + position.x * 2.1 + position.z * 1.6) * 0.65
                     + sin(t * 1.65 - position.x * 3.4 + position.z * 2.8) * 0.35;
      float gust = gustWave * uRainMotion.w;
      float jitterAngle = aUv1.w * (22.0 * unit);
      float windX = uRainMotion.y + gust + jitterAngle;
      float windZ = uRainMotion.z + gust * 0.35 - jitterAngle * 0.5;

      float cycle = fract(position.y - t * (speed / max(spanY, 0.001)));
      float fallElapsed = (1.0 - cycle) * (spanY / max(speed, 0.001));
      vec3 ctr = uRainCenterAndUnit.xyz;
      float x = ctr.x + fract((position.x * spanXZ + windX * fallElapsed + spanXZ) / (2.0 * spanXZ)) * (2.0 * spanXZ) - spanXZ;
      float z = ctr.z + fract((position.z * spanXZ + windZ * fallElapsed + spanXZ) / (2.0 * spanXZ)) * (2.0 * spanXZ) - spanXZ;
      float y = baseY + cycle * spanY;
      headWS = vec3(x, y, z);

      float heightFade = smoothstep(0.0, 0.09, cycle) * (1.0 - smoothstep(0.86, 1.0, cycle));
      vec2 relXZ = (headWS.xz - ctr.xz) / max(spanXZ, 0.001);
      float radialFade = 1.0 - smoothstep(0.82, 1.04, max(abs(relXZ.x), abs(relXZ.y)));
      float shelter = shelterOcclusion(headWS, viewForward, unit);

      float depthAlongView = dot(headWS - ctr, viewForward) / max(spanXZ * 1.15, 0.001);
      depth01 = clamp(depthAlongView * 0.5 + 0.5, 0.0, 1.0);
      float depthFade = mix(1.12, 0.54, depth01);

      velWS = vec3(windX, -speed, windZ);
      streakLen = mix(uRainShape.x, uRainShape.y, aUv1.y) * mix(1.08, 0.80, depth01);
      halfW = uRainShape.z * mix(1.04, 0.86, depth01);
      baseAlpha = uRainShape.w * aUv1.z * heightFade * radialFade * depthFade * (1.0 - shelter) * activeFactor;
    }

    vec3 dir = normalize(velWS + vec3(1e-5));
    vec3 streak = dir * streakLen;
    vec3 side = normalize(cross(viewForward, dir) + vec3(1e-5)) * halfW;

    vec2 q = aUv0.xy;
    vec3 worldPos = headWS - streak * q.y + side * (q.x * 2.0 - 1.0);

    gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
    vUv = q;
    vAlpha = clamp(baseAlpha, 0.0, 1.0);
    vDepth01 = depth01;
    vIsDrip = isDrip;
  }
`;

const RAIN_FRAG = /* glsl */ `
  uniform vec3 uTint;
  uniform vec3 uFarTint;
  uniform vec3 uDripTint;

  varying vec2 vUv;
  varying float vAlpha;
  varying float vDepth01;
  varying float vIsDrip;

  void main() {
    if (vAlpha <= 0.002) discard;
    float u = vUv.x * 2.0 - 1.0;
    float v = vUv.y;

    float across = exp(-u * u * (vIsDrip > 0.5 ? 3.8 : 4.8));
    float along = smoothstep(0.0, 0.18, v) * pow(max(0.0001, 1.0 - v), vIsDrip > 0.5 ? 1.35 : 1.75);
    float a = vAlpha * across * along;
    if (a <= 0.002) discard;

    vec3 col = vIsDrip > 0.5 ? uDripTint : mix(uTint, uFarTint, vDepth01);
    gl_FragColor = vec4(col, a);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

const RIPPLE_VERT = /* glsl */ `
  attribute vec4 aUv0; // xy = quad uv, z = idx01, w = kind (0=pond, 1=ground splash)
  attribute vec4 aUv1; // x = periodSec, y = phaseOffset, z = maxRadiusUnits, w = activeDuty

  uniform vec4 uRippleParams; // x = simTime, y = pondInt, z = groundInt, w = unit
  uniform vec4 uRippleStyle;  // x = pondAlpha, y = groundAlpha, z = pondJitter, w = groundJitter

  varying vec2 vUv;
  varying float vAge;
  varying float vAlpha;
  varying float vKind;

  void main() {
    float t = uRippleParams.x;
    float unit = uRippleParams.w;
    float isGround = aUv0.w;
    float intensity = isGround > 0.5 ? uRippleParams.z : uRippleParams.y;
    float idx01 = aUv0.z;

    float enabled = smoothstep(idx01 - 0.08, idx01 + 0.02, intensity);
    if (enabled <= 0.001) {
      gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
      vUv = aUv0.xy; vAge = 0.0; vAlpha = 0.0; vKind = isGround;
      return;
    }

    float period = max(aUv1.x, 0.25);
    float phase = t / period + aUv1.y;
    float raw = fract(phase);
    float duty = max(aUv1.w, 0.08);
    if (raw > duty) {
      gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
      vUv = aUv0.xy; vAge = 0.0; vAlpha = 0.0; vKind = isGround;
      return;
    }

    float age = raw / duty;
    float cycleId = floor(phase);
    float jitterMax = (isGround > 0.5 ? uRippleStyle.w : uRippleStyle.z) * unit;
    float jx = (fract(sin(cycleId * 127.1 + idx01 * 311.7) * 43758.5453) * 2.0 - 1.0) * jitterMax;
    float jz = (fract(sin(cycleId * 269.5 + idx01 * 183.3) * 43758.5453) * 2.0 - 1.0) * jitterMax * (isGround > 0.5 ? 1.0 : 0.72);
    float rScale = 0.80 + 0.36 * fract(sin(cycleId * 419.2 + idx01 * 97.3) * 43758.5453);

    float maxR = aUv1.z * rScale * unit;
    float r = mix(2.2 * unit, maxR, pow(max(0.0001, age), isGround > 0.5 ? 0.55 : 0.62));
    float fade = smoothstep(0.0, isGround > 0.5 ? 0.15 : 0.22, age) * pow(max(0.0001, 1.0 - age), isGround > 0.5 ? 1.65 : 1.30);
    float alphaScale = isGround > 0.5 ? uRippleStyle.y : uRippleStyle.x;

    vec2 q = aUv0.xy * 2.0 - 1.0;
    vec3 posWS = position + vec3(jx + q.x * r, 0.0, jz + q.y * r);
    gl_Position = projectionMatrix * viewMatrix * vec4(posWS, 1.0);
    vUv = aUv0.xy;
    vAge = age;
    vAlpha = enabled * fade * alphaScale;
    vKind = isGround;
  }
`;

const RIPPLE_FRAG = /* glsl */ `
  uniform vec3 uPondTint;
  uniform vec3 uGroundTint;

  varying vec2 vUv;
  varying float vAge;
  varying float vAlpha;
  varying float vKind;

  void main() {
    if (vAlpha <= 0.002) discard;
    vec2 p = vUv * 2.0 - 1.0;
    float r = length(p);
    if (r > 1.0) discard;

    float mask;
    vec3 col;
    if (vKind > 0.5) {
      float d1 = (r - 0.60) / 0.20;
      float ring = exp(-d1 * d1) * 0.58;
      float dotCore = exp(-r * r * 12.0) * clamp(1.0 - vAge * 1.35, 0.0, 1.0) * 0.72;
      float edge = 1.0 - smoothstep(0.82, 1.0, r);
      mask = clamp((ring + dotCore) * edge, 0.0, 1.0);
      col = uGroundTint;
    } else {
      float d1 = (r - 0.82) / 0.062;
      float d2 = (r - 0.54) / 0.066;
      float d3 = (r - 0.28) / 0.068;
      float outer = exp(-d1 * d1);
      float inner = 0.55 * exp(-d2 * d2) * smoothstep(0.16, 0.50, vAge);
      float third = 0.28 * exp(-d3 * d3) * smoothstep(0.36, 0.72, vAge);
      float impact = 0.42 * exp(-r * r * 20.0) * (1.0 - smoothstep(0.0, 0.24, vAge));
      float edge = 1.0 - smoothstep(0.92, 1.0, r);
      mask = clamp((outer + inner + third + impact) * edge, 0.0, 1.0);
      col = uPondTint;
    }

    float a = vAlpha * mask;
    if (a <= 0.002) discard;
    gl_FragColor = vec4(col, a);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

interface SmokePuff {
  sprite: THREE.Sprite;
  age: number;
  life: number;
  driftX: number;
  driftZ: number;
}

interface Butterfly {
  group: THREE.Group;
  leftWing: THREE.Mesh;
  rightWing: THREE.Mesh;
  anchor: THREE.Vector3;
  phase: number;
  speed: number;
  radius: number;
}

interface Firefly {
  sprite: THREE.Sprite;
  base: THREE.Vector3;
  phase: number;
  speed: number;
}

interface SunMote {
  sprite: THREE.Sprite;
  base: THREE.Vector3;
  phase: number;
  speed: number;
  baseScale: number;
}

/**
 * Coupled GPU Rain & Ripple Precipitation System + Subtle Forest Ambient Life
 * (exact chimney smoke, daytime garden butterflies, summer-night pond fireflies).
 */
export class RainAndAmbientSystem {
  readonly group = new THREE.Group();

  targetLevel: RainLevel = 'clear';
  weatherCode = 'clear';
  lightningFlash = 0;

  private readonly assets: EstateAssets;
  private readonly center: THREE.Vector3;
  private readonly viewDir: THREE.Vector3;

  private current: RainTierConfig = { ...PRESETS.clear };
  private target: RainTierConfig = { ...PRESETS.clear };
  private simTime = 0;
  private nextLightningAt = -1;

  private readonly rainMesh: THREE.Mesh;
  private readonly rainMat: THREE.ShaderMaterial;
  private readonly rippleMesh: THREE.Mesh;
  private readonly rippleMat: THREE.ShaderMaterial;

  private readonly cabinShelter: THREE.Box3;
  private readonly porchShelter: THREE.Box3;
  private readonly shedShelter: THREE.Box3;
  private readonly pondBounds: THREE.Box3;
  private readonly dockBounds: THREE.Box3;

  private readonly chimneyOrigin: THREE.Vector3;
  private readonly smokePuffs: SmokePuff[] = [];
  private readonly butterflies: Butterfly[] = [];
  private readonly fireflies: Firefly[] = [];
  private readonly sunMotes: SunMote[] = [];
  private readonly tmpSmokeColor = new THREE.Color();
  private readonly tmpMoteColor = new THREE.Color();
  private quality: QualityLevel = 'high';

  private static readonly MAX_RAIN = 1600;
  private static readonly MAX_DRIPS = 56;
  private static readonly MAX_POND_RIPPLES = 44;
  private static readonly MAX_GROUND_SPLASHES = 92;

  constructor(
    assets: EstateAssets,
    estateRoot: THREE.Object3D,
    center: THREE.Vector3,
    viewDir: THREE.Vector3,
    pondBoundsOverride?: { pond: THREE.Box3; dock: THREE.Box3 }
  ) {
    this.assets = assets;
    this.center = center.clone();
    this.viewDir = viewDir.clone().normalize();
    this.group.name = 'RainAndAmbient';

    const measured = this.measureVolumes(estateRoot);
    this.cabinShelter = measured.cabin;
    this.porchShelter = measured.porch;
    this.shedShelter = measured.shed;
    this.pondBounds = pondBoundsOverride ? pondBoundsOverride.pond.clone() : measured.pond;
    this.dockBounds = pondBoundsOverride ? pondBoundsOverride.dock.clone() : measured.dock;

    // Publish porch, shed & mist uniforms to EstateLit diorama shader
    assets.globals.uManorPorchMin.value.copy(this.porchShelter.min);
    assets.globals.uManorPorchMax.value.copy(this.porchShelter.max);
    assets.globals.uManorShedMin.value.copy(this.shedShelter.min);
    assets.globals.uManorShedMax.value.copy(this.shedShelter.max);
    assets.globals.uManorMistOrigin.value.set(this.center.x, this.center.y, this.center.z, assets.unit);
    assets.globals.uManorMistViewDir.value.set(this.viewDir.x, this.viewDir.y, this.viewDir.z, 0);

    const rain = this.buildRainMesh(measured.eaves);
    this.rainMesh = rain.mesh;
    this.rainMat = rain.mat;
    this.group.add(this.rainMesh);

    const ripples = this.buildRippleMesh(measured.groundY);
    this.rippleMesh = ripples.mesh;
    this.rippleMat = ripples.mat;
    this.group.add(this.rippleMesh);

    // Exact measured chimney flue top from Estate.glb: (90.93, 344.09, -300.53)
    this.chimneyOrigin = assets.point(new THREE.Vector3(90.93, 346.0, -300.53));
    this.buildAmbientLife();

    this.applyShaderState(1.0);
  }

  get overcast(): number {
    return this.current.overcast;
  }
  get wetness(): number {
    return this.current.wetness;
  }
  get rainIntensity(): number {
    return this.current.density;
  }
  get stormFog(): number {
    return this.current.stormFog;
  }
  get windStrength(): number {
    return 1.0 + this.current.density * 1.35;
  }

  setQuality(q: QualityLevel): void {
    this.quality = q;
  }

  static parseWeatherCode(code: string): RainLevel {
    switch (code) {
      case 'light_rain':
      case 'drizzle':
      case 'light':
        return 'light_rain';
      case 'rain':
      case 'medium_rain':
      case 'moderate':
      case 'medium':
        return 'rain';
      case 'storm':
      case 'heavy_rain':
      case 'heavy':
        return 'storm';
      default:
        return 'clear';
    }
  }

  setWeatherCode(code: string): void {
    const prev = this.targetLevel;
    const level = RainAndAmbientSystem.parseWeatherCode(code);
    this.targetLevel = level;
    this.weatherCode = level;
    this.target = { ...PRESETS[level] };

    if (level === 'clear') {
      this.target.fallSpeed = this.current.fallSpeed;
      this.target.windX = this.current.windX;
      this.target.windZ = this.current.windZ;
      this.target.gustStrength = this.current.gustStrength;
      this.target.lengthMin = this.current.lengthMin;
      this.target.lengthMax = this.current.lengthMax;
      this.target.halfWidth = this.current.halfWidth;
      this.target.dripSpeed = this.current.dripSpeed;
      this.lightningFlash = 0;
    } else if (this.current.density < 0.005 && this.current.opacity < 0.005) {
      this.current.fallSpeed = this.target.fallSpeed;
      this.current.windX = this.target.windX;
      this.current.windZ = this.target.windZ;
      this.current.gustStrength = this.target.gustStrength;
      this.current.lengthMin = this.target.lengthMin;
      this.current.lengthMax = this.target.lengthMax;
      this.current.halfWidth = this.target.halfWidth;
      this.current.dripSpeed = this.target.dripSpeed;
    }

    if (level === 'storm' && prev !== 'storm') {
      this.nextLightningAt = this.simTime + 4.5;
    }
  }

  snapToTarget(daylight: number, sampleTime = 12.5): void {
    this.current = { ...this.target };
    this.simTime = sampleTime;
    this.applyShaderState(daylight);
  }

  update(
    dt: number,
    elapsedSec: number,
    daylight: number,
    warmth = 0,
    sunColor?: THREE.Color,
    skyHorizon?: THREE.Color
  ): void {
    const safeDt = Math.min(0.25, Math.max(0, dt));
    this.simTime += safeDt;

    const blend = safeDt <= 0 ? 0 : 1 - Math.exp(-safeDt / 0.85);
    this.current = lerpConfig(this.current, this.target, blend);

    if (
      this.targetLevel === 'clear' &&
      this.current.density < 0.0015 &&
      this.current.wetness < 0.0015 &&
      this.current.overcast < 0.0015
    ) {
      this.current = { ...PRESETS.clear };
    }

    if (this.targetLevel === 'storm') {
      if (this.nextLightningAt < 0) this.nextLightningAt = this.simTime + 5.0;
      if (this.simTime >= this.nextLightningAt) {
        this.lightningFlash = 0.72;
        this.nextLightningAt = this.simTime + 7.5 + ((this.simTime * 1.7) % 6.5);
      } else if (this.lightningFlash > 0) {
        this.lightningFlash = Math.max(0, this.lightningFlash - safeDt * 3.4);
      }
    } else if (this.lightningFlash > 0) {
      this.lightningFlash = Math.max(0, this.lightningFlash - safeDt * 4.0);
    }

    this.applyShaderState(daylight);
    this.updateAmbientLife(safeDt, elapsedSec, 1 - daylight, warmth, sunColor, skyHorizon);
  }

  private applyShaderState(daylight: number): void {
    const u = this.assets.unit;
    const showRain = this.current.density > 0.002 && this.current.opacity > 0.002;
    const showRipples = this.current.pondRippleIntensity > 0.002 || this.current.groundSplashIntensity > 0.002;

    this.rainMesh.visible = showRain;
    this.rippleMesh.visible = showRipples;

    this.assets.globals.uManorWetness.value = this.current.wetness;

    const nearTint = new THREE.Color().lerpColors(new THREE.Color('#a3bfd9'), new THREE.Color('#d6e5f2'), daylight);
    const farTint = new THREE.Color().lerpColors(new THREE.Color('#6b8ab3'), new THREE.Color('#adbfd1'), daylight);
    const dripTint = new THREE.Color().lerpColors(new THREE.Color('#b3cce6'), new THREE.Color('#dbe8f5'), daylight);
    const opScale = THREE.MathUtils.lerp(0.92, 1.08, daylight);
    const densityQuality = this.quality === 'low' ? 0.45 : this.quality === 'medium' ? 0.75 : 1.0;

    this.rainMat.uniforms.uTint.value.copy(nearTint);
    this.rainMat.uniforms.uFarTint.value.copy(farTint);
    this.rainMat.uniforms.uDripTint.value.copy(dripTint);
    this.rainMat.uniforms.uRainVolume.value.set(1520 * u, 960 * u, this.center.y - 36 * u, this.current.density * densityQuality);
    this.rainMat.uniforms.uRainMotion.value.set(
      this.current.fallSpeed * u,
      this.current.windX * u,
      this.current.windZ * u,
      this.current.gustStrength * u
    );
    this.rainMat.uniforms.uRainShape.value.set(
      this.current.lengthMin * u,
      this.current.lengthMax * u,
      this.current.halfWidth * u,
      this.current.opacity * opScale
    );
    this.rainMat.uniforms.uRainTime.value.set(
      this.simTime,
      this.current.dripDensity * densityQuality,
      this.current.dripSpeed * u,
      this.current.dripOpacity * opScale
    );

    const pondTint = new THREE.Color().lerpColors(new THREE.Color('#9ec2e6'), new THREE.Color('#d6ebf5'), daylight);
    const groundTint = new THREE.Color().lerpColors(new THREE.Color('#94adc7'), new THREE.Color('#d1dee8'), daylight);
    this.rippleMat.uniforms.uPondTint.value.copy(pondTint);
    this.rippleMat.uniforms.uGroundTint.value.copy(groundTint);
    this.rippleMat.uniforms.uRippleParams.value.set(
      this.simTime,
      this.current.pondRippleIntensity,
      this.current.groundSplashIntensity,
      u
    );
    const pondNightScale = THREE.MathUtils.lerp(0.85, 1.0, daylight);
    this.rippleMat.uniforms.uRippleStyle.value.set(
      this.current.pondRippleAlpha * pondNightScale,
      this.current.groundSplashAlpha,
      14,
      20
    );
  }

  private measureVolumes(estate: THREE.Object3D): {
    cabin: THREE.Box3;
    porch: THREE.Box3;
    shed: THREE.Box3;
    pond: THREE.Box3;
    dock: THREE.Box3;
    groundY: number;
    eaves: Array<[THREE.Vector3, THREE.Vector3]>;
  } {
    const u = this.assets.unit;
    const boxFromLayout = (a: [number, number, number], b: [number, number, number]): THREE.Box3 => {
      const pa = this.assets.point(a);
      const pb = this.assets.point(b);
      return new THREE.Box3().setFromPoints([pa, pb]);
    };

    const cabin = boxFromLayout([98, 14, -450], [386, 334, 100]);
    const porch = boxFromLayout([374, 4, -448], [486, 118, -335]);
    const groundY = this.assets.point([660, 1.5, 0]).y;

    const shedRoof = new THREE.Box3();
    const shedBody = new THREE.Box3();
    const measuredPond = new THREE.Box3();
    const measuredDock = new THREE.Box3();
    let hasShedRoof = false;
    let hasShedBody = false;
    let hasPond = false;
    let hasDock = false;
    let shedRoofMesh: THREE.Mesh | null = null;

    estate.updateMatrixWorld(true);
    estate.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      const lower = obj.name.toLowerCase();
      if (lower.includes('pond surface')) {
        measuredPond.expandByObject(obj);
        hasPond = true;
      } else if (lower.includes('cedar deck board') || lower.includes('squared deck post')) {
        measuredDock.expandByObject(obj);
        hasDock = true;
      } else if (lower.startsWith('workshop')) {
        if (lower.includes('slate') || lower.includes('roof')) {
          shedRoof.expandByObject(obj);
          shedRoofMesh = obj;
          hasShedRoof = true;
        } else if (!lower.includes('chopping')) {
          shedBody.expandByObject(obj);
          hasShedBody = true;
        }
      }
    });

    const shed =
      hasShedRoof && hasShedBody
        ? new THREE.Box3(
            new THREE.Vector3(
              Math.min(shedRoof.min.x, shedBody.min.x) + 4 * u,
              shedBody.min.y - 4 * u,
              Math.min(shedRoof.min.z, shedBody.min.z) + 4 * u
            ),
            new THREE.Vector3(
              Math.max(shedRoof.max.x, shedBody.max.x) - 4 * u,
              shedRoof.min.y + (shedRoof.max.y - shedRoof.min.y) * 0.42,
              Math.max(shedRoof.max.z, shedBody.max.z) - 4 * u
            )
          )
        : boxFromLayout([1065, -4, -715], [1275, 94, -555]);

    const pond = hasPond ? measuredPond : boxFromLayout([485, -2.2, 185], [835, -1.0, 385]);
    const dock = hasDock
      ? measuredDock.expandByVector(new THREE.Vector3(14 * u, 20 * u, 14 * u))
      : boxFromLayout([765, -5, 165], [875, 25, 260]);

    const eaves: Array<[THREE.Vector3, THREE.Vector3]> = [
      [this.assets.point([472, 102, -438]), this.assets.point([472, 102, -346])],
      [this.assets.point([404, 102, -344]), this.assets.point([470, 102, -344])],
    ];

    if (shedRoofMesh) {
      const eave = this.extractLowestEave(shedRoofMesh, shedRoof.min.y + 4.5 * u);
      if (eave) {
        eaves.push([
          new THREE.Vector3().lerpVectors(eave[0], eave[1], 0.08),
          new THREE.Vector3().lerpVectors(eave[0], eave[1], 0.92),
        ]);
      } else {
        eaves.push([this.assets.point([1115, 89, -586]), this.assets.point([1255, 89, -640])]);
      }
    } else {
      eaves.push([this.assets.point([1115, 89, -586]), this.assets.point([1255, 89, -640])]);
    }

    return { cabin, porch, shed, pond, dock, groundY, eaves };
  }

  private extractLowestEave(mesh: THREE.Mesh, maxY: number): [THREE.Vector3, THREE.Vector3] | null {
    const posAttr = mesh.geometry.getAttribute('position');
    if (!posAttr) return null;
    const v = new THREE.Vector3();
    let minXPt: THREE.Vector3 | null = null;
    let maxXPt: THREE.Vector3 | null = null;
    for (let i = 0; i < posAttr.count; i++) {
      v.fromBufferAttribute(posAttr, i).applyMatrix4(mesh.matrixWorld);
      if (v.y > maxY) continue;
      if (!minXPt || v.x < minXPt.x) minXPt = v.clone();
      if (!maxXPt || v.x > maxXPt.x) maxXPt = v.clone();
    }
    if (!minXPt || !maxXPt || minXPt.distanceTo(maxXPt) < 10 * this.assets.unit) return null;
    return [minXPt, maxXPt];
  }

  private buildRainMesh(eaves: Array<[THREE.Vector3, THREE.Vector3]>): {
    mesh: THREE.Mesh;
    mat: THREE.ShaderMaterial;
  } {
    const total = RainAndAmbientSystem.MAX_RAIN + RainAndAmbientSystem.MAX_DRIPS;
    const positions = new Float32Array(total * 4 * 3);
    const uv0 = new Float32Array(total * 4 * 4);
    const uv1 = new Float32Array(total * 4 * 4);
    const indices = new Uint32Array(total * 6);
    const rng = mulberry32(20261203);

    const order = Array.from({ length: RainAndAmbientSystem.MAX_RAIN }, (_, i) => i);
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }

    const writeQuad = (idx: number, pos: THREE.Vector3, idx01: number, kind: number, attrs: [number, number, number, number]) => {
      const v0 = idx * 4;
      const qUvs: [number, number][] = [
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 1],
      ];
      for (let k = 0; k < 4; k++) {
        const pOff = (v0 + k) * 3;
        positions[pOff] = pos.x;
        positions[pOff + 1] = pos.y;
        positions[pOff + 2] = pos.z;

        const uOff = (v0 + k) * 4;
        uv0[uOff] = qUvs[k][0];
        uv0[uOff + 1] = qUvs[k][1];
        uv0[uOff + 2] = idx01;
        uv0[uOff + 3] = kind;

        uv1[uOff] = attrs[0];
        uv1[uOff + 1] = attrs[1];
        uv1[uOff + 2] = attrs[2];
        uv1[uOff + 3] = attrs[3];
      }
      const tOff = idx * 6;
      indices[tOff] = v0;
      indices[tOff + 1] = v0 + 1;
      indices[tOff + 2] = v0 + 2;
      indices[tOff + 3] = v0;
      indices[tOff + 4] = v0 + 2;
      indices[tOff + 5] = v0 + 3;
    };

    for (let i = 0; i < RainAndAmbientSystem.MAX_RAIN; i++) {
      const idx01 = (order[i] + 0.5) / RainAndAmbientSystem.MAX_RAIN;
      const seedPos = new THREE.Vector3(rng() * 2 - 1, rng(), rng() * 2 - 1);
      writeQuad(i, seedPos, idx01, 0, [0.78 + rng() * 0.46, rng(), 0.42 + rng() * 0.58, rng() * 2 - 1]);
    }

    for (let i = 0; i < RainAndAmbientSystem.MAX_DRIPS; i++) {
      const seg = eaves[i % eaves.length];
      const pos = new THREE.Vector3().lerpVectors(seg[0], seg[1], rng());
      const idx01 = (i + 0.5) / RainAndAmbientSystem.MAX_DRIPS;
      writeQuad(RainAndAmbientSystem.MAX_RAIN + i, pos, idx01, 1, [0.82 + rng() * 0.40, rng(), rng(), 0]);
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('aUv0', new THREE.BufferAttribute(uv0, 4));
    geo.setAttribute('aUv1', new THREE.BufferAttribute(uv1, 4));
    geo.setIndex(new THREE.BufferAttribute(indices, 1));

    const mat = new THREE.ShaderMaterial({
      vertexShader: RAIN_VERT,
      fragmentShader: RAIN_FRAG,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      uniforms: {
        uTint: { value: new THREE.Color('#c8ddf0') },
        uFarTint: { value: new THREE.Color('#8da6bf') },
        uDripTint: { value: new THREE.Color('#d6e6f2') },
        uRainCenterAndUnit: { value: new THREE.Vector4(this.center.x, this.center.y, this.center.z, this.assets.unit) },
        uRainVolume: { value: new THREE.Vector4(15, 9.6, this.center.y, 0) },
        uRainMotion: { value: new THREE.Vector4(10, -1, -0.3, 0.3) },
        uRainShape: { value: new THREE.Vector4(0.2, 0.35, 0.01, 0) },
        uRainTime: { value: new THREE.Vector4(0, 0, 1.5, 0) },
        uShelterCabinMin: { value: this.cabinShelter.min.clone() },
        uShelterCabinMax: { value: this.cabinShelter.max.clone() },
        uShelterPorchMin: { value: this.porchShelter.min.clone() },
        uShelterPorchMax: { value: this.porchShelter.max.clone() },
        uShelterShedMin: { value: this.shedShelter.min.clone() },
        uShelterShedMax: { value: this.shedShelter.max.clone() },
        uRainViewDir: { value: this.viewDir.clone() },
      },
    });

    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = 'ManorRainGPU';
    mesh.frustumCulled = false;
    mesh.renderOrder = 8;
    mesh.visible = false;
    return { mesh, mat };
  }

  private buildRippleMesh(groundY: number): { mesh: THREE.Mesh; mat: THREE.ShaderMaterial } {
    const u = this.assets.unit;
    const total = RainAndAmbientSystem.MAX_POND_RIPPLES + RainAndAmbientSystem.MAX_GROUND_SPLASHES;
    const positions = new Float32Array(total * 4 * 3);
    const uv0 = new Float32Array(total * 4 * 4);
    const uv1 = new Float32Array(total * 4 * 4);
    const indices = new Uint32Array(total * 6);
    const rng = mulberry32(20261209);

    const containsXZ = (b: THREE.Box3, p: THREE.Vector3, pad: number): boolean =>
      p.x >= b.min.x - pad && p.x <= b.max.x + pad && p.z >= b.min.z - pad && p.z <= b.max.z + pad;

    const writeQuad = (idx: number, pos: THREE.Vector3, idx01: number, kind: number, attrs: [number, number, number, number]) => {
      const v0 = idx * 4;
      const qUvs: [number, number][] = [
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 1],
      ];
      for (let k = 0; k < 4; k++) {
        const pOff = (v0 + k) * 3;
        positions[pOff] = pos.x;
        positions[pOff + 1] = pos.y;
        positions[pOff + 2] = pos.z;

        const uOff = (v0 + k) * 4;
        uv0[uOff] = qUvs[k][0];
        uv0[uOff + 1] = qUvs[k][1];
        uv0[uOff + 2] = idx01;
        uv0[uOff + 3] = kind;

        uv1[uOff] = attrs[0];
        uv1[uOff + 1] = attrs[1];
        uv1[uOff + 2] = attrs[2];
        uv1[uOff + 3] = attrs[3];
      }
      const tOff = idx * 6;
      indices[tOff] = v0;
      indices[tOff + 1] = v0 + 1;
      indices[tOff + 2] = v0 + 2;
      indices[tOff + 3] = v0;
      indices[tOff + 4] = v0 + 2;
      indices[tOff + 5] = v0 + 3;
    };

    const pondCenter = this.pondBounds.getCenter(new THREE.Vector3());
    const pondSize = this.pondBounds.getSize(new THREE.Vector3());
    const pondRx = Math.max(pondSize.x * 0.36, 40 * u);
    const pondRz = Math.max(pondSize.z * 0.34, 30 * u);
    const pondY = this.pondBounds.max.y + 0.65 * u;

    for (let i = 0; i < RainAndAmbientSystem.MAX_POND_RIPPLES; i++) {
      let pos = pondCenter.clone();
      pos.y = pondY;
      for (let attempt = 0; attempt < 24; attempt++) {
        const ang = rng() * Math.PI * 2;
        const rad = Math.sqrt(rng()) * 0.86;
        const cand = new THREE.Vector3(pondCenter.x + Math.cos(ang) * rad * pondRx, pondY, pondCenter.z + Math.sin(ang) * rad * pondRz);
        if (!containsXZ(this.dockBounds, cand, 16 * u)) {
          pos = cand;
          break;
        }
      }
      writeQuad(i, pos, (i + 0.5) / RainAndAmbientSystem.MAX_POND_RIPPLES, 0, [
        1.45 + rng() * 1.95,
        rng(),
        13 + rng() * 10.5,
        0.40 + rng() * 0.28,
      ]);
    }

    for (let i = 0; i < RainAndAmbientSystem.MAX_GROUND_SPLASHES; i++) {
      let pos = this.assets.point([880, 2.0, -80]);
      for (let attempt = 0; attempt < 40; attempt++) {
        const lx = 260 + rng() * 1240;
        const lz = -620 + rng() * 980;
        const cand = this.assets.point([lx, 2.0, lz]);
        cand.y = groundY + 0.85 * u;
        if (containsXZ(this.cabinShelter, cand, 42 * u)) continue;
        if (containsXZ(this.porchShelter, cand, 28 * u)) continue;
        if (containsXZ(this.shedShelter, cand, 28 * u)) continue;
        if (containsXZ(this.pondBounds, cand, 24 * u)) continue;
        pos = cand;
        break;
      }
      writeQuad(RainAndAmbientSystem.MAX_POND_RIPPLES + i, pos, (i + 0.5) / RainAndAmbientSystem.MAX_GROUND_SPLASHES, 1, [
        1.95 + rng() * 2.85,
        rng(),
        4.2 + rng() * 3.4,
        0.10 + rng() * 0.11,
      ]);
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('aUv0', new THREE.BufferAttribute(uv0, 4));
    geo.setAttribute('aUv1', new THREE.BufferAttribute(uv1, 4));
    geo.setIndex(new THREE.BufferAttribute(indices, 1));

    const mat = new THREE.ShaderMaterial({
      vertexShader: RIPPLE_VERT,
      fragmentShader: RIPPLE_FRAG,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      uniforms: {
        uPondTint: { value: new THREE.Color('#c6e3f5') },
        uGroundTint: { value: new THREE.Color('#bed1e0') },
        uRippleParams: { value: new THREE.Vector4(0, 0, 0, u) },
        uRippleStyle: { value: new THREE.Vector4(0.35, 0.22, 14, 20) },
      },
    });

    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = 'ManorRainRipplesGPU';
    mesh.frustumCulled = false;
    mesh.renderOrder = 6;
    mesh.visible = false;
    return { mesh, mat };
  }

  private buildAmbientLife(): void {
    const u = this.assets.unit;

    // 1. Slow curling chimney smoke from exact Estate chimney top
    for (let i = 0; i < 8; i++) {
      const mat = new THREE.SpriteMaterial({
        map: this.assets.softGlowTex,
        color: new THREE.Color('#ece5d8'),
        transparent: true,
        opacity: 0,
        depthWrite: false,
      });
      const sprite = new THREE.Sprite(mat);
      this.group.add(sprite);
      this.smokePuffs.push({
        sprite,
        age: (i / 8) * 5.6,
        life: 5.6,
        driftX: (0.20 + (i % 3) * 0.06) * 100 * u,
        driftZ: (-0.14 + ((i + 1) % 3) * 0.05) * 100 * u,
      });
    }

    // 2. Three delicate daytime butterflies around the vegetable garden & pond shore
    const wingGeo = new THREE.PlaneGeometry(5.5 * u, 7.0 * u);
    wingGeo.translate(2.75 * u, 0, 0);
    const bColors = ['#f6df96', '#fff8e6', '#9dc6e6'];
    const bAnchors = [
      this.assets.point([640, 36, -65]),
      this.assets.point([595, 42, -10]),
      this.assets.point([730, 34, 155]),
    ];

    for (let i = 0; i < 3; i++) {
      const bGroup = new THREE.Group();
      const mat = new THREE.MeshBasicMaterial({ color: bColors[i], side: THREE.DoubleSide });
      const leftWing = new THREE.Mesh(wingGeo, mat);
      const rightWing = new THREE.Mesh(wingGeo, mat);
      rightWing.scale.x = -1;
      bGroup.add(leftWing, rightWing);
      this.group.add(bGroup);
      this.butterflies.push({
        group: bGroup,
        leftWing,
        rightWing,
        anchor: bAnchors[i],
        phase: i * 2.1,
        speed: 0.48 + i * 0.11,
        radius: (60 + i * 22) * u,
      });
    }

    // 3. Warm glowing fireflies drifting over the pond, vegetable garden & eastern forest rim
    //    (explicitly kept away from the cabin cutaway facade!)
    const pondCenter = this.pondBounds.getCenter(new THREE.Vector3());
    const meadowSpots: [number, number, number][] = [
      [790, 38, -280],
      [960, 44, -440],
      [1120, 34, -220],
      [1260, 42, -55],
      [1040, 32, 165],
      [1340, 46, -420],
      [840, 36, 95],
      [630, 36, -155],
    ];
    for (let i = 0; i < 16; i++) {
      const mat = new THREE.SpriteMaterial({
        map: this.assets.softGlowTex,
        color: new THREE.Color(i % 3 === 0 ? '#e4f87c' : '#ffda72'),
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const sp = new THREE.Sprite(mat);
      sp.scale.setScalar((10 + (i % 3) * 2.5) * u);
      this.group.add(sp);

      const ang = (i / 8) * Math.PI * 2;
      const base =
        i < 8
          ? new THREE.Vector3(
              pondCenter.x + Math.cos(ang) * 145 * u,
              pondCenter.y + (22 + (i % 3) * 14) * u,
              pondCenter.z + Math.sin(ang) * 110 * u
            )
          : this.assets.point(meadowSpots[i - 8]);
      this.fireflies.push({
        sprite: sp,
        base,
        phase: i * 1.47,
        speed: 0.56 + (i % 4) * 0.14,
      });
    }

    // 4. Delicate sunlit pollen / warm air motes drifting lazily in morning & golden-hour sunlight
    const moteRng = mulberry32(20261214);
    for (let i = 0; i < 18; i++) {
      const mat = new THREE.SpriteMaterial({
        map: this.assets.softGlowTex,
        color: new THREE.Color('#fff1c8'),
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const sp = new THREE.Sprite(mat);
      const baseScale = (6.5 + moteRng() * 5.0) * u;
      sp.scale.setScalar(baseScale);
      this.group.add(sp);

      const lx = 480 + moteRng() * 980;
      const ly = 36 + moteRng() * 145;
      const lz = -520 + moteRng() * 760;
      this.sunMotes.push({
        sprite: sp,
        base: this.assets.point([lx, ly, lz]),
        phase: moteRng() * Math.PI * 2,
        speed: 0.24 + moteRng() * 0.24,
        baseScale,
      });
    }
  }

  private updateAmbientLife(
    dt: number,
    elapsedSec: number,
    nightFactor: number,
    warmth = 0,
    sunColor?: THREE.Color,
    skyHorizon?: THREE.Color
  ): void {
    const u = this.assets.unit;
    const windMul = 0.55 + this.current.density * 0.9;

    // Tint chimney smoke coherently with time-of-day light
    this.tmpSmokeColor.set('#ece4d6');
    if (sunColor && skyHorizon) {
      const daySmoke = this.tmpSmokeColor.copy(sunColor).lerp(skyHorizon, 0.38);
      const nightSmoke = new THREE.Color('#5a7294');
      daySmoke.lerp(nightSmoke, nightFactor * 0.78);
    }

    for (const p of this.smokePuffs) {
      p.age += dt;
      if (p.age >= p.life) p.age -= p.life;
      const t = p.age / p.life;
      p.sprite.position.set(
        this.chimneyOrigin.x + p.driftX * windMul * t * 1.45 + Math.sin(t * 5 + p.driftX * 8) * 11 * u,
        this.chimneyOrigin.y + t * 155 * u,
        this.chimneyOrigin.z + p.driftZ * windMul * t * 1.45
      );
      p.sprite.scale.setScalar((18 + t * 66) * u);
      const baseOp = THREE.MathUtils.lerp(0.22, 0.28, nightFactor) - this.current.density * 0.10;
      const alpha = Math.sin(t * Math.PI) * baseOp;
      const sm = p.sprite.material as THREE.SpriteMaterial;
      sm.color.copy(this.tmpSmokeColor);
      sm.opacity = Math.max(0, alpha);
    }

    // Butterflies strictly appear in clear daytime sun (never at dusk or night)
    const showButterflies = this.targetLevel === 'clear' && nightFactor < 0.16 && this.quality !== 'low';
    for (const b of this.butterflies) {
      b.group.visible = showButterflies;
      if (!showButterflies) continue;
      const t = elapsedSec * b.speed + b.phase;
      const nx = b.anchor.x + Math.sin(t) * b.radius;
      const nz = b.anchor.z + Math.sin(t * 0.72 + 1.1) * b.radius * 0.85;
      const ny = b.anchor.y + Math.sin(t * 2.4) * 14 * u;
      const dx = Math.cos(t) * b.radius * b.speed;
      const dz = Math.cos(t * 0.72 + 1.1) * b.radius * 0.85 * b.speed * 0.72;
      b.group.position.set(nx, ny, nz);
      b.group.rotation.y = Math.atan2(dx, dz);
      const flap = Math.sin(elapsedSec * 15 + b.phase) * 0.95;
      b.leftWing.rotation.z = flap;
      b.rightWing.rotation.z = -flap;
    }

    const fireflyWeight =
      this.targetLevel === 'clear' || this.targetLevel === 'light_rain'
        ? Math.max(0, (nightFactor - 0.36) / 0.64) * (1 - this.current.density * 0.85)
        : 0;
    for (const f of this.fireflies) {
      f.sprite.visible = fireflyWeight > 0.02;
      if (!f.sprite.visible) continue;
      const t = elapsedSec * f.speed + f.phase;
      f.sprite.position.set(
        f.base.x + Math.sin(t * 0.9) * 38 * u,
        f.base.y + Math.sin(t * 1.45) * 14 * u,
        f.base.z + Math.cos(t * 0.78) * 38 * u
      );
      const pulse = 0.18 + 0.82 * Math.pow(0.5 + 0.5 * Math.sin(elapsedSec * 2.3 + f.phase * 2.1), 2.4);
      (f.sprite.material as THREE.SpriteMaterial).opacity = pulse * fireflyWeight * 0.78;
    }

    // Delicate sunlit dust/pollen motes drifting gently in morning, daylight & golden hour
    const moteWeight =
      this.quality !== 'low'
        ? (1 - nightFactor) * (1 - this.current.overcast * 0.9) * (0.28 + 0.72 * warmth)
        : 0;
    if (sunColor) {
      this.tmpMoteColor.copy(sunColor).lerp(new THREE.Color('#fff6d8'), 0.45);
    } else {
      this.tmpMoteColor.set('#fff1c8');
    }
    for (const m of this.sunMotes) {
      m.sprite.visible = moteWeight > 0.04;
      if (!m.sprite.visible) continue;
      const t = elapsedSec * m.speed + m.phase;
      m.sprite.position.set(
        m.base.x + Math.sin(t * 0.85) * 52 * u,
        m.base.y + Math.sin(t * 0.62 + 1.3) * 18 * u,
        m.base.z + Math.cos(t * 0.74) * 44 * u
      );
      const shimmer = 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(elapsedSec * 1.4 + m.phase * 3.0));
      const mm = m.sprite.material as THREE.SpriteMaterial;
      mm.color.copy(this.tmpMoteColor);
      mm.opacity = moteWeight * shimmer * 0.30;
    }
  }

  dispose(): void {
    this.rainMesh.geometry.dispose();
    this.rainMat.dispose();
    this.rippleMesh.geometry.dispose();
    this.rippleMat.dispose();
  }
}
