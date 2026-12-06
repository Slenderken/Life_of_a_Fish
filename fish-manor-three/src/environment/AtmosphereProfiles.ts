import * as THREE from 'three';

export interface AtmosphereKeyframe {
  hour: number;
  sunColor: THREE.Color;
  sunIntensity: number;
  hemiSky: THREE.Color;
  hemiGround: THREE.Color;
  hemiIntensity: number;
  fillColor: THREE.Color;
  fillIntensity: number;
  bgColor: THREE.Color;
  // Dynamic sky dome & sun-stripped PMREM palette
  skyZenith: THREE.Color;
  skyHorizon: THREE.Color;
  skySunGlow: THREE.Color;
  skyGround: THREE.Color;
  envIntensity: number;
  // Aerial perspective / valley mist
  mistColor: THREE.Color;
  mistStrength: number;
  mistSunTint: THREE.Color;
  mistSunStrength: number;
  // Reflected ground bounce & dappled canopy light
  bounceColor: THREE.Color;
  bounceIntensity: number;
  dappleStrength: number;
  shadowRadius: number;
  // Independently choreographed practicals
  indoorLampWeight: number;
  outdoorLampWeight: number;
  windowGlow: number;
  hearthWeight: number;
  // Exposure & gentle finish
  nightFactor: number;
  exposure: number;
  vigStrength: number;
  vigTint: THREE.Color;
  shadowTint: THREE.Color;
}

export interface EvaluatedAtmosphere {
  hour: number;
  isMoon: boolean;
  sunDir: THREE.Vector3;
  sunColor: THREE.Color;
  sunIntensity: number;
  hemiSky: THREE.Color;
  hemiGround: THREE.Color;
  hemiIntensity: number;
  fillColor: THREE.Color;
  fillIntensity: number;
  bgColor: THREE.Color;
  skyZenith: THREE.Color;
  skyHorizon: THREE.Color;
  skySunGlow: THREE.Color;
  skyGround: THREE.Color;
  envIntensity: number;
  mistColor: THREE.Color;
  mistStrength: number;
  mistSunTint: THREE.Color;
  mistSunStrength: number;
  bounceColor: THREE.Color;
  bounceIntensity: number;
  dappleStrength: number;
  shadowRadius: number;
  indoorLampWeight: number;
  outdoorLampWeight: number;
  windowGlow: number;
  hearthWeight: number;
  nightFactor: number;
  daylight: number;
  warmth: number;
  morningFactor: number;
  exposure: number;
  vigStrength: number;
  vigTint: THREE.Color;
  shadowTint: THREE.Color;
}

const c = (hex: string) => new THREE.Color(hex);

/**
 * Art-directed 24-hour countryside retreat atmospheric keyframes.
 * Anchored in clear-sky physical sun-to-sky contrast (diffuse/direct ~0.12-0.22 in clear sun)
 * so sunlit planes glow warmly while shadows carry natural cool sky tint, and nights rest in
 * genuine peaceful darkness framed by warm sanctuary lighting.
 */
