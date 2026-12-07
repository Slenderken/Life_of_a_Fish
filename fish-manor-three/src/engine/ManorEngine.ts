import * as THREE from 'three';
import { LightingMode, QualityLevel, RainLevel, RoofVisibilityMode, WorldSnapshot } from '../types/world';
import { EstateAssets } from '../world/EstateAssets';
import { CabinRoofController, RoofStateSnapshot } from '../world/CabinRoofController';
import { ManorRoutes } from '../world/ManorRoutes';
import { CottageFlowerPot, FlowerSpecies } from '../world/CottageFlowerPot';
import { ManorResident } from '../character/ManorResident';
import { ManorActivityScenery } from '../world/ManorActivityScenery';
import { buildRehearsalPreset, RehearsalPreset } from '../world/ManorRehearsal';
import { LightingAndPost } from '../environment/LightingAndPost';
import { RainAndAmbientSystem } from '../environment/RainAndAmbientSystem';
import { WillowmerePond } from '../world/WillowmerePond';
import { ManorFireplace } from '../world/ManorFireplace';
import { SurroundingForest } from '../world/SurroundingForest';
import { WoodChoppingStation } from '../world/WoodChoppingStation';

export type CameraExperienceMode = 'menu' | 'entering' | 'gameplay';

export interface MenuCameraConfig {
  position: [number, number, number];
  target: [number, number, number];
  fov: number;
}

export interface EngineCallbacks {
  onLoadProgress?: (pct: number, label: string) => void;
  onClockTick?: (hkHour: number, hkDateStr: string, phaseLabel: string) => void;
  onRehearsalChange?: (preset: RehearsalPreset | null) => void;
  onPondFishAte?: (fishIds: number[], source: 'player' | 'ai') => void;
  onPondPierClicked?: () => void;
  onPondWaterFed?: (localPoint: [number, number]) => void;
  onVisitorClicked?: (name: string) => void;
  onCameraModeChange?: (mode: CameraExperienceMode) => void;
  onRoofModeChange?: (mode: RoofVisibilityMode) => void;
}

export interface EngineDiagnostics {
  ready: boolean;
  fps: number;
  drawCalls: number;
  triangles: number;
  geometries: number;
  textures: number;
  quality: QualityLevel;
  lightingMode: LightingMode;
  hourOfDay: number;
  weather: RainLevel;
  postEnabled: boolean;
  rehearsal: string | null;
  residentAnchorDesc: string;
  residentPhase: string;
  residentWorldPos: [number, number, number];
  cameraZoom: number;
  activeLocalLights: number;
  activeCabinLights: number;
  activeOutdoorLights: number;
  activeLightingZones: string[];
  isSleeping: boolean;
  roofMode: RoofVisibilityMode;
  roofEffectiveMode: RoofVisibilityMode;
  roofVisible: boolean;
  roofAlpha: number;
  residentIndoors: boolean;
}

const LIGHTING_PRESET_HOURS: Record<Exclude<LightingMode, 'live'>, number> = {
  dawn: 7.0,
  day: 13.5,
  dusk: 17.4,
  night: 22.5,
};

function getHongKongClock(unixSeconds: number): {
  hourFloat: number;
  timeText: string;
  dateText: string;
  phaseLabel: string;
} {
  // Shift by UTC+8 and read via UTC accessors for timezone-independent Hong Kong clock
  const hkMs = (unixSeconds + 8 * 3600) * 1000;
  const d = new Date(hkMs);
  const hh = d.getUTCHours();
  const mm = d.getUTCMinutes();
  const ss = d.getUTCSeconds();
  const month = d.getUTCMonth() + 1;
  const day = d.getUTCDate();
  const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  const wd = weekdays[d.getUTCDay()];
  const pad = (n: number) => String(n).padStart(2, '0');
  const hourFloat = hh + mm / 60 + ss / 3600;

  let phaseLabel = '深夜';
  if (hourFloat >= 5.2 && hourFloat < 7.5) phaseLabel = '清晨';
  else if (hourFloat >= 7.5 && hourFloat < 11.5) phaseLabel = '上午';
  else if (hourFloat >= 11.5 && hourFloat < 14.0) phaseLabel = '正午';
  else if (hourFloat >= 14.0 && hourFloat < 17.0) phaseLabel = '午后';
  else if (hourFloat >= 17.0 && hourFloat < 19.3) phaseLabel = '黄昏';
  else if (hourFloat >= 19.3 && hourFloat < 22.5) phaseLabel = '入夜';

  return {
    hourFloat,
    timeText: `${pad(hh)}:${pad(mm)}`,
    dateText: `${month}月${day}日 ${wd}`,
    phaseLabel,
  };
}

/**
 * Main Three.js Engine orchestrating the authoritative Unity manor assets,
 * exact SE orthographic camera, character skeleton/choreography, lighting/post,
 * weather/ripples/wetness, and diagnostic verification API.
 */
export class ManorEngine {
  readonly container: HTMLElement;
  readonly renderer: THREE.WebGLRenderer;
  readonly scene: THREE.Scene;
  readonly camera: THREE.OrthographicCamera;
  readonly menuCamera: THREE.PerspectiveCamera;

  assets!: EstateAssets;
  routes!: ManorRoutes;
  resident!: ManorResident;
  scenery!: ManorActivityScenery;
  pond!: WillowmerePond;
  fireplace!: ManorFireplace;
  choppingStation!: WoodChoppingStation;
  forest!: SurroundingForest;
  roof!: CabinRoofController;
  lighting!: LightingAndPost;
  weather!: RainAndAmbientSystem;

  ready = false;
  quality: QualityLevel = 'high';
  lightingMode: LightingMode = 'live';
  weatherOverride: RainLevel | null = null;
  followResident = false;
  activeRehearsal: RehearsalPreset | null = null;
  furnishingInput: {
    carrying: () => boolean;
    pointer: (event: PointerEvent, click: boolean) => void;
    leave: () => void;
    frame: () => void;
  } | null = null;

  private readonly callbacks: EngineCallbacks;
  private readonly worldRoot = new THREE.Group();
  private readonly flowerpots = new Map<string, CottageFlowerPot>();
  private detailsRoot: THREE.Object3D | null = null;
  private gardenGate: { leaf: THREE.Object3D; closed: number; swing: number }[] = [];
  private gateCenter = new THREE.Vector3();
  private gateOpen = 0;

  // Exact Unity SE orthographic camera parameters from Layout.json["camera"]
  private overviewHalfHeight = 5.7687;
  private readonly defaultCenter = new THREE.Vector3(8.0, 0.4, -3.8);
  private readonly viewingDirection = new THREE.Vector3(-0.61237, -0.5, -0.61237).normalize();
  private readonly cameraUp = new THREE.Vector3(-0.35355, 0.86603, -0.35355).normalize();
  private readonly camRight = new THREE.Vector3();
  private readonly camScreenUp = new THREE.Vector3();
  private camDistance = 62.0;

  private currentCenter = new THREE.Vector3(8.0, 0.4, -3.8);
  private targetCenter = new THREE.Vector3(8.0, 0.4, -3.8);
  private currentZoom = 1.0;
  private targetZoom = 1.0;
  private focusHalfHeight: number | null = null;

