import * as THREE from 'three';
import { ActiveVisitState, CourtyardLayoutItem, GiftRecord, PropSample, WorldSnapshot } from '../types/world';
import { EstateAssets, SCENE_SCALE } from './EstateAssets';
import { ManorResident } from '../character/ManorResident';
import { ManorRoute, ManorRoutes } from './ManorRoutes';
import {
  buildOutdoorGardenModel,
  outdoorGridFootprint,
  updateOutdoorGardenAtmosphere,
} from './OutdoorGardenAssets';
import { pageTurn, PREP_BOARD, PREP_POSITION, PREP_STEP_HEIGHT } from '../character/EverydayMotion';
import { SwingWorldFrame } from '../character/PondAndSwingMotion';
import {
  createWillowmereFishMaterial,
  SharedPondWaterUniforms,
  WILLOWMERE_SPECIES,
} from './WillowmerePond';
import {
  bindLocalLightUniforms,
  getLocalLightsGlslEval,
  getLocalLightsGlslHeader,
} from '../environment/LocalLightSystem';

const ROCKET_PAD = new THREE.Vector3(1285, 3, -347);
const UP = new THREE.Vector3(0, 1, 0);
const X_AXIS = new THREE.Vector3(1, 0, 0);

// P4 visiting-fish choreography constants (layout units, mirroring ManorResident's walk stride).
const VISIT_ENTRY_DURATION = 4.0; // seconds of authoritative time to walk from the gate to the greeting spot
const VISIT_LEAVE_DURATION = 4.0; // seconds to walk back out through the gate
const VISIT_GREET_SPACING = 90; // layout units short of the yard hub, keeps spacing from the host
const VISIT_WALK_STRIDE = 0.6392534 * 50.20795; // layout units per full walk clip cycle

// Gift disposition destination label -> manor anchor for the in-scene physical evidence.
const GIFT_DESTINATION_ANCHORS: Record<string, string> = {
  '院子里的茶歇处': 'yard',
  '碗柜': 'sink',
  '书桌上': 'desk',
  '书架': 'shelf',
  '抽屉': 'desk',
  '盆栽角': 'vegetables',
  '置物架': 'shelf',
};

// 礼物在锚点上的轻微偏移，避免同处多件重叠。
const GIFT_OFFSETS: Record<string, [number, number, number]> = {
  tea_set: [0, 3, 0],
  story_book: [0, 3, 6],
  flower_seeds: [-6, 3, 0],
};

const SCENE_ACTORS = [
  'Tank',
  'TankBench',
  'TankPot',
  'TankLantern',
  'TankRipple',
  'Van',
  'MailParcel',
  'LaunchSmoke',
  'LaunchFlame',
  'FishingRod',
  'FishingFloat',
  'BasinMeal',
  'TableDish',
  'SteamBath',
  'HotStove',
  'WashBubbles',
  'Faucet',
] as const;

const SUBPART_PREFIXES = ['Catch', 'Lid', 'BookCover', 'TurningPage'] as const;