const ATMOSPHERE_KEYFRAMES: AtmosphereKeyframe[] = [
  {
    // 00:00 — Deep, quiet, genuinely dark moonlit countryside night
    hour: 0.0,
    sunColor: c('#92bef4'),
    sunIntensity: 0.56,
    hemiSky: c('#172b4d'),
    hemiGround: c('#070e16'),
    hemiIntensity: 0.22,
    fillColor: c('#1e365c'),
    fillIntensity: 0.08,
    bgColor: c('#070d18'),
    skyZenith: c('#081224'),
    skyHorizon: c('#162a48'),
    skySunGlow: c('#2f4d78'),
    skyGround: c('#060b10'),
    envIntensity: 0.14,
    mistColor: c('#0c182d'),
    mistStrength: 0.26,
    mistSunTint: c('#365a88'),
    mistSunStrength: 0.07,
    bounceColor: c('#0b1626'),
    bounceIntensity: 0.04,
    dappleStrength: 0.0,
    shadowRadius: 3.1,
    indoorLampWeight: 1.0,
    outdoorLampWeight: 1.0,
    windowGlow: 1.0,
    hearthWeight: 1.0,
    nightFactor: 1.0,
    exposure: 0.97,
    vigStrength: 0.26,
    vigTint: c('#060b16'),
    shadowTint: c('#101d34'),
  },
  {
    // 04:40 — Still pre-dawn hush before first light
    hour: 4.65,
    sunColor: c('#95bce9'),
    sunIntensity: 0.52,
    hemiSky: c('#1a2e52'),
    hemiGround: c('#091018'),
    hemiIntensity: 0.24,
    fillColor: c('#223a60'),
    fillIntensity: 0.09,
    bgColor: c('#09111f'),
    skyZenith: c('#0b152a'),
    skyHorizon: c('#1e3152'),
    skySunGlow: c('#424c6e'),
    skyGround: c('#080d13'),
    envIntensity: 0.15,
    mistColor: c('#121e33'),
    mistStrength: 0.28,
    mistSunTint: c('#4b5878'),
    mistSunStrength: 0.08,
    bounceColor: c('#0e1a2a'),
    bounceIntensity: 0.05,
    dappleStrength: 0.0,
    shadowRadius: 3.0,
    indoorLampWeight: 0.96,
    outdoorLampWeight: 0.95,
    windowGlow: 0.95,
    hearthWeight: 0.88,
    nightFactor: 0.96,
    exposure: 0.98,
    vigStrength: 0.25,
    vigTint: c('#090f1d'),
    shadowTint: c('#15223c'),
  },
  {
    // 05:45 — Dawn blush: soft rose-lavender horizon, cool pine mist, last warm lanterns
    hour: 5.75,
    sunColor: c('#f8ad7c'),
    sunIntensity: 1.35,
    hemiSky: c('#6a84b6'),
    hemiGround: c('#2b392e'),
    hemiIntensity: 0.48,
    fillColor: c('#6080b0'),
    fillIntensity: 0.17,
    bgColor: c('#2f4154'),
    skyZenith: c('#385284'),
    skyHorizon: c('#e2a58c'),
    skySunGlow: c('#ffc08c'),
    skyGround: c('#223024'),
    envIntensity: 0.30,
    mistColor: c('#929eb8'),
    mistStrength: 0.24,
    mistSunTint: c('#f8c298'),
    mistSunStrength: 0.22,
    bounceColor: c('#728056'),
    bounceIntensity: 0.16,
    dappleStrength: 0.36,
    shadowRadius: 2.7,
    indoorLampWeight: 0.56,
    outdoorLampWeight: 0.48,
    windowGlow: 0.52,
    hearthWeight: 0.55,
    nightFactor: 0.50,
    exposure: 1.04,
    vigStrength: 0.16,
    vigTint: c('#1c2436'),
    shadowTint: c('#314468'),
  },
  {
    // 07:00 — Soft morning sunlight: luminous honey-peach low sun, fresh dewy sky-blue shadows, pearl morning mist, lanterns OFF
    hour: 7.0,
    sunColor: c('#ffd494'),
    sunIntensity: 3.35,
    hemiSky: c('#92c0ec'),
    hemiGround: c('#566d42'),
    hemiIntensity: 0.56,
    fillColor: c('#7eb0e0'),
    fillIntensity: 0.20,
    bgColor: c('#628082'),
    skyZenith: c('#4e8cc9'),
    skyHorizon: c('#f2dbb8'),
    skySunGlow: c('#ffe6b4'),
    skyGround: c('#445937'),
    envIntensity: 0.38,
    mistColor: c('#c2d4d8'),
    mistStrength: 0.20,
    mistSunTint: c('#ffe6ba'),
    mistSunStrength: 0.28,
    bounceColor: c('#9ab466'),
    bounceIntensity: 0.32,
    dappleStrength: 0.85,
    shadowRadius: 2.3,
    indoorLampWeight: 0.06,
    outdoorLampWeight: 0.0,
    windowGlow: 0.03,
    hearthWeight: 0.12,
    nightFactor: 0.06,
    exposure: 1.11,
    vigStrength: 0.10,
    vigTint: c('#1f2d38'),
    shadowTint: c('#44658c'),
  },
  {
    // 10:30 — Crisp refreshing morning daylight: vibrant sunlit greens, clean cool shadows
    hour: 10.5,
    sunColor: c('#fff3d6'),
    sunIntensity: 3.75,
    hemiSky: c('#88bff2'),
    hemiGround: c('#587240'),
    hemiIntensity: 0.54,
    fillColor: c('#76aae0'),
    fillIntensity: 0.18,
    bgColor: c('#5b7e78'),
    skyZenith: c('#387fd0'),
    skyHorizon: c('#d0e6f0'),
    skySunGlow: c('#fff6dc'),
    skyGround: c('#496137'),
    envIntensity: 0.38,
    mistColor: c('#a8cad6'),
    mistStrength: 0.11,
    mistSunTint: c('#fff5dc'),
    mistSunStrength: 0.10,
    bounceColor: c('#9cb65c'),
    bounceIntensity: 0.36,
    dappleStrength: 0.94,
    shadowRadius: 1.9,
    indoorLampWeight: 0.0,
    outdoorLampWeight: 0.0,
    windowGlow: 0.0,
    hearthWeight: 0.0,
    nightFactor: 0.0,
    exposure: 1.12,
    vigStrength: 0.08,
    vigTint: c('#1d2b2e'),
    shadowTint: c('#3c6288'),
  },
  {
    // 13.5 — Bright, refreshing midday: crisp warm sunlight, rich cool sky shadows, airy clear sky
    hour: 13.5,
    sunColor: c('#fff5dc'),
    sunIntensity: 3.85,
    hemiSky: c('#86bff4'),
    hemiGround: c('#5a7441'),
    hemiIntensity: 0.53,
    fillColor: c('#74aae0'),
    fillIntensity: 0.17,
    bgColor: c('#5a7e77'),
    skyZenith: c('#347ad0'),
    skyHorizon: c('#cce4ef'),
    skySunGlow: c('#fff8e4'),
    skyGround: c('#4b6338'),
    envIntensity: 0.38,
    mistColor: c('#a4c6d2'),
    mistStrength: 0.10,
    mistSunTint: c('#fff6de'),
    mistSunStrength: 0.09,
    bounceColor: c('#9eb85a'),
    bounceIntensity: 0.38,
    dappleStrength: 0.96,
    shadowRadius: 1.85,
    indoorLampWeight: 0.0,
    outdoorLampWeight: 0.0,
    windowGlow: 0.0,
    hearthWeight: 0.0,
    nightFactor: 0.0,
    exposure: 1.12,
    vigStrength: 0.08,
    vigTint: c('#1c2a2c'),
    shadowTint: c('#385e86'),
  },
  {
    // 15.8 — Warm mellow afternoon transitioning toward golden hour
    hour: 15.8,
    sunColor: c('#ffe3b2'),
    sunIntensity: 3.55,
    hemiSky: c('#86b2e0'),
    hemiGround: c('#5c6b3d'),
    hemiIntensity: 0.50,
    fillColor: c('#749ece'),
    fillIntensity: 0.17,
    bgColor: c('#5b746c'),
    skyZenith: c('#4074ba'),
    skyHorizon: c('#e6d8bc'),
    skySunGlow: c('#ffe4a8'),
    skyGround: c('#4d5b33'),
    envIntensity: 0.36,
    mistColor: c('#bcc0b8'),
    mistStrength: 0.13,
    mistSunTint: c('#ffe4b0'),
    mistSunStrength: 0.16,
    bounceColor: c('#a6ac56'),
    bounceIntensity: 0.35,
    dappleStrength: 0.92,
    shadowRadius: 2.1,
    indoorLampWeight: 0.05,
    outdoorLampWeight: 0.0,
    windowGlow: 0.02,
    hearthWeight: 0.08,
    nightFactor: 0.02,
    exposure: 1.11,
    vigStrength: 0.09,
    vigTint: c('#21262c'),
    shadowTint: c('#3c5678'),
  },
  {
    // 17.0 — Warm golden hour: luminous honey-amber raking sun, sculpted cool-blue shadows, backlit foliage, hearth waking
    hour: 17.0,
    sunColor: c('#ffb05c'),
    sunIntensity: 3.35,
    hemiSky: c('#7492c6'),
    hemiGround: c('#544632'),
    hemiIntensity: 0.48,
    fillColor: c('#6884bc'),
    fillIntensity: 0.19,
    bgColor: c('#4f5c66'),
    skyZenith: c('#3e5a96'),
    skyHorizon: c('#f6b47c'),
    skySunGlow: c('#ffca74'),
    skyGround: c('#463b29'),
    envIntensity: 0.34,
    mistColor: c('#c29f8d'),
    mistStrength: 0.18,
    mistSunTint: c('#ffc070'),
    mistSunStrength: 0.32,
    bounceColor: c('#be8844'),
    bounceIntensity: 0.34,
    dappleStrength: 0.85,
    shadowRadius: 2.5,
    indoorLampWeight: 0.42,
    outdoorLampWeight: 0.28,
    windowGlow: 0.26,
    hearthWeight: 0.58,
    nightFactor: 0.16,
    exposure: 1.11,
    vigStrength: 0.13,
    vigTint: c('#241e2e'),
    shadowTint: c('#3a4876'),
  },
  {
    // 18.2 — Atmospheric sunset: glowing apricot-coral sun kissing treetops, luminous violet-indigo shadows, warm lanterns & windows
    hour: 18.2,
    sunColor: c('#ff894a'),
    sunIntensity: 2.48,
    hemiSky: c('#6872ac'),
    hemiGround: c('#3a2e2c'),
    hemiIntensity: 0.44,
    fillColor: c('#5e6aa4'),
    fillIntensity: 0.18,
    bgColor: c('#353a54'),
    skyZenith: c('#303d74'),
    skyHorizon: c('#f08e68'),
    skySunGlow: c('#ffa45e'),
    skyGround: c('#2e2624'),
    envIntensity: 0.28,
    mistColor: c('#96778c'),
    mistStrength: 0.23,
    mistSunTint: c('#ff9a60'),
    mistSunStrength: 0.36,
    bounceColor: c('#9c5d3a'),
    bounceIntensity: 0.22,
    dappleStrength: 0.42,
    shadowRadius: 2.8,
    indoorLampWeight: 0.88,
    outdoorLampWeight: 0.84,
    windowGlow: 0.84,
    hearthWeight: 0.92,
    nightFactor: 0.48,
    exposure: 1.08,
    vigStrength: 0.18,
    vigTint: c('#1b192c'),
    shadowTint: c('#2f325c'),
  },
  {
    // 19.3 — Evening twilight / blue hour: velvety cobalt dusk contrasting with warm glowing cottage
    hour: 19.3,
    sunColor: c('#90b6e8'),
    sunIntensity: 0.68,
    hemiSky: c('#253c6a'),
    hemiGround: c('#0f1824'),
    hemiIntensity: 0.30,
    fillColor: c('#2b4676'),
    fillIntensity: 0.11,
    bgColor: c('#111d34'),
    skyZenith: c('#122244'),
    skyHorizon: c('#444e76'),
    skySunGlow: c('#786078'),
    skyGround: c('#0b131c'),
    envIntensity: 0.18,
    mistColor: c('#1e2f4e'),
    mistStrength: 0.25,
    mistSunTint: c('#665878'),
    mistSunStrength: 0.10,
    bounceColor: c('#162336'),
    bounceIntensity: 0.06,
    dappleStrength: 0.0,
    shadowRadius: 3.1,
    indoorLampWeight: 0.98,
    outdoorLampWeight: 0.98,
    windowGlow: 0.98,
    hearthWeight: 0.98,
    nightFactor: 0.90,
    exposure: 0.99,
    vigStrength: 0.24,
    vigTint: c('#0a1122'),
    shadowTint: c('#162442'),
  },
  {
    // 21.0 — Full peaceful dark night
    hour: 21.0,
    sunColor: c('#92bef4'),
    sunIntensity: 0.56,
    hemiSky: c('#172b4d'),
    hemiGround: c('#070e16'),
    hemiIntensity: 0.22,
    fillColor: c('#1e365c'),
    fillIntensity: 0.08,
    bgColor: c('#070d18'),
    skyZenith: c('#081224'),
    skyHorizon: c('#162a48'),
    skySunGlow: c('#2f4d78'),
    skyGround: c('#060b10'),
    envIntensity: 0.14,
    mistColor: c('#0c182d'),
    mistStrength: 0.26,
    mistSunTint: c('#365a88'),
    mistSunStrength: 0.07,
    bounceColor: c('#0b1626'),
    bounceIntensity: 0.04,
    dappleStrength: 0.0,
    shadowRadius: 3.1,
    indoorLampWeight: 1.0,
    outdoorLampWeight: 1.0,
    windowGlow: 1.0,
    hearthWeight: 1.0,
    nightFactor: 1.0,
    exposure: 0.97,
    vigStrength: 0.26,
    vigTint: c('#060b16'),
    shadowTint: c('#101d34'),
  },
  {
    // 24.0 — Wrap to midnight
    hour: 24.0,
    sunColor: c('#92bef4'),
    sunIntensity: 0.56,
    hemiSky: c('#172b4d'),
    hemiGround: c('#070e16'),
    hemiIntensity: 0.22,
    fillColor: c('#1e365c'),
    fillIntensity: 0.08,
    bgColor: c('#070d18'),
    skyZenith: c('#081224'),
    skyHorizon: c('#162a48'),
    skySunGlow: c('#2f4d78'),
    skyGround: c('#060b10'),
    envIntensity: 0.14,
    mistColor: c('#0c182d'),
    mistStrength: 0.26,
    mistSunTint: c('#365a88'),
    mistSunStrength: 0.07,
    bounceColor: c('#0b1626'),
    bounceIntensity: 0.04,
    dappleStrength: 0.0,
    shadowRadius: 3.1,
    indoorLampWeight: 1.0,
    outdoorLampWeight: 1.0,
    windowGlow: 1.0,
    hearthWeight: 1.0,
    nightFactor: 1.0,
    exposure: 0.97,
    vigStrength: 0.26,
    vigTint: c('#060b16'),
    shadowTint: c('#101d34'),
  },
];