  // Main menu composed perspective camera (red circle inside estate entrance, SE of pond, looking WNW toward cottage)
  private _cameraMode: CameraExperienceMode = 'menu';
  private menuCamConfig: MenuCameraConfig = {
    position: [12.05, 1.72, 4.05],
    target: [4.1, 0.92, -0.35],
    fov: 43,
  };
  private transitionElapsed = 0;
  private transitionDuration = 2.6;
  private readonly activeLookTarget = new THREE.Vector3(3.8, 1.08, -0.35);
  private readonly activeViewDir = new THREE.Vector3(-0.88, -0.05, -0.47).normalize();
  private readonly tmpCraneDir = new THREE.Vector3();
  private readonly tmpCranePos = new THREE.Vector3();
  private readonly tmpCraneTarget = new THREE.Vector3();
  private readonly tmpMenuPos = new THREE.Vector3();
  private readonly tmpMenuTarget = new THREE.Vector3();
  private readonly tmpMenuDir = new THREE.Vector3();
  private readonly worldUpVec = new THREE.Vector3(0, 1, 0);

  // Pointer drag state for bounded SE-plane pan
  private isDragging = false;
  private dragStartX = 0;
  private dragStartY = 0;
  private dragStartCenter = new THREE.Vector3();

  // Authoritative server clock synchronization
  private serverUnixTime = Date.now() / 1000;
  private serverSyncPerf = performance.now() * 0.001;
  private rehearsalStartPerf = 0;
  private rehearsalFixedTime: number | null = null;
  private lastSnapshot: WorldSnapshot | null = null;

  private rafId = 0;
  private lastFramePerf = performance.now() * 0.001;
  private elapsedSec = 0;
  private fpsAvg = 60;
  private lastClockEmitSec = -1;
  private currentHourOfDay = 14.0;
  private serverWeatherCode = 'clear';

  constructor(container: HTMLElement, callbacks: EngineCallbacks = {}) {
    this.container = container;
    this.callbacks = callbacks;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#58706a');
    this.worldRoot.name = 'ManorWorldRoot';
    this.scene.add(this.worldRoot);

    const w = Math.max(container.clientWidth, 1);
    const h = Math.max(container.clientHeight, 1);
    const aspect = w / h;
    this.camera = new THREE.OrthographicCamera(
      -this.overviewHalfHeight * aspect,
      this.overviewHalfHeight * aspect,
      this.overviewHalfHeight,
      -this.overviewHalfHeight,
      10,
      240
    );
    this.menuCamera = new THREE.PerspectiveCamera(this.menuCamConfig.fov, aspect, 0.12, 240);

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: false, // Photo mode renders synchronously before toDataURL; avoids full backbuffer copy every frame
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    this.renderer.setSize(w, h);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.AgXToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(this.renderer.domElement);

    this.bindInputEvents();
    window.addEventListener('resize', this.onResize);
  }

  async init(): Promise<void> {
    this.assets = await EstateAssets.loadAll(this.renderer, this.callbacks.onLoadProgress);
    this.callbacks.onLoadProgress?.(97, '正在组装庄园光影与天气系统…');

    // Instantiate authoritative Unity Estate & Details models
    const estate = this.assets.instantiateModel('Estate', this.worldRoot);
    this.forest = new SurroundingForest(estate, this.assets);
    this.worldRoot.add(this.forest.group);
    const details = this.assets.instantiateModel('Details', this.worldRoot);
    this.gateCenter.copy(this.assets.point([1308, 0, 196]));
    for (const [name, swing] of [['Left_gate_leaf', -Math.PI * .54], ['Right_gate_leaf', Math.PI * .54]] as const) {
      const leaf = estate.getObjectByName(name);
      if (leaf) this.gardenGate.push({ leaf, closed: leaf.rotation.y, swing });
    }
    this.detailsRoot = details;

    // Calibrate exact Unity SE orthographic camera from Layout.json["camera"]
    const camDef = this.assets.layout.camera;
    const u = this.assets.unit;
    this.overviewHalfHeight = (camDef.height * u) / 2;
    this.viewingDirection.copy(this.assets.direction(camDef.forward)).normalize();
    this.cameraUp.copy(this.assets.direction(camDef.up)).normalize();
    this.camDistance = 6200 * u;

    const camPos = this.assets.point(camDef.position);
    this.defaultCenter.copy(camPos).addScaledVector(this.viewingDirection, this.camDistance);
    this.currentCenter.copy(this.defaultCenter);
    this.targetCenter.copy(this.defaultCenter);

    this.camRight.crossVectors(this.viewingDirection, this.cameraUp).normalize();
    this.camScreenUp.crossVectors(this.camRight, this.viewingDirection).normalize();

    this.camera.near = 600 * u;
    this.camera.far = 24000 * u;
    this.camera.up.copy(this.cameraUp);
    this.applyCameraTransform();

    // Routes, Resident (Whale.glb + 51 clips), Interactive Scenery (Swing, Rocket, Tank, Props, Grid, Visitor)
    const flowerSpecies: FlowerSpecies[] = ['daisy', 'calendula', 'lavender'];
    for (const species of flowerSpecies) {
      const id = `flower_${species}`;
      const pot = new CottageFlowerPot(species, id);
      pot.root.position.copy(this.assets.point(this.assets.layout.placements[id]));
      pot.root.scale.setScalar(22 * u);
      this.worldRoot.add(pot.root);
      this.flowerpots.set(id, pot);
    }

    this.routes = new ManorRoutes(this.assets);
    this.resident = new ManorResident(this.assets, this.routes, this.worldRoot);
    this.scenery = new ManorActivityScenery(this.assets, this.worldRoot, this.routes);

    // Lighting, PMREM IBL, 22 Layout.json warm lamps, HalfFloat HDR EffectComposer
    const w = Math.max(this.container.clientWidth, 1);
    const h = Math.max(this.container.clientHeight, 1);
    this.lighting = new LightingAndPost(
      this.scene,
      this.camera,
      this.renderer,
      this.assets,
      this.defaultCenter,
      w,
      h
    );
    this.resident.setActivityStateListener((ev) => {
      this.lighting.notifyResidentActivity(ev);
    });

    // Willowmere Pond module (replaces legacy pond & dock while sharing scene/renderer/camera/lighting)
    this.pond = new WillowmerePond(this.renderer, this.assets.globals, this.assets.localLights, {
      onFishAte: (fishIds, source) => this.callbacks.onPondFishAte?.(fishIds, source),
      onPierClicked: () => this.callbacks.onPondPierClicked?.(),
      onWaterFed: (pt) => this.callbacks.onPondWaterFed?.(pt),
    });
    this.worldRoot.add(this.pond.group);

    // Cozy procedural wood-burning fireplace & hand-stacked hearthside firewood pile
    this.fireplace = new ManorFireplace(this.assets, this.renderer);
    this.worldRoot.add(this.fireplace.group);
    this.scenery.setFirewoodCountListener((count) => this.fireplace.setFirewoodCount(count));

    // Stylized low-poly interactive wood-chopping station replacing the legacy static workshop stump
    this.choppingStation = new WoodChoppingStation(
      this.routes.at('chopping_block'),
      this.routes.facing('chopping_block'),
      this.resident.characterScale
    );
    this.worldRoot.add(this.choppingStation.root);

    // Upgrade porch fish tank with Willowmere Pond's translucent water shader, caustics bed, and pond fish
    this.scenery.attachPondStyleToTank(
      this.pond.getSharedWaterUniforms(),
      this.pond.getSharedFishGeometries()
    );

    // Wire live Willowmere Pond + Swing.glb bridges into ManorResident's procedural everyday animations
    const dockAt = this.routes.at('dock');
    const dockFacing = this.routes.facing('dock').normalize();
    const bobberRest = dockAt.clone().addScaledVector(dockFacing, 0.96);
    bobberRest.y = -0.014;
    const pondCenter = this.pond.getWorldPondBounds().getCenter(new THREE.Vector3());
    pondCenter.y = -0.04;

    this.resident.setSceneBridges(
      {
        waterY: -0.014,
        pondCenter,
        bobberRest,
        getFishWorldPositions: () => this.pond.getWorldFishPositions(),
        onScatterFeed: (palmWorld) => {
          this.pond.scatterFeedFromWorldPoint(palmWorld, 'ai');
        },
        onWaterRipple: (worldPos, radius, strength) => {
          this.pond.addWorldRipple(worldPos, radius, strength);
        },
      },
      (active, elapsed, duration) => this.scenery.updateAndGetSwingFrame(active, elapsed, duration),
      this.choppingStation.getBridge()
    );

    // Rain, Eave Drips, Shelter Cutaway, Pond/Ground Ripples, Wetness, Chimney Smoke, Butterflies, Fireflies
    this.weather = new RainAndAmbientSystem(this.assets, estate, this.defaultCenter, this.viewingDirection, {
      pond: this.pond.getWorldPondBounds(),
      dock: this.pond.getWorldPierBounds(),
    });
    this.worldRoot.add(this.weather.group);

    // Restored original cottage roof + matching near-side exterior walls aligned 1:1 with CabinSurfaces
    const cabinSurfaces = estate.getObjectByName('CabinSurfaces') ?? estate;
    this.roof = new CabinRoofController(this.assets, cabinSurfaces, this.worldRoot);

    // Static geometry batching after RainAndAmbientSystem finishes measuring shelter bounds:
    // merges ~1,040 static meshes across Estate + Details down to ~25 draw calls!
    this.assets.batchStaticRoot(estate);
    this.assets.batchStaticRoot(details);

    this.applyUrlVerificationParams();

    // Initial tick & lighting
    this.resident.tick(0);
    this.scenery.tick(0, this.resident);
    this.roof.snapToResident(this.resident.focusWorldPosition);
    this.lighting.snapIndoorLighting();
    this.lighting.update(
      this.currentHourOfDay,
      this.weather.overcast,
      this.weather.lightningFlash,
      0,
      this.weather.stormFog,
      this.weather.windStrength,
      undefined,
      0
    );
    const initIndoor = this.lighting.indoorController.state;
    const initFlicker = this.fireplace.update(
      0,
      initIndoor.hearthFlame,
      this.lighting.currentDaylight,
      initIndoor.hearthEmbers
    );
    this.lighting.update(
      this.currentHourOfDay,
      this.weather.overcast,
      this.weather.lightningFlash,
      0,
      this.weather.stormFog,
      this.weather.windStrength,
      initFlicker,
      0
    );

    this.ready = true;
    this.callbacks.onLoadProgress?.(100, '庄园已就绪');
    this.exposeGlobalDebugHandle();

    this.lastFramePerf = performance.now() * 0.001;
    this.rafId = requestAnimationFrame(this.loop);
  }

