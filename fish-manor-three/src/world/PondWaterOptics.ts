import * as THREE from 'three';

/**
 * Stylized Beer-Lambert + Fresnel + Rain-Ripple Pond Water Optics.
 * Applied directly to the original Unity `Pond surface` geometry in Estate.glb
 * so the exact shoreline contour, wooden dock alignment, and lily pads are 100% preserved.
 */
export interface PondWaterHandle {
  material: THREE.ShaderMaterial;
  bounds: THREE.Box3;
  update: (
    elapsedSec: number,
    sunDir: THREE.Vector3,
    sunColor: THREE.Color,
    skyColor: THREE.Color,
    rainIntensity: number,
    nightFactor: number,
    mistColor: THREE.Vector4,
    mistOrigin: THREE.Vector4,
    mistViewDir: THREE.Vector4
  ) => void;
  dispose: () => void;
}

const WATER_VERT = /* glsl */ `
  varying vec3 vWorldPos;
  varying vec3 vWorldNormal;

  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    vWorldNormal = normalize(mat3(modelMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const WATER_FRAG = /* glsl */ `
  uniform float uTime;
  uniform vec3 uSunDir;
  uniform vec3 uSunColor;
  uniform vec3 uSkyColor;
  uniform float uRainIntensity;
  uniform float uNightFactor;
  uniform vec3 uPondCenter;
  uniform vec2 uPondHalfSize;
  uniform vec4 uMistColor;
  uniform vec4 uMistOrigin;
  uniform vec4 uMistViewDir;

  varying vec3 vWorldPos;
  varying vec3 vWorldNormal;

  float hash21(vec2 p) {
    p = fract(p * vec2(127.1, 311.7));
    p += dot(p, p + 34.23);
    return fract(p.x * p.y);
  }

  float noise2D(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = hash21(i);
    float b = hash21(i + vec2(1.0, 0.0));
    float c = hash21(i + vec2(0.0, 1.0));
    float d = hash21(i + vec2(1.0, 1.0));
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
  }

  float waveHeight(vec2 p, float t) {
    float n1 = noise2D(p * 1.15 + vec2(t * 0.24, -t * 0.18));
    float n2 = noise2D(p * 2.45 + vec2(-t * 0.20, t * 0.27));
    float swell = sin(p.x * 2.1 + t * 1.05 + sin(p.y * 1.4 - t * 0.55)) * 0.18;
    return n1 * 0.55 + n2 * 0.30 + swell * 0.15;
  }

  // Coupled expanding raindrop rings across two staggered tile grids
  float rainRipples(vec2 uv, float t, float intensity) {
    if (intensity <= 0.01) return 0.0;
    float sum = 0.0;
    for (int i = 0; i < 2; i++) {
      float scale = i == 0 ? 1.85 : 2.95;
      vec2 grid = uv * scale + float(i) * 4.3;
      vec2 id = floor(grid);
      vec2 gv = fract(grid) - 0.5;
      float seed = hash21(id + float(i) * 19.7);
      float life = fract(t * (0.68 + seed * 0.42) + seed);
      vec2 ctr = vec2(hash21(id * 1.7) - 0.5, hash21(id * 2.9) - 0.5) * 0.48;
      float d = length(gv - ctr);
      float r = life * 0.42;
      float ring = smoothstep(0.036, 0.0, abs(d - r)) * (1.0 - life);
      sum += ring;
    }
    return sum * intensity;
  }

  void main() {
    // Radial fallback pond depth estimate from the measured Unity Pond surface ellipse
    vec2 rel = (vWorldPos.xz - uPondCenter.xz) / max(uPondHalfSize, vec2(0.1));
    float edgeDist = clamp(1.0 - length(rel), 0.0, 1.0);
    float broad = noise2D(vWorldPos.xz * 0.85);
    float depth = clamp(edgeDist * 0.92 + broad * 0.18, 0.02, 1.0);

    // 1. Beer-Lambert optical absorption (shallow sunlit jade -> deeper teal-slate pond center)
    vec3 absorption = vec3(1.55, 0.72, 0.58);
    vec3 transmittance = exp(-absorption * (depth * 1.55));

    vec3 shallowCol = mix(vec3(0.20, 0.50, 0.48), vec3(0.025, 0.065, 0.11), uNightFactor * 0.90);
    vec3 deepCol    = mix(vec3(0.05, 0.22, 0.29), vec3(0.010, 0.028, 0.065), uNightFactor * 0.92);
    vec3 waterBody  = mix(deepCol, shallowCol, transmittance);

    // 2. Analytic finite-difference wave normal + coupled raindrop ripple slope
    float t = uTime * 0.75;
    vec2 wp = vWorldPos.xz * 2.4;
    float eps = 0.09;
    float h0 = waveHeight(wp, t);
    float hx = waveHeight(wp + vec2(eps, 0.0), t);
    float hz = waveHeight(wp + vec2(0.0, eps), t);
    vec3 baseN = normalize(vWorldNormal + vec3(1e-5));
    vec3 rippleN = vec3((h0 - hx) / eps, 0.0, (h0 - hz) / eps) * 0.10;
    float rainRing = rainRipples(vWorldPos.xz, uTime, uRainIntensity);
    rippleN += vec3(rainRing * 0.14, 0.0, rainRing * 0.14);
    vec3 N = normalize(baseN + rippleN + vec3(1e-5));

    // 3. Schlick Fresnel sky reflection (NaN-safe pow)
    vec3 V = normalize(cameraPosition - vWorldPos + vec3(1e-5));
    float ndotv = clamp(abs(dot(N, V)), 0.0, 1.0);
    float fresnel = 0.07 + 0.54 * pow(max(0.0001, 1.0 - ndotv), 3.0);

    vec3 skyReflect = mix(uSkyColor * 0.58, uSunColor * 0.35 + uSkyColor * 0.45, 0.32);
    skyReflect = mix(skyReflect, vec3(0.055, 0.105, 0.19), uNightFactor * 0.78);

    // 4. Restrained sun/moon water sparkle
    vec3 L = normalize(uSunDir + vec3(1e-5));
    vec3 H = normalize(L + V + vec3(1e-5));
    float spec = pow(max(0.0001, dot(N, H)), 56.0) * (0.34 * (1.0 - uRainIntensity * 0.65));
    vec3 specCol = uSunColor * spec * mix(0.85, 0.25, uNightFactor);

    // 5. Gentle bank shimmer + crisp rain ripple ring highlight
    float shoreMask = (1.0 - smoothstep(0.0, 0.22, edgeDist)) * 0.32;
    float shoreWave = 0.5 + 0.5 * sin(edgeDist * 30.0 - uTime * 1.9 + h0 * 3.0);
    vec3 foamCol = mix(vec3(0.76, 0.84, 0.82), vec3(0.16, 0.25, 0.38), uNightFactor);

    vec3 col = mix(waterBody, skyReflect, fresnel * 0.56);
    col += specCol;
    col = mix(col, foamCol, clamp(shoreMask * shoreWave + rainRing * 0.32, 0.0, 0.55));

    // Subtle background storm mist integration matching EstateLit
    if (uMistColor.a > 0.001) {
      float unit = max(uMistOrigin.w, 0.0001);
      float depthView = dot(vWorldPos - uMistOrigin.xyz, uMistViewDir.xyz) / unit;
      float distMist = smoothstep(220.0, 1580.0, depthView);
      col = mix(col, uMistColor.rgb, clamp(distMist * uMistColor.a, 0.0, 1.0));
    }

    float alpha = clamp(0.86 + fresnel * 0.12, 0.0, 0.96);
    // Output pure linear HDR color (EffectComposer OutputPass owns tone-mapping & sRGB!)
    gl_FragColor = vec4(col, alpha);
  }