function ease(a: number, b: number, value: number): number {
  if (Math.abs(b - a) < 1e-6) return value >= b ? 1 : 0;
  const t = THREE.MathUtils.clamp((value - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
}

function positiveRepeat(t: number, length: number): number {
  if (length <= 1e-6) return 0;
  return ((t % length) + length) % length;
}

function lerpAngleRadians(a: number, b: number, t: number): number {
  let diff = ((b - a + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return a + diff * t;
}

function findByPrefix(root: THREE.Object3D, prefix: string): THREE.Object3D | null {
  let match: THREE.Object3D | null = null;
  root.traverse((obj) => {
    if (!match && obj.name.startsWith(prefix)) {
      match = obj;
    }
  });
  return match;
}

function setWorldPosition(obj: THREE.Object3D, worldPos: THREE.Vector3): void {
  const parent = obj.parent;
  if (!parent) {
    obj.position.copy(worldPos);
    return;
  }
  parent.updateMatrixWorld(true);
  obj.position.copy(parent.worldToLocal(worldPos.clone()));
}

function setWorldPose(obj: THREE.Object3D, worldPos: THREE.Vector3, worldQuat: THREE.Quaternion): void {
  const parent = obj.parent;
  if (!parent) {
    obj.position.copy(worldPos);
    obj.quaternion.copy(worldQuat);
    return;
  }
  parent.updateMatrixWorld(true);
  obj.position.copy(parent.worldToLocal(worldPos.clone()));
  const parentQuat = parent.getWorldQuaternion(new THREE.Quaternion());
  obj.quaternion.copy(parentQuat.invert().multiply(worldQuat));
}

interface TankFishActor {
  root: THREE.Group;
  body: THREE.Group;
  mesh: THREE.Mesh;
  mat: THREE.MeshStandardMaterial;
  wave: { value: THREE.Vector2 };
  kind: number;
}

/**
 * 1:1 port of Unity's ManorActivityScenery.cs + ManorView.UpdatePlacements + P5 courtyard grid
 * + P4 3D visiting fish entity.
 */
export class ManorActivityScenery {
  private readonly assets: EstateAssets;
  private readonly root: THREE.Object3D;
  private readonly swingHinge: THREE.Object3D;
  private readonly swingRest: THREE.Quaternion;
  private readonly swingAxis: THREE.Vector3;
  private readonly swingForwardRest: THREE.Vector3;
  private readonly swingSeatSocket = new THREE.Object3D();
  private readonly swingLeftRopeSocket = new THREE.Object3D();
  private readonly swingRightRopeSocket = new THREE.Object3D();
  private readonly swingRopeHeightBase = new THREE.Vector3();

  private readonly sceneProps = new Map<string, THREE.Object3D>();
  private readonly heldProps = new Map<string, THREE.Object3D>();
  private readonly propImportRotation = new THREE.Quaternion();
  private readonly prepKnife = new THREE.Group();
  private readonly prepBlade: THREE.Mesh;
  private readonly prepIngredients = new THREE.Group();
  private readonly prepStep = new THREE.Group();

  private readonly rocket: THREE.Group;
  private readonly stages: THREE.Object3D[];
  private readonly souvenir: THREE.Group;
  private readonly siteBox: THREE.Group;
  private readonly tankBasket: THREE.Group;
  private readonly firewood: THREE.Group[];
  private onFirewoodCountChange: ((count: number) => void) | null = null;
  private lastFirewoodCount = -1;
  private readonly tankFish: TankFishActor[] = [];
  private pondFishGeometries: readonly THREE.BufferGeometry[] = [];
  private readonly tankDisposables: Array<{ dispose: () => void }> = [];
  private readonly tankUpgradedObjects: THREE.Object3D[] = [];

  private readonly fishingLine: THREE.Line;
  private readonly fishingLineGeo: THREE.BufferGeometry;
  private readonly mailboxWorld = new THREE.Vector3();
  private readonly steamOriginWorld = new THREE.Vector3();

  // Anchor-based player/venue placements (Unity ManorView.UpdatePlacements)
  private readonly anchorPlacements = new Map<string, { node: THREE.Group; kind: string }>();
  // P5 8x6 free courtyard grid objects (land.layout.items)
  private readonly gridPlacements = new Map<string, { node: THREE.Group; sig: string }>();
  // S3 gift physical evidence (parcel when delivered, else at use/collect/shelve destination) keyed by gift.id
  private readonly giftMeshes = new Map<string, { node: THREE.Group; mode: string }>();
  // 正在「手边」被取用的礼物 ID（实际操作 phase acting 时设置，tick 里跟随角色手部/接触点）
  private handGiftId = '';
  private handGiftKind = '';
  // 取用反馈（低幅过渡）：茶杯抬起+蒸汽 / 翻页 / 撒种，仅 gift_intent=use 且实际操作窗口内播放
  private giftUseFeedback: THREE.Group | null = null;
  private giftUseFeedbackKind = '';
  private giftUseFeedbackStart = 0;

  // P4 3D visiting fish entity during active mutual-consent private visits
  private visitorGroup: THREE.Group | null = null;
  private visitorMixer: THREE.AnimationMixer | null = null;
  private visitorWalkAction: THREE.AnimationAction | null = null;
  private visitorWakeAction: THREE.AnimationAction | null = null;
  private spawnedVisitorId = '';
  // Visit choreography: enter (walk gate->greet), stay (idle + face host), leave (walk greet->gate).
  private visitorPhase: 'entering' | 'staying' | 'leaving' = 'staying';
  private visitorRoute: ManorRoute | null = null;
  private visitorPhaseStartedAt = 0;
  private visitorPhaseDuration = 0;
  private visitorScheduledAt = 0;
  private visitorEndAt = 0;
  private visitorGreetDist = 0;
  private visitorGreetSpot = new THREE.Vector3();
  private visitorGateSpot = new THREE.Vector3();
  private visitorName = '访客';
  private readonly routes: ManorRoutes;
  private readonly visitorRaycaster = new THREE.Raycaster();

  private currentWorldId = '';
  private pondDaylight: { value: number } | null = null;
  private freeGridKinds = new Set<string>([
    'herb_planter',
    'bamboo_pot',
    'garden_lantern',
    'string_lights',
    'wooden_bench',
    'tea_stool',
    'stone_ornament',
  ]);

  private snapshot: WorldSnapshot | null = null;

  constructor(assets: EstateAssets, root: THREE.Object3D, routes: ManorRoutes) {
    this.assets = assets;
    this.root = root;
    this.routes = routes;

    // 1. Setup Swing: grab the ENTIRE multi-primitive Swing group (all cedar seat slats + both hemp ropes!)
    const swingModel = assets.instantiateModel('Swing', root);
    swingModel.scale.multiplyScalar(0.83);
    swingModel.updateMatrixWorld(true);

    let seatAssembly: THREE.Object3D | null = null;
    swingModel.traverse((obj) => {
      if (
        !seatAssembly &&
        obj !== swingModel &&
        obj.name.startsWith('Swing') &&
        !obj.name.includes('AssetRoot') &&
        !obj.parent?.name.startsWith('Swing_')
      ) {
        seatAssembly = obj;
      }
    });

    const swingHinge = new THREE.Group();
    swingHinge.name = '秋千转轴';
    swingModel.add(swingHinge);
    this.swingHinge = swingHinge;

    this.swingAxis = assets.direction([0.7071, 0, -0.7071]).normalize();
    // Forward SE direction perpendicular to swingAxis (facing toward the SE camera: [+0.707, 0, +0.707])
    this.swingForwardRest = this.swingAxis.clone().cross(UP).normalize();
    const swingRightRest = this.swingAxis.clone().negate();

    if (seatAssembly) {
      const seat = seatAssembly as THREE.Object3D;
      const seatWorldPos = seat.getWorldPosition(new THREE.Vector3());
      setWorldPosition(swingHinge, seatWorldPos);

      const swingRail = new THREE.Group();
      swingRail.name = '秋千绳距';
      swingHinge.add(swingRail);
      setWorldPose(swingRail, seatWorldPos, assets.yaw(-Math.PI / 4));
      swingModel.updateMatrixWorld(true);
      swingRail.attach(seat);
      // Tailor the swing seat depth & rope spacing cleanly to the resident's proportions
      // so both hemp ropes sit right inside natural comfortable arm grip span (±0.087m)!
      swingRail.scale.set(0.80, 1.0, 0.50);
      swingModel.updateMatrixWorld(true);

      const box = new THREE.Box3().setFromObject(seat);
      const bottom = box.getCenter(new THREE.Vector3());
      bottom.y = box.min.y + 4 * assets.unit;
      const targetPos = assets.point([854, 24, -404]);
      swingModel.position.add(targetPos.sub(bottom));
      swingModel.updateMatrixWorld(true);
    }
    this.swingRest = this.swingHinge.quaternion.clone();

    // Exact measured seat top & hemp rope centerlines relative to swingHinge after scale(0.80, 1.0, 0.50) * 0.83:
    //   Seat plank: fwd [+0.0365..+0.2025]m, top y = -0.7014m
    //   Hemp ropes: fwd +0.0571m, right +/-0.0871m
    this.swingHinge.updateMatrixWorld(true);
    const hingeWorld = this.swingHinge.getWorldPosition(new THREE.Vector3());
    const seatTopWorld = hingeWorld
      .clone()
      .addScaledVector(this.swingForwardRest, 0.105)
      .addScaledVector(UP, -0.7014);

    this.swingSeatSocket.name = 'SwingSeatTopSocket';
    this.swingHinge.add(this.swingSeatSocket);
    setWorldPosition(this.swingSeatSocket, seatTopWorld);

    const charScale = 50.208 * assets.unit;
    const gripUp = 0.34 * charScale;
    const leftGripWorld = hingeWorld
      .clone()
      .addScaledVector(this.swingForwardRest, 0.0571)
      .addScaledVector(swingRightRest, -0.0871)
      .addScaledVector(UP, -0.7014 + gripUp);
    const rightGripWorld = hingeWorld
      .clone()
      .addScaledVector(this.swingForwardRest, 0.0571)
      .addScaledVector(swingRightRest, 0.0872)
      .addScaledVector(UP, -0.7014 + gripUp);

    this.swingLeftRopeSocket.name = 'SwingLeftRopeSocket';
    this.swingRightRopeSocket.name = 'SwingRightRopeSocket';
    this.swingHinge.add(this.swingLeftRopeSocket, this.swingRightRopeSocket);
    setWorldPosition(this.swingLeftRopeSocket, leftGripWorld);
    setWorldPosition(this.swingRightRopeSocket, rightGripWorld);
    this.swingRopeHeightBase.copy(this.swingSeatSocket.position);

    // 2. Load ChoreProps.glb and index all 19 scene actors + 10 held props
    const choreProps = assets.instantiateModel('ChoreProps', root);
    choreProps.updateMatrixWorld(true);

    const originNode = findByPrefix(choreProps, 'FISH_Origin');
    if (originNode) {
      originNode.getWorldQuaternion(this.propImportRotation);
    }

    const byName = new Map<string, THREE.Object3D>();
    choreProps.traverse((obj) => {
      if (obj.name && !byName.has(obj.name)) {
        byName.set(obj.name, obj);
      }
      if (obj.name.startsWith('Prop_')) {
        const key = obj.name.slice(5);
        this.heldProps.set(key, obj);
        obj.visible = false;
      }
    });

    for (const actorName of SCENE_ACTORS) {
      const node = byName.get(actorName);
      if (node) {
        this.sceneProps.set(actorName, node);
      }
    }

    // Remove legacy flat soil board & blocky sprout cubes at the garden edge
    for (const legacyName of ['Crops', 'Sprouts'] as const) {
      const node = byName.get(legacyName);
      if (node) {
        node.visible = false;
        node.parent?.remove(node);
      }
    }

    const hotStove = this.sceneProps.get('HotStove');
    if (hotStove) {
      setWorldPosition(hotStove, assets.point([144, 58, 78]));
      hotStove.scale.multiplyScalar(0.62);
    }
    this.prepStep.name = 'KitchenFootstool';
    this.prepStep.position.copy(assets.point(PREP_POSITION)).x += 2 * assets.unit;
    this.prepStep.scale.setScalar(assets.unit);
    const stoolTop = new THREE.Mesh(
      new THREE.BoxGeometry(20, 2, 22), assets.colorMaterial('prepStoolTop', '#947958'),
    );
    stoolTop.position.y = PREP_STEP_HEIGHT - 1;
    this.prepStep.add(stoolTop);
    const supportHeight = PREP_STEP_HEIGHT - 2;
    const supportGeometry = new THREE.BoxGeometry(3.2, supportHeight, 17);
    const supportMaterial = assets.colorMaterial('prepStoolSupport', '#735d42');
    for (const x of [-6.5, 6.5]) {
      const support = new THREE.Mesh(supportGeometry, supportMaterial);
      support.position.set(x, supportHeight / 2, 0);
      this.prepStep.add(support);
    }
    for (const piece of this.prepStep.children) {
      piece.castShadow = true;
      piece.receiveShadow = true;
    }
    root.add(this.prepStep);

    this.prepKnife.name = 'PrepKnife';
    this.prepKnife.scale.setScalar(assets.unit);
    this.prepKnife.visible = false;
    const handle = new THREE.Mesh(
      new THREE.CapsuleGeometry(0.45, 2.35, 4, 8), assets.colorMaterial('prepKnifeHandle', '#704c31'),
    );
    handle.rotation.x = Math.PI / 2;
    handle.position.z = -0.45;
    const profile = new THREE.Shape();
    profile.moveTo(0.8, -0.94);
    profile.lineTo(6.15, -0.94);
    profile.quadraticCurveTo(7.8, -0.82, 7.8, 0.05);
    profile.lineTo(1.24, 0.55);
    profile.lineTo(0.8, -0.94);
    const blade = new THREE.ExtrudeGeometry(profile, { depth: 0.25, bevelEnabled: false, curveSegments: 6 });
    blade.rotateY(-Math.PI / 2).translate(0.125, 0, 0);
    this.prepBlade = new THREE.Mesh(blade, assets.colorMaterial('prepKnifeBlade', '#bbc5bf'));
    this.prepKnife.add(handle, this.prepBlade);
    root.add(this.prepKnife);

    this.prepIngredients.position.copy(assets.point(PREP_BOARD));
    this.prepIngredients.scale.setScalar(assets.unit);
    this.prepIngredients.visible = false;
    const pieces = new THREE.BoxGeometry(1.35, 0.85, 1.25);
    for (const [x, z, angle, color] of [
      [-1.7, -2.4, 0.2, '#c98046'], [-2.7, -0.7, -0.33, '#d69355'],
      [-1.65, 1.1, 0.6, '#cc824a'], [0.1, 3.1, 0.19, '#d69355'],
    ] as const) {
      const piece = new THREE.Mesh(pieces, assets.colorMaterial(`prepCarrot-${color}`, color));
      piece.position.set(x, 0.48, z);
      piece.rotation.y = angle;
      this.prepIngredients.add(piece);
    }
    root.add(this.prepIngredients);

    const mailParcel = this.sceneProps.get('MailParcel');
    if (mailParcel) mailParcel.getWorldPosition(this.mailboxWorld);

    const steamBath = this.sceneProps.get('SteamBath');
    if (steamBath) {
      steamBath.getWorldPosition(this.steamOriginWorld);
      const bathAnchor = assets.layout.anchors.bath_door?.position;
      if (bathAnchor) {
        this.steamOriginWorld.y = assets.point(bathAnchor).y + 20 * assets.unit;
      }
    }

    // 3. Rocket (5 stages) + Souvenir mini-rocket on loft display shelf
    this.rocket = this.createRocket('FISH-01', ROCKET_PAD, 1);
    const stageNames = ['01_Base', '02_Hull', '03_Fins', '04_Porthole', '05_Nose'];
    this.stages = stageNames
      .map((name) => findByPrefix(this.rocket, name))
      .filter((n): n is THREE.Object3D => n !== null);
    this.souvenir = this.createRocket('火箭手办', new THREE.Vector3(271, 181.7, -410), 0.265);

    // 4. Static copies of held props (siteBox, tankBasket, firewood x3)
    this.siteBox = this.copyHeldProp('parts', '施工物料', new THREE.Vector3(1255, 2.7, -336));
    this.tankBasket = this.copyHeldProp('fish_basket', '鱼缸边的空鱼篓', new THREE.Vector3(266, 17.56, 147));
    const emptyCatch = findByPrefix(this.tankBasket, 'Catch');
    if (emptyCatch) emptyCatch.visible = false;

    // Legacy cylindrical hearthside firewood bundles are replaced by ManorFireplace's
    // hand-stacked triangular split-log woodpile directly beside the stone fireplace.
    this.firewood = [];

    // 5. Tank pond water & Willowmere fish are wired in attachPondStyleToTank() once WillowmerePond is ready.

    // 6. Fishing line (3-point catenary from rod tip to float)
    this.fishingLineGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(),
      new THREE.Vector3(),
      new THREE.Vector3(),
    ]);
    const lineMat = new THREE.LineBasicMaterial({ color: '#e3dac3', transparent: true, opacity: 0.9 });
    this.fishingLine = new THREE.Line(this.fishingLineGeo, lineMat);
    this.fishingLine.name = '钓鱼线';
    this.fishingLine.visible = false;
    this.fishingLine.frustumCulled = false;
    root.add(this.fishingLine);
  }

  setFirewoodCountListener(cb: (count: number) => void): void {
    this.onFirewoodCountChange = cb;
    if (this.lastFirewoodCount >= 0) {
      cb(this.lastFirewoodCount);
    }
  }

  /**
   * Upgrade the porch fish tank (`Tank` in ChoreProps.glb) with Willowmere Pond's translucent
   * animated water shader, sunlit underwater caustics bed, river pebbles, and procedural
   * swimming Willowmere fish species (Grass carp, Crucian carp, Nile tilapia).
   */
  attachPondStyleToTank(
    waterUniforms: SharedPondWaterUniforms,
    fishGeometries: readonly THREE.BufferGeometry[]
  ): void {
    this.pondFishGeometries = fishGeometries;
    this.pondDaylight = waterUniforms.uDaylight;

    const tank = this.sceneProps.get('Tank');
    if (tank) {
      // Hide legacy flat semi-opaque cyan 'Open water' slab (GLTFLoader sanitizes spaces to 'Open_water')
      tank.traverse((obj) => {
        const norm = obj.name.toLowerCase().replace(/[\s_]+/g, ' ').trim();
        if (norm === 'open water' || norm.startsWith('open water')) {
          obj.visible = false;
        }
      });

      // 1. Willowmere-style underwater bed + animated caustics slightly above Basin floor (top Y = 4.0)
      const bedGeo = new THREE.PlaneGeometry(79, 32, 1, 1);
      bedGeo.rotateX(-Math.PI / 2);
      const bedMat = new THREE.MeshStandardMaterial({
        roughness: 0.95,
        metalness: 0.0,
        envMapIntensity: 0.42,
      });
      const manorGlobals = this.assets.globals;
      const localLights = this.assets.localLights;
      bedMat.onBeforeCompile = (shader) => {
        shader.uniforms.pondClock = waterUniforms.clock;
        shader.uniforms.uPondDaylight = waterUniforms.uDaylight;
        shader.uniforms.uPondOvercast = waterUniforms.uOvercast;
        shader.uniforms.uManorMistColor = manorGlobals.uManorMistColor;
        shader.uniforms.uManorMistOrigin = manorGlobals.uManorMistOrigin;
        shader.uniforms.uManorMistViewDir = manorGlobals.uManorMistViewDir;
        bindLocalLightUniforms(shader.uniforms, localLights.uniforms);

        shader.vertexShader =
          `varying vec3 vTankLocal; varying vec3 vTankWorldPos;\n` +
          shader.vertexShader.replace(
            '#include <begin_vertex>',
            `#include <begin_vertex>
             vTankLocal = position;
             vTankWorldPos = (modelMatrix * vec4(position, 1.0)).xyz;`
          );

        shader.fragmentShader =
          `
          varying vec3 vTankLocal;
          varying vec3 vTankWorldPos;
          uniform float pondClock;
          uniform float uPondDaylight;
          uniform float uPondOvercast;
          uniform vec4 uManorMistColor;
          uniform vec4 uManorMistOrigin;
          uniform vec4 uManorMistViewDir;
          ${getLocalLightsGlslHeader()}
          float tankHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
          float tankNoise(vec2 p) {
            vec2 cell = floor(p), f = fract(p);
            f = f * f * (3.0 - 2.0 * f);
            return mix(
              mix(tankHash(cell), tankHash(cell + vec2(1.0, 0.0)), f.x),
              mix(tankHash(cell + vec2(0.0, 1.0)), tankHash(cell + 1.0), f.x),
              f.y
            );
          }
          ` +
          shader.fragmentShader
            .replace(
              '#include <color_fragment>',
              `#include <color_fragment>
              vec2 p = vTankLocal.xz * 0.14;
              float nx = abs(vTankLocal.x) / 39.5;
              float nz = abs(vTankLocal.z) / 16.0;
              float band = clamp(pow(pow(nx, 4.0) + pow(nz, 4.0), 0.25), 0.0, 1.0);
              float cloud = tankNoise(p * 0.55) * 0.64 + tankNoise(p * 1.7) * 0.36;
              float speck = tankNoise(p * 18.0);
              vec3 sand = mix(vec3(0.244, 0.224, 0.110), vec3(0.465, 0.369, 0.203), cloud);
              vec3 bottom = mix(vec3(0.016, 0.066, 0.056), vec3(0.098, 0.232, 0.150), smoothstep(0.05, 0.93, band));
              bottom *= 0.80 + cloud * 0.44;
              bottom = mix(bottom, sand, smoothstep(0.80, 1.0, band) * 0.45);
              float flow = pondClock * 0.27;
              vec2 c = p * 2.8;
              float v = sin(c.x + sin(c.y * 0.78 + flow) * 1.8 + flow) * sin(c.y + sin(c.x * 0.87 - flow) * 1.8 - flow);
              float lines = pow(max(0.0, v), 6.0) * 0.30 + pow(0.5 + 0.5 * sin(c.x * 0.71 + c.y * 0.78 + 2.0 * v), 14.0) * 0.18;
              float causticLight = mix(0.04, 1.0, smoothstep(0.15, 0.85, uPondDaylight)) * (1.0 - 0.42 * uPondOvercast);
              bottom += vec3(0.32, 0.72, 0.52) * lines * causticLight * (1.0 - smoothstep(0.90, 1.0, band));
              float wallAO = 1.0 - 0.32 * smoothstep(0.78, 1.0, band);
              diffuseColor.rgb *= bottom * wallAO * (0.90 + 0.20 * speck);`
            )
            .replace(
              '#include <lights_fragment_end>',
              `#include <lights_fragment_end>
              ${getLocalLightsGlslEval('vTankWorldPos')}`
            )
            .replace(
              '#include <dithering_fragment>',
              `if (uManorMistColor.a > 0.001) {
                float unitM = max(uManorMistOrigin.w, 0.0001);
                float depthView = dot(vTankWorldPos - uManorMistOrigin.xyz, uManorMistViewDir.xyz) / unitM;
                float distMist = smoothstep(220.0, 1580.0, depthView);
                gl_FragColor.rgb = mix(gl_FragColor.rgb, uManorMistColor.rgb, clamp(distMist * uManorMistColor.a, 0.0, 1.0));
              }
              #include <dithering_fragment>`
            );
      };
      bedMat.customProgramCacheKey = () => 'willowmere-tank-bed-v1';

      const bedMesh = new THREE.Mesh(bedGeo, bedMat);
      bedMesh.name = 'TankPondBed';
      bedMesh.position.set(0, 4.05, 0);
      bedMesh.receiveShadow = true;
      bedMesh.castShadow = false;
      tank.add(bedMesh);
      this.tankUpgradedObjects.push(bedMesh);
      this.tankDisposables.push(bedGeo, bedMat);

      // Small submerged river pebbles echoing Willowmere Pond's shoreline stones
      const pebbleGeo = new THREE.IcosahedronGeometry(1, 0);
      const pebbleMat = new THREE.MeshStandardMaterial({ roughness: 0.88, metalness: 0.02, envMapIntensity: 0.45 });
      const pebbleDefs: Array<[number, number, number, number, number, string]> = [
        [-31, 4.45, 9.5, 2.1, 1.4, '#5a6352'],
        [-28, 4.38, 11.2, 1.6, 1.1, '#7a7459'],
        [-17, 4.42, 8.2, 1.9, 1.3, '#525d52'],
        [-33, 4.35, -9.8, 2.3, 1.6, '#646b57'],
        [-25, 4.32, -11.4, 1.5, 1.1, '#736c54'],
        [29, 4.42, -10.2, 2.2, 1.5, '#596150'],
        [33, 4.36, -7.4, 1.7, 1.2, '#6f6b53'],
        [26, 4.38, 10.6, 2.0, 1.4, '#545f53'],
        [32, 4.34, 8.8, 1.4, 1.1, '#78725a'],
        [4, 4.30, -11.8, 1.6, 1.1, '#5d6654'],
        [-6, 4.32, 11.6, 1.8, 1.2, '#6a6953'],
      ];
      const pebbles = new THREE.InstancedMesh(pebbleGeo, pebbleMat, pebbleDefs.length);
      pebbles.name = 'TankPondPebbles';
      pebbles.receiveShadow = true;
      const pDummy = new THREE.Object3D();
      const pCol = new THREE.Color();
      pebbleDefs.forEach(([px, py, pz, sx, sz, hex], idx) => {
        pDummy.position.set(px, py, pz);
        pDummy.rotation.set(0.15 * idx, idx * 1.1, 0.1 * (idx % 3));
        pDummy.scale.set(sx, 0.65, sz);
        pDummy.updateMatrix();
        pebbles.setMatrixAt(idx, pDummy.matrix);
        pebbles.setColorAt(idx, pCol.set(hex));
      });
      pebbles.instanceMatrix.needsUpdate = true;
      if (pebbles.instanceColor) pebbles.instanceColor.needsUpdate = true;
      tank.add(pebbles);
      this.tankUpgradedObjects.push(pebbles);
      this.tankDisposables.push(pebbleGeo, pebbleMat);

      // 2. Willowmere-style translucent rippling pond water surface (at Open water top Y = 8.95)
      const waterGeo = new THREE.PlaneGeometry(80, 33, 40, 18);
      waterGeo.rotateX(-Math.PI / 2);
      const waterMat = new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        uniforms: {
          clock: waterUniforms.clock,
          warmth: waterUniforms.warmth,
          uDaylight: waterUniforms.uDaylight,
          uOvercast: waterUniforms.uOvercast,
          uRainIntensity: waterUniforms.uRainIntensity,
          uSunDir: waterUniforms.uSunDir,
          uSunColor: waterUniforms.uSunColor,
          uSkyColor: waterUniforms.uSkyColor,
          uViewDir: waterUniforms.uViewDir,
          uApplyOutputEncoding: waterUniforms.uApplyOutputEncoding,
        },
        vertexShader: /* glsl */ `
          varying vec3 vWaterLocal;
          varying float vBand;
          varying mat3 vTankNormalMat;
          uniform float clock;
          void main() {
            float nx = abs(position.x) / 40.0;
            float nz = abs(position.z) / 16.5;
            vBand = clamp(pow(pow(nx, 4.0) + pow(nz, 4.0), 0.25), 0.0, 1.0);
            vec2 p = position.xz * 0.13;
            vec3 wp = position;
            wp.y += (
              sin(p.x * 1.6 + p.y * 0.48 + clock * 1.22) * 0.095 +
              sin(p.y * 2.35 - p.x * 0.41 - clock * 0.95) * 0.072
            ) * (1.0 - smoothstep(0.84, 1.0, vBand));
            vWaterLocal = wp;
            vTankNormalMat = mat3(modelMatrix);
            gl_Position = projectionMatrix * modelViewMatrix * vec4(wp, 1.0);
          }
        `,
        fragmentShader: /* glsl */ `
          uniform float clock;
          uniform float warmth;
          uniform float uDaylight;
          uniform float uOvercast;
          uniform float uRainIntensity;
          uniform vec3 uSunDir;
          uniform vec3 uSunColor;
          uniform vec3 uSkyColor;
          uniform vec3 uViewDir;
          uniform float uApplyOutputEncoding;
          varying vec3 vWaterLocal;
          varying float vBand;
          varying mat3 vTankNormalMat;

          float rainHash(vec2 p) {
            return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
          }

          vec2 rainNormalOffset(vec2 p, float t, float intensity) {
            if (intensity <= 0.01) return vec2(0.0);
            vec2 cell = floor(p * 1.35);
            vec2 f = fract(p * 1.35) - 0.5;
            float h = rainHash(cell);
            float phase = fract(t * (0.75 + 0.5 * h) + h * 7.31);
            float dist = length(f);
            float radius = phase * 0.48;
            float ring = exp(-pow((dist - radius) * 26.0, 2.0)) * (1.0 - phase) * sin((dist - radius) * 48.0);
            vec2 dir = dist > 0.001 ? f / dist : vec2(0.0);
            return dir * ring * 0.055 * intensity;
          }

          void main() {
            vec2 p = vWaterLocal.xz * 0.13;
            float a = p.x * 1.6 + p.y * 0.48 + clock * 1.22;
            float b = p.y * 2.35 - p.x * 0.41 - clock * 0.95;
            float c = p.x * 3.1 + p.y * 4.2 + clock * 0.62 + 0.78 * sin(p.y * 1.4 + clock * 0.39);
            float d = p.x * 4.8 - p.y * 3.3 - clock * 1.04;
            vec2 rainOff =
              rainNormalOffset(p, clock, uRainIntensity) +
              rainNormalOffset(p + vec2(3.7, -2.1), clock * 1.18, uRainIntensity) * 0.7;
            vec3 localNormal = normalize(vec3(
              0.036 * cos(a) - 0.018 * cos(b) + 0.018 * cos(c) + 0.010 * cos(d) + rainOff.x,
              1.0,
              0.022 * cos(a) + 0.045 * cos(b) + 0.020 * cos(c) - 0.013 * cos(d) + rainOff.y
            ));
            vec3 worldNormal = normalize(vTankNormalMat * localNormal);
            vec3 V = normalize(-uViewDir);
            float fresnel = 0.058 + 0.79 * pow(1.0 - max(dot(worldNormal, V), 0.0), 3.3);

            vec3 sunDir = normalize(uSunDir);
            float sunDot = max(dot(worldNormal, normalize(V + sunDir)), 0.0);
            float w1 = sin(p.x * 2.9 - p.y * 1.7 + clock * 1.35);
            float w2 = sin(p.x * 1.9 + p.y * 3.4 - clock * 1.05);
            float w3 = sin((p.x - p.y) * 4.1 + clock * 0.88);
            float organicSparkle = pow(max(0.0, w1 * w2 * 0.5 + 0.5), 10.0) * (0.4 + 0.6 * max(0.0, w3));
            float clearFactor = 1.0 - 0.68 * uOvercast;
            float glints = (0.36 * pow(sunDot, 72.0) + 0.048 * organicSparkle * mix(0.25, 1.0, uDaylight))
              * clearFactor * (1.0 - smoothstep(0.90, 1.001, vBand));

            // Exact Willowmere Pond jade-emerald water tint across daylight/night/overcast
            vec3 dayWater = mix(vec3(0.014, 0.150, 0.138), vec3(0.095, 0.285, 0.215), smoothstep(0.28, 0.985, vBand));
            vec3 nightWater = mix(vec3(0.004, 0.018, 0.036), vec3(0.016, 0.045, 0.068), smoothstep(0.28, 0.985, vBand));
            vec3 waterColor = mix(nightWater, dayWater, smoothstep(0.0, 0.85, uDaylight));
            waterColor = mix(waterColor, uSkyColor * 0.14, uOvercast * 0.35);

            // Match Willowmere Pond's lush foliage-and-sky reflection balance (avoid washed-out pale cyan!)
            vec3 skyReflect = uSkyColor * mix(0.18, 0.44, uDaylight) + uSunColor * warmth * 0.26;
            vec3 foliageBounce = mix(vec3(0.02, 0.05, 0.05), vec3(0.09, 0.19, 0.13), uDaylight);
            float waveMod = 0.5 + 0.5 * sin(p.x * 1.4 - p.y * 1.9 + clock * 0.55);
            vec3 combinedReflect = mix(foliageBounce, skyReflect, 0.30 + 0.18 * waveMod + warmth * 0.24);

            vec3 hue = mix(waterColor, combinedReflect, clamp(fresnel * 1.85, 0.14, 0.62));
            float nearEdge = smoothstep(0.955, 1.0, vBand);
            float strand = exp(-abs(vBand - 0.976 + sin(p.x * 2.1 + p.y * 1.7 - clock * 0.68) * 0.003) * 380.0)
              * smoothstep(0.20, 0.86, sin(p.y * 3.1 + p.x * 0.87) + 0.32 * sin(p.x * 3.8));
            vec3 glintColor = mix(vec3(0.50, 0.70, 0.95), uSunColor * vec3(0.98, 0.98, 0.88), uDaylight);
            hue += glintColor * glints * 1.25 + vec3(0.14, 0.18, 0.12) * mix(0.20, 1.0, uDaylight) * strand;
            hue += uSunColor * (0.14 * warmth * (glints + fresnel * 0.32));

            // Warm TankLantern reflection shimmer at night (TankLantern sits at local [-44, -17])
            float nightAmt = 1.0 - uDaylight;
            if (nightAmt > 0.05) {
              vec2 lanternPos = vec2(-42.0, -16.0);
              float lampDist = length((vWaterLocal.xz - lanternPos) * 0.08);
              float lampPool = exp(-lampDist * lampDist * 0.32) * (0.55 + 0.45 * abs(localNormal.x * 9.0 + localNormal.z * 7.0));
              hue += vec3(1.0, 0.60, 0.22) * lampPool * nightAmt * 0.22;
            }

            hue += vec3(0.18, 0.24, 0.28) * length(rainOff) * 1.6 * mix(0.45, 1.0, uDaylight);

            float alpha = mix(0.28, 0.14, smoothstep(0.48, 0.98, vBand)) + fresnel * 0.34 + glints * 0.32 + strand * 0.20;
            alpha *= 1.0 - 0.18 * nearEdge;
            gl_FragColor = vec4(hue, clamp(alpha, 0.15, 0.62));
            if (uApplyOutputEncoding > 0.5) {
              #include <tonemapping_fragment>
              #include <colorspace_fragment>
            }
          }
        `,
      });

      const waterMesh = new THREE.Mesh(waterGeo, waterMat);
      waterMesh.name = 'TankPondWater';
      waterMesh.position.set(0, 9.45, 0);
      waterMesh.renderOrder = 2;
      tank.add(waterMesh);
      this.tankUpgradedObjects.push(waterMesh);
      this.tankDisposables.push(waterGeo, waterMat);
    }

    // 3. Create 6 pooled Willowmere Pond fish actors swimming cleanly under the translucent water
    for (let i = 0; i < 6; i++) {
      this.tankFish.push(this.createTankPondFish(i));
    }
  }

  /**
   * Synchronize Swing.glb's pendulum hinge and return the exact live world seat & rope sockets
   * for PondAndSwingMotion so the character, seat plank, and ropes move as one coupled system.
   */
  updateAndGetSwingFrame(active: boolean, elapsed: number, duration: number): SwingWorldFrame {
    const period = 3.1;
    const omega = (Math.PI * 2) / period;
    const swingEnd = Math.max(1.4, duration);
    let swingAngleForward = 0;
    let swingVelNorm = 0;

    if (active) {
      const envelope =
        ease(0, 1.15, elapsed) * (1 - ease(Math.max(1.15, swingEnd - 1.25), swingEnd, elapsed));
      const amp = 0.34 * envelope;
      const phase = elapsed * omega;
      swingAngleForward = amp * Math.sin(phase) + 0.012 * envelope * Math.sin(phase * 3);
      swingVelNorm = Math.cos(phase) * envelope;
      // Positive rotation around +swingAxis swings seat backward; negate for forward-positive angle!
      const swingDelta = new THREE.Quaternion().setFromAxisAngle(this.swingAxis, -swingAngleForward);
      this.swingHinge.quaternion.copy(swingDelta.multiply(this.swingRest));
    } else {
      this.swingHinge.quaternion.copy(this.swingRest);
    }

    this.swingHinge.updateMatrixWorld(true);
    const rotDelta = new THREE.Quaternion().setFromAxisAngle(this.swingAxis, -swingAngleForward);
    const seatForward = this.swingForwardRest.clone().applyQuaternion(rotDelta).normalize();
    const seatUp = UP.clone().applyQuaternion(rotDelta).normalize();

    return {
      seatPos: this.swingSeatSocket.getWorldPosition(new THREE.Vector3()),
      seatForward,
      seatUp,
      leftRopePos: this.swingLeftRopeSocket.getWorldPosition(new THREE.Vector3()),
      rightRopePos: this.swingRightRopeSocket.getWorldPosition(new THREE.Vector3()),
      ropeUp: seatUp.clone(),
      swingAngle: swingAngleForward,
      swingVelNorm,
    };
  }

  show(snapshot: WorldSnapshot | null): void {
    this.snapshot = snapshot;
    if (!snapshot) return;
    if (snapshot.world_id && snapshot.world_id !== this.currentWorldId) {
      this.currentWorldId = snapshot.world_id;
      this.despawnVisitor();
    }
    const catalogItems = snapshot.courtyard_catalog?.items;
    if (catalogItems) {
      const nextKinds = new Set<string>();
      for (const [kind, spec] of Object.entries(catalogItems)) {
        if (spec.free_grid) nextKinds.add(kind);
      }
      if (nextKinds.size > 0) this.freeGridKinds = nextKinds;
    }
    this.updateAnchorPlacements(snapshot);
    this.updateCourtyardGrid(snapshot.land?.layout?.items ?? []);
    // 处理中判定用快照里的实际活动相位（acting）+ gift_intent=use，不依赖 game_time（普通 HTTP 零时钟偏移时不返回）。
    const activity = snapshot.life?.activity ?? null;
    const giftId = activity?.gift_id;
    const gift = (snapshot.gifts ?? []).find((g) => g.id === giftId && g.status === 'delivered');
    const isUse = activity?.gift_intent === 'use';
    this.handGiftId = giftId && gift && isUse && activity?.status === 'acting' ? giftId : '';
    this.handGiftKind = this.handGiftId ? (gift?.kind ?? '') : '';
    this.syncGifts(snapshot.gifts ?? [], this.handGiftId);
    this.syncVisitingFish(snapshot.active_visit ?? null);
  }

  tick(now: number, resident: ManorResident): void {
    const manor = this.snapshot?.life?.manor;
    const construction = manor?.rocket;
    const objects = this.snapshot?.life?.objects ?? {};
    const status = construction?.status ?? '';
    const stage = Math.floor(construction?.stage ?? 0);

    const phase = resident.phase;
    const cargo = resident.phaseProp;
    const elapsed = resident.phaseSeconds;
    const progress = resident.phaseProgress;
    const launching = phase === 'launch';

    // Subtle real-time animations & night emissive glow for handcrafted outdoor garden assets
    if (this.pondDaylight) {
      updateOutdoorGardenAtmosphere(1 - this.pondDaylight.value);
    }
    let idx = 0;
    for (const entry of this.gridPlacements.values()) {
      const fn = entry.node.userData.animate as ((t: number) => void) | undefined;
      if (fn) fn(now + idx * 0.37);
      idx++;
    }

    // Rocket & 5 stages
    this.rocket.visible = launching || (stage > 0 && (status === 'building' || status === 'ready'));
    for (let i = 0; i < this.stages.length; i++) {
      this.stages[i].visible = launching || Math.min(i + 1, 4) <= stage;
    }
    const height = launching ? 15 * elapsed + 51 * elapsed * elapsed : 0;
    this.rocket.position.copy(
      this.assets.point(ROCKET_PAD.clone().add(new THREE.Vector3(0, height - 0.012 * (62 / 3.156), 0)))
    );

    this.souvenir.visible = status === 'displayed';
    this.siteBox.visible = cargo !== 'parts' && (Boolean(construction?.box_at_site) || phase === 'construct');
    this.tankBasket.visible = cargo !== 'fish_basket' && Boolean(manor?.empty_basket_at_pool);

    const firewoodCount = manor?.firewood ?? 2;
    if (firewoodCount !== this.lastFirewoodCount) {
      this.lastFirewoodCount = firewoodCount;
      this.onFirewoodCountChange?.(firewoodCount);
    }
    for (let i = 0; i < this.firewood.length; i++) {
      this.firewood[i].visible = false;
    }

    // Launch Flame & Smoke (glTF Y-up: flame stretches along local Y)
    this.toggle('LaunchFlame', launching);
    const flame = this.sceneProps.get('LaunchFlame');
    if (flame) {
      setWorldPosition(flame, this.rocket.position);
      flame.scale.set(1, 1 + 0.24 * Math.sin(elapsed * 27), 1);
    }

    this.toggle('LaunchSmoke', phase === 'ignite' || (launching && elapsed < 1.8));
    const smoke = this.sceneProps.get('LaunchSmoke');
    if (smoke) {
      smoke.scale.setScalar(0.38 + (launching ? 0.42 * elapsed : 0.25 * progress));
    }

    // Delivery Van & MailParcel arc
    this.updateDelivery(now, status, construction?.delivery_at ?? Number.NEGATIVE_INFINITY);

    // Willowmere pond fish swimming in tank
    this.updateSwim(now, manor?.fish ?? []);

    // Tank drop ripple (glTF Y-up: flat along local Y)
    const rippling = phase === 'drop' && cargo === 'fish_basket' && progress > 0.56;
    this.toggle('TankRipple', rippling);
    const ripple = this.sceneProps.get('TankRipple');
    if (ripple && rippling) {
      const s = 0.3 + 1.2 * ease(0.56, 1, progress);
      ripple.scale.set(s, 0.65 * s, s);
    }

    // Indoor & garden props
    this.toggle('BasinMeal', objects.meal?.state === 'ready');
    this.toggle('TableDish', cargo !== 'dish' && objects.dish?.at === 'table');
    this.toggle('SteamBath', phase === 'leave_bath' && cargo === 'steam');
    this.toggle('HotStove', phase === 'cook');
    this.toggle('WashBubbles', phase === 'wash');
    this.toggle('Faucet', phase === 'wash');

    if (phase === 'cook') this.movePuffs('HotStove', elapsed);
    if (phase === 'wash') {
      this.movePuffs('WashBubbles', elapsed);
      const faucet = this.sceneProps.get('Faucet');
      if (faucet) {
        faucet.scale.set(0.85 + 0.15 * Math.sin(elapsed * 15), 1, 1);
      }
    }
    if (phase === 'leave_bath' && cargo === 'steam') {
      const steam = this.sceneProps.get('SteamBath');
      if (steam) {
        setWorldPosition(
          steam,
          this.steamOriginWorld.clone().addScaledVector(UP, progress * 20 * this.assets.unit)
        );
        steam.scale.setScalar(0.65 + progress * 0.6);
      }
    }

    // Swing pendulum is synchronized cleanly by updateAndGetSwingFrame() when resident is swinging;
    // reset hinge to rest when resident is not on the swing.
    if (phase !== 'swing') {
      this.swingHinge.quaternion.copy(this.swingRest);
    }

    this.updateHeldProps(resident);
    this.updateCookingProps(resident);
    this.updateFishing(resident);
    this.updateVisitor(now, resident);
    this.updateHandGift(now, resident);
  }

  private resolveTankFishSpecies(label: string, index: number): number {
    const lo = label.toLowerCase();
    if (lo.includes('grass') || lo.includes('草')) return 0;
    if (lo.includes('crucian') || lo.includes('鲫')) return 1;
    if (lo.includes('tilapia') || lo.includes('罗非')) return 2;
    // Cycle Crucian carp -> Grass carp -> Nile tilapia so even 1–3 fish show rich pond variety
    return [1, 0, 2][index % 3];
  }

  private sampleTankSwimPoint(u: number, index: number): [number, number] {
    const laneZ = [-4.2, 0.4, 4.4, -2.5, 2.8, -0.8][index % 6];
    const rx = 25.5 - (index % 3) * 2.0;
    const rz = 4.6 + (index % 2) * 1.2;
    const x = rx * Math.sin(u) + 2.2 * Math.sin(2 * u + index * 1.3);
    const z = laneZ + rz * Math.cos(u) * 0.78 + 1.15 * Math.sin(2 * u + index * 1.7);
    return [THREE.MathUtils.clamp(x, -28.0, 28.0), THREE.MathUtils.clamp(z, -9.2, 9.2)];
  }

  private updateSwim(now: number, stock: string[]): void {
    const count = Math.min(stock.length, this.tankFish.length);
    for (let i = 0; i < this.tankFish.length; i++) {
      const actor = this.tankFish[i];
      const present = i < count;
      actor.root.visible = present;
      if (!present) continue;

      const label = stock[i] ?? '';
      let seed = 0;
      for (let c = 0; c < label.length; c++) {
        seed = (Math.imul(seed, 31) + label.charCodeAt(c)) >>> 0;
      }

      const desiredKind = this.resolveTankFishSpecies(label, i);
      if (actor.kind !== desiredKind && this.pondFishGeometries[desiredKind]) {
        actor.kind = desiredKind;
        actor.mesh.geometry = this.pondFishGeometries[desiredKind];
        const spec = WILLOWMERE_SPECIES[desiredKind] ?? WILLOWMERE_SPECIES[0];
        const sizeScale = spec.length * (0.068 + (i % 3) * 0.005);
        actor.root.scale.setScalar(sizeScale);
      }

      const speed = 0.36 + (i % 3) * 0.055;
      const phase = (seed % 997) * 0.011 + i * 2.094;
      const dir = i % 2 === 0 ? 1 : -1;
      const t = positiveRepeat(now, 3600) * speed + phase;
      const u = t * dir;
      const du = 0.025 * dir;

      const [lx, lz] = this.sampleTankSwimPoint(u, i);
      const [nx, nz] = this.sampleTankSwimPoint(u + du, i);
      const [px, pz] = this.sampleTankSwimPoint(u - du, i);

      const vx = (nx - px) / (2 * 0.025);
      const vz = (nz - pz) / (2 * 0.025);
      const heading = Math.atan2(vz, vx);
      const headingNext = Math.atan2(nz - lz, nx - lx);
      const headingPrev = Math.atan2(lz - pz, lx - px);
      let dHeading = ((headingNext - headingPrev + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
      const turnRate = dHeading / 0.025;
      const speedMag = Math.hypot(vx, vz);

      // Gently glide over the submerged stone at tank local (-24, 4.8, 6) while staying cleanly submerged under Y = 25.51
      const stoneDistSq = ((lx + 24) / 8.5) ** 2 + ((lz - 6) / 6.2) ** 2;
      const stoneLift = 0.45 * Math.exp(-stoneDistSq);
      const depthBob = 0.24 * Math.sin(t * 1.15 + i * 1.7);
      const yLayout = 22.25 + depthBob + stoneLift;

      actor.root.position.copy(this.assets.point([211 + lx, yLayout, 149 + lz]));
      actor.root.rotation.set(0, -heading, 0);

      // Organic banking into curves & subtle pitch with vertical bob
      actor.body.rotation.x = THREE.MathUtils.clamp(turnRate * 0.14, -0.32, 0.32) + 0.05 * Math.sin(t * 2.1 + i);
      actor.body.rotation.z = THREE.MathUtils.clamp(0.08 * Math.cos(t * 1.15 + i * 1.7), -0.18, 0.18);

      // Drive Willowmere Pond's S-curve swimming shader (phase & tail sway amplitude)
      actor.wave.value.x = positiveRepeat(now, 3600) * (5.2 + (i % 3) * 0.55) + phase * 3.0;
      actor.wave.value.y = THREE.MathUtils.clamp(0.135 + speedMag * 0.0022 + Math.abs(turnRate) * 0.035, 0.13, 0.26);
    }
  }

  private updateDelivery(now: number, status: string, deliveryAt: number): void {
    const t = now - deliveryAt;
    const visible = Number.isFinite(t) && t >= -7 && t <= 6;
    this.toggle('Van', visible);
    this.toggle('MailParcel', status === 'mailbox' || (t >= -1.6 && t < 0));

    const parcel = this.sceneProps.get('MailParcel');
    if (parcel) setWorldPosition(parcel, this.mailboxWorld);
    if (!visible) return;

    const stop = new THREE.Vector3(1334, 0, 196);
    const from = t < -1.6 ? new THREE.Vector3(1470, 0, 354) : stop;
    const to = t < -1.6 ? stop : new THREE.Vector3(1512, 0, 75);
    const weight = t < -1.6 ? ease(-7, -1.6, t) : ease(1.8, 6, t);

    const van = this.sceneProps.get('Van');
    if (van) {
      this.placeProp(
        van,
        this.assets.point(from.clone().lerp(to, weight)),
        this.assets.yaw(t < 1.8 ? -2.25 : 0.87)
      );
    }

    if (parcel && t >= -1.6 && t < 0) {
      const transfer = ease(-1.6, 0, t);
      const pickup = this.assets.point(stop.clone().add(new THREE.Vector3(3, 31, 0)));
      const arcPos = pickup
        .lerp(this.mailboxWorld, transfer)
        .addScaledVector(UP, 11 * this.assets.unit * Math.sin(transfer * Math.PI));
      setWorldPosition(parcel, arcPos);
    }
  }

  private updateHeldProps(resident: ManorResident): void {
    const blend = resident.propBlend;
    for (const [key, prop] of this.heldProps.entries()) {
      if (key === 'phone' && resident.phoneWorldPose) {
        prop.visible = resident.phoneWorldPose.visible;
        if (prop.visible) {
          setWorldPose(prop, resident.phoneWorldPose.position, resident.phoneWorldPose.quaternion);
        }
        continue;
      }
      if (key === 'axe' && resident.usingProceduralChopWood) {
        prop.visible = false;
        continue;
      }
      const first = resident.posedProps[key];
      const next = resident.nextProps[key];
      const track = blend < 0.5 ? first : next;
      const carrying =
        resident.phase === 'carry' &&
        resident.phaseProp === key &&
        !(key === 'fish_basket' && resident.usingProceduralFishBasin);
      prop.visible = Boolean(track) || carrying;

      if (track) {
        const s0 = first && next ? first : track;
        const s1 = first && next ? next : track;
        const p0 = this.assets.point(s0[0]);
        const p1 = this.assets.point(s1[0]);
        const q0 = this.trackRotation(s0);
        const q1 = this.trackRotation(s1);
        this.placeProp(prop, p0.lerp(p1, blend), q0.slerp(q1, blend));

        for (let i = 0; i < 4; i++) {
          const sub = track[i + 3];
          if (!sub || sub.length === 0) continue;
          const child = findByPrefix(prop, SUBPART_PREFIXES[i]);
          if (!child) continue;
          child.visible = Boolean(sub[0]);
          if (i !== 0) {
            const sub0 = s0[i + 3];
            const sub1 = s1[i + 3];
            const a = (sub0 && sub0.length > 1 ? Number(sub0[1]) : 0) || 0;
            const b = (sub1 && sub1.length > 1 ? Number(sub1[1]) : 0) || 0;
            child.quaternion.setFromAxisAngle(X_AXIS, lerpAngleRadians(a, b, blend));
          }
        }
        if (key === 'book' && resident.phase === 'read') {
          const leaf = findByPrefix(prop, 'TurningPage');
          if (leaf) {
            const turn = pageTurn(resident.phaseSeconds, resident.phaseDuration);
            // Reach before the paper starts to lift and let go just before it settles.
            const sweep = THREE.MathUtils.smoothstep(turn, 0.14, 0.93);
            leaf.quaternion.setFromAxisAngle(X_AXIS, -Math.PI * sweep);
            leaf.visible = turn < 0.91;
            resident.followReadingPage(leaf, turn);
          }
        }
      } else if (carrying) {
        this.placeProp(prop, resident.carryPoint, resident.rotation);
        const cover = prop.getObjectByName('BookCover');
        if (cover) cover.quaternion.setFromAxisAngle(X_AXIS, Math.PI);
        if (key === 'fish_basket') {
          const catchNode = findByPrefix(prop, 'Catch');
          if (catchNode) catchNode.visible = true;
        }
      }
    }
  }

  private updateCookingProps(resident: ManorResident): void {
    const cut = resident.prepCutPoint;
    this.prepIngredients.visible = resident.phase === 'cook';
    this.prepKnife.visible = cut !== null;
    if (!cut) return;

    const grip = resident.prepGripWorldPosition;
    const edge = cut.clone().addScaledVector(UP, 0.94 * this.assets.unit);
    const direction = edge.sub(grip);
    const length = direction.length();
    direction.normalize();
    const lateral = UP.clone().cross(direction).normalize();
    const up = direction.clone().cross(lateral);
    const rotation = new THREE.Quaternion().setFromRotationMatrix(
      new THREE.Matrix4().makeBasis(lateral, up, direction),
    );
    setWorldPose(this.prepKnife, grip, rotation);
    this.prepBlade.scale.z = length / (7.8 * this.assets.unit);
  }

  private updateFishing(resident: ManorResident): void {
    const phase = resident.phase;
    // When ManorResident renders the procedural flexible fishing rod, bobber, and emerging fish,
    // keep the legacy static rod/float/line hidden to prevent duplicate props.
    const shown =
      !resident.usingProceduralFishing &&
      (phase === 'cast' || phase === 'fish_wait' || phase === 'reel' || phase === 'reel_empty');
    this.toggle('FishingRod', shown);
    this.toggle('FishingFloat', shown);
    this.fishingLine.visible = shown;
    if (!shown) return;

    const t = resident.phaseSeconds;
    const progress = resident.phaseProgress;
    const tip = this.assets.point([809, 43 + Math.sin(t * 5) * 2, 263]);
    const hand = resident.rightHandWorldPosition;
    const rod = this.sceneProps.get('FishingRod');

    if (rod) {
      const direction = tip.clone().sub(hand);
      const len = direction.length();
      if (len > 1e-5) {
        const xAxis = direction.clone().divideScalar(len);
        const yAxis = UP.clone().projectOnPlane(xAxis);
        if (yAxis.lengthSq() < 1e-6) yAxis.set(0, 0, 1).projectOnPlane(xAxis);
        yAxis.normalize();
        const zAxis = new THREE.Vector3().crossVectors(xAxis, yAxis).normalize();
        const basis = new THREE.Matrix4().makeBasis(xAxis, yAxis, zAxis);
        const rot = new THREE.Quaternion().setFromRotationMatrix(basis);
        this.placeProp(rod, hand, rot);
        rod.scale.set(len / (48 * this.assets.unit), 1, 1);
      }
    }

    const bob = this.assets.point([799, -3.15 + Math.sin(t * 3) * 0.42, 321]);
    if (phase === 'cast') {
      bob.copy(tip).lerp(bob, ease(0, 1, progress));
    } else if (phase === 'reel' || phase === 'reel_empty') {
      if (phase === 'reel') {
        bob.y -= Math.sin(progress * Math.PI) * 4 * this.assets.unit;
      }
      bob.lerp(tip, ease(0.38, 1, progress));
    }

    const floatNode = this.sceneProps.get('FishingFloat');
    if (floatNode) setWorldPosition(floatNode, bob);

    const mid = tip.clone().add(bob).multiplyScalar(0.5).addScaledVector(UP, -9 * this.assets.unit);
    const posAttr = this.fishingLineGeo.getAttribute('position') as THREE.BufferAttribute;
    posAttr.setXYZ(0, tip.x, tip.y, tip.z);
    posAttr.setXYZ(1, mid.x, mid.y, mid.z);
    posAttr.setXYZ(2, bob.x, bob.y, bob.z);
    posAttr.needsUpdate = true;
  }

  private createRocket(name: string, at: THREE.Vector3, scale: number): THREE.Group {
    const model = this.assets.instantiateModel('Rocket', this.root);
    model.name = name;
    model.position.copy(this.assets.point(at));
    model.quaternion.copy(this.assets.yaw(Math.PI / 4));
    model.scale.multiplyScalar((62 / 3.156) * scale);
    return model;
  }

  private createTankPondFish(index: number): TankFishActor {
    const kind = [1, 0, 2][index % 3];
    const geo = this.pondFishGeometries[kind] ?? this.pondFishGeometries[0];
    const wave = { value: new THREE.Vector2(index * 1.9, 0.15) };
    const mat = createWillowmereFishMaterial(wave);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = false;
    mesh.receiveShadow = true;

    const body = new THREE.Group();
    body.add(mesh);

    const root = new THREE.Group();
    root.name = `鱼缸池塘鱼_${index + 1}`;
    const spec = WILLOWMERE_SPECIES[kind] ?? WILLOWMERE_SPECIES[0];
    root.scale.setScalar(spec.length * (0.068 + (index % 3) * 0.005));
    root.add(body);
    root.visible = false;
    this.root.add(root);

    return { root, body, mesh, mat, wave, kind };
  }

  private copyHeldProp(kind: string, name: string, at: THREE.Vector3): THREE.Group {
    const wrapper = new THREE.Group();
    wrapper.name = name;
    wrapper.position.copy(this.assets.point(at));
    this.root.add(wrapper);

    const template = this.heldProps.get(kind);
    if (template) {
      const cloned = template.clone(true);
      cloned.visible = true;
      cloned.position.set(0, 0, 0);
      cloned.scale.multiplyScalar(SCENE_SCALE);
      wrapper.add(cloned);
    }
    wrapper.visible = false;
    return wrapper;
  }

  private movePuffs(key: string, t: number): void {
    const group = this.sceneProps.get(key);
    if (!group) return;
    let i = 0;
    for (const child of group.children) {
      // glTF Y-up: puff children rise along local +Y in layout units
      child.position.y = 3.5 + positiveRepeat(t * (7.5 + i * 0.7) + i * 3.2, 17);
      i++;
    }
  }

  private placeProp(prop: THREE.Object3D, point: THREE.Vector3, rotation: THREE.Quaternion): void {
    setWorldPose(prop, point, rotation.clone().multiply(this.propImportRotation));
  }

  private trackRotation(sample: PropSample): THREE.Quaternion {
    return this.assets.rotation(EstateAssets.vec(sample[1]), EstateAssets.vec(sample[2]));
  }

  private toggle(key: string, active: boolean): void {
    const node = this.sceneProps.get(key);
    if (node && node.visible !== active) node.visible = active;
  }

  // ----------------- Anchor Placements (Unity ManorView.UpdatePlacements) -----------------

  private updateAnchorPlacements(world: WorldSnapshot): void {
    const visible = new Set<string>();
    for (const obj of world.land?.objects ?? []) {
      const kind = obj.type;
      if (!obj.stored && !obj.grid && (obj.origin === 'player' || kind === 'potted_pitcher_plant')) {
        this.showAnchorPlacement(obj.id, kind, obj.anchor, obj.turns ?? 0, visible);
      }
    }
    for (const [id, entry] of this.anchorPlacements.entries()) {
      if (!visible.has(id)) {
        this.root.remove(entry.node);
        this.disposeNodeGeometries(entry.node);
        this.anchorPlacements.delete(id);
      }
    }
  }

  private showAnchorPlacement(id: string, kind: string, anchor: string, turns: number, visible: Set<string>): void {
    const pt = this.assets.layout.placements[anchor];
    if (!pt || !id) return;
    visible.add(id);

    const existing = this.anchorPlacements.get(id);
    if (!existing || existing.kind !== kind) {
      if (existing) this.root.remove(existing.node);
      const node = new THREE.Group();
      node.name = `placement_${kind}_${id}`;
      this.buildPlacementGeometry(node, kind);
      this.root.add(node);
      this.anchorPlacements.set(id, { node, kind });
    }
    const target = this.anchorPlacements.get(id)!;
    target.node.position.copy(this.assets.point(pt));
    target.node.rotation.y = turns * Math.PI / 2;
  }

  furnishingNode(id: string): THREE.Group | undefined {
    return this.gridPlacements.get(id)?.node ?? this.anchorPlacements.get(id)?.node;
  }

  makeFurnishing(kind: string): THREE.Group {
    const model = new THREE.Group();
    this.buildPlacementGeometry(model, kind);
    return model;
  }

  gridPoint(x: number, y: number): THREE.Vector3 {
    return this.assets.point([640 + x * 56, 1, -195 + y * 48]);
  }

  gridFootprintPoint(x: number, y: number, kind: string, turns = 0): THREE.Vector3 {
    const [w, d] = outdoorGridFootprint(kind, turns);
    return this.gridPoint(x + (w - 1) * 0.5, y + (d - 1) * 0.5);
  }

  private buildPlacementGeometry(parent: THREE.Group, kind: string): void {
    const outdoor = buildOutdoorGardenModel(kind, this.assets.unit);
    if (outdoor) {
      parent.add(outdoor);
      if (outdoor.userData.animate) {
        parent.userData.animate = outdoor.userData.animate;
      }
      return;
    }

    const u = this.assets.unit;
    const part = (
      shape: 'cylinder' | 'box' | 'sphere',
      x: number,
      y: number,
      z: number,
      sx: number,
      sy: number,
      sz: number,
      matKey: string,
      hex: string
    ) => {
      let geo: THREE.BufferGeometry;
      if (shape === 'cylinder') geo = new THREE.CylinderGeometry(0.5, 0.5, 1, 16);
      else if (shape === 'sphere') geo = new THREE.SphereGeometry(0.5, 14, 12);
      else geo = new THREE.BoxGeometry(1, 1, 1);

      const mesh = new THREE.Mesh(geo, this.assets.colorMaterial(matKey, hex));
      mesh.position.copy(this.assets.direction([x, y, z]));
      mesh.scale.set(sx * u, sy * u, sz * u);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      parent.add(mesh);
      return mesh;
    };

    switch (kind) {
      case 'table_lamp':
        part('cylinder', 0, 1, 0, 10, 2, 10, 'placement-brass', '#af8d59');
        part('cylinder', 0, 7, 0, 1.7, 12, 1.7, 'placement-brass', '#af8d59');
        {
          const shade = part('cylinder', 0, 14, 0, 13, 7, 13, 'placement-linen', '#f6db9f');
          const m = shade.material as THREE.MeshStandardMaterial;
          m.emissive.set('#ffb85c');
          m.emissiveIntensity = 0.25;
        }
        break;
      case 'wind_chime':
        part('box', 0, 1, 0, 12, 2, 12, 'placement-wood', '#805739');
        part('box', -5, 9, 0, 1.2, 17, 1.2, 'placement-wood', '#805739');
        part('box', 0, 17, 0, 11, 1.2, 11, 'placement-wood', '#805739');
        for (let i = 0; i < 3; i++) {
          part('cylinder', i * 3 - 2, 12, 0, 1.7, 4 + i, 1.7, 'placement-brass', '#af8d59');
        }
        break;
      case 'picture_frame':
        part('box', 0, 5, 0, 12, 10, 12, 'placement-wood', '#805739');
        part('box', 0, 5, 6.2, 9, 7, 0.6, 'placement-picture', '#a3b5aa');
        break;
      case 'herb_planter':
        part('box', 0, 5, 0, 22, 10, 14, 'placement-cedar', '#8c6244');
        part('box', 0, 10.2, 0, 19, 1.5, 11, 'placement-soil', '#543d2e');
        for (let i = -1; i <= 1; i++) {
          part('sphere', i * 6, 14, 0, 7, 8, 7, 'placement-herb', '#6c9150');
        }
        break;
      case 'garden_lantern':
        part('cylinder', 0, 2, 0, 14, 4, 14, 'placement-stone', '#8f8b82');
        part('cylinder', 0, 11, 0, 6, 14, 6, 'placement-stone', '#9a968c');
        {
          const lamp = part('box', 0, 21, 0, 9, 8, 9, 'placement-lantern-core', '#ffd38a');
          const m = lamp.material as THREE.MeshStandardMaterial;
          m.emissive.set('#ffae42');
          m.emissiveIntensity = 1.4;
        }
        part('cylinder', 0, 27, 0, 16, 4, 16, 'placement-stone-dark', '#77746d');
        break;
      case 'wooden_bench':
        part('box', 0, 11, 0, 32, 3, 12, 'placement-wood', '#8d6241');
        part('box', -12, 5.5, 0, 3, 11, 10, 'placement-wood-dark', '#6c492f');
        part('box', 12, 5.5, 0, 3, 11, 10, 'placement-wood-dark', '#6c492f');
        break;
      case 'stone_ornament':
        part('cylinder', 0, 4, 0, 16, 8, 16, 'placement-stone', '#8f8b82');
        part('cylinder', 0, 8.6, 0, 12, 1.4, 12, 'placement-water-basin', '#6f9ea8');
        part('sphere', 5, 10, 3, 5, 4, 5, 'placement-moss', '#6e8c54');
        break;
      case 'bamboo_pot':
        part('cylinder', 0, 6, 0, 12, 12, 12, 'placement-clay', '#a86146');
        part('cylinder', 0, 7, 0, 10, 1, 10, 'placement-soil', '#584032');
        for (let i = -1; i <= 1; i++) {
          part('cylinder', i * 5, 19, 0, 2, 26, 2, 'placement-bamboo', '#6c9150');
        }
        break;
      case 'string_lights':
        part('cylinder', -14, 1.5, 0, 2.4, 3, 2.4, 'placement-wood-dark', '#6c492f');
        part('cylinder', 14, 1.5, 0, 2.4, 3, 2.4, 'placement-wood-dark', '#6c492f');
        part('cylinder', -14, 20, 0, 1.4, 40, 1.4, 'placement-wood', '#8d6241');
        part('cylinder', 14, 20, 0, 1.4, 40, 1.4, 'placement-wood', '#8d6241');
        part('cylinder', 0, 36, 0, 1.1, 34, 1.1, 'placement-brass', '#af8d59');
        for (let i = -2; i <= 2; i++) {
          const bulb = part('sphere', i * 6, 33, 0, 2.6, 2.6, 2.6, 'placement-lantern-core', '#ffd38a');
          const mat = bulb.material as THREE.MeshStandardMaterial;
          mat.emissive.set('#ffae42');
          mat.emissiveIntensity = 1.25;
        }
        break;
      case 'tea_stool':
        part('cylinder', 0, 6, 0, 14, 12, 14, 'placement-wood-dark', '#6c492f');
        part('cylinder', 0, 7.5, 0, 15, 2, 15, 'placement-wood', '#8d6241');
        part('cylinder', 0, 9, 0, 8.5, 1, 8.5, 'placement-wood-light', '#9a7a54');
        break;
      default:
        part('cylinder', 0, 3.5, 0, 13, 7, 13, 'placement-clay', '#a86146');
        part('cylinder', 0, 7.2, 0, 11, 0.7, 11, 'placement-soil', '#584032');
        part('sphere', 0, 11, 0, 6, 9, 6, 'placement-leaf', '#749352');
        part('sphere', 0, 16, 0, 5, 3, 5, 'placement-petal', '#f6e6b3');
        break;
    }
  }

  // ----------------- P5 Courtyard 8x6 Free Grid Placement -----------------

  private disposeNodeGeometries(node: THREE.Group): void {
    node.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.geometry.dispose();
      }
    });
  }

  private updateCourtyardGrid(items: CourtyardLayoutItem[]): void {
    const active = new Set<string>();
    const allowedKinds =
      this.freeGridKinds ??
      new Set([
        'herb_planter',
        'bamboo_pot',
        'garden_lantern',
        'string_lights',
        'wooden_bench',
        'tea_stool',
        'stone_ornament',
      ]);
    for (const item of items) {
      if (!item.id || !item.grid || item.grid.length < 2) continue;
      const kind = item.kind || item.type || '';
      // Draw the free-placement courtyard kinds from server catalog; legacy anchor/fixed items are drawn separately.
      if (!allowedKinds.has(kind)) {
        continue;
      }
      active.add(item.id);
      const turns = item.turns ?? 0;
      const sig = `${kind}:${item.grid[0]},${item.grid[1]}:${turns}`;
      const existing = this.gridPlacements.get(item.id);
      if (!existing || existing.sig !== sig) {
        if (existing) {
          this.disposeNodeGeometries(existing.node);
          this.root.remove(existing.node);
        }
        const node = new THREE.Group();
        node.name = `courtyard_grid_${kind}_${item.id}`;
        this.buildPlacementGeometry(node, kind);
        // Center multi-cell outdoor assets across their occupied grid footprint
        node.position.copy(this.gridFootprintPoint(item.grid[0], item.grid[1], kind, turns));
        this.root.add(node);
        this.gridPlacements.set(item.id, { node, sig });
      }
      this.gridPlacements.get(item.id)!.node.rotation.y = turns * Math.PI / 2;
    }
    for (const [id, entry] of this.gridPlacements.entries()) {
      if (!active.has(id)) {
        this.disposeNodeGeometries(entry.node);
        this.root.remove(entry.node);
        this.gridPlacements.delete(id);
      }
    }
  }

  // ----------------- S3 Gift Physical Evidence -----------------

  private syncGifts(gifts: GiftRecord[], handGiftId: string): void {
    const active = new Set<string>();
    let deliveredSlot = 0;
    for (const gift of gifts) {
      if (!gift.id) continue;
      active.add(gift.id);
      const processing = gift.status === 'delivered' && handGiftId === gift.id;
      const mode = processing ? 'hand' : gift.status || 'delivered';
      const slot = !processing && gift.status === 'delivered' ? deliveredSlot++ : 0;
      const pos = processing ? new THREE.Vector3() : this.giftPosition(gift, slot);
      const existing = this.giftMeshes.get(gift.id);
      if (existing && existing.mode === mode) {
        if (!processing) existing.node.position.copy(pos);
        continue;
      }
      // 同一 ID 切换模式时：先释放旧节点（含场景移除 + dispose），再创建新节点，
      // 保证 delivery→hand→in_use 每个阶段只有同一礼物的一份可见节点，绝不残留旧节点。
      this.removeGiftNode(gift.id);
      const node = new THREE.Group();
      node.name = `gift_${gift.kind}_${gift.id}`;
      this.buildGiftGeometry(node, gift.kind, processing ? undefined : gift.status);
      if (!processing) node.position.copy(pos);
      this.root.add(node);
      this.giftMeshes.set(gift.id, { node, mode });
    }
    for (const id of [...this.giftMeshes.keys()]) {
      if (!active.has(id)) this.removeGiftNode(id);
    }
  }

  /** tick 里每帧跟随角色手部/接触点；仅实际操作窗口 act_at≤now<leave_at 且 gift_intent=use 时播放低幅取用反馈。 */
  private updateHandGift(now: number, resident: ManorResident): void {
    const entry = this.handGiftId ? this.giftMeshes.get(this.handGiftId) : undefined;
    const activity = this.snapshot?.life?.activity ?? null;
    const inWindow =
      !!activity &&
      typeof activity.act_at === 'number' &&
      typeof activity.leave_at === 'number' &&
      now >= activity.act_at &&
      now < activity.leave_at;
    if (!entry) {
      this.clearGiftUseFeedback();
      return;
    }
    entry.node.position.copy(resident.carryPoint);
    entry.node.visible = inWindow;
    if (inWindow) {
      this.animateGiftUseFeedback(now, entry.node);
    } else {
      this.clearGiftUseFeedback();
    }
  }

  private clearGiftUseFeedback(): void {
    if (this.giftUseFeedback) {
      this.disposeNodeGeometries(this.giftUseFeedback);
      this.giftUseFeedback.removeFromParent();
      this.giftUseFeedback = null;
    }
    this.giftUseFeedbackKind = '';
    this.giftUseFeedbackStart = 0;
  }

  private ensureGiftUseFeedback(kind: string, node: THREE.Group, now: number): void {
    if (this.giftUseFeedback && this.giftUseFeedbackKind === kind && this.giftUseFeedback.parent === node) {
      return;
    }
    this.clearGiftUseFeedback();
    const u = this.assets.unit;
    const group = new THREE.Group();
    group.name = `gift_use_feedback_${kind}`;
    if (kind === 'tea_set') {
      for (let i = 0; i < 3; i++) {
        const mat = this.assets.colorMaterial(`gift-steam-${i}`, '#eef2f4', 0.5);
        const puff = new THREE.Mesh(new THREE.SphereGeometry(0.5, 8, 8), mat);
        puff.scale.setScalar(3.5 * u);
        puff.userData = { phase: i, baseY: 15 + i * 3 };
        puff.position.copy(this.assets.direction([0, 15 + i * 3, 0]));
        group.add(puff);
      }
    } else if (kind === 'story_book') {
      const mat = this.assets.colorMaterial('gift-page-flip', '#f2e8d5');
      const page = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mat);
      page.scale.set(13 * u, 0.4 * u, 9 * u);
      page.position.copy(this.assets.direction([0, 5, 0]));
      group.add(page);
    } else if (kind === 'flower_seeds') {
      for (let i = 0; i < 5; i++) {
        const mat = this.assets.colorMaterial(`gift-seed-${i}`, '#7ba05b');
        const seed = new THREE.Mesh(new THREE.SphereGeometry(0.5, 6, 6), mat);
        seed.scale.setScalar(1.6 * u);
        seed.userData = { phase: i };
        seed.position.copy(this.assets.direction([(i - 2) * 4, 5, 0]));
        group.add(seed);
      }
    }
    node.add(group);
    this.giftUseFeedback = group;
    this.giftUseFeedbackKind = kind;
    this.giftUseFeedbackStart = now;
  }

  private animateGiftUseFeedback(now: number, node: THREE.Group): void {
    const kind = this.handGiftKind;
    this.ensureGiftUseFeedback(kind, node, now);
    const group = this.giftUseFeedback;
    if (!group) return;
    const cycle = ((now - this.giftUseFeedbackStart) % 2.4) / 2.4;
    if (kind === 'tea_set') {
      // 茶杯轻微抬起 + 蒸汽上升消散
      node.position.y += 0.02 * Math.sin(now * 4.0);
      for (const child of group.children) {
        const i = Number((child.userData as { phase: number }).phase ?? 0);
        const rise = (cycle + i * 0.33) % 1;
        const baseY = (child.userData as { baseY: number }).baseY;
        child.position.copy(this.assets.direction([0, baseY + rise * 8, 0]));
        ((child as THREE.Mesh).material as THREE.MeshStandardMaterial).opacity = 0.45 * (1 - rise);
      }
    } else if (kind === 'story_book') {
      // 翻页 + 轻微低头
      const page = group.children[0];
      if (page) page.rotation.y = Math.sin(cycle * Math.PI * 2) * 0.85;
      node.rotation.x = 0.05 * Math.sin(now * 2.0);
    } else if (kind === 'flower_seeds') {
      // 撒种：从手边散落到盆栽点
      for (const child of group.children) {
        const i = Number((child.userData as { phase: number }).phase ?? 0);
        const phase = (cycle + i * 0.2) % 1;
        child.position.copy(this.assets.direction([
          (i - 2) * 4 + phase * 5,
          5 * (1 - phase),
          phase * 4,
        ]));
      }
    }
  }

  private removeGiftNode(id: string): void {
    const entry = this.giftMeshes.get(id);
    if (!entry) return;
    this.disposeGiftNode(entry.node);
    this.root.remove(entry.node);
    this.giftMeshes.delete(id);
  }

  private disposeGiftNode(node: THREE.Group): void {
    this.disposeNodeGeometries(node);
  }

  private giftPosition(gift: GiftRecord, deliveredSlot = 0): THREE.Vector3 {
    if (gift.status === 'delivered') {
      // 未拆的包裹放在院中靠近门的位置，多份包裹按槽位错开不重叠
      const col = deliveredSlot % 3;
      const row = Math.floor(deliveredSlot / 3);
      return this.assets.point([590 + col * 24, 1.0, 150 + row * 20]);
    }
    const anchor = GIFT_DESTINATION_ANCHORS[gift.destination || ''] || 'yard';
    const off = GIFT_OFFSETS[gift.kind] ?? [0, 3, 0];
    return this.routes.at(anchor).add(this.assets.direction(off));
  }

  private buildGiftGeometry(node: THREE.Group, kind: string, status?: string): void {
    const u = this.assets.unit;
    const part = (
      shape: 'cylinder' | 'box' | 'sphere',
      x: number,
      y: number,
      z: number,
      sx: number,
      sy: number,
      sz: number,
      matKey: string,
      hex: string
    ): THREE.Mesh => {
      let geo: THREE.BufferGeometry;
      if (shape === 'cylinder') geo = new THREE.CylinderGeometry(0.5, 0.5, 1, 16);
      else if (shape === 'sphere') geo = new THREE.SphereGeometry(0.5, 14, 12);
      else geo = new THREE.BoxGeometry(1, 1, 1);
      const mesh = new THREE.Mesh(geo, this.assets.colorMaterial(matKey, hex));
      mesh.position.copy(this.assets.direction([x, y, z]));
      mesh.scale.set(sx * u, sy * u, sz * u);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      node.add(mesh);
      return mesh;
    };

    if (status === 'delivered') {
      // 未拆的包裹：棕纸箱 + 十字丝带
      part('box', 0, 8, 0, 16, 16, 12, 'gift-wrap', '#c98a5e');
      part('box', 0, 8, 0, 16, 3, 13, 'gift-ribbon', '#e8c06a');
      part('box', 0, 16, 0, 3, 16, 13, 'gift-ribbon', '#e8c06a');
      return;
    }
    switch (kind) {
      case 'tea_set':
        part('cylinder', 0, 5, 0, 9, 4, 9, 'gift-ceramic', '#b08d6a');
        part('sphere', 0, 9, 0, 8, 7, 8, 'gift-ceramic', '#b08d6a');
        part('cylinder', 6, 8, 0, 1.5, 4, 1.5, 'gift-ceramic-dark', '#9a7a54');
        part('cylinder', -8, 5, 0, 1.5, 6, 1.5, 'gift-ceramic-dark', '#9a7a54');
        part('cylinder', -4, 3, 4, 3.5, 3, 3.5, 'gift-ceramic', '#b08d6a');
        part('cylinder', 4, 3, 4, 3.5, 3, 3.5, 'gift-ceramic', '#b08d6a');
        break;
      case 'story_book':
        part('box', 0, 3, 0, 16, 3, 11, 'gift-book', '#7a5c3a');
        part('box', 0, 3, 5.6, 13, 2, 0.6, 'gift-page', '#f2e8d5');
        break;
      case 'flower_seeds':
        part('box', 0, 5, 0, 9, 10, 5, 'gift-packet', '#d9b98a');
        part('box', 0, 11, 0, 7, 2, 3, 'gift-packet-top', '#b08d5a');
        break;
      default:
        part('box', 0, 4, 0, 10, 8, 8, 'gift-wrap', '#c98a5e');
        break;
    }
  }

  // ----------------- P4 3D Visiting Fish Entity -----------------

  private syncVisitingFish(activeVisit: ActiveVisitState | null): void {
    const vid = activeVisit?.status === 'active' ? activeVisit.visit_id || '' : '';
    if (!vid) {
      if (this.visitorGroup) {
        if (this.visitorPhase === 'leaving') return;
        if (this.visitorPhase === 'entering' || this.visitorPhase === 'staying') {
          this.visitorPhase = 'leaving';
          this.visitorPhaseStartedAt = 0;
          this.visitorPhaseDuration = VISIT_LEAVE_DURATION;
          this.playVisitorPose('walk', 0);
          return;
        }
      }
      this.despawnVisitor();
      return;
    }
    if (vid === this.spawnedVisitorId && this.visitorGroup) return;

    this.despawnVisitor();
    const group = this.assets.instantiateModel('Whale', this.root);
    group.name = `VisitingFish_${activeVisit?.guest?.name || '访客'}`;
    group.scale.multiplyScalar(0.95);

    const mixer = new THREE.AnimationMixer(group.children[0] ?? group);
    const whaleAnimations = this.assets.gltfs.Whale?.animations ?? [];
    const walkClip = whaleAnimations.find((c) => c.name === 'walk') ?? null;
    const wakeClip = whaleAnimations.find((c) => c.name === 'wake') ?? null;

    let walkAction: THREE.AnimationAction | null = null;
    let wakeAction: THREE.AnimationAction | null = null;
    if (walkClip) {
      walkAction = mixer.clipAction(walkClip);
      walkAction.setLoop(THREE.LoopRepeat, Infinity);
      walkAction.clampWhenFinished = false;
      walkAction.setEffectiveWeight(0);
    }
    if (wakeClip) {
      wakeAction = mixer.clipAction(wakeClip);
      wakeAction.setLoop(THREE.LoopOnce, 1);
      wakeAction.clampWhenFinished = true;
      wakeAction.setEffectiveWeight(1);
      wakeAction.play();
      wakeAction.paused = true;
      wakeAction.time = wakeClip.duration;
    }
    mixer.update(0);

    // Hide meal/bed extras on visitor
    for (const extraName of ['Bowl', 'Berries', 'Quilt']) {
      const extra = group.getObjectByName(extraName);
      if (extra) extra.visible = false;
    }

    // Walk route from the courtyard gate (mailbox) to the yard greeting hub.
    const enterRoute = this.routes.between('mailbox', 'yard');
    const total = enterRoute.length;
    this.visitorGreetDist = Math.max(0, total - VISIT_GREET_SPACING);
    this.visitorGreetSpot.copy(enterRoute.point(this.visitorGreetDist));
    this.visitorGateSpot.copy(enterRoute.point(0));
    this.visitorRoute = enterRoute;

    this.visitorGroup = group;
    this.visitorMixer = mixer;
    this.visitorWalkAction = walkAction;
    this.visitorWakeAction = wakeAction;
    this.spawnedVisitorId = vid;
    this.visitorName = activeVisit?.guest?.name || '访客';
    this.visitorScheduledAt = activeVisit?.scheduled_at ?? 0;
    this.visitorEndAt = activeVisit?.end_at ?? 0;

    this.visitorPhase = 'entering';
    this.visitorPhaseDuration = VISIT_ENTRY_DURATION;
    this.visitorPhaseStartedAt = this.visitorScheduledAt > 0 ? this.visitorScheduledAt : 0;
    group.position.copy(this.visitorGateSpot);
    group.quaternion.identity();
  }

  private updateVisitor(now: number, resident: ManorResident): void {
    const group = this.visitorGroup;
    if (!group) {
      resident.setVisitorGreetTarget(null);
      return;
    }
    // While a visitor is on the lawn, an idle host turns to face them.
    resident.setVisitorGreetTarget(this.visitorGreetSpot);

    if (this.visitorPhase === 'entering') {
      if (this.visitorPhaseStartedAt <= 0) this.visitorPhaseStartedAt = now;
      const elapsed = now - this.visitorPhaseStartedAt;
      if (elapsed >= VISIT_ENTRY_DURATION) {
        // Entry complete (or reopened well after arrival): settle at the greeting spot without replaying.
        this.visitorPhase = 'staying';
        this.visitorPhaseStartedAt = now;
        this.playVisitorPose('wake', 1);
        group.position.copy(this.visitorGreetSpot);
        this.faceVisitorTowards(resident);
        return;
      }
      const progress = THREE.MathUtils.clamp(elapsed / VISIT_ENTRY_DURATION, 0, 1);
      this.walkVisitor(progress);
      return;
    }

    if (this.visitorPhase === 'staying') {
      const bob = Math.sin(now * 1.8) * 0.04;
      group.position.copy(this.visitorGreetSpot).addScaledVector(UP, bob);
      this.faceVisitorTowards(resident);
      if (this.visitorEndAt > 0 && now >= this.visitorEndAt) {
        this.visitorPhase = 'leaving';
        this.visitorPhaseStartedAt = now;
        this.visitorPhaseDuration = VISIT_LEAVE_DURATION;
        this.playVisitorPose('walk', 0);
      }
      return;
    }

    // leaving
    if (this.visitorPhaseStartedAt <= 0) this.visitorPhaseStartedAt = now;
    const elapsed = now - this.visitorPhaseStartedAt;
    const progress = THREE.MathUtils.clamp(elapsed / VISIT_LEAVE_DURATION, 0, 1);
    this.walkVisitor(1 - progress, true);
    if (progress >= 1) {
      this.despawnVisitor();
      resident.setVisitorGreetTarget(null);
    }
  }

  private walkVisitor(progress: number, reverse = false): void {
    const group = this.visitorGroup;
    const route = this.visitorRoute;
    if (!group || !route) return;
    // Entering walks gate->greet (distance 0..greetDist); leaving walks greet->gate (greetDist..0).
    const distance = THREE.MathUtils.clamp(this.visitorGreetDist * progress, 0, this.visitorGreetDist);
    const point = route.point(distance);
    const heading = route.heading(distance);
    group.position.copy(point);
    if (heading.lengthSq() > 1e-6) {
      const dir = heading.clone().normalize();
      if (reverse) dir.negate();
      const angle = Math.atan2(-dir.z, dir.x);
      group.quaternion.setFromAxisAngle(UP, angle);
    }
    const cycle = ((distance / VISIT_WALK_STRIDE) % 1 + 1) % 1;
    this.playVisitorPose('walk', cycle);
  }

  private faceVisitorTowards(resident: ManorResident): void {
    const group = this.visitorGroup;
    if (!group) return;
    const toHost = resident.position.clone().sub(this.visitorGreetSpot);
    toHost.y = 0;
    if (toHost.lengthSq() > 1e-4) {
      const angle = Math.atan2(-toHost.z, toHost.x);
      group.quaternion.setFromAxisAngle(UP, angle);
    }
  }

  private playVisitorPose(clip: 'walk' | 'wake', fraction: number): void {
    const mixer = this.visitorMixer;
    const walk = this.visitorWalkAction;
    const wake = this.visitorWakeAction;
    if (!mixer) return;
    const target = clip === 'walk' ? walk : wake;
    const other = clip === 'walk' ? wake : walk;
    if (!target) return;
    other?.setEffectiveWeight(0);
    other?.stop();
    target.setEffectiveWeight(1);
    target.reset();
    target.play();
    target.paused = true;
    target.time = THREE.MathUtils.clamp(fraction, 0, 1) * target.getClip().duration;
    mixer.update(0);
  }

  private despawnVisitor(): void {
    if (this.visitorMixer) {
      this.visitorMixer.stopAllAction();
      this.visitorMixer = null;
    }
    this.visitorWalkAction = null;
    this.visitorWakeAction = null;
    if (this.visitorGroup) {
      this.root.remove(this.visitorGroup);
      this.visitorGroup = null;
    }
    this.spawnedVisitorId = '';
    this.visitorRoute = null;
    this.visitorName = '访客';
  }

  /** Name of the currently rendered visiting fish, or empty string when none. */
  get activeVisitorName(): string {
    return this.spawnedVisitorId ? this.visitorName : '';
  }

  /** Raycast a left-click against the visitor entity; returns its name on hit, else null. */
  tryHandleVisitorClick(
    clientX: number,
    clientY: number,
    camera: THREE.Camera,
    domElement: HTMLElement
  ): string | null {
    if (!this.visitorGroup) return null;
    const rect = domElement.getBoundingClientRect();
    if (clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom) {
      return null;
    }
    const ndc = new THREE.Vector2(
      (2 * (clientX - rect.left)) / rect.width - 1,
      1 - (2 * (clientY - rect.top)) / rect.height
    );
    this.visitorRaycaster.setFromCamera(ndc, camera);
    this.visitorGroup.updateMatrixWorld(true);
    const hits = this.visitorRaycaster.intersectObject(this.visitorGroup, true);
    return hits.length > 0 ? this.visitorName : null;
  }

  dispose(): void {
    for (const prop of [this.prepKnife, this.prepIngredients, this.prepStep]) {
      const geometries = new Set<THREE.BufferGeometry>();
      prop.traverse((node) => {
        if (node instanceof THREE.Mesh) geometries.add(node.geometry);
      });
      for (const geometry of geometries) geometry.dispose();
      prop.removeFromParent();
    }
    this.despawnVisitor();
    this.clearGiftUseFeedback();
    for (const [id] of this.giftMeshes) {
      this.removeGiftNode(id);
    }
    for (const [, entry] of this.gridPlacements) {
      this.disposeNodeGeometries(entry.node);
      this.root.remove(entry.node);
    }
    this.gridPlacements.clear();
    for (const actor of this.tankFish) {
      actor.root.removeFromParent();
      actor.mat.dispose();
    }
    this.tankFish.length = 0;
    for (const obj of this.tankUpgradedObjects) {
      obj.removeFromParent();
    }
    this.tankUpgradedObjects.length = 0;
    for (const d of this.tankDisposables) {
      d.dispose();
    }
    this.tankDisposables.length = 0;
    this.fishingLineGeo.dispose();
    (this.fishingLine.material as THREE.Material).dispose();
  }
}