const OVERCAST_SUN = c('#9cb0c4');
const OVERCAST_SKY = c('#4c6076');
const OVERCAST_BG = c('#273544');
const OVERCAST_HORIZON = c('#768899');
const OVERCAST_ZENITH = c('#415366');
const LIGHTNING_SUN = c('#dceeff');
const LIGHTNING_BG = c('#7a95b4');

export function createAtmosphereState(): EvaluatedAtmosphere {
  return {
    hour: 13.5,
    isMoon: false,
    sunDir: new THREE.Vector3(0.4, 0.7, 0.4).normalize(),
    sunColor: new THREE.Color(),
    sunIntensity: 3.2,
    hemiSky: new THREE.Color(),
    hemiGround: new THREE.Color(),
    hemiIntensity: 0.45,
    fillColor: new THREE.Color(),
    fillIntensity: 0.15,
    bgColor: new THREE.Color(),
    skyZenith: new THREE.Color(),
    skyHorizon: new THREE.Color(),
    skySunGlow: new THREE.Color(),
    skyGround: new THREE.Color(),
    envIntensity: 0.34,
    mistColor: new THREE.Color(),
    mistStrength: 0.1,
    mistSunTint: new THREE.Color(),
    mistSunStrength: 0.1,
    bounceColor: new THREE.Color(),
    bounceIntensity: 0.3,
    dappleStrength: 0.85,
    shadowRadius: 2.0,
    indoorLampWeight: 0,
    outdoorLampWeight: 0,
    windowGlow: 0,
    hearthWeight: 0,
    nightFactor: 0,
    daylight: 1,
    warmth: 0,
    morningFactor: 0,
    exposure: 1.05,
    vigStrength: 0.1,
    vigTint: new THREE.Color(),
    shadowTint: new THREE.Color(),
  };
}