`;

export function createPondWaterMaterial(bounds: THREE.Box3): PondWaterHandle {
  const center = bounds.getCenter(new THREE.Vector3());
  const size = bounds.getSize(new THREE.Vector3());

  const material = new THREE.ShaderMaterial({
    vertexShader: WATER_VERT,
    fragmentShader: WATER_FRAG,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: {
      uTime: { value: 0 },
      uSunDir: { value: new THREE.Vector3(0.4, 0.7, 0.4).normalize() },
      uSunColor: { value: new THREE.Color('#ffe5be') },
      uSkyColor: { value: new THREE.Color('#9ec4dc') },
      uRainIntensity: { value: 0 },
      uNightFactor: { value: 0 },
      uPondCenter: { value: center },
      uPondHalfSize: { value: new THREE.Vector2(Math.max(0.2, size.x * 0.5), Math.max(0.2, size.z * 0.5)) },
      uMistColor: { value: new THREE.Vector4(0, 0, 0, 0) },
      uMistOrigin: { value: new THREE.Vector4(0, 0, 0, 0.01) },
      uMistViewDir: { value: new THREE.Vector4(-0.612, -0.5, -0.612, 0) },
    },
  });

  return {
    material,
    bounds: bounds.clone(),
    update(elapsedSec, sunDir, sunColor, skyColor, rainIntensity, nightFactor, mistColor, mistOrigin, mistViewDir) {
      material.uniforms.uTime.value = elapsedSec;
      material.uniforms.uSunDir.value.copy(sunDir);
      material.uniforms.uSunColor.value.copy(sunColor);
      material.uniforms.uSkyColor.value.copy(skyColor);
      material.uniforms.uRainIntensity.value = rainIntensity;
      material.uniforms.uNightFactor.value = nightFactor;
      material.uniforms.uMistColor.value.copy(mistColor);
      material.uniforms.uMistOrigin.value.copy(mistOrigin);
      material.uniforms.uMistViewDir.value.copy(mistViewDir);
    },
    dispose() {
      material.dispose();
    },
  };
}
