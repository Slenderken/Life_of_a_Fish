import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { EstateAssets } from '../world/EstateAssets';
import { QualityLevel } from '../types/world';
import type { HearthFlickerState } from '../world/ManorFireplace';
import {
  createAtmosphereState,
  evaluateAtmosphere,
  EvaluatedAtmosphere,
} from './AtmosphereProfiles';
import { LocalLightSlot } from './LocalLightSystem';
import {
  FixtureZoneId,
  IndoorLightingController,
  IndoorZoneId,
  ResidentActivityEvent,
} from './IndoorLightingController';

type LampKind = 'indoor' | 'outdoor' | 'windowSpill' | 'hearth' | 'aquarium';
type IndoorPoolId = 'livingBedroom' | 'kitchenDining' | 'readingDesk' | 'porch' | 'windowMain' | 'windowKitchen';

interface LampEntry {
  slot: LocalLightSlot;
  kind: LampKind;
  pool?: IndoorPoolId;
  maxIntensity: number;
  baseColor: THREE.Color;
  basePos: THREE.Vector3;
  phase: number;
}

interface LanternHalo {
  sprite: THREE.Sprite;
  mat: THREE.SpriteMaterial;
  baseScale: number;
  baseOpacity: number;
  kind: 'indoor' | 'outdoor' | 'hearth';
  zone: FixtureZoneId | 'hearth';
  phase: number;
}

/**
 * Art-Directed 24h Dynamic Atmosphere, Texel-Snapped Full-Coverage Shadow System,
 * Dynamic Sun-Stripped Sky PMREM IBL, Localized Cozy Practical Lighting & Fireplace Hearth,
 * Orthographic-Safe Contact GTAO, Selective Half-Res HDR Bloom, and AgX Filmic Finish.
 */
export class LightingAndPost {
  readonly sunLight: THREE.DirectionalLight;
  readonly fillLight: THREE.DirectionalLight;
  readonly hemiLight: THREE.HemisphereLight;
  readonly lamps: LampEntry[] = [];
  readonly halos: LanternHalo[] = [];
  readonly fixtureGroup = new THREE.Group();

  readonly composer: EffectComposer;
  readonly renderPass: RenderPass;
  readonly gtaoPass: GTAOPass;
  readonly bloomPass: UnrealBloomPass;
  readonly outputPass: OutputPass;

  readonly atmosphere: EvaluatedAtmosphere = createAtmosphereState();
  readonly indoorController = new IndoorLightingController();
  readonly currentSunDir = new THREE.Vector3(0.4, 0.7, 0.4).normalize();
  readonly currentSunColor = new THREE.Color('#fff2d8');
  readonly currentSkyColor = new THREE.Color('#7ab4ea');
  readonly currentSkyHorizon = new THREE.Color('#c4dde8');
  readonly currentSkyZenith = new THREE.Color('#3274c4');
  currentNightFactor = 0;
  currentDaylight = 1;
  currentWarmth = 0;
  postEnabled = true;
  gtaoEnabled = true;
  lastDrawCalls = 0;
  lastTriangles = 0;
  activeLocalLights = 0;
  activeCabinLights = 0;
  activeOutdoorLights = 0;

  private shadowFrameCounter = 0;
  private shadowInterval = 3;
  private shadowDirty = true;
  private readonly lastShadowSunDir = new THREE.Vector3();
  private readonly shadowHalf = 17.2;

  private readonly scene: THREE.Scene;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly assets: EstateAssets;
  private readonly manorCenter: THREE.Vector3;

  // Dynamic sky PMREM pipeline (sun-stripped atmospheric scattering gradient)
  private readonly pmremGen: THREE.PMREMGenerator;
  private readonly envScene: THREE.Scene;
  private readonly envSkyMat: THREE.ShaderMaterial;
  private envRT: THREE.WebGLRenderTarget | null = null;
  private lastEnvHour = -999;
  private lastEnvOvercast = -999;

  // Reusable scratch objects for texel snapping & hearth flicker
  private readonly tmpLightForward = new THREE.Vector3();
  private readonly tmpLightRight = new THREE.Vector3();
  private readonly tmpLightUp = new THREE.Vector3();
  private readonly tmpSnapTarget = new THREE.Vector3();
  private readonly worldUp = new THREE.Vector3(0, 1, 0);
  private readonly tmpHearthColor = new THREE.Color();
  private readonly hearthWarmA = new THREE.Color('#ff6e20');
  private readonly hearthWarmB = new THREE.Color('#ffaa46');
  private readonly hearthEmberCol = new THREE.Color('#cc3810');
  private readonly scaledIndoorZones: Record<IndoorZoneId, number> = {
    kitchen: 0,
    dining: 0,
    bedroom: 0,
    living: 0,
    reading: 0,
    desk: 0,
    porch: 0,
  };
  private pendingSnapIndoor = false;
  private readonly stormMistCol = new THREE.Color();
  private readonly finalMistCol = new THREE.Color();