/**
 * Evaluates a single coherent, physically grounded atmospheric state for any hour [0, 24),
 * overcast [0, 1], and storm lightning flash [0, 1].
 */
export function evaluateAtmosphere(
  hourOfDay: number,
  overcast: number,
  lightningFlash: number,
  out: EvaluatedAtmosphere
): EvaluatedAtmosphere {
  const h = ((hourOfDay % 24) + 24) % 24;
  out.hour = h;

  let k0 = ATMOSPHERE_KEYFRAMES[0];
  let k1 = ATMOSPHERE_KEYFRAMES[ATMOSPHERE_KEYFRAMES.length - 1];
  for (let i = 0; i < ATMOSPHERE_KEYFRAMES.length - 1; i++) {
    if (h >= ATMOSPHERE_KEYFRAMES[i].hour && h <= ATMOSPHERE_KEYFRAMES[i + 1].hour) {
      k0 = ATMOSPHERE_KEYFRAMES[i];
      k1 = ATMOSPHERE_KEYFRAMES[i + 1];
      break;
    }
  }

  const span = Math.max(0.001, k1.hour - k0.hour);
  const rawT = THREE.MathUtils.clamp((h - k0.hour) / span, 0, 1);
  // Smoothstep easing so transitions breathe naturally without linear corners
  const t = rawT * rawT * (3 - 2 * rawT);
  const lerp = THREE.MathUtils.lerp;

  out.sunColor.copy(k0.sunColor).lerp(k1.sunColor, t);
  out.sunIntensity = lerp(k0.sunIntensity, k1.sunIntensity, t);
  out.hemiSky.copy(k0.hemiSky).lerp(k1.hemiSky, t);
  out.hemiGround.copy(k0.hemiGround).lerp(k1.hemiGround, t);
  out.hemiIntensity = lerp(k0.hemiIntensity, k1.hemiIntensity, t);
  out.fillColor.copy(k0.fillColor).lerp(k1.fillColor, t);
  out.fillIntensity = lerp(k0.fillIntensity, k1.fillIntensity, t);
  out.bgColor.copy(k0.bgColor).lerp(k1.bgColor, t);

  out.skyZenith.copy(k0.skyZenith).lerp(k1.skyZenith, t);
  out.skyHorizon.copy(k0.skyHorizon).lerp(k1.skyHorizon, t);
  out.skySunGlow.copy(k0.skySunGlow).lerp(k1.skySunGlow, t);
  out.skyGround.copy(k0.skyGround).lerp(k1.skyGround, t);
  out.envIntensity = lerp(k0.envIntensity, k1.envIntensity, t);

  out.mistColor.copy(k0.mistColor).lerp(k1.mistColor, t);
  out.mistStrength = lerp(k0.mistStrength, k1.mistStrength, t);
  out.mistSunTint.copy(k0.mistSunTint).lerp(k1.mistSunTint, t);
  out.mistSunStrength = lerp(k0.mistSunStrength, k1.mistSunStrength, t);

  out.bounceColor.copy(k0.bounceColor).lerp(k1.bounceColor, t);
  out.bounceIntensity = lerp(k0.bounceIntensity, k1.bounceIntensity, t);
  out.dappleStrength = lerp(k0.dappleStrength, k1.dappleStrength, t);
  out.shadowRadius = lerp(k0.shadowRadius, k1.shadowRadius, t);

  out.indoorLampWeight = lerp(k0.indoorLampWeight, k1.indoorLampWeight, t);
  out.outdoorLampWeight = lerp(k0.outdoorLampWeight, k1.outdoorLampWeight, t);
  out.windowGlow = lerp(k0.windowGlow, k1.windowGlow, t);
  out.hearthWeight = lerp(k0.hearthWeight, k1.hearthWeight, t);

  out.nightFactor = lerp(k0.nightFactor, k1.nightFactor, t);
  out.daylight = 1 - out.nightFactor;
  out.exposure = lerp(k0.exposure, k1.exposure, t);
  out.vigStrength = lerp(k0.vigStrength, k1.vigStrength, t);
  out.vigTint.copy(k0.vigTint).lerp(k1.vigTint, t);
  out.shadowTint.copy(k0.shadowTint).lerp(k1.shadowTint, t);

  // Authoritative single Solar / Lunar directional arc:
  // Day arc (05:15 -> 18:55) sweeps low morning east-southeast through crisp south midday to low golden west-southwest
  // so trees cast long raking shadows across the meadow at dawn & sunset and crisp sculpted shadows at noon.
  const isDayArc = h >= 5.2 && h <= 18.95;
  out.isMoon = !isDayArc;

  let elevRad: number;
  let azimRad: number;
  if (isDayArc) {
    const dayT = THREE.MathUtils.clamp((h - 5.2) / 13.75, 0, 1);
    // Low dramatic 14 deg at sunrise/sunset, rising to 54 deg at midday
    const elevDeg = 14 + Math.sin(dayT * Math.PI) * 40;
    elevRad = THREE.MathUtils.degToRad(elevDeg);
    // Sweep across southern arc so cabin cutaway catches morning/midday sun & trees rake long shadows across lawn
    azimRad = lerp(-0.18, 2.38, dayT);
  } else {
    // Gentle nocturnal lunar arc drifting calmly across the night sky
    const nightHour = h >= 18.95 ? h - 18.95 : h + (24 - 18.95);
    const nightT = THREE.MathUtils.clamp(nightHour / 10.25, 0, 1);
    const moonElev = 32 + Math.sin(nightT * Math.PI) * 16;
    elevRad = THREE.MathUtils.degToRad(moonElev);
    azimRad = lerp(0.58, 1.32, nightT);
  }

  out.sunDir
    .set(Math.cos(elevRad) * Math.cos(azimRad), Math.sin(elevRad), Math.cos(elevRad) * Math.sin(azimRad))
    .normalize();

  // Golden warmth & soft morning indicators for water, motes, and subtle foliage glow
  const duskWarm =
    THREE.MathUtils.smoothstep(h, 15.6, 17.5) * (1 - THREE.MathUtils.smoothstep(h, 18.3, 19.4));
  const dawnWarm =
    THREE.MathUtils.smoothstep(h, 5.4, 6.9) * (1 - THREE.MathUtils.smoothstep(h, 7.6, 9.2));
  out.warmth = Math.max(duskWarm, dawnWarm * 0.85);
  out.morningFactor = dawnWarm;

  // Coupled overcast / rain modulation — cleanly DECOUPLED from night outdoor lamps:
  // Daytime rain gently warms the cozy cottage interior & fireplace hearth, while outdoor
  // garden lanterns & exterior window spill stay off in bright daytime rain and only wake
  // when ambient twilight/night or dark storm skies genuinely call for them.
  if (overcast > 0.001) {
    out.sunIntensity *= lerp(1.0, 0.28, overcast);
    out.hemiIntensity *= lerp(1.0, 0.86, overcast);
    out.envIntensity *= lerp(1.0, 0.68, overcast);
    out.bounceIntensity *= lerp(1.0, 0.35, overcast);
    out.dappleStrength *= 1.0 - overcast * 0.92;
    out.sunColor.lerp(OVERCAST_SUN, overcast * 0.72);
    out.hemiSky.lerp(OVERCAST_SKY, overcast * 0.65);
    out.bgColor.lerp(OVERCAST_BG, overcast * 0.72 * (1 - out.nightFactor * 0.45));
    out.skyHorizon.lerp(OVERCAST_HORIZON, overcast * 0.78);
    out.skyZenith.lerp(OVERCAST_ZENITH, overcast * 0.72);
    out.skySunGlow.lerp(OVERCAST_HORIZON, overcast * 0.85);
    out.mistStrength = Math.max(out.mistStrength, lerp(0.14, 0.32, overcast));
    out.mistSunStrength *= 1.0 - overcast * 0.85;

    // Indoor warmth wakes naturally in daytime rain (cozy hearth + room lights)
    out.indoorLampWeight = Math.min(1, out.indoorLampWeight + overcast * 0.46);
    out.hearthWeight = Math.min(1, out.hearthWeight + overcast * 0.52);

    // Outdoor garden lanterns & window spill remain OFF during bright daytime light/moderate rain,
    // turning on smoothly during dusk/twilight rain or dark heavy storms (overcast > 0.56).
    const twilightDimness = THREE.MathUtils.smoothstep(out.nightFactor, 0.08, 0.50);
    const heavyStormBoost = THREE.MathUtils.smoothstep(overcast, 0.54, 0.72);
    const outdoorRainFactor = Math.max(overcast * 0.44 * twilightDimness, heavyStormBoost * 0.65);
    out.outdoorLampWeight = Math.min(1, out.outdoorLampWeight + outdoorRainFactor);
    out.windowGlow = Math.min(1, out.windowGlow + overcast * 0.16 + outdoorRainFactor * 0.35);

    out.exposure -= overcast * 0.06;
    out.vigStrength += overcast * 0.05;
  }

  // Distant storm lightning flash
  if (lightningFlash > 0.005) {
    out.sunIntensity += lightningFlash * 1.45;
    out.hemiIntensity += lightningFlash * 0.55;
    out.sunColor.lerp(LIGHTNING_SUN, lightningFlash * 0.65);
    out.bgColor.lerp(LIGHTNING_BG, lightningFlash * 0.35);
    out.exposure += lightningFlash * 0.08;
  }

  return out;
}