  private applyUrlVerificationParams(): void {
    const params = new URLSearchParams(window.location.search);

    const lightingParam = params.get('lighting');
    if (lightingParam && ['live', 'dawn', 'day', 'dusk', 'night'].includes(lightingParam)) {
      this.lightingMode = lightingParam as LightingMode;
      if (this.lightingMode !== 'live') {
        this.currentHourOfDay = LIGHTING_PRESET_HOURS[this.lightingMode];
      }
    }

    const hourParam = params.get('hour');
    if (hourParam !== null && !Number.isNaN(Number(hourParam))) {
      this.lightingMode = 'day';
      this.currentHourOfDay = Number(hourParam);
    }

    const weatherParam = params.get('weather');
    if (weatherParam && ['clear', 'light_rain', 'rain', 'storm'].includes(weatherParam)) {
      const level = RainAndAmbientSystem.parseWeatherCode(weatherParam);
      this.weatherOverride = level;
      this.weather.setWeatherCode(level);
      const isNight = this.currentHourOfDay < 6 || this.currentHourOfDay >= 19.5;
      this.weather.snapToTarget(isNight ? 0 : 1, 14.2);
    }

    const postParam = params.get('post');
    if (postParam === '0' || postParam === 'false') {
      this.lighting.postEnabled = false;
    }

    const qualParam = params.get('quality');
    if (qualParam && ['low', 'medium', 'high'].includes(qualParam)) {
      this.setQuality(qualParam as QualityLevel);
    }

    const rehearsalParam = params.get('rehearsal');
    if (rehearsalParam !== null && !Number.isNaN(Number(rehearsalParam))) {
      const fixedTime = params.get('rehearsalTime');
      this.startRehearsal(
        Number(rehearsalParam),
        fixedTime !== null && !Number.isNaN(Number(fixedTime)) ? Number(fixedTime) : null
      );
    }

    const previewParam = params.get('preview');
    if (
      previewParam &&
      ['watch', 'feed', 'fish_wait', 'catch', 'carry_fish', 'swing', 'chop', 'tank', 'write', 'sleep', 'wake'].includes(previewParam)
    ) {
      const fixedTime = params.get('previewTime');
      this.startEverydayPreview(
        previewParam as 'watch' | 'feed' | 'fish_wait' | 'catch' | 'carry_fish' | 'swing' | 'chop' | 'tank' | 'write' | 'sleep' | 'wake',
        fixedTime !== null && !Number.isNaN(Number(fixedTime)) ? Number(fixedTime) : null
      );
    }

    const zoomParam = params.get('zoom');
    if (zoomParam !== null && !Number.isNaN(Number(zoomParam))) {
      this.targetZoom = THREE.MathUtils.clamp(Number(zoomParam), 0.35, this.getMaxZoomOut());
      this.currentZoom = this.targetZoom;
    }

    const focusParam = params.get('focus');
    if (focusParam === 'fireplace') {
      const halfH = params.get('halfH');
      this.focusFireplace(halfH !== null && !Number.isNaN(Number(halfH)) ? Number(halfH) : 0.72);
    } else if (focusParam === 'firebox') {
      this.focusFireplace(0.42, [1.28, 0.72, -3.01]);
    } else if (focusParam === 'firewood') {
      this.focusFireplace(0.38, [1.28, 0.58, -3.45]);
    } else if (focusParam === 'cabin') {
      this.focusPoint(new THREE.Vector3(220, 120, -180), 420);
    } else if (focusParam === 'overview') {
      this.resetOverview();
    }

    const menuParam = params.get('menu');
    if (menuParam === '1' || menuParam === 'true') {
      this._cameraMode = 'menu';
    } else if (
      menuParam === '0' ||
      menuParam === 'false' ||
      focusParam !== null ||
      rehearsalParam !== null ||
      previewParam !== null ||
      params.get('panel') !== null
    ) {
      this._cameraMode = 'gameplay';
    } else {
      this._cameraMode = 'menu';
      this.roof?.pushOverride('main-menu', 'show', true);
    }
    this.applyCameraTransform();

    const roofParam = params.get('roof');
    if (roofParam === 'auto' || roofParam === 'show' || roofParam === 'hide') {
      this.roof?.setMode(roofParam, true);
    }

    const raincoatParam = params.get('raincoat');
    if (raincoatParam === '0' || raincoatParam === 'false') {
      this.resident.setRaincoatVisible(false);
    }
    const hoodParam = params.get('hood');
    if (hoodParam === 'up' || hoodParam === '1' || hoodParam === 'true') {
      this.resident.setRaincoatHoodUp(true);
    } else if (hoodParam === 'down' || hoodParam === '0' || hoodParam === 'false') {
      this.resident.setRaincoatHoodUp(false);
    }
  }