  constructor(
    scene: THREE.Scene,
    camera: THREE.Camera,
    renderer: THREE.WebGLRenderer,
    assets: EstateAssets,
    manorCenter: THREE.Vector3,
    width: number,
    height: number
  ) {
    this.scene = scene;
    this.renderer = renderer;
    this.assets = assets;
    this.manorCenter = manorCenter.clone();
    this.fixtureGroup.name = 'ManorPracticalHalos';
    scene.add(this.fixtureGroup);

    // 1. Single authoritative directional Sun / Moon key light with full diorama shadow coverage
    this.sunLight = new THREE.DirectionalLight('#fff2d8', 3.25);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(2048, 2048);
    this.sunLight.shadow.camera.left = -this.shadowHalf;
    this.sunLight.shadow.camera.right = this.shadowHalf;
    this.sunLight.shadow.camera.top = this.shadowHalf;
    this.sunLight.shadow.camera.bottom = -this.shadowHalf;
    this.sunLight.shadow.camera.near = 6;
    this.sunLight.shadow.camera.far = 56;
    this.sunLight.shadow.bias = -0.00018;
    this.sunLight.shadow.normalBias = 0.022;
    this.sunLight.shadow.radius = 2.0;
    this.sunLight.target.position.copy(this.manorCenter);
    scene.add(this.sunLight, this.sunLight.target);

    // 2. Restrained cool opposite-angle sky bounce fill (never casts conflicting shadows)
    this.fillLight = new THREE.DirectionalLight('#6da2d8', 0.16);
    this.fillLight.position.copy(this.manorCenter).add(new THREE.Vector3(-12, 11, -14));
    this.fillLight.target.position.copy(this.manorCenter);
    scene.add(this.fillLight, this.fillLight.target);

    // 3. Physically calibrated Sky-to-Forest Hemisphere light
    this.hemiLight = new THREE.HemisphereLight('#7ab4ea', '#4f6638', 0.45);
    scene.add(this.hemiLight);

    // 4. Art-directed localized practical lighting rig:
    //    - Cozy indoor sanctuary pools + flickering stone fireplace hearth + balcony aquarium aqua-glow
    //    - Warm window spill onto outer walls/garden behind the cabin
    //    - Natural soft amber garden lanterns (elevated to lantern glass height so zero ground white-clip!)
    //    - Workshop shed lamp lowered cleanly under rafters (zero roof slate light leak!)
    this.buildPracticalLightingRig();

    // 5. Dynamic sun-stripped procedural sky PMREM environment map
    this.pmremGen = new THREE.PMREMGenerator(this.renderer);
    this.pmremGen.compileEquirectangularShader();
    this.envScene = new THREE.Scene();
    const skyGeo = new THREE.SphereGeometry(20, 20, 14);
    this.envSkyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      uniforms: {
        uZenith: { value: new THREE.Color('#3274c4') },
        uHorizon: { value: new THREE.Color('#c4dde8') },
        uSunGlow: { value: new THREE.Color('#fff6df') },
        uGround: { value: new THREE.Color('#445a33') },
        uSunDir: { value: new THREE.Vector3(0.4, 0.7, 0.4).normalize() },
      },
      vertexShader: /* glsl */ `
        varying vec3 vDir;
        void main() {
          vDir = normalize(position);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uZenith;
        uniform vec3 uHorizon;
        uniform vec3 uSunGlow;
        uniform vec3 uGround;
        uniform vec3 uSunDir;
        varying vec3 vDir;

        void main() {
          vec3 d = normalize(vDir);
          float h = d.y;
          // Lower hemisphere matched to dark forest floor bounce
          vec3 col = mix(uGround, uHorizon, smoothstep(-0.35, 0.04, h));
          // Upper hemisphere atmospheric Rayleigh sky gradient
          col = mix(col, uZenith, smoothstep(0.02, 0.76, h));
          // Broad sun-stripped horizon scatter (NO hard solar disc so shadows stay crisp!)
          vec3 sunHoriz = normalize(vec3(uSunDir.x, max(uSunDir.y * 0.45, 0.05), uSunDir.z) + vec3(1e-5));
          float sunAlign = max(0.0, dot(d, sunHoriz));
          float horizonBand = exp(-abs(h - 0.06) * 5.2);
          col = mix(col, uSunGlow, pow(sunAlign, 3.0) * horizonBand * 0.45);
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    this.envScene.add(new THREE.Mesh(skyGeo, this.envSkyMat));
    this.scene.background = new THREE.Color('#52746e');

    // 6. HDR Post-Processing Pipeline:
    //    HalfFloat RenderPass -> Ortho-Safe Contact GTAO -> Half-Res Selective HDR Bloom -> AgX + Finish OutputPass
    const useComposerMsaa = renderer.capabilities.isWebGL2 && renderer.getPixelRatio() < 1.25;
    const hdrTarget = new THREE.WebGLRenderTarget(Math.max(1, width), Math.max(1, height), {
      type: THREE.HalfFloatType,
      samples: useComposerMsaa ? 2 : 0,
    });
    this.composer = new EffectComposer(renderer, hdrTarget);
    this.composer.setPixelRatio(renderer.getPixelRatio());
    this.composer.setSize(width, height);

    this.renderPass = new RenderPass(scene, camera);
    this.composer.addPass(this.renderPass);

    // Half-resolution world-space contact & crevice GTAO (ortho-safe via PERSPECTIVE_CAMERA=0, 6x faster than full-res)
    const gtaoW = Math.max(1, Math.floor(width * 0.5));
    const gtaoH = Math.max(1, Math.floor(height * 0.5));
    this.gtaoPass = new GTAOPass(scene, camera, gtaoW, gtaoH);
    this.gtaoPass.updateGtaoMaterial({
      radius: 0.34,
      distanceExponent: 1.85,
      thickness: 0.54,
      distanceFallOff: 0.85,
      scale: 1.0,
      samples: 8,
    });
    this.gtaoPass.updatePdMaterial({
      lumaPhi: 7,
      depthPhi: 2.0,
      normalPhi: 3.0,
      radius: 3.2,
      rings: 2,
      samples: 8,
    });
    this.gtaoPass.normalMaterial.side = THREE.DoubleSide;
    // CRITICAL: Exclude Sprites (lantern halos, fireflies, dust motes, smoke, hearth glow) and transparent meshes
    // (pond water, window glass, rain, ripples) from the GTAO normal/depth G-buffer so they NEVER cast dark square boxes!
    const gtaoAny = this.gtaoPass as unknown as {
      scene: THREE.Scene;
      _visibilityCache: THREE.Object3D[];
      _overrideVisibility: () => void;
    };
    gtaoAny._overrideVisibility = () => {
      const cache = gtaoAny._visibilityCache;
      gtaoAny.scene.traverse((obj: THREE.Object3D) => {
        if (!obj.visible) return;
        const anyObj = obj as unknown as {
          isPoints?: boolean;
          isLine?: boolean;
          isLine2?: boolean;
          isSprite?: boolean;
          isMesh?: boolean;
          material?: THREE.Material | THREE.Material[];
        };
        let hide = Boolean(anyObj.isPoints || anyObj.isLine || anyObj.isLine2 || anyObj.isSprite);
        if (!hide && anyObj.isMesh && anyObj.material) {
          if (Array.isArray(anyObj.material)) {
            hide = anyObj.material.every((m) => m && m.transparent);
          } else {
            hide = Boolean(anyObj.material.transparent);
          }
        }
        if (hide) {
          obj.visible = false;
          cache.push(obj);
        }
      });
    };
    this.gtaoPass.output = GTAOPass.OUTPUT.Default;
    this.gtaoPass.blendIntensity = 0.32;
    this.composer.addPass(this.gtaoPass);

    // Strictly selective HDR Bloom: threshold > 1.18 so ONLY true HDR lantern glass, embers & sun water glints bloom
    this.bloomPass = new UnrealBloomPass(
      new THREE.Vector2(Math.max(1, Math.floor(width * 0.5)), Math.max(1, Math.floor(height * 0.5))),
      0.16,
      0.46,
      1.20
    );
    this.composer.addPass(this.bloomPass);

    // Fused AgX OutputPass with gentle, non-crushing vignette
    this.outputPass = new OutputPass();
    this.outputPass.uniforms.uVigStrength = { value: 0.12 };
    this.outputPass.uniforms.uVigRadius = { value: 0.86 };
    this.outputPass.uniforms.uVigTint = { value: new THREE.Color('#121a26') };
    this.outputPass.material.fragmentShader = this.outputPass.material.fragmentShader
      .replace(
        'uniform sampler2D tDiffuse;',
        `uniform sampler2D tDiffuse;
        uniform float uVigStrength;
        uniform float uVigRadius;
        uniform vec3 uVigTint;`
      )
      .replace(
        '#endif\n\n\t\t}',
        `#endif
          float vigD = distance(vUv, vec2(0.5));
          float vigMask = smoothstep(uVigRadius, uVigRadius - 0.46, vigD);
          gl_FragColor.rgb = mix(gl_FragColor.rgb * (vec3(0.46) + uVigTint * 0.54), gl_FragColor.rgb, mix(1.0 - uVigStrength, 1.0, vigMask));
        }`
      );
    this.outputPass.material.needsUpdate = true;
    this.composer.addPass(this.outputPass);

    // Shadow map managed explicitly so swaying foliage & sun motion stay smooth without wasted updates
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.shadowMap.needsUpdate = true;
    this.renderer.info.autoReset = false;
  }

  private buildPracticalLightingRig(): void {
    const u = this.assets.unit;

    const defs: Array<{
      pos: [number, number, number];
      distance: number;
      decay: number;
      color: string;
      kind: LampKind;
      pool?: IndoorPoolId;
      zone: 'cabin' | 'outdoor';
      maxIntensity: number;
      reflectInPond?: boolean;
      phase?: number;
    }> = [
      // --- Zone A: Cozy Indoor Cabin Sanctuary Pools (spatially culled to cabin AABB) ---
      // 1. Living / bedroom warm chandelier & sconce pool
      { pos: [204, 146, -215], distance: 4.3, decay: 1.7, color: '#ffae54', kind: 'indoor', pool: 'livingBedroom', zone: 'cabin', maxIntensity: 1.55 },
      // 2. Kitchen & dining table warm lamp pool
      { pos: [232, 96, -32], distance: 3.4, decay: 1.75, color: '#ffb562', kind: 'indoor', pool: 'kitchenDining', zone: 'cabin', maxIntensity: 1.38 },
      // 3. Upstairs loft bookshelf & computer desk warm pool
      { pos: [226, 174, -365], distance: 3.4, decay: 1.7, color: '#ffb25c', kind: 'indoor', pool: 'readingDesk', zone: 'cabin', maxIntensity: 1.28 },
      // 4. Front porch / terrace warm welcoming pool (reflected faintly across pond!)
      { pos: [358, 76, 134], distance: 3.2, decay: 1.8, color: '#ffa142', kind: 'indoor', pool: 'porch', zone: 'cabin', maxIntensity: 1.08, reflectInPond: true },
      // 5. Stone fireplace flickering hearth firelight (synchronized with ManorFireplace flames & embers)
      { pos: [146, 68, -300.5], distance: 3.5, decay: 1.85, color: '#ff6c1a', kind: 'hearth', zone: 'cabin', maxIntensity: 1.62 },
      // 6. Subtle balcony fish tank underwater aqua glow
      { pos: [162, 34, 152], distance: 1.45, decay: 2.0, color: '#42c4d4', kind: 'aquarium', zone: 'cabin', maxIntensity: 0.32 },
      // 7-8. Warm Window Spill Lights (illuminating exterior cabin wall & garden behind windows at night)
      { pos: [88, 92, -195], distance: 2.6, decay: 1.85, color: '#ff9b3a', kind: 'windowSpill', pool: 'windowMain', zone: 'cabin', maxIntensity: 0.72 },
      { pos: [88, 72, -48], distance: 2.3, decay: 1.85, color: '#ff9e40', kind: 'windowSpill', pool: 'windowKitchen', zone: 'cabin', maxIntensity: 0.56 },

      // --- Zone B: Localized Outdoor Garden, Gate & Workshop Lamps (spatially culled per radius) ---
      // Gate arch lanterns pair
      { pos: [1266, 52, 240], distance: 2.9, decay: 1.8, color: '#ff9634', kind: 'outdoor', zone: 'outdoor', maxIntensity: 0.92, phase: 0.4 },
      { pos: [1352, 52, 154], distance: 2.9, decay: 1.8, color: '#ff9634', kind: 'outdoor', zone: 'outdoor', maxIntensity: 0.92, phase: 1.9 },
      // 4 garden path lanterns (pond-adjacent lamps marked reflectInPond=true!)
      { pos: [1139, 36, 107], distance: 2.55, decay: 1.85, color: '#ff9a38', kind: 'outdoor', zone: 'outdoor', maxIntensity: 0.84, phase: 1.1 },
      { pos: [924, 36, 27], distance: 2.55, decay: 1.85, color: '#ff9a38', kind: 'outdoor', zone: 'outdoor', maxIntensity: 0.84, reflectInPond: true, phase: 2.5 },
      { pos: [684, 36, 60], distance: 2.65, decay: 1.85, color: '#ff9a38', kind: 'outdoor', zone: 'outdoor', maxIntensity: 0.88, reflectInPond: true, phase: 3.7 },
      { pos: [1149, 36, -380], distance: 2.55, decay: 1.85, color: '#ff9a38', kind: 'outdoor', zone: 'outdoor', maxIntensity: 0.84, phase: 4.8 },
      // Workshop shed lamp (positioned cleanly below rafters & slightly forward so slate roof above stays dark!)
      { pos: [1185, 48, -608], distance: 2.25, decay: 2.0, color: '#ffa544', kind: 'outdoor', zone: 'outdoor', maxIntensity: 1.15, phase: 5.4 },
    ];

    for (let i = 0; i < defs.length; i++) {
      const def = defs[i];
      const baseColor = new THREE.Color(def.color);
      const slot = this.assets.localLights.registerLight({
        zone: def.zone,
        position: this.assets.point(def.pos),
        color: baseColor,
        range: def.distance,
        decay: def.decay,
        reflectInPond: def.reflectInPond,
      });
      this.lamps.push({
        slot,
        kind: def.kind,
        pool: def.pool,
        maxIntensity: def.maxIntensity,
        baseColor,
        basePos: slot.position.clone(),
        phase: def.phase ?? i * 1.37,
      });
    }

    // Subtle atmospheric lantern & indoor lamp halos (soft warm air glow around every lit fixture & hearth)
    const haloDefs: Array<{
      pos: [number, number, number];
      scale: number;
      opacity: number;
      color: string;
      kind: 'indoor' | 'outdoor' | 'hearth';
      zone: FixtureZoneId | 'hearth';
      phase: number;
    }> = [
      // Subtle, restrained warm air-scatter deep inside firebox behind the 3D flames (zero hazy circular smudge!)
      { pos: [127.5, 67, -300.5], scale: 34, opacity: 0.14, color: '#ff7a24', kind: 'hearth', zone: 'hearth', phase: 0.0 },
      // Indoor wall sconces, chandelier, pendant, dining & desk lamps (delicate, restrained warm halo)
      { pos: [141, 108, -21], scale: 42, opacity: 0.16, color: '#ffbe60', kind: 'indoor', zone: 'kitchen', phase: 0.6 }, // Kitchen task sconce
      { pos: [275, 74, -50], scale: 44, opacity: 0.17, color: '#ffbe60', kind: 'indoor', zone: 'dining', phase: 1.3 }, // Dining table lamp
      { pos: [249, 145, -24], scale: 44, opacity: 0.16, color: '#ffbe60', kind: 'indoor', zone: 'dining', phase: 2.1 }, // Fish pendant
      { pos: [128, 128, -242], scale: 40, opacity: 0.15, color: '#ffbe60', kind: 'indoor', zone: 'bedroom', phase: 2.8 }, // Bedside sconce
      { pos: [210, 219, -266], scale: 36, opacity: 0.14, color: '#ffbe60', kind: 'indoor', zone: 'living', phase: 3.4 }, // Chandelier 1
      { pos: [177, 219, -265], scale: 36, opacity: 0.14, color: '#ffbe60', kind: 'indoor', zone: 'living', phase: 4.1 }, // Chandelier 2
      { pos: [193, 219, -294], scale: 36, opacity: 0.14, color: '#ffbe60', kind: 'indoor', zone: 'living', phase: 4.7 }, // Chandelier 3
      { pos: [130, 203, -383], scale: 40, opacity: 0.15, color: '#ffbe60', kind: 'indoor', zone: 'reading', phase: 5.2 }, // Loft reading sconce
      { pos: [276, 93, -348], scale: 40, opacity: 0.15, color: '#ffc268', kind: 'indoor', zone: 'desk', phase: 5.9 }, // Computer desk lamp
      // Gate lanterns
      { pos: [1266, 48, 240], scale: 76, opacity: 0.30, color: '#ffaa44', kind: 'outdoor', zone: 'outdoor', phase: 0.4 },
      { pos: [1352, 48, 154], scale: 76, opacity: 0.30, color: '#ffaa44', kind: 'outdoor', zone: 'outdoor', phase: 1.9 },
      // 4 path lanterns
      { pos: [1139, 31, 107], scale: 70, opacity: 0.30, color: '#ffaa44', kind: 'outdoor', zone: 'outdoor', phase: 1.1 },
      { pos: [924, 31, 27], scale: 70, opacity: 0.30, color: '#ffaa44', kind: 'outdoor', zone: 'outdoor', phase: 2.5 },
      { pos: [684, 31, 60], scale: 74, opacity: 0.32, color: '#ffaa44', kind: 'outdoor', zone: 'outdoor', phase: 3.7 },
      { pos: [1149, 31, -380], scale: 70, opacity: 0.30, color: '#ffaa44', kind: 'outdoor', zone: 'outdoor', phase: 4.8 },
      // Workshop shed hanging bulb (exact diffuser center)
      { pos: [1190, 72, -643], scale: 74, opacity: 0.32, color: '#ffb250', kind: 'outdoor', zone: 'outdoor', phase: 5.4 },
    ];

    for (const h of haloDefs) {
      const mat = new THREE.SpriteMaterial({
        map: this.assets.softGlowTex,
        color: new THREE.Color(h.color),
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        depthTest: true,
      });
      const sprite = new THREE.Sprite(mat);
      sprite.position.copy(this.assets.point(h.pos));
      sprite.scale.setScalar(h.scale * u);
      sprite.visible = false;
      this.fixtureGroup.add(sprite);
      this.halos.push({
        sprite,
        mat,
        baseScale: h.scale * u,
        baseOpacity: h.opacity,
        kind: h.kind,
        zone: h.zone,
        phase: h.phase,
      });
    }
  }

  private updateSkyEnvironment(atmo: EvaluatedAtmosphere, overcast: number): void {
    const hourDelta = Math.abs(atmo.hour - this.lastEnvHour);
    const wrappedDelta = Math.min(hourDelta, 24 - hourDelta);
    const overcastDelta = Math.abs(overcast - this.lastEnvOvercast);
    if (this.envRT && wrappedDelta < 0.22 && overcastDelta < 0.12) {
      return;
    }

    this.lastEnvHour = atmo.hour;
    this.lastEnvOvercast = overcast;

    this.envSkyMat.uniforms.uZenith.value.copy(atmo.skyZenith);
    this.envSkyMat.uniforms.uHorizon.value.copy(atmo.skyHorizon);
    this.envSkyMat.uniforms.uSunGlow.value.copy(atmo.skySunGlow);
    this.envSkyMat.uniforms.uGround.value.copy(atmo.skyGround);
    this.envSkyMat.uniforms.uSunDir.value.copy(atmo.sunDir);

    const nextRT = this.pmremGen.fromScene(this.envScene, 0.04);
    if (this.envRT) {
      this.envRT.dispose();
    }
    this.envRT = nextRT;
    this.scene.environment = this.envRT.texture;
  }

  setQuality(quality: QualityLevel): void {
    const mapSize = quality === 'high' ? 2048 : quality === 'medium' ? 1536 : 1024;
    if (this.sunLight.shadow.mapSize.x !== mapSize) {
      this.sunLight.shadow.mapSize.set(mapSize, mapSize);
      this.sunLight.shadow.map?.dispose();
      this.sunLight.shadow.map = null;
    }
    this.shadowInterval = quality === 'high' ? 3 : quality === 'medium' ? 4 : 6;
    this.shadowDirty = true;
    this.postEnabled = quality !== 'low';
    this.gtaoPass.enabled = this.gtaoEnabled && quality !== 'low';
    if (quality === 'medium') {
      this.gtaoPass.updateGtaoMaterial({ samples: 6 });
      this.gtaoPass.updatePdMaterial({ samples: 6 });
    } else if (quality === 'high') {
      this.gtaoPass.updateGtaoMaterial({ samples: 8 });
      this.gtaoPass.updatePdMaterial({ samples: 8 });
    }
  }

  setGtaoEnabled(enabled: boolean): void {
    this.gtaoEnabled = enabled;
    this.gtaoPass.enabled = enabled && this.postEnabled;
  }

  markShadowDirty(): void {
    this.shadowDirty = true;
  }

  notifyResidentActivity(ev: ResidentActivityEvent): void {
    this.indoorController.onResidentActivityChanged(ev);
  }

  snapIndoorLighting(): void {
    this.pendingSnapIndoor = true;
  }

  resize(width: number, height: number): void {
    this.composer.setPixelRatio(this.renderer.getPixelRatio());
    this.composer.setSize(width, height);
    const halfW = Math.max(1, Math.floor(width * 0.5));
    const halfH = Math.max(1, Math.floor(height * 0.5));
    this.gtaoPass.setSize(halfW, halfH);
    this.bloomPass.setSize(halfW, halfH);
  }

  update(
    hourOfDay: number,
    overcast: number,
    lightningFlash: number,
    elapsedSec = 0,
    stormFog = 0,
    windStrength = 1.0,
    hearthFlickerState?: HearthFlickerState,
    dt = 1 / 60
  ): void {
    const atmo = evaluateAtmosphere(hourOfDay, overcast, lightningFlash, this.atmosphere);
    const snapIndoor = this.pendingSnapIndoor;
    this.pendingSnapIndoor = false;
    const indoor = this.indoorController.step(
      dt,
      atmo.indoorLampWeight,
      atmo.hearthWeight,
      atmo.windowGlow,
      atmo.nightFactor,
      overcast,
      snapIndoor
    );

    // 1. Update dynamic sky-synced sun-stripped PMREM environment map
    this.updateSkyEnvironment(atmo, overcast);

    // 2. Texel-snapped directional Sun / Moon position so shadows stay rock-solid without swimming
    this.currentSunDir.copy(atmo.sunDir);
    const dist = 28;
    const mapSize = Math.max(512, this.sunLight.shadow.mapSize.x);
    const texelWorld = (this.shadowHalf * 2) / mapSize;

    this.tmpLightForward.copy(this.currentSunDir);
    this.tmpLightRight.crossVectors(this.worldUp, this.tmpLightForward);
    if (this.tmpLightRight.lengthSq() < 1e-6) {
      this.tmpLightRight.set(1, 0, 0);
    } else {
      this.tmpLightRight.normalize();
    }
    this.tmpLightUp.crossVectors(this.tmpLightForward, this.tmpLightRight).normalize();

    const cx = Math.round(this.manorCenter.dot(this.tmpLightRight) / texelWorld) * texelWorld;
    const cy = Math.round(this.manorCenter.dot(this.tmpLightUp) / texelWorld) * texelWorld;
    const cz = this.manorCenter.dot(this.tmpLightForward);
    this.tmpSnapTarget
      .copy(this.tmpLightRight)
      .multiplyScalar(cx)
      .addScaledVector(this.tmpLightUp, cy)
      .addScaledVector(this.tmpLightForward, cz);

    this.sunLight.target.position.copy(this.tmpSnapTarget);
    this.sunLight.position.copy(this.tmpSnapTarget).addScaledVector(this.currentSunDir, dist);
    this.sunLight.color.copy(atmo.sunColor);
    this.sunLight.intensity = atmo.sunIntensity;
    this.sunLight.shadow.radius = atmo.shadowRadius;

    // 3. Opposite-side sky fill & Sky-to-Forest hemisphere light
    this.fillLight.color.copy(atmo.fillColor);
    this.fillLight.intensity = atmo.fillIntensity;
    this.fillLight.position
      .copy(this.manorCenter)
      .addScaledVector(this.currentSunDir, -16)
      .setY(this.manorCenter.y + 11);

    this.hemiLight.color.copy(atmo.hemiSky);
    this.hemiLight.groundColor.copy(atmo.hemiGround);
    this.hemiLight.intensity = atmo.hemiIntensity;

    if (this.scene.background instanceof THREE.Color) {
      this.scene.background.copy(atmo.bgColor);
    }

    this.scene.environmentIntensity = atmo.envIntensity;
    this.renderer.toneMappingExposure = atmo.exposure;

    // Publish public state for pond, weather & diagnostics
    this.currentSunColor.copy(atmo.sunColor);
    this.currentSkyColor.copy(atmo.hemiSky);
    this.currentSkyHorizon.copy(atmo.skyHorizon);
    this.currentSkyZenith.copy(atmo.skyZenith);
    this.currentNightFactor = atmo.nightFactor;
    this.currentDaylight = atmo.daylight;
    this.currentWarmth = atmo.warmth;

    // 4. Publish shared atmosphere, wind, dappled light, bounce & mist globals to all diorama shaders
    const g = this.assets.globals;
    g.uManorNightFactor.value = THREE.MathUtils.clamp(atmo.nightFactor + overcast * 0.25, 0, 1);
    g.uManorIndoorLightLevel.value = indoor.interiorLightLevel;
    g.uManorIsMoon.value = atmo.isMoon ? 1.0 : 0.0;
    g.uManorSunDir.value.copy(this.currentSunDir);
    g.uManorSunColor.value.copy(this.currentSunColor);
    g.uManorTime.value = elapsedSec;
    g.uManorWindStrength.value = windStrength;
    g.uManorDappleStrength.value = atmo.dappleStrength;
    g.uManorBounceColor.value.copy(atmo.bounceColor);
    g.uManorBounceIntensity.value = atmo.bounceIntensity;
    g.uManorShadowTint.value.copy(atmo.shadowTint);
    g.uManorWarmth.value = atmo.warmth;

    // Coupled aerial perspective & storm mist
    const mistStrength = Math.max(atmo.mistStrength, stormFog * 0.95);
    this.finalMistCol.copy(atmo.mistColor);
    if (stormFog > 0.02) {
      this.stormMistCol.setRGB(
        THREE.MathUtils.lerp(0.035, 0.22, atmo.daylight),
        THREE.MathUtils.lerp(0.06, 0.29, atmo.daylight),
        THREE.MathUtils.lerp(0.12, 0.36, atmo.daylight),
        THREE.LinearSRGBColorSpace
      );
      this.finalMistCol.lerp(this.stormMistCol, Math.min(1, stormFog * 3.2));
    }
    g.uManorMistColor.value.set(this.finalMistCol.r, this.finalMistCol.g, this.finalMistCol.b, mistStrength);
    g.uManorMistSunTint.value.set(
      atmo.mistSunTint.r,
      atmo.mistSunTint.g,
      atmo.mistSunTint.b,
      atmo.mistSunStrength * (1 - Math.min(1, stormFog * 3.0))
    );

    // 5. Activity-aware practical localized lamps, gentle fireplace flame/ember glow, and synchronized air halos
    const hearthFlicker = hearthFlickerState
      ? hearthFlickerState.intensity
      : 0.88 +
        0.08 * Math.sin(elapsedSec * 5.7) +
        0.05 * Math.sin(elapsedSec * 11.3 + 1.4) +
        0.03 * Math.sin(elapsedSec * 19.1 + 2.8);
    const hearthTemp = hearthFlickerState
      ? hearthFlickerState.colorTemp
      : clamp01((hearthFlicker - 0.8) * 3.5);
    // Active firelight blooms at dusk/night/rain while staying gentle in clear daylight;
    // when sleeping (indoor.hearthFlame === 0), only a calm, low-intensity deep-ember pulse remains.
    const ambientHearthLightScale = THREE.MathUtils.lerp(0.18, 1.0, atmo.hearthWeight);
    const effectiveFlameLight = indoor.hearthFlame * ambientHearthLightScale;
    const effectiveEmberLight = indoor.hearthEmbers * ambientHearthLightScale * 0.16;
    const effectiveHearthWeight = Math.max(effectiveFlameLight, effectiveEmberLight);
    const flameColorRatio = THREE.MathUtils.smoothstep(indoor.hearthFlame, 0.04, 0.35);

    const z = indoor.zones;
    const outdoorWindowGate = Math.max(atmo.outdoorLampWeight, atmo.nightFactor);

    for (const entry of this.lamps) {
      let intensity = 0;
      if (entry.kind === 'indoor') {
        let poolWeight = 0;
        if (entry.pool === 'livingBedroom') {
          poolWeight = Math.max(z.living, z.bedroom * 0.72);
        } else if (entry.pool === 'kitchenDining') {
          poolWeight = Math.max(z.kitchen, z.dining);
        } else if (entry.pool === 'readingDesk') {
          poolWeight = Math.max(z.reading, z.desk);
        } else if (entry.pool === 'porch') {
          poolWeight = z.porch;
        }
        intensity = entry.maxIntensity * poolWeight;
      } else if (entry.kind === 'outdoor') {
        // Outdoor garden, gate & workshop lamps remain completely independent of sleeping state!
        const breathe = 0.975 + 0.025 * Math.sin(elapsedSec * 1.9 + entry.phase);
        intensity = entry.maxIntensity * atmo.outdoorLampWeight * breathe;
      } else if (entry.kind === 'windowSpill') {
        // Window spill onto exterior wall follows the illumination of the rooms directly behind each window
        const winWeight = entry.pool === 'windowKitchen' ? indoor.windowKitchen : indoor.windowTall;
        intensity = entry.maxIntensity * winWeight * outdoorWindowGate;
      } else if (entry.kind === 'hearth') {
        intensity = entry.maxIntensity * effectiveHearthWeight * hearthFlicker;
        this.tmpHearthColor
          .copy(this.hearthEmberCol)
          .lerp(this.hearthWarmA, flameColorRatio)
          .lerp(this.hearthWarmB, hearthTemp * flameColorRatio);
        entry.slot.color.copy(this.tmpHearthColor);
        if (hearthFlickerState) {
          entry.slot.position.set(
            entry.basePos.x + hearthFlickerState.offsetX,
            entry.basePos.y + hearthFlickerState.offsetY,
            entry.basePos.z + hearthFlickerState.offsetZ
          );
        }
      } else if (entry.kind === 'aquarium') {
        intensity = entry.maxIntensity * indoor.aquarium;
      }
      entry.slot.intensity = intensity;
      entry.slot.active = intensity > 0.022;
    }
    const committed = this.assets.localLights.commit();
    this.activeLocalLights = committed.activeCount;
    this.activeCabinLights = committed.cabinActive;
    this.activeOutdoorLights = committed.outdoorActive;

    for (const h of this.halos) {
      const weight =
        h.zone === 'hearth'
          ? effectiveHearthWeight
          : h.zone === 'outdoor'
            ? atmo.outdoorLampWeight
            : (z[h.zone] ?? 0);
      const pulse =
        h.kind === 'hearth'
          ? hearthFlicker
          : 0.94 + 0.06 * Math.sin(elapsedSec * 2.2 + h.phase);
      const op = h.baseOpacity * weight * pulse;
      h.mat.opacity = op;
      h.sprite.visible = op > 0.012;
      if (h.sprite.visible) {
        h.sprite.scale.setScalar(h.baseScale * (h.kind === 'hearth' ? 0.92 + 0.14 * pulse : 0.96 + 0.06 * pulse));
      }
    }

    // 6. Synchronized per-zone emissive fixtures, monitor screen, & illuminated cabin windows
    this.scaledIndoorZones.kitchen = z.kitchen * 0.95;
    this.scaledIndoorZones.dining = z.dining * 0.95;
    this.scaledIndoorZones.bedroom = z.bedroom * 0.95;
    this.scaledIndoorZones.living = z.living * 0.95;
    this.scaledIndoorZones.reading = z.reading * 0.95;
    this.scaledIndoorZones.desk = z.desk * 0.95;
    this.scaledIndoorZones.porch = z.porch * 0.95;

    this.assets.setZoneNightGlow(atmo.outdoorLampWeight * 0.95, this.scaledIndoorZones);
    this.assets.setMonitorGlow(indoor.monitor);
    this.assets.setZoneWindowGlow(
      indoor.windowAttic,
      indoor.windowTall,
      indoor.windowKitchen,
      atmo.skyHorizon,
      atmo.nightFactor
    );

    // 7. Restrained Contact GTAO, Selective HDR Bloom & Vignette Finish
    this.gtaoPass.enabled = this.gtaoEnabled && this.postEnabled;
    this.gtaoPass.blendIntensity = THREE.MathUtils.lerp(0.32, 0.24, atmo.nightFactor);

    const lampGlowMax = Math.max(atmo.outdoorLampWeight, indoor.interiorLightLevel * 0.85, effectiveHearthWeight * 0.8);
    this.bloomPass.strength = THREE.MathUtils.lerp(0.11, 0.24, lampGlowMax);
    this.bloomPass.threshold = THREE.MathUtils.lerp(1.26, 1.06, lampGlowMax);

    this.outputPass.uniforms.uVigStrength.value = atmo.vigStrength;
    this.outputPass.uniforms.uVigTint.value.copy(atmo.vigTint);

    if (this.lastShadowSunDir.distanceToSquared(this.currentSunDir) > 1e-6) {
      this.lastShadowSunDir.copy(this.currentSunDir);
      this.shadowDirty = true;
    }
  }

  setCamera(camera: THREE.Camera): void {
    if (this.renderPass.camera === camera && this.gtaoPass.camera === camera) return;
    this.renderPass.camera = camera;
    this.gtaoPass.camera = camera;
    const isPersp = (camera as THREE.PerspectiveCamera).isPerspectiveCamera ? 1 : 0;
    if (this.gtaoPass.gtaoMaterial.defines.PERSPECTIVE_CAMERA !== isPersp) {
      this.gtaoPass.gtaoMaterial.defines.PERSPECTIVE_CAMERA = isPersp;
      this.gtaoPass.gtaoMaterial.needsUpdate = true;
    }
  }

  render(scene: THREE.Scene, camera: THREE.Camera): void {
    this.setCamera(camera);
    this.renderer.info.reset();
    if (this.shadowDirty || this.shadowFrameCounter % this.shadowInterval === 0) {
      this.renderer.shadowMap.needsUpdate = true;
      this.shadowDirty = false;
    }
    this.shadowFrameCounter++;
    if (this.postEnabled) {
      this.composer.render();
    } else {
      this.renderer.render(scene, camera);
    }
    this.lastDrawCalls = this.renderer.info.render.calls;
    this.lastTriangles = this.renderer.info.render.triangles;
  }

  dispose(): void {
    this.envRT?.dispose();
    this.pmremGen.dispose();
    this.envSkyMat.dispose();
    for (const h of this.halos) {
      h.mat.dispose();
    }
    this.gtaoPass.dispose();
    this.composer.dispose();
  }
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}