  applySnapshot(snapshot: WorldSnapshot, resetPose = false): void {
    const newWorld = !this.lastSnapshot || this.lastSnapshot.world_id !== snapshot.world_id;
    this.lastSnapshot = snapshot;
    if (typeof snapshot.game_time === 'number' && Number.isFinite(snapshot.game_time)) {
      this.serverUnixTime = snapshot.game_time;
      this.serverSyncPerf = performance.now() * 0.001;
    }

    this.serverWeatherCode = snapshot.life?.autonomy?.weather || 'clear';
    if (!this.weatherOverride) {
      this.weather.setWeatherCode(this.serverWeatherCode);
    }

    if (!this.activeRehearsal) {
      this.resident.show(snapshot, resetPose);
      this.scenery.show(snapshot);
    }
    for (const [id, pot] of this.flowerpots) {
      pot.sync(snapshot.life?.manor?.flowerpots?.[id], snapshot.game_time ?? this.getAuthoritativeNow(), newWorld);
    }
    this.pond?.syncFromBackend(snapshot.life?.pond);
    this.lighting?.markShadowDirty();
  }

  getAuthoritativeNow(): number {
    const elapsedSinceSync = Math.max(0, performance.now() * 0.001 - this.serverSyncPerf);
    return this.serverUnixTime + elapsedSinceSync;
  }

  setQuality(level: QualityLevel): void {
    this.quality = level;
    const maxDpr = level === 'high' ? 1.5 : level === 'medium' ? 1.25 : 1;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, maxDpr));
    this.lighting.setQuality(level);
    this.weather.setQuality(level);
    this.pond?.setQuality(level);
    this.fireplace?.setQuality(level);
    this.forest?.setQuality(level);
    this.onResize();
  }

  setLightingMode(mode: LightingMode): void {
    this.lightingMode = mode;
    if (mode !== 'live') {
      this.currentHourOfDay = LIGHTING_PRESET_HOURS[mode];
    }
    this.lighting?.markShadowDirty();
  }

  setWeatherOverride(level: RainLevel | null): void {
    this.weatherOverride = level;
    if (level === null) {
      this.weather.setWeatherCode(this.serverWeatherCode);
    } else {
      this.weather.setWeatherCode(level);
    }
  }

  setPostEnabled(enabled: boolean): void {
    this.lighting.postEnabled = enabled;
  }

  get cameraMode(): CameraExperienceMode {
    return this._cameraMode;
  }

  get activeCamera(): THREE.OrthographicCamera | THREE.PerspectiveCamera {
    return this._cameraMode === 'gameplay' ? this.camera : this.menuCamera;
  }

  getMenuCameraConfig(): MenuCameraConfig {
    return {
      position: [...this.menuCamConfig.position],
      target: [...this.menuCamConfig.target],
      fov: this.menuCamConfig.fov,
    };
  }

  setMenuCameraConfig(partial: Partial<MenuCameraConfig>): void {
    if (partial.position) this.menuCamConfig.position = [...partial.position];
    if (partial.target) this.menuCamConfig.target = [...partial.target];
    if (typeof partial.fov === 'number' && Number.isFinite(partial.fov)) {
      this.menuCamConfig.fov = THREE.MathUtils.clamp(partial.fov, 18, 75);
    }
    this.applyCameraTransform();
  }

  /**
   * Starts the continuous cinematic crane shot from the composed main-menu
   * perspective viewpoint up and back into the default gameplay orthographic view.
   */
  enterGameplayFromMenu(durationSec = 2.6): void {
    if (this._cameraMode !== 'menu') return;
    this.followResident = false;
    this.focusHalfHeight = null;
    this.targetCenter.copy(this.defaultCenter);
    this.currentCenter.copy(this.defaultCenter);
    this.targetZoom = 1.0;
    this.currentZoom = 1.0;
    this.transitionDuration = Math.max(0.4, durationSec);
    this.transitionElapsed = 0;
    this._cameraMode = 'entering';
    this.callbacks.onCameraModeChange?.('entering');
  }

  returnToMainMenu(): void {
    this.followResident = false;
    this.focusHalfHeight = null;
    this.transitionElapsed = 0;
    this._cameraMode = 'menu';
    this.roof?.pushOverride('main-menu', 'show');
    this.lighting?.markShadowDirty();
    this.applyCameraTransform();
    this.callbacks.onCameraModeChange?.('menu');
  }

  getRoofMode(): RoofVisibilityMode {
    return this.roof ? this.roof.mode : 'auto';
  }

  getEffectiveRoofMode(): RoofVisibilityMode {
    return this.roof ? this.roof.effectiveMode : 'auto';
  }

  setRoofMode(mode: RoofVisibilityMode, snap = false): void {
    if (!this.roof) return;
    this.roof.setMode(mode, snap);
    this.lighting?.markShadowDirty();
    this.callbacks.onRoofModeChange?.(mode);
  }

  cycleRoofMode(): RoofVisibilityMode {
    if (!this.roof) return 'auto';
    const next = this.roof.cycleMode();
    this.lighting?.markShadowDirty();
    this.callbacks.onRoofModeChange?.(next);
    return next;
  }

  pushRoofOverride(key: string, mode: RoofVisibilityMode, snap = false): void {
    if (!this.roof) return;
    this.roof.pushOverride(key, mode, snap);
    this.lighting?.markShadowDirty();
  }

  popRoofOverride(key: string, snap = false): void {
    if (!this.roof) return;
    this.roof.popOverride(key, snap);
    this.lighting?.markShadowDirty();
  }

  getRoofState(): RoofStateSnapshot {
    return this.roof
      ? this.roof.getState()
      : { mode: 'auto', effectiveMode: 'auto', isIndoors: false, alpha: 1, visible: true, overrides: [] };
  }

  setFollowResident(follow: boolean): void {
    this.followResident = follow;
    if (follow && this.activeRehearsal) {
      this.stopRehearsal();
    }
  }

  resetOverview(): void {
    this.followResident = false;
    this.focusHalfHeight = null;
    this.targetCenter.copy(this.defaultCenter);
    this.targetZoom = 1.0;
  }

  focusFireplace(halfHeight = 0.72, center: [number, number, number] = [1.34, 0.72, -3.14]): void {
    this.followResident = false;
    this.focusHalfHeight = halfHeight;
    this.targetCenter.set(center[0], center[1], center[2]);
    this.currentCenter.set(center[0], center[1], center[2]);
    this.applyCameraTransform();
  }

  /**
   * Maximum allowed ortho zoom-out multiplier so the fenced estate (~16.62w x 10.10h)
   * always occupies at least 80% of the viewport on desktop screens while still fitting
   * comfortably on narrower portrait mobile screens.
   */
  getMaxZoomOut(): number {
    const w = Math.max(this.container.clientWidth, 1);
    const h = Math.max(this.container.clientHeight, 1);
    const aspect = w / h;
    const denom = 0.8 * 2 * this.overviewHalfHeight;
    const maxForWidth = 16.617 / (denom * aspect);
    const maxForHeight = 10.097 / denom;
    if (aspect < 1.2) {
      return THREE.MathUtils.clamp(maxForWidth, 1.0, 2.4);
    }
    return THREE.MathUtils.clamp(Math.min(maxForWidth, maxForHeight), 1.0, 1.12);
  }

  zoomBy(multiplier: number): void {
    if (multiplier <= 0) {
      this.resetOverview();
      return;
    }
    this.focusHalfHeight = null;
    this.targetZoom = THREE.MathUtils.clamp(
      this.targetZoom * multiplier,
      this.furnishingInput ? 0.34 : 0.42,
      this.getMaxZoomOut()
    );
  }

  focusPoint(layoutPoint: THREE.Vector3, orthoHeight: number): void {
    this.followResident = false;
    this.targetCenter.copy(this.assets.point(layoutPoint));
    this.currentCenter.copy(this.targetCenter);
    this.focusHalfHeight = (orthoHeight * this.assets.unit) / 2;
    this.applyCameraTransform();
  }

  startRehearsal(index: number, fixedTime: number | null = null): RehearsalPreset {
    const preset = buildRehearsalPreset(index);
    this.activeRehearsal = preset;
    this.rehearsalStartPerf = performance.now() * 0.001;
    this.rehearsalFixedTime = fixedTime;
    this.resident.show(preset.snapshot, true);
    this.scenery.show(preset.snapshot);
    this.focusPoint(preset.focus, preset.height);
    this.lighting?.markShadowDirty();
    this.callbacks.onRehearsalChange?.(preset);
    return preset;
  }

  startEverydayPreview(
    mode: 'watch' | 'feed' | 'fish_wait' | 'catch' | 'carry_fish' | 'swing' | 'chop' | 'tank' | 'write' | 'sleep' | 'wake',
    fixedTime: number | null = null
  ): RehearsalPreset {
    const configs: Record<
      typeof mode,
      { label: string; focus: THREE.Vector3; height: number; span: number; kind: string; from: string; to: string; prop: string }
    > = {
      watch: {
        label: '栈桥蹲地看鱼',
        focus: new THREE.Vector3(808, 22, 232),
        height: 155,
        span: 14,
        kind: 'look_pond',
        from: 'dock',
        to: 'dock',
        prop: '',
      },
      feed: {
        label: '栈桥喂鱼',
        focus: new THREE.Vector3(808, 26, 236),
        height: 165,
        span: 14,
        kind: 'look_pond',
        from: 'dock',
        to: 'dock',
        prop: 'feed',
      },
      fish_wait: {
        label: '栈桥垂钓等待',
        focus: new THREE.Vector3(808, 28, 255),
        height: 185,
        span: 14,
        kind: 'fish_wait',
        from: 'dock',
        to: 'dock',
        prop: '',
      },
      catch: {
        label: '拉杆钓鱼上钩',
        focus: new THREE.Vector3(808, 30, 255),
        height: 185,
        span: 8.2,
        kind: 'reel',
        from: 'dock',
        to: 'dock',
        prop: '',
      },
      carry_fish: {
        label: '抱鱼盆走路',
        focus: new THREE.Vector3(640, 26, 128),
        height: 175,
        span: 12,
        kind: 'carry',
        from: 'dock',
        to: 'tank',
        prop: 'fish_basket',
      },
      swing: {
        label: '树下荡秋千',
        focus: new THREE.Vector3(854, 34, -404),
        height: 165,
        span: 12.4,
        kind: 'swing',
        from: 'swing',
        to: 'swing',
        prop: '',
      },
      chop: {
        label: '木棚前劈柴',
        focus: new THREE.Vector3(1260, 26, -526),
        height: 118,
        span: 15.6,
        kind: 'chop',
        from: 'chopping_block',
        to: 'chopping_block',
        prop: '',
      },
      tank: {
        label: '门口鱼缸特写',
        focus: new THREE.Vector3(211, 24, 149),
        height: 115,
        span: 14,
        kind: 'wake',
        from: 'yard',
        to: 'yard',
        prop: '',
      },
      write: {
        label: '餐桌写日记',
        focus: new THREE.Vector3(255, 42, -22),
        height: 145,
        span: 10,
        kind: 'write',
        from: 'table',
        to: 'table',
        prop: '',
      },
      sleep: {
        label: '深夜安睡',
        focus: new THREE.Vector3(220, 120, -180),
        height: 420,
        span: 16,
        kind: 'sleep',
        from: 'bed',
        to: 'bed',
        prop: '',
      },
      wake: {
        label: '清晨醒来',
        focus: new THREE.Vector3(220, 120, -180),
        height: 420,
        span: 8,
        kind: 'wake',
        from: 'bed',
        to: 'bed',
        prop: '',
      },
    };
    const cfg = configs[mode];
    const preset: RehearsalPreset = {
      index: -1,
      label: cfg.label,
      focus: cfg.focus,
      height: cfg.height,
      span: cfg.span,
      snapshot: {
        world_id: `preview-${mode}`,
        character: { id: 'preview', name: '小深' },
        land: { id: 'preview', objects: [] },
        postcards: [],
        gifts: [],
        gift_kinds: {},
        placements: [],
        placement_catalog: { anchors: {}, kinds: {} },
        events: [],
        life_events: [],
        return_events: [],
        life: {
          node: 'yard',
          activity: {
            id: `everyday-preview-${mode}`,
            action: mode,
            label: cfg.label,
            status: 'acting',
            start_at: 0,
            end_at: cfg.span,
            phases: [
              {
                kind: cfg.kind,
                from: cfg.from,
                to: cfg.to,
                prop: cfg.prop,
                start_at: 0,
                end_at: cfg.span,
              },
            ],
          },
          manor: {
            fish: mode === 'tank' ? ['crucian-1', 'grass-2', 'tilapia-3'] : ['preview-fish-1', 'preview-fish-2'],
            firewood: 2,
          },
          objects: {},
        },
      },
    };
    this.activeRehearsal = preset;
    this.rehearsalStartPerf = performance.now() * 0.001;
    this.rehearsalFixedTime = fixedTime;
    this.resident.show(preset.snapshot, true);
    this.scenery.show(preset.snapshot);
    this.focusPoint(preset.focus, preset.height);
    if (mode === 'carry_fish') this.followResident = true;
    this.lighting?.markShadowDirty();
    this.callbacks.onRehearsalChange?.(preset);
    return preset;
  }

  stopRehearsal(): void {
    if (!this.activeRehearsal) return;
    this.activeRehearsal = null;
    this.rehearsalFixedTime = null;
    this.resetOverview();
    if (this.lastSnapshot) {
      this.resident.show(this.lastSnapshot, true);
      this.scenery.show(this.lastSnapshot);
    }
    this.lighting?.markShadowDirty();
    this.callbacks.onRehearsalChange?.(null);
  }

  captureScreenshotDataUrl(): string {
    this.lighting.markShadowDirty();
    this.lighting.render(this.scene, this.activeCamera);
    return this.renderer.domElement.toDataURL('image/png');
  }

  getDiagnostics(): EngineDiagnostics {
    const pos = this.resident ? this.resident.focusWorldPosition : new THREE.Vector3();
    return {
      ready: this.ready,
      fps: Math.round(this.fpsAvg),
      drawCalls: this.lighting ? this.lighting.lastDrawCalls : this.renderer.info.render.calls,
      triangles: this.lighting ? this.lighting.lastTriangles : this.renderer.info.render.triangles,
      geometries: this.renderer.info.memory.geometries,
      textures: this.renderer.info.memory.textures,
      quality: this.quality,
      lightingMode: this.lightingMode,
      hourOfDay: Number(this.currentHourOfDay.toFixed(2)),
      weather: this.weather ? this.weather.targetLevel : 'clear',
      postEnabled: this.lighting ? this.lighting.postEnabled : false,
      rehearsal: this.activeRehearsal?.label ?? null,
      residentAnchorDesc: this.resident?.description ?? '',
      residentPhase: this.resident?.phase ?? '',
      residentWorldPos: [
        Number(pos.x.toFixed(3)),
        Number(pos.y.toFixed(3)),
        Number(pos.z.toFixed(3)),
      ],
      cameraZoom: Number(this.currentZoom.toFixed(3)),
      activeLocalLights: this.lighting ? this.lighting.activeLocalLights : 0,
      activeCabinLights: this.lighting ? this.lighting.activeCabinLights : 0,
      activeOutdoorLights: this.lighting ? this.lighting.activeOutdoorLights : 0,
      activeLightingZones: this.lighting ? this.lighting.indoorController.getActiveZoneNames() : [],
      isSleeping: this.lighting ? this.lighting.indoorController.state.isSleeping : false,
      roofMode: this.roof ? this.roof.mode : 'auto',
      roofEffectiveMode: this.roof ? this.roof.effectiveMode : 'auto',
      roofVisible: this.roof ? this.roof.root.visible : false,
      roofAlpha: this.roof ? Number(this.roof.alpha.toFixed(3)) : 0,
      residentIndoors: this.roof ? this.roof.residentIndoors : false,
    };
  }

  private exposeGlobalDebugHandle(): void {
    (window as unknown as Record<string, unknown>).__FISH_MANOR__ = {
      engine: this,
      diagnostics: () => this.getDiagnostics(),
      setLighting: (mode: LightingMode, hour?: number) => {
        this.setLightingMode(mode);
        if (typeof hour === 'number') this.currentHourOfDay = hour;
      },
      setWeather: (level: RainLevel | null, snap = true) => {
        this.setWeatherOverride(level);
        if (snap && level !== null) {
          this.weather.snapToTarget(this.lighting.currentDaylight, 14.2);
        }
      },
      setPost: (enabled: boolean) => this.setPostEnabled(enabled),
      setGtao: (enabled: boolean) => this.lighting.setGtaoEnabled(enabled),
      setRaincoat: (visible: boolean, hoodUp?: boolean) => {
        this.resident.setRaincoatVisible(visible);
        if (typeof hoodUp === 'boolean') this.resident.setRaincoatHoodUp(hoodUp);
      },
      rehearsal: (index: number | null, fixedTime?: number) => {
        if (index === null) this.stopRehearsal();
        else this.startRehearsal(index, typeof fixedTime === 'number' ? fixedTime : null);
      },
      previewEveryday: (
        mode: 'watch' | 'feed' | 'fish_wait' | 'catch' | 'carry_fish' | 'swing' | 'tank' | 'write' | 'sleep' | 'wake' | null,
        fixedTime?: number
      ) => {
        if (mode === null) this.stopRehearsal();
        else this.startEverydayPreview(mode, typeof fixedTime === 'number' ? fixedTime : null);
      },
      resetCamera: () => this.resetOverview(),
      getRoofMode: () => this.getRoofMode(),
      setRoofMode: (mode: RoofVisibilityMode, snap = false) => this.setRoofMode(mode, snap),
      cycleRoofMode: () => this.cycleRoofMode(),
      pushRoofOverride: (key: string, mode: RoofVisibilityMode, snap = false) => this.pushRoofOverride(key, mode, snap),
      popRoofOverride: (key: string, snap = false) => this.popRoofOverride(key, snap),
      roofState: () => this.getRoofState(),
      cameraMode: () => this._cameraMode,
      enterGameplay: (durationSec?: number) => this.enterGameplayFromMenu(durationSec),
      returnToMenu: () => this.returnToMainMenu(),
      getMenuCamera: () => this.getMenuCameraConfig(),
      setMenuCamera: (cfg: Partial<MenuCameraConfig>) => this.setMenuCameraConfig(cfg),
      pondDiagnostics: () => this.pond?.getDiagnostics(),
      forestStats: () => this.forest?.getStats(),
      scatterPondFeed: () => this.pond?.scatterFeed(null, 'player'),
      focusPond: (zoom = 0.44) => {
        this.followResident = false;
        this.focusHalfHeight = null;
        this.targetCenter.set(7.47, 0.0, 3.31);
        this.currentCenter.set(7.47, 0.0, 3.31);
        this.targetZoom = zoom;
        this.currentZoom = zoom;
        this.applyCameraTransform();
      },
      focusFireplace: (halfHeight = 0.72, center?: [number, number, number]) => {
        this.focusFireplace(halfHeight, center);
      },
    };
  }

  frameFurnishings(points: THREE.Vector3[], inset: { top: number; bottom: number }): void {
    this.followResident = false;
    this.focusHalfHeight = null;
    const bounds = new THREE.Box2();
    for (const point of points) {
      bounds.expandByPoint(new THREE.Vector2(point.dot(this.camRight), point.dot(this.camScreenUp)));
    }
    const mid = bounds.getCenter(new THREE.Vector2());
    const size = bounds.getSize(new THREE.Vector2());
    const height = this.container.clientHeight;
    const width = this.container.clientWidth;
    const usableHeight = Math.max(height - inset.top - inset.bottom, height * .45);
    this.targetZoom = THREE.MathUtils.clamp(
      Math.max((size.x + 1.2) * height / width, (size.y + 1.05) * height / usableHeight)
      / (2 * this.overviewHalfHeight), 0.34, this.getMaxZoomOut());
    const shift = (inset.bottom - inset.top) * this.overviewHalfHeight * this.targetZoom / height;
    this.targetCenter.copy(points[0])
      .addScaledVector(this.camRight, mid.x - points[0].dot(this.camRight))
      .addScaledVector(this.camScreenUp, mid.y - points[0].dot(this.camScreenUp) - shift);
  }

  private bindInputEvents(): void {
    const dom = this.renderer.domElement;

    dom.addEventListener(
      'wheel',
      (e) => {
        if (this._cameraMode !== 'gameplay') return;
        e.preventDefault();
        const factor = e.deltaY > 0 ? 1.08 : 0.925;
        this.zoomBy(factor);
      },
      { passive: false }
    );

    dom.addEventListener('pointerdown', (e) => {
      if (this._cameraMode !== 'gameplay') return;
      if (e.button !== 0 && e.button !== 2) return;
      this.isDragging = true;
      this.dragStartX = e.clientX;
      this.dragStartY = e.clientY;
      this.dragStartCenter.copy(this.targetCenter);
      if (e.button === 0 && this.furnishingInput?.carrying()) {
        this.furnishingInput.pointer(e, false);
      }
      dom.setPointerCapture(e.pointerId);
    });

    dom.addEventListener('pointermove', (e) => {
      if (!this.isDragging) {
        this.furnishingInput?.pointer(e, false);
        return;
      }
      const dx = e.clientX - this.dragStartX;
      const dy = e.clientY - this.dragStartY;
      // Avoid nudging camera on tiny jitter during a placement click; pan smoothly once dragged past 5px.
      if (Math.hypot(dx, dy) <= 5) {
        this.furnishingInput?.pointer(e, false);
        return;
      }
      if (this.followResident) {
        this.followResident = false;
      }

      const h = Math.max(this.container.clientHeight, 1);
      const halfH = this.focusHalfHeight ?? this.overviewHalfHeight * this.currentZoom;
      const worldPerPixel = (halfH * 2) / h;

      const panOffset = new THREE.Vector3()
        .addScaledVector(this.camRight, -dx * worldPerPixel)
        .addScaledVector(this.camScreenUp, dy * worldPerPixel);

      // Keep pan bounded around the diorama estate so camera never drifts into empty space
      const next = this.dragStartCenter.clone().add(panOffset);
      const delta = next.sub(this.defaultCenter);
      const maxOffset = 7.5;
      if (delta.length() > maxOffset) {
        delta.setLength(maxOffset);
      }
      this.targetCenter.copy(this.defaultCenter).add(delta);
    });

    dom.addEventListener('pointerup', (e) => {
      if (!this.isDragging && e.button === 0) {
        this.furnishingInput?.pointer(e, true);
        return;
      }
      this.finishDrag(e);
    });
    dom.addEventListener('pointercancel', (e) => {
      this.finishDrag(e);
      this.furnishingInput?.leave();
    });
    dom.addEventListener('pointerleave', () => this.furnishingInput?.leave());
    dom.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  private finishDrag = (e: PointerEvent): void => {
    if (!this.isDragging) return;
    this.isDragging = false;
    const moved = Math.hypot(e.clientX - this.dragStartX, e.clientY - this.dragStartY);
    try {
      this.renderer.domElement.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    if (e.type === 'pointerup' && e.button === 0 && moved <= 6) {
      // Input priority: interface controls (HUD) > visitor/character > pond; editing mode blocks pond/visitor.
      if (this.furnishingInput) {
        this.furnishingInput.pointer(e, true);
        return;
      }
      const visitorName = this.scenery?.tryHandleVisitorClick(e.clientX, e.clientY, this.camera, this.renderer.domElement);
      if (visitorName) {
        this.callbacks.onVisitorClicked?.(visitorName);
      } else {
        this.pond?.tryHandleClick(e.clientX, e.clientY, this.camera, this.renderer.domElement);
      }
    }
  };

  private applyCameraTransform(): void {
    const w = Math.max(this.container.clientWidth, 1);
    const h = Math.max(this.container.clientHeight, 1);
    const aspect = w / h;
    const halfH = this.focusHalfHeight ?? this.overviewHalfHeight * this.currentZoom;

    this.camera.left = -halfH * aspect;
    this.camera.right = halfH * aspect;
    this.camera.top = halfH;
    this.camera.bottom = -halfH;
    this.camera.updateProjectionMatrix();

    this.camera.position.copy(this.currentCenter).addScaledVector(this.viewingDirection, -this.camDistance);
    this.camera.lookAt(this.currentCenter);
    this.camera.updateMatrixWorld();

    if (this._cameraMode === 'gameplay') {
      this.activeLookTarget.copy(this.currentCenter);
      this.activeViewDir.copy(this.viewingDirection);
      return;
    }

    this.tmpMenuPos.set(...this.menuCamConfig.position);
    this.tmpMenuTarget.set(...this.menuCamConfig.target);
    this.tmpMenuDir.copy(this.tmpMenuTarget).sub(this.tmpMenuPos);
    const menuDist = Math.max(0.5, this.tmpMenuDir.length());
    this.tmpMenuDir.divideScalar(menuDist);

    if (this._cameraMode === 'menu') {
      this.menuCamera.fov = this.menuCamConfig.fov;
      this.menuCamera.aspect = aspect;
      this.menuCamera.near = 0.12;
      this.menuCamera.far = 240;
      this.menuCamera.up.copy(this.worldUpVec);
      this.menuCamera.position.copy(this.tmpMenuPos);
      this.menuCamera.lookAt(this.tmpMenuTarget);
      this.menuCamera.updateProjectionMatrix();
      this.menuCamera.updateMatrixWorld();

      this.activeLookTarget.copy(this.tmpMenuTarget);
      this.activeViewDir.copy(this.tmpMenuDir);
      return;
    }

    // Continuous cinematic crane shot: raise, pull back, and tilt downward from the
    // near-eye-level menu camera until the framing converges seamlessly onto the
    // default SE orthographic gameplay camera (zero cuts or scene reloads).
    const rawT = THREE.MathUtils.clamp(this.transitionElapsed / Math.max(0.1, this.transitionDuration), 0, 1);
    // Quintic smootherstep for buttery acceleration & deceleration with zero jerk
    const ease = rawT * rawT * rawT * (rawT * (rawT * 6 - 15) + 10);

    // Spherical azimuth + elevation interpolation so the camera tilts downward smoothly like a crane
    const startYaw = Math.atan2(this.tmpMenuDir.z, this.tmpMenuDir.x);
    const endYaw = Math.atan2(this.viewingDirection.z, this.viewingDirection.x);
    let deltaYaw = endYaw - startYaw;
    while (deltaYaw > Math.PI) deltaYaw -= Math.PI * 2;
    while (deltaYaw < -Math.PI) deltaYaw += Math.PI * 2;
    const yaw = startYaw + deltaYaw * ease;

    const startPitch = Math.asin(THREE.MathUtils.clamp(this.tmpMenuDir.y, -0.999, 0.999));
    const endPitch = Math.asin(THREE.MathUtils.clamp(this.viewingDirection.y, -0.999, 0.999));
    const pitch = THREE.MathUtils.lerp(startPitch, endPitch, ease);

    const cosPitch = Math.cos(pitch);
    this.tmpCraneDir.set(Math.cos(yaw) * cosPitch, Math.sin(pitch), Math.sin(yaw) * cosPitch).normalize();

    this.tmpCraneTarget.copy(this.tmpMenuTarget).lerp(this.defaultCenter, ease);

    const startHalfH = menuDist * Math.tan(THREE.MathUtils.degToRad(this.menuCamConfig.fov) * 0.5);
    const curHalfH = THREE.MathUtils.lerp(startHalfH, this.overviewHalfHeight, ease);

    // Narrow FOV from menu perspective down to 1.4° telephoto asymptote so perspective
    // foreshortening smoothly flattens into the exact orthographic gameplay projection.
    const endFov = 1.4;
    const curFov = THREE.MathUtils.lerp(this.menuCamConfig.fov, endFov, ease);
    const curDist = curHalfH / Math.tan(THREE.MathUtils.degToRad(curFov) * 0.5);

    this.tmpCranePos.copy(this.tmpCraneTarget).addScaledVector(this.tmpCraneDir, -curDist);

    this.menuCamera.fov = curFov;
    this.menuCamera.aspect = aspect;
    this.menuCamera.near = Math.max(0.12, curDist - 65);
    this.menuCamera.far = curDist + 210;
    this.menuCamera.up.copy(this.worldUpVec);
    this.menuCamera.position.copy(this.tmpCranePos);
    this.menuCamera.lookAt(this.tmpCraneTarget);
    this.menuCamera.updateProjectionMatrix();
    this.menuCamera.updateMatrixWorld();

    this.activeLookTarget.copy(this.tmpCraneTarget);
    this.activeViewDir.copy(this.tmpCraneDir);
  }

  private onResize = (): void => {
    const w = Math.max(this.container.clientWidth, 1);
    const h = Math.max(this.container.clientHeight, 1);
    const maxOut = this.getMaxZoomOut();
    this.targetZoom = Math.min(this.targetZoom, maxOut);
    this.currentZoom = Math.min(this.currentZoom, maxOut);
    this.renderer.setSize(w, h);
    this.lighting?.resize(w, h);
    this.applyCameraTransform();
  };

  private loop = (): void => {
    this.rafId = requestAnimationFrame(this.loop);

    const perfNow = performance.now() * 0.001;
    const dt = Math.min(0.1, Math.max(0.001, perfNow - this.lastFramePerf));
    this.lastFramePerf = perfNow;
    this.elapsedSec += dt;
    this.fpsAvg = this.fpsAvg * 0.92 + (1 / dt) * 0.08;

    // 1. Authoritative clock + HK local time
    const authNow = this.getAuthoritativeNow();
    const hk = getHongKongClock(authNow);
    if (this.lightingMode === 'live' && !this.activeRehearsal) {
      this.currentHourOfDay = hk.hourFloat;
    } else if (this.lightingMode === 'live' && this.activeRehearsal) {
      this.currentHourOfDay = 14.0;
    }

    if (Math.floor(this.elapsedSec * 2) !== this.lastClockEmitSec) {
      this.lastClockEmitSec = Math.floor(this.elapsedSec * 2);
      this.callbacks.onClockTick?.(hk.hourFloat, `${hk.timeText} · ${hk.dateText}`, hk.phaseLabel);
    }

    // 2. Character & Activity Scenery tick
    if (this.activeRehearsal) {
      const sampleT =
        this.rehearsalFixedTime !== null
          ? this.rehearsalFixedTime
          : (perfNow - this.rehearsalStartPerf) % Math.max(this.activeRehearsal.span, 0.1);
      this.resident.tick(sampleT);
      this.scenery.tick(sampleT, this.resident);
    } else {
      this.resident.tick(authNow);
      this.scenery.tick(authNow, this.resident);
    }

    if (this.gardenGate.length && !this.activeRehearsal) {
      const nearGate = this.resident.distanceToSquared(this.gateCenter) < .96 ** 2;
      this.gateOpen = THREE.MathUtils.damp(this.gateOpen, nearGate ? 1 : 0, 7, dt);
      for (const { leaf, closed, swing } of this.gardenGate) leaf.rotation.y = closed + swing * this.gateOpen;
    }

    const watering = this.resident.flowerWatering;
    for (const [id, pot] of this.flowerpots) {
      pot.update(dt, this.elapsedSec, watering?.anchor === id ? watering : undefined);
    }
    this.choppingStation?.update(dt);

    // 3. Smooth Camera follow / zoom / pan OR cinematic main-menu crane shot
    if (this._cameraMode === 'entering') {
      this.transitionElapsed += dt;
      if (this.transitionElapsed >= this.transitionDuration) {
        this._cameraMode = 'gameplay';
        this.currentCenter.copy(this.defaultCenter);
        this.targetCenter.copy(this.defaultCenter);
        this.currentZoom = 1.0;
        this.targetZoom = 1.0;
        this.roof?.popOverride('main-menu');
        this.lighting?.markShadowDirty();
        this.callbacks.onCameraModeChange?.('gameplay');
      }
    } else if (this._cameraMode === 'gameplay') {
      if (this.followResident) {
        this.targetCenter.copy(this.resident.focusWorldPosition);
      }
      const camLerp = 1 - Math.exp(-dt * 8.0);
      this.currentCenter.lerp(this.targetCenter, camLerp);
      this.currentZoom = THREE.MathUtils.lerp(this.currentZoom, this.targetZoom, camLerp);
    }
    this.applyCameraTransform();

    this.furnishingInput?.frame();

    // 3b. Context-aware cottage roof & near-exterior visibility transition
    if (this.roof) {
      const { shadowDirty } = this.roof.update(dt, this.resident.focusWorldPosition);
      if (shadowDirty) {
        this.lighting.markShadowDirty();
      }
    }

    // 4. Weather, Ripples, Ambient Life, Willowmere Pond, and Lighting/Post
    this.weather.update(
      dt,
      this.elapsedSec,
      this.lighting.currentDaylight,
      this.lighting.currentWarmth,
      this.lighting.currentSunColor,
      this.lighting.currentSkyHorizon
    );
    const indoorState = this.lighting.indoorController.state;
    const hearthFlicker = this.fireplace.update(
      this.elapsedSec,
      indoorState.hearthFlame,
      this.lighting.currentDaylight,
      indoorState.hearthEmbers
    );
    this.lighting.update(
      this.currentHourOfDay,
      this.weather.overcast,
      this.weather.lightningFlash,
      this.elapsedSec,
      this.weather.stormFog,
      this.weather.windStrength,
      hearthFlicker,
      dt
    );

    // AI feed pellet scatter is now fired directly at the exact hand-release frame
    // inside PondAndSwingMotion.updateFeedFish() via the pond bridge callback.

    this.pond.update(dt, {
      daylight: this.lighting.currentDaylight,
      nightFactor: this.lighting.currentNightFactor,
      overcast: this.weather.overcast,
      rainIntensity: this.weather.rainIntensity,
      warmth: this.lighting.currentWarmth,
      sunDir: this.lighting.currentSunDir,
      sunColor: this.lighting.currentSunColor,
      skyColor: this.lighting.currentSkyHorizon,
      viewDir: this.activeViewDir,
      postEnabled: this.lighting.postEnabled,
    });

    // 5. Planar offscreen water reflection synced to active camera (menu perspective or gameplay ortho), then main render
    const reflHidden: THREE.Object3D[] = [this.weather.group, this.lighting.fixtureGroup, this.fireplace.group];
    if (this.detailsRoot) reflHidden.push(this.detailsRoot);
    if (this.forest) reflHidden.push(...this.forest.getReflectionHiddenObjects());
    const activeCam = this.activeCamera;
    this.pond.renderReflection(this.renderer, this.scene, activeCam, this.activeLookTarget, reflHidden);
    this.lighting.render(this.scene, activeCam);
  };

  dispose(): void {
    cancelAnimationFrame(this.rafId);
    window.removeEventListener('resize', this.onResize);
    this.resident?.dispose();
    this.scenery?.dispose();
    this.pond?.dispose();
    this.fireplace?.dispose();
    this.choppingStation?.dispose();
    this.forest?.dispose();
    this.roof?.dispose();
    this.weather?.dispose();
    this.lighting?.dispose();
    this.assets?.dispose();
    this.renderer.dispose();
  }
}
