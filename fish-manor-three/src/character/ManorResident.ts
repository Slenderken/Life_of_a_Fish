import * as THREE from 'three';
import { LifeState, OutdoorMotion, PropSample, WorldSnapshot } from '../types/world';
import { EstateAssets } from '../world/EstateAssets';
import { ManorRoutes } from '../world/ManorRoutes';
import { createCottageWateringCan, FlowerWatering } from '../world/CottageFlowerPot';
import { ChoreMotion } from './ChoreMotion';
import { BedQuilt } from './BedQuilt';
import { addSleepingEyes, mealLift, PREP_BOARD, PREP_POSITION, PREP_STEP_HEIGHT } from './EverydayMotion';
import { PhoneWorldPose, PondAndSwingMotion, PondInteractionBridge, SwingWorldFrame } from './PondAndSwingMotion';
import { createYellowRaincoatOutfit, YellowRaincoatHandle } from './YellowRaincoatOutfit';
import type { ResidentActivityEvent } from '../environment/IndoorLightingController';
import type { ChopStationBridge } from '../world/WoodChoppingStation';

const FINISHED_STATUSES = new Set(['completed', 'interrupted', 'blocked', 'paused', 'cancelled', 'failed']);
const CARRY_GRIP_PROPS = new Set(['fish_basket', 'parts', 'firewood', 'ingredient', 'dish', 'book', 'parcel']);
const FLOOR_CARGO_PROPS = new Set(['fish_basket', 'parts', 'firewood']);
const LEGACY_ANCHORS: Record<string, string> = {
  eat_stir_fry: 'table',
  eat_stew: 'table',
  eat_rice: 'table',
  use_computer: 'desk',
  prepare_meal: 'stove',
  wash_dishes: 'sink',
  fishing: 'dock',
  build_garden: 'vegetables',
  tend_garden: 'vegetables',
};

const UP = new THREE.Vector3(0, 1, 0);
const HAND_AXIS = new THREE.Vector3(0, 1, 0);
type Arm = [THREE.Object3D, THREE.Object3D, THREE.Object3D];
type PoseOptions = { visible?: boolean; meal?: boolean; alpha?: number; bed?: boolean; quiltCovered?: boolean };

function positiveRepeat(t: number, length: number): number {
  if (length <= 1e-6) return 0;
  return ((t % length) + length) % length;
}

function slerpDir(a: THREE.Vector3, b: THREE.Vector3, t: number): THREE.Vector3 {
  const va = a.clone().normalize();
  const vb = b.clone().normalize();
  const dot = THREE.MathUtils.clamp(va.dot(vb), -1, 1);
  if (dot > 0.9999) return va.lerp(vb, t).normalize();
  if (dot < -0.9999) {
    // 180-degree horizontal turn via +Y axis
    const angle = Math.PI * t;
    return va.applyAxisAngle(UP, angle).normalize();
  }
  const theta = Math.acos(dot) * t;
  const rel = vb.clone().addScaledVector(va, -dot).normalize();
  return va.multiplyScalar(Math.cos(theta)).addScaledVector(rel, Math.sin(theta)).normalize();
}

function signedAngleAroundY(from: THREE.Vector3, to: THREE.Vector3): number {
  const f = from.clone();
  const t = to.clone();
  f.y = 0;
  t.y = 0;
  if (f.lengthSq() < 1e-8 || t.lengthSq() < 1e-8) return 0;
  f.normalize();
  t.normalize();
  const crossY = f.z * t.x - f.x * t.z; // (f × t).y in right-handed coordinates
  return Math.atan2(crossY, THREE.MathUtils.clamp(f.dot(t), -1, 1));
}

function applyWorldDeltaRotation(bone: THREE.Object3D, worldDelta: THREE.Quaternion): void {
  const parent = bone.parent;
  if (!parent) {
    bone.quaternion.premultiply(worldDelta);
    bone.updateMatrixWorld(true);
    return;
  }
  const parentWorldQuat = parent.getWorldQuaternion(new THREE.Quaternion());
  const currentWorldQuat = bone.getWorldQuaternion(new THREE.Quaternion());
  const targetWorldQuat = worldDelta.clone().multiply(currentWorldQuat);
  bone.quaternion.copy(parentWorldQuat.invert().multiply(targetWorldQuat));
  bone.updateMatrixWorld(true);
}

/**
 * 1:1 port of Unity's ManorResident.cs using Whale.glb's 51 sliced skeletal clips,
 * Chores.json choreography, Bowl/Berries/Quilt toggles, dither alpha, and 2-bone analytical arm IK.
 */
export class ManorResident {
  readonly motion: THREE.Group;
  private readonly model: THREE.Group;
  private readonly rig: THREE.Object3D;
  private readonly rigAnchorPosition = new THREE.Vector3();
  private readonly rigAnchorRotation = new THREE.Quaternion();
  private readonly rigAnchorScale = new THREE.Vector3(1, 1, 1);

  private readonly assets: EstateAssets;
  private readonly routes: ManorRoutes;
  private readonly mixer: THREE.AnimationMixer;
  private readonly clips = new Map<string, THREE.AnimationClip>();
  private readonly actions = new Map<string, THREE.AnimationAction>();
  private activeAction: THREE.AnimationAction | null = null;

  private readonly authoredForward: THREE.Vector3;
  private readonly modelOrigin = new THREE.Vector3();
  private readonly bowl: THREE.Object3D | null;
  private readonly berries: THREE.Object3D | null;
  private readonly quilt: BedQuilt | null;
  private readonly choreography: ChoreMotion;
  private readonly leftArm: Arm | null;
  private readonly rightArm: Arm | null;
  private readonly rightHand: THREE.Object3D | null;
  private readonly poseAlphaUniform = { value: 1.0 };
  private readonly lidClosure = { value: 0 };
  private readonly sleepEyes: THREE.Texture | null;
  private readonly head: THREE.Object3D | undefined;
  private readonly chest: THREE.Object3D | undefined;
  private readonly posedJoints = new Map<THREE.Object3D, { position: THREE.Vector3; rotation: THREE.Quaternion }>();
  private readonly everyday: PondAndSwingMotion;
  private readonly raincoat: YellowRaincoatHandle | null;
  private readonly charScale: number;
  private pondBridge: PondInteractionBridge;
  private getSwingFrame: ((active: boolean, elapsed: number, duration: number) => SwingWorldFrame) | null = null;
  private chopBridge: ChopStationBridge | null = null;
  private raincoatEnabled = true;
  private raincoatSeatedEase = 0;
  private raincoatLastPerf = 0;
  private isQuiltCovered = false;

  private readonly flowerCan = createCottageWateringCan();
  flowerWatering?: FlowerWatering;

  phase = '';
  phaseProp = '';
  posedProps: Record<string, PropSample> = {};
  nextProps: Record<string, PropSample> = {};
  propBlend = 0;
  phaseProgress = 0;
  phaseSeconds = 0;
  phaseDuration = 0;
  prepCutPoint: THREE.Vector3 | null = null;
  phoneWorldPose: PhoneWorldPose | null = null;
  description = '在院里歇着';

  private life: LifeState | null = null;
  private observedActivity = '';
  private startAnchor = 'yard';
  private hasPose = false;
  private poseBaked = false;
  private posePoint = new THREE.Vector3();
  private poseFacing = new THREE.Vector3(0, 0, 1);
  // During an active courtyard visit, an idle host turns to face the visitor instead of the anchor.
  private visitorGreetTarget: THREE.Vector3 | null = null;
  // 正在使用的 story_book 礼物（gift_intent=use）：device 相位改为读故事集的低头阅读反馈。
  private readingStoryBook = false;
  private activityStateListener: ((ev: ResidentActivityEvent) => void) | null = null;
  private readonly currentActivityEvent: ResidentActivityEvent = {
    action: '',
    phase: '',
    from: '',
    to: '',
    idleAnchor: 'yard',
  };
  private hasEmittedActivityEvent = false;

  constructor(assets: EstateAssets, routes: ManorRoutes, parent: THREE.Object3D) {
    this.assets = assets;
    this.routes = routes;
    this.choreography = new ChoreMotion(assets.chores);

    this.motion = new THREE.Group();
    this.motion.name = '小深';
    parent.add(this.motion);

    const quiltAlpha = { value: 1 };
    this.model = assets.instantiateModel('Whale', this.motion, {
      poseAlphaUniform: this.poseAlphaUniform,
      quiltAlphaUniform: quiltAlpha,
    });
    const clonedScene = this.model.children[0] ?? this.model;
    const quiltNode = clonedScene.getObjectByName('Quilt');
    this.quilt = quiltNode ? new BedQuilt(quiltNode, parent, quiltAlpha) : null;
    this.mixer = new THREE.AnimationMixer(clonedScene);

    const whaleClips = assets.gltfs.Whale?.animations ?? [];
    for (const clip of whaleClips) {
      if (clip.name.startsWith('__')) continue;
      if (!this.clips.has(clip.name)) {
        this.clips.set(clip.name, clip);
        // The quilt stays in the room while the resident travels.
        const tracks = clip.tracks.filter((track) => !this.quilt?.detachedNodes.has(track.name.split('.')[0]));
        const action = this.mixer.clipAction(new THREE.AnimationClip(clip.name, clip.duration, tracks));
        action.setLoop(THREE.LoopOnce, 1);
        action.clampWhenFinished = true;
        this.actions.set(clip.name, action);
      }
    }

    this.motion.updateMatrixWorld(true);
    const originNode = clonedScene.getObjectByName('FISH_Origin');
    if (originNode) {
      const originWorld = originNode.getWorldPosition(new THREE.Vector3());
      this.modelOrigin.copy(this.motion.worldToLocal(originWorld));
    }

    // Find the armature node ('Whale' inside the cloned GLTF scene, or parent of 'Root')
    const foundRig =
      clonedScene.getObjectByName('Whale') ??
      clonedScene.getObjectByName('Root')?.parent ??
      clonedScene;
    this.rig = foundRig;
    this.charScale = this.rig.scale.x * assets.unit;

    // Capture pure bind-pose rest transforms BEFORE sampling any legacy clip!
    this.everyday = new PondAndSwingMotion(this.model, this.rig, parent, this.charScale);
    this.pondBridge = {
      waterY: -0.014,
      pondCenter: assets.point([790, -1.4, 340]),
      bobberRest: assets.point([799, -1.4, 315]),
      getFishWorldPositions: () => [],
    };

    // Sample 'walk' at t=0 to capture the rig's planted local transform in manor space,
    // matching Unity's ManorResident constructor.
    this.sampleClip('walk', 0);
    this.rigAnchorPosition.copy(this.rig.position);
    this.rigAnchorRotation.copy(this.rig.quaternion);
    this.rigAnchorScale.copy(this.rig.scale);

    this.leftArm = this.findArm('L');
    this.rightArm = this.findArm('R');
    this.rightHand = this.rightArm ? this.rightArm[2] : null;

    this.bowl = this.model.getObjectByName('Bowl') ?? null;
    this.berries = this.model.getObjectByName('Berries') ?? null;
    this.head = this.model.getObjectByName('Head');
    this.chest = this.model.getObjectByName('Spine02');
    this.sleepEyes = addSleepingEyes(this.model, this.lidClosure);
    const bodySkin = this.model.getObjectByName('Whale_rig_prototype002_1');
    this.raincoat = bodySkin instanceof THREE.SkinnedMesh ? createYellowRaincoatOutfit(bodySkin) : null;

    this.authoredForward = assets.direction([1, 0, 0]).normalize();
    this.flowerCan.name = 'FlowerWateringCan';
    this.flowerCan.scale.setScalar(19 * assets.unit);
    this.flowerCan.visible = false;
    parent.add(this.flowerCan);
    this.rest('yard');
    this.hasPose = false;
  }

  get position(): THREE.Vector3 {
    return this.motion.position.clone();
  }

  distanceToSquared(point: THREE.Vector3): number {
    return this.motion.position.distanceToSquared(point);
  }

  get rotation(): THREE.Quaternion {
    return this.motion.quaternion.clone();
  }

  get forward(): THREE.Vector3 {
    return this.authoredForward.clone().applyQuaternion(this.motion.quaternion).normalize();
  }

  get rightHandWorldPosition(): THREE.Vector3 {
    if (!this.rightHand) return this.position;
    this.motion.updateMatrixWorld(true);
    return this.rightHand.getWorldPosition(new THREE.Vector3());
  }

  get prepGripWorldPosition(): THREE.Vector3 {
    return this.leftArm?.[2].localToWorld(new THREE.Vector3(0, 0.038, 0)) ?? this.position;
  }

  get currentActivityId(): string {
    return this.life?.activity?.id ?? '';
  }

  get currentAction(): string {
    return this.life?.activity?.action ?? '';
  }

  get usingProceduralFishing(): boolean {
    return this.everyday.mode === 'fishingIdle' || this.everyday.mode === 'catchFish';
  }

  get usingProceduralFishBasin(): boolean {
    return this.everyday.mode === 'carryBasin';
  }

  get usingProceduralChopWood(): boolean {
    return this.everyday.mode === 'chopWood';
  }

  get characterScale(): number {
    return this.charScale;
  }

  setSceneBridges(
    pondBridge: PondInteractionBridge,
    getSwingFrame: (active: boolean, elapsed: number, duration: number) => SwingWorldFrame,
    chopBridge?: ChopStationBridge | null
  ): void {
    this.pondBridge = pondBridge;
    this.getSwingFrame = getSwingFrame;
    if (chopBridge !== undefined) {
      this.chopBridge = chopBridge;
    }
  }

  setActivityStateListener(listener: ((ev: ResidentActivityEvent) => void) | null): void {
    this.activityStateListener = listener;
    if (listener && this.hasEmittedActivityEvent) {
      listener(this.currentActivityEvent);
    }
  }

  private emitActivityState(action: string, phase: string, from: string, to: string, idleAnchor: string): void {
    const cur = this.currentActivityEvent;
    if (
      this.hasEmittedActivityEvent &&
      cur.action === action &&
      cur.phase === phase &&
      cur.from === from &&
      cur.to === to &&
      cur.idleAnchor === idleAnchor
    ) {
      return;
    }
    cur.action = action;
    cur.phase = phase;
    cur.from = from;
    cur.to = to;
    cur.idleAnchor = idleAnchor;
    this.hasEmittedActivityEvent = true;
    this.activityStateListener?.(cur);
  }

  setRaincoatVisible(visible: boolean): void {
    this.raincoatEnabled = visible;
    if (this.raincoat) {
      this.raincoat.visible =
        visible &&
        this.model.visible &&
        this.poseAlphaUniform.value > 0.15 &&
        !this.isQuiltCovered &&
        this.phase !== 'privacy';
    }
  }

  setRaincoatHoodUp(up: boolean): void {
    this.raincoat?.setHood(up);
  }

  get raincoatVisible(): boolean {
    return this.raincoatEnabled;
  }

  get raincoatHoodUp(): boolean {
    return this.raincoat?.hoodUp ?? false;
  }

  get carryPoint(): THREE.Vector3 {
    const floorCargo = FLOOR_CARGO_PROPS.has(this.phaseProp);
    const actorScale = this.rigAnchorScale.x * this.assets.unit;
    return this.position
      .addScaledVector(this.forward, floorCargo ? 8 * this.assets.unit : actorScale * 0.205)
      .addScaledVector(UP, floorCargo ? 17.5 * this.assets.unit : actorScale * 0.34);
  }

  /** World position suitable for camera follow (handles baked meal/bed animations cleanly). */
  get focusWorldPosition(): THREE.Vector3 {
    if (!this.model.visible) return this.position;
    this.motion.updateMatrixWorld(true);
    const rootBone = this.model.getObjectByName('Root') ?? this.rig;
    return rootBone.getWorldPosition(new THREE.Vector3());
  }

  show(world: WorldSnapshot | null, resetPose = false): void {
    if (resetPose) this.hasPose = false;
    this.life = world?.life ?? null;
    const activity = this.life?.activity;
    // 命中正在使用的 story_book 礼物（gift_intent=use）时，device 相位按读故事集呈现。
    const gift = (world?.gifts ?? []).find((g) => g.id === activity?.gift_id);
    this.readingStoryBook = activity?.gift_intent === 'use' && gift?.kind === 'story_book';
    const id = activity?.id ?? '';
    if (id === this.observedActivity) return;
    this.observedActivity = id;

    const approach = activity?.approach;
    if (approach && approach.length > 0 && approach[0].length >= 2) {
      const [ox, oy] = approach[0];
      this.startAnchor = Math.abs(ox - 501) < 0.01 && Math.abs(oy - 297) < 0.01 ? 'room' : 'yard';
    } else {
      this.startAnchor = this.life?.node ?? 'yard';
    }
  }

  tick(now: number): void {
    this.updatePose(now);
    this.updateRaincoat();
  }

  private updatePose(now: number): void {
    // The mixer skips writing constant tracks when their sampled value is unchanged.
    // Restore the last authored values before applying this frame's adjustments.
    for (const [joint, pose] of this.posedJoints) {
      joint.position.copy(pose.position);
      joint.quaternion.copy(pose.rotation);
    }
    this.posedJoints.clear();
    this.phase = '';
    this.phaseProp = '';
    this.flowerCan.visible = false;
    this.flowerWatering = undefined;
    this.posedProps = {};
    this.nextProps = {};
    this.propBlend = 0;
    this.phaseDuration = 0;
    this.prepCutPoint = null;
    this.phoneWorldPose = null;
    this.lidClosure.value = 0;

    const activity = this.life?.activity;
    if (!activity || FINISHED_STATUSES.has(activity.status ?? '') || now < activity.start_at) {
      this.everyday.deactivate();
      const idleAnchor = this.life?.manor?.at || this.life?.node || 'yard';
      this.emitActivityState('', '', '', '', idleAnchor);
      if (this.hasPose && !this.poseBaked) this.restInPlace(idleAnchor);
      else this.rest(idleAnchor);
      return;
    }

    const phases = activity.phases ?? [];
    const action = activity.action ?? '';
    this.description = activity.label || '在院里歇着';

    if (now >= activity.end_at) {
      this.everyday.deactivate();
      const endAnchor =
        phases.length > 0 ? phases[phases.length - 1].to || 'yard' : activity.exit || 'yard';
      this.emitActivityState('', '', '', '', endAnchor);
      if (this.hasPose && !this.poseBaked) this.restInPlace(endAnchor);
      else this.rest(endAnchor);
      return;
    }

    if (phases.length > 0) {
      const current = phases.find((item) => now >= item.start_at && now < item.end_at);
      if (!current) {
        this.everyday.deactivate();
        let previous = null;
        for (let i = phases.length - 1; i >= 0; i--) {
          if (now >= phases[i].end_at) {
            previous = phases[i];
            break;
          }
        }
        const fallback = previous
          ? previous.to || this.startAnchor
          : phases[0].from || this.startAnchor;
        this.emitActivityState(action, '', '', '', fallback);
        if (this.hasPose && !this.poseBaked) this.restInPlace(fallback);
        else this.rest(fallback);
        return;
      }

      const kind = current.kind || '';
      let from = current.from || 'yard';
      let to = current.to || from;
      const begin = current.start_at;
      const end = current.end_at;
      const elapsed = Math.max(now - begin, 0);
      if (current.label) this.description = current.label;
      // 正在使用的 story_book 礼物：device 相位（use_computer 桌边）显示为翻看故事集。
      if (this.readingStoryBook && kind === 'device') this.description = '翻看故事集';

      if (action === 'chop_wood' || activity.resumes === 'chop_wood') {
        if (from === 'workshop') from = 'chopping_block';
        if (to === 'workshop') to = 'chopping_block';
      }

      this.phase = kind;
      this.phaseProp = current.prop || '';
      this.phaseProgress = this.ratio(now, begin, end);
      this.phaseSeconds = elapsed;
      this.phaseDuration = Math.max(end - begin, 0);
      this.emitActivityState(action, kind, from, to, to);

      if (current.motion) {
        this.showOutdoorMovement(activity.id, current.motion, now, elapsed, from, to);
      } else if (kind === 'carry' && this.phaseProp === 'fish_basket') {
        this.showCarryFishBasin(from, to, elapsed, Math.max(end - begin, 0.001));
      } else if (kind === 'walk' || kind === 'carry') {
        this.everyday.deactivate();
        this.walkPhase(from, to, elapsed, Math.max(end - begin, 0.001));
        if (kind === 'carry' && CARRY_GRIP_PROPS.has(this.phaseProp)) {
          this.gripCargo();
        }
      } else if (kind === 'look_pond' && this.phaseProp === 'feed') {
        const at = this.routes.at(to);
        const facing = this.routes.facing(to).normalize();
        this.beginProceduralPlacement(at, facing);
        this.everyday.updateFeedFish(elapsed, at, facing, this.pondBridge, this.lidClosure);
      } else if (kind === 'look_pond') {
        const facing = this.routes.facing(to).normalize();
        const crouchPos = this.routes.at(to).addScaledVector(facing, -0.045 * this.charScale);
        this.beginProceduralPlacement(crouchPos, facing);
        this.everyday.updateWatchFish(elapsed, crouchPos, facing, this.pondBridge, this.lidClosure);
      } else if (kind === 'fish_wait') {
        const at = this.routes.at(to || 'dock');
        const facing = this.routes.facing(to || 'dock').normalize();
        this.beginProceduralPlacement(at, facing);
        this.everyday.updateFishingIdle(elapsed, at, facing, this.pondBridge, this.lidClosure);
      } else if (kind === 'reel' || kind === 'reel_empty') {
        const at = this.routes.at(to || 'dock');
        const facing = this.routes.facing(to || 'dock').normalize();
        this.beginProceduralPlacement(at, facing);
        this.everyday.updateCatchFish(
          elapsed,
          this.phaseDuration,
          kind === 'reel',
          at,
          facing,
          this.pondBridge,
          this.lidClosure
        );
      } else if (kind === 'swing' && this.getSwingFrame) {
        const swingFrame = this.getSwingFrame(true, elapsed, this.phaseDuration);
        this.beginProceduralPlacement(swingFrame.seatPos, swingFrame.seatForward, swingFrame.seatUp);
        this.everyday.updateSwing(elapsed, swingFrame, this.lidClosure);
      } else if (kind === 'chop') {
        const at = this.routes.at('chopping_block');
        const facing = this.routes.facing('chopping_block').normalize();
        this.beginProceduralPlacement(at, facing);
        this.everyday.updateChopWood(elapsed, at, facing, this.chopBridge, this.lidClosure);
      } else if (kind === 'meal') {
        this.everyday.deactivate();
        this.showMeal(elapsed);
      } else if (kind === 'sleep_enter' || kind === 'sleep' || kind === 'wake') {
        this.everyday.deactivate();
        this.showBed(kind, elapsed, to);
      } else if ((kind === 'lie' || kind === 'phone' || kind === 'rise') && to === 'bed') {
        this.showPhoneOnBed(kind, elapsed, this.phaseProgress, this.phaseDuration);
      } else if (kind === 'plant_flowers' || kind === 'water_flowers') {
        this.everyday.deactivate();
        this.tendFlowerpot(to, kind === 'water_flowers', elapsed, end - begin);
      } else if (kind === 'cook' && to === 'stove' && !this.phaseProp) {
        this.everyday.deactivate();
        this.showCooking(elapsed, this.phaseDuration);
      } else {
        this.everyday.deactivate();
        const chorePhase = kind === 'garden' ? (action === 'build_garden' ? 'dig' : 'sow') : kind;
        if (
          this.choreography.sample(chorePhase, to, this.phaseProp, this.phaseProgress, elapsed, end - begin) &&
          this.clips.has(this.choreography.name)
        ) {
          this.posedProps = this.choreography.props;
          this.nextProps = this.choreography.nextProps;
          this.propBlend = this.choreography.blend;
          const choreName = this.choreography.name;
          const chorePos = this.choreography.position.clone();
          let tableSeatBlend = 0;
          if (choreName === 'write_table') {
            tableSeatBlend = 1;
          } else if (choreName === 'sit_table') {
            tableSeatBlend = THREE.MathUtils.smoothstep(this.choreography.fraction, 0, 1);
          } else if (choreName === 'rise_table') {
            tableSeatBlend = 1 - THREE.MathUtils.smoothstep(this.choreography.fraction, 0, 1);
          }
          if (tableSeatBlend > 0) {
            // Dining chair seat in Estate.glb sits at X=[239.3..260.4], Z=[-29.1..-8.3], top Y=37.9.
            // Match meal's seated Hip position inside the chair seat so butt sits flush on Y=37.9 and hair clears backrest.
            const chairSeatRoot = new THREE.Vector3(249.6, 27.0, -22.6);
            chorePos.lerp(chairSeatRoot, tableSeatBlend);
          }

          this.poseQuat(
            choreName,
            this.choreography.fraction,
            this.assets.point(chorePos),
            this.assets.rotation(this.choreography.forward, this.choreography.up),
            { alpha: this.choreography.alpha }
          );
          if (choreName === 'read_sofa_book') {
            const settle = THREE.MathUtils.smoothstep(elapsed, 0, 0.55)
              * THREE.MathUtils.smoothstep(end - now, 0, 0.48);
            this.tilt(this.head, this.forward, settle * (0.23 + 0.013 * Math.sin(elapsed * 0.86)));
          } else if (this.readingStoryBook && kind === 'device') {
            // 读故事集：保留桌边 device 坐姿，头给轻微低头阅读反馈。
            const settle = THREE.MathUtils.smoothstep(elapsed, 0, 0.5)
              * THREE.MathUtils.smoothstep(end - now, 0, 0.45);
            this.tilt(this.head, this.forward, settle * (0.17 + 0.012 * Math.sin(elapsed * 1.05)));
          } else if (choreName === 'write_table') {
            this.poseWritingAtTable(elapsed);
          }
        } else {
          this.poseDir('wake', 1, this.routes.at(to), this.routes.facing(to), {
            visible: kind !== 'privacy',
          });
        }
      }
      return;
    }

    // Legacy fallback without detailed phases
    this.everyday.deactivate();
    const anchor = LEGACY_ANCHORS[action] ?? this.startAnchor;
    const actsAt = activity.act_at ?? activity.start_at;
    const leavesAt = activity.leave_at ?? activity.end_at;
    if (now < actsAt) {
      this.emitActivityState(action, 'walk', this.startAnchor, anchor, anchor);
      this.walk(this.startAnchor, anchor, this.ratio(now, activity.start_at, actsAt));
    } else if (now >= leavesAt) {
      const exitAnchor = activity.exit || this.startAnchor;
      this.emitActivityState(action, 'walk', anchor, exitAnchor, exitAnchor);
      this.walk(anchor, exitAnchor, this.ratio(now, leavesAt, activity.end_at));
    } else if (action.startsWith('eat_')) {
      this.emitActivityState(action, 'meal', anchor, anchor, anchor);
      this.showMeal(now - actsAt);
    } else {
      this.emitActivityState(action, action, anchor, anchor, anchor);
      this.poseDir('wake', 1, this.routes.at(anchor), this.routes.facing(anchor));
    }
  }

  private beginProceduralPlacement(
    point: THREE.Vector3,
    forward: THREE.Vector3,
    upDir: THREE.Vector3 = UP
  ): void {
    if (this.activeAction) {
      this.activeAction.stop();
      this.activeAction = null;
    }
    this.quilt?.show(false, 1);
    this.isQuiltCovered = false;
    this.model.visible = true;
    this.poseAlphaUniform.value = 1;
    this.rig.visible = true;
    if (this.bowl) this.bowl.visible = false;
    if (this.berries) this.berries.visible = false;

    let rot: THREE.Quaternion;
    if (Math.abs(upDir.dot(UP)) > 0.9995) {
      const angle = signedAngleAroundY(this.authoredForward, forward);
      rot = new THREE.Quaternion().setFromAxisAngle(UP, angle);
    } else {
      const f = forward.clone().normalize();
      const u = upDir.clone().normalize();
      const r = new THREE.Vector3().crossVectors(f, u).normalize();
      const trueUp = new THREE.Vector3().crossVectors(r, f).normalize();
      // Character local basis: +X = forward, +Y = up, +Z = right
      const m = new THREE.Matrix4().makeBasis(f, trueUp, r);
      rot = new THREE.Quaternion().setFromRotationMatrix(m);
    }

    const rotatedOrigin = this.modelOrigin.clone().applyQuaternion(rot);
    this.motion.position.copy(point).sub(rotatedOrigin);
    this.motion.quaternion.copy(rot);
    this.rig.position.copy(this.rigAnchorPosition);
    this.rig.quaternion.copy(this.rigAnchorRotation);
    this.rig.scale.copy(this.rigAnchorScale);
    this.motion.updateMatrixWorld(true);

    this.hasPose = true;
    this.poseBaked = false;
    this.posePoint.copy(point);
    this.poseFacing.copy(forward).normalize();
  }

  private showOutdoorMovement(activityId: string, move: OutdoorMotion, now: number,
    elapsed: number, from: string, to: string): void {
    const route = this.routes.outdoorMovement(activityId, from, to, move);
    const distance = THREE.MathUtils.clamp((now - move.at) * move.speed, 0, route.length);
    const point = route.point(distance);
    const startFacing = move.heading ? this.assets.direction(move.heading) : this.routes.facing(from);
    const endFacing = this.routes.facing(to);
    const heading = route.heading(distance);
    const turnLength = Math.min(13, route.length * .3);
    let facing = heading.lengthSq() < 1e-8 ? endFacing : heading.normalize();
    if (turnLength > 0 && distance < turnLength && startFacing.lengthSq() > 1e-8) {
      facing = slerpDir(startFacing.normalize(), facing, THREE.MathUtils.smoothstep(distance, 0, turnLength));
    } else if (turnLength > 0 && route.length - distance < turnLength) {
      facing = slerpDir(facing, endFacing, 1 - THREE.MathUtils.smoothstep(route.length - distance, 0, turnLength));
    }
    if (this.phase === 'carry' && this.phaseProp === 'fish_basket') {
      this.beginProceduralPlacement(point, facing);
      this.everyday.updateCarryFishBasin(elapsed, route, distance, this.assets.unit, this.lidClosure);
      return;
    }
    this.everyday.deactivate();
    const carry = this.phase === 'carry';
    const stride = 0.6392534 * 50.20795 * (carry ? .91 : 1);
    this.poseDir('walk', positiveRepeat((move.offset + distance) / stride, 1), point, facing);
    if (carry && CARRY_GRIP_PROPS.has(this.phaseProp)) this.gripCargo();
  }

  private showCarryFishBasin(from: string, to: string, elapsed: number, duration: number): void {
    const route = this.routes.between(from, to);
    if (route.length < 0.01) {
      const at = route.point(0);
      const facing = this.routes.facing(to).normalize();
      this.beginProceduralPlacement(at, facing);
      this.everyday.updateCarryFishBasin(elapsed, route, 0, this.assets.unit, this.lidClosure);
      return;
    }

    const startHeading = route.heading(0);
    const endHeading = route.heading(route.length);
    const startFacing = this.routes.facing(from);
    const endFacing = this.routes.facing(to);

    let turnIn = THREE.MathUtils.clamp(startFacing.angleTo(startHeading) / 4, 0.12, 0.76);
    let turnOut = THREE.MathUtils.clamp(endHeading.angleTo(endFacing) / 4, 0.12, 0.76);
    const turnScale = Math.min(1, (duration * 0.37) / (turnIn + turnOut));
    turnIn *= turnScale;
    turnOut *= turnScale;

    let distance = 0;
    let facing: THREE.Vector3;

    if (elapsed < turnIn) {
      const smooth = THREE.MathUtils.smoothstep(THREE.MathUtils.clamp(elapsed / Math.max(turnIn, 1e-4), 0, 1), 0, 1);
      facing = slerpDir(startFacing, startHeading, smooth);
      distance = 0;
    } else if (elapsed >= duration - turnOut) {
      const rawT = (elapsed - duration + turnOut) / Math.max(turnOut, 1e-4);
      const smooth = THREE.MathUtils.smoothstep(THREE.MathUtils.clamp(rawT, 0, 1), 0, 1);
      facing = slerpDir(endHeading, endFacing, smooth);
      distance = route.length;
    } else {
      const walkSpan = Math.max(duration - turnIn - turnOut, 1e-4);
      const p = THREE.MathUtils.clamp((elapsed - turnIn) / walkSpan, 0, 1);
      const ramp = 0.16;
      const eased =
        p < ramp
          ? (p * p) / (2 * ramp * (1 - ramp))
          : p > 1 - ramp
            ? 1 - ((1 - p) * (1 - p)) / (2 * ramp * (1 - ramp))
            : (p - ramp * 0.5) / (1 - ramp);
      distance = route.length * eased;
      const heading = route.heading(distance);
      facing = heading.lengthSq() > 1e-6 ? heading.normalize() : endFacing.clone().normalize();
    }

    this.beginProceduralPlacement(route.point(distance), facing);
    this.everyday.updateCarryFishBasin(elapsed, route, distance, this.assets.unit, this.lidClosure);
  }

  private poseWritingAtTable(elapsed: number): void {
    const facing = this.forward;
    // Slight absorbed forward lean & gaze down toward the diary on the dining table
    this.tilt(this.chest, facing, 0.09 + 0.012 * Math.sin(elapsed * 1.35));
    this.tilt(this.head, facing, 0.21 + 0.018 * Math.sin(elapsed * 1.1));

    // Lift tail gently through the open backrest gap (Y=38..48) so it doesn't clip the wooden seat edge
    const tail1 = this.model.getObjectByName('WhaleTail_01');
    if (tail1) {
      this.rememberPose(tail1);
      const sideAxis = UP.clone().cross(facing).normalize();
      applyWorldDeltaRotation(tail1, new THREE.Quaternion().setFromAxisAngle(sideAxis, -0.34));
    }

    // Place both hands comfortably on the dining tabletop around the diary at (248.0, 50.5, -30.0)
    if (this.leftArm && this.rightArm) {
      const right = facing.clone().cross(UP).normalize();
      const writeX = 1.45 * Math.sin(elapsed * 4.4) + 0.55 * Math.sin(elapsed * 8.1);
      const writeZ = 0.85 * Math.cos(elapsed * 2.2);
      const rightTarget = this.assets.point([250.2 + writeX, 51.6, -29.2 + writeZ]);
      const leftTarget = this.assets.point([244.4, 51.4, -29.0]);
      const rightPole = right.clone().multiplyScalar(0.65).addScaledVector(UP, -0.75).addScaledVector(facing, -0.15);
      const leftPole = right.clone().multiplyScalar(-0.65).addScaledVector(UP, -0.75).addScaledVector(facing, -0.15);
      this.aimActivityArm(this.rightArm, rightTarget, rightPole);
      this.aimActivityArm(this.leftArm, leftTarget, leftPole);
      this.orientHand(this.rightArm[2], facing.clone().addScaledVector(UP, -0.45).normalize(), 0.55);
      this.orientHand(this.leftArm[2], facing.clone().addScaledVector(UP, -0.5).normalize(), 0.55);
    }
  }

  private showMeal(elapsed: number): void {
    this.poseQuat('meal', 0, this.assets.origin, new THREE.Quaternion(), {
      meal: true,
    });
    if (!this.bowl || !this.leftArm || !this.rightArm) return;

    // Use the existing seated pose and its bowl grip as the reference for both wrists.
    const sip = mealLift(elapsed);
    const forward = this.assets.direction([0, 0, -1]).normalize();
    const unit = this.assets.unit;
    this.motion.position.addScaledVector(forward, 4.1 * unit);
    this.motion.updateMatrixWorld(true);
    const right = forward.clone().cross(UP);
    this.tilt(this.chest, forward, 0.078 + 0.055 * sip);
    this.tilt(this.head, forward, 0.045 + 0.075 * sip + 0.012 * Math.sin(elapsed * 1.7));

    // Lift the bowl in front of the chin. Its near rim reaches the mouth as it tilts.
    const shift = new THREE.Vector3(0, -2.25 + 3.65 * sip, -0.9 - 1.95 * sip)
      .multiplyScalar(unit);
    const tilt = new THREE.Quaternion().setFromAxisAngle(right, 0.17 * sip);
    const bowlBase = this.bowl.getWorldPosition(new THREE.Vector3());
    for (const [arm, side] of [[this.leftArm, -1], [this.rightArm, 1]] as const) {
      const wrist = arm[2].getWorldPosition(new THREE.Vector3());
      const target = wrist.clone().sub(bowlBase).applyQuaternion(tilt).add(bowlBase).add(shift);
      const bend = right.clone().multiplyScalar(side * 0.75).addScaledVector(UP, -0.7);
      this.aimActivityArm(arm, target, bend);
    }
    for (const prop of [this.bowl, this.berries]) {
      if (!prop) continue;
      this.rememberPose(prop);
      const position = prop.getWorldPosition(new THREE.Vector3()).sub(bowlBase)
        .applyQuaternion(tilt).add(bowlBase).add(shift);
      prop.position.copy(prop.parent!.worldToLocal(position));
      applyWorldDeltaRotation(prop, tilt);
    }
  }

  private showBed(kind: 'sleep_enter' | 'sleep' | 'wake', elapsed: number, anchor: string): void {
    const sleeping = kind === 'sleep';
    const afterTeleport = this.phaseProgress >= 0.27;
    const lying = sleeping || (kind === 'sleep_enter' ? afterTeleport : !afterTeleport);
    const alpha = sleeping ? 1 : afterTeleport
      ? THREE.MathUtils.smoothstep(this.phaseProgress, 0.3, 0.47)
      : 1 - THREE.MathUtils.smoothstep(this.phaseProgress, 0.06, 0.24);
    this.lidClosure.value = lying ? 1 : 0;
    if (lying) {
      this.poseQuat('sleep_enter', 1, this.assets.origin, new THREE.Quaternion(), {
        bed: true, alpha, quiltCovered: true,
      });
    } else {
      this.poseDir('wake', 1, this.routes.at(anchor), this.routes.facing(anchor), { alpha, quiltCovered: false });
    }

    if (!sleeping || !this.chest) return;
    const breath = 0.5 - 0.5 * Math.cos(elapsed * Math.PI * 2 / 4.7);
    const release = 1 - THREE.MathUtils.smoothstep(elapsed, Math.max(0, this.phaseDuration - 0.55), this.phaseDuration);
    this.rememberPose(this.chest);
    const rise = this.chest.getWorldPosition(new THREE.Vector3()).addScaledVector(UP, 0.0036 * breath * release);
    this.chest.position.copy(this.chest.parent!.worldToLocal(rise));
    const axis = this.assets.direction([1, 0, 0]).normalize();
    applyWorldDeltaRotation(this.chest, new THREE.Quaternion().setFromAxisAngle(axis, 0.022 * breath * release));
  }

  private showPhoneOnBed(
    kind: 'lie' | 'phone' | 'rise',
    elapsed: number,
    progress: number,
    duration: number
  ): void {
    const standPos = this.routes.at('bed');
    const standFwd = this.routes.facing('bed').normalize();
    const mattressY = this.assets.point([147, 72.63, -166]).y;
    const bedSpot = this.assets.point([146, 72.63, -166]);
    const bedFwd = this.assets.direction([0.40, 0, 0.916]).normalize();

    let placePos: THREE.Vector3;
    let placeFwd: THREE.Vector3;

    if (kind === 'phone') {
      placePos = bedSpot;
      placeFwd = bedFwd;
    } else {
      const t = kind === 'lie' ? progress : 1 - progress;
      // Lift cleanly above mattress edge before moving horizontally onto the bed (zero bed-side clipping)
      const horizEase = THREE.MathUtils.smoothstep(t, 0.20, 0.94);
      const liftEase = THREE.MathUtils.smoothstep(t, 0.0, 0.44);
      const hopArc = Math.sin(Math.PI * THREE.MathUtils.clamp(t / 0.84, 0, 1)) * 12.0 * this.assets.unit;
      placePos = new THREE.Vector3(
        THREE.MathUtils.lerp(standPos.x, bedSpot.x, horizEase),
        THREE.MathUtils.lerp(standPos.y, bedSpot.y, liftEase) + hopArc,
        THREE.MathUtils.lerp(standPos.z, bedSpot.z, horizEase)
      );
      placeFwd = slerpDir(standFwd, bedFwd, THREE.MathUtils.smoothstep(t, 0.10, 0.90));
    }

    this.beginProceduralPlacement(placePos, placeFwd);
    this.phoneWorldPose = this.everyday.updatePhoneBed(
      kind,
      elapsed,
      progress,
      duration,
      mattressY,
      this.lidClosure
    );
  }

  private showCooking(elapsed: number, duration: number): void {
    const station = this.assets.point(PREP_POSITION);
    const stepHeight = PREP_STEP_HEIGHT * this.assets.unit;
    const anchor = this.routes.at('stove');
    const stationFacing = this.assets.point(PREP_BOARD).sub(station);
    stationFacing.y = 0;
    stationFacing.normalize();
    const travel = Math.min(1.65, duration * 0.23);
    if (elapsed < travel || elapsed >= duration - travel) {
      const entering = elapsed < travel;
      const phase = (entering ? elapsed : elapsed - (duration - travel)) / travel;
      const from = entering ? anchor : station;
      const to = entering ? station : anchor;
      const initial = entering ? this.routes.facing('stove') : stationFacing;
      const final = entering ? stationFacing : this.routes.facing('stove');
      const direction = to.clone().sub(from).normalize();
      const progress = THREE.MathUtils.smoothstep(phase, 0.18, 0.82);
      const facing = phase < 0.18
        ? slerpDir(initial, direction, THREE.MathUtils.smoothstep(phase, 0, 0.18))
        : slerpDir(direction, final, THREE.MathUtils.smoothstep(phase, 0.82, 1));
      const walking = progress > 0 && progress < 1;
      const stride = 0.6392534 * 50.20795 * this.assets.unit;
      const onStep = entering
        ? THREE.MathUtils.smoothstep(phase, 0.49, 0.68)
        : 1 - THREE.MathUtils.smoothstep(phase, 0.31, 0.49);
      this.poseDir(walking ? 'walk' : 'wake', walking ? positiveRepeat(progress * from.distanceTo(to) / stride, 1) : 1,
        from.clone().lerp(to, progress).addScaledVector(UP, stepHeight * onStep), facing);
      return;
    }

    this.poseDir('cook_stove', 0, station.addScaledVector(UP, stepHeight), stationFacing);
    if (!this.leftArm || !this.rightArm) return;
    const seconds = elapsed - travel;
    const beat = seconds % 7.1;
    const chop = (at: number, length: number) =>
      THREE.MathUtils.smoothstep(beat, at, at + length * 0.65)
      * (1 - THREE.MathUtils.smoothstep(beat, at + length * 0.65, at + length));
    const stroke = chop(0.85, 0.73) + chop(1.82, 0.68) + chop(2.71, 0.79) + chop(4.31, 0.88);
    const slide = 0.9 * Math.sin(seconds * 0.77);
    const settle = THREE.MathUtils.smoothstep(seconds, 0, 0.45)
      * THREE.MathUtils.smoothstep(duration - travel - elapsed, 0, 0.45);
    this.tilt(this.chest, stationFacing, settle * (0.1 + stroke * 0.027));
    this.tilt(this.head, stationFacing, settle * (0.22 + stroke * 0.025));

    const wrist = this.assets.point([148.7 - 0.45 * stroke, 54 - 2.1 * stroke, 25.7 + slide]);
    const support = this.assets.point([151.1, 51.25, 15.8]);
    const reach = (arm: Arm, target: THREE.Vector3, side: number) => {
      target.lerp(arm[2].getWorldPosition(new THREE.Vector3()), 1 - settle);
      this.aimActivityArm(arm, target, new THREE.Vector3(0.15, -1, side * 0.56));
    };
    reach(this.leftArm, wrist, 1);
    reach(this.rightArm, support, -1);
    const direction = new THREE.Vector3(-0.96, -0.26, -0.12).normalize();
    this.orientHand(this.leftArm[2], direction, 0.48 * settle);
    if (settle > 0.75) {
      this.prepCutPoint = this.assets.point([
        PREP_BOARD[0], PREP_BOARD[1] + 2.7 * (1 - stroke), PREP_BOARD[2] + slide,
      ]);
    }
  }

  followReadingPage(turningPage: THREE.Object3D, progress: number): void {
    if (!this.rightArm || progress <= 0) return;
    const lift = THREE.MathUtils.smoothstep(progress, 0, 0.19)
      * (1 - THREE.MathUtils.smoothstep(progress, 0.74, 1));
    const wrist = this.rightArm[2].getWorldPosition(new THREE.Vector3());
    const edge = turningPage.localToWorld(new THREE.Vector3(-1.45, 0.77, 3.5));
    // Leave the fingertips on the paper while the wrist trails toward the reader.
    const target = edge.addScaledVector(this.forward, -1.85 * this.assets.unit)
      .addScaledVector(UP, 0.8 * this.assets.unit);
    this.aimActivityArm(this.rightArm, wrist.lerp(target, lift), new THREE.Vector3(0.7, -1, 0.04));
    const towardPage = turningPage.localToWorld(new THREE.Vector3(-0.45, 0.75, 3.3))
      .sub(this.rightArm[2].getWorldPosition(new THREE.Vector3()));
    this.orientHand(this.rightArm[2], towardPage.normalize(), 0.58 * lift);
  }

  private tilt(bone: THREE.Object3D | undefined, forward: THREE.Vector3, angle: number): void {
    if (!bone) return;
    this.rememberPose(bone);
    const axis = UP.clone().cross(forward).normalize();
    applyWorldDeltaRotation(bone, new THREE.Quaternion().setFromAxisAngle(axis, angle));
  }

  private orientHand(hand: THREE.Object3D, direction: THREE.Vector3, weight: number): void {
    this.rememberPose(hand);
    const axis = HAND_AXIS.clone().applyQuaternion(hand.getWorldQuaternion(new THREE.Quaternion()));
    const turn = new THREE.Quaternion().setFromUnitVectors(axis, direction);
    applyWorldDeltaRotation(hand, new THREE.Quaternion().slerp(turn, weight));
  }

  private tendFlowerpot(anchor: string, watering: boolean, elapsed: number, duration: number): void {
    const stand = this.routes.at(anchor);
    const facing = this.routes.facing(anchor).normalize();
    const progress = this.ratio(elapsed, 0, duration);
    if (!watering) {
      this.poseDir('sow_vegetables', progress, stand, facing);
      return;
    }

    this.poseDir('wake', 1, stand, facing);
    const arm = this.leftArm;
    if (!arm) return;
    const pourStarts = Math.max(0, duration - 2.3);
    const tilt = THREE.MathUtils.smoothstep(elapsed, pourStarts - 0.55, pourStarts + 0.18)
      * (1 - THREE.MathUtils.smoothstep(elapsed, duration - 0.8, duration));
    const lift = THREE.MathUtils.smoothstep(elapsed, 0, 0.65)
      * (1 - THREE.MathUtils.smoothstep(elapsed, duration - 0.45, duration));
    const side = UP.clone().cross(facing);
    const wrist = arm[2].getWorldPosition(new THREE.Vector3());
    const grip = stand.clone().addScaledVector(facing, 18 * this.assets.unit)
      .addScaledVector(side, 3 * this.assets.unit).addScaledVector(UP, 44 * this.assets.unit);
    this.tilt(this.head, facing, 0.13 * lift);
    this.aimActivityArm(arm, wrist.lerp(grip, lift), side.addScaledVector(UP, -1));
    this.orientHand(arm[2], UP, 0.68 * lift);

    const can = this.flowerCan;
    can.visible = true;
    can.quaternion.setFromUnitVectors(new THREE.Vector3(1, 0, 0), facing);
    can.rotateZ(-0.54 * tilt);
    arm[2].getWorldPosition(can.position);
    const handle = new THREE.Vector3(.03, .93, 0).multiplyScalar(can.scale.x).applyQuaternion(can.quaternion);
    can.position.sub(handle);
    can.updateMatrixWorld(true);
    if (elapsed >= pourStarts && elapsed < pourStarts + 1.5) {
      this.flowerWatering = {
        anchor, seconds: elapsed - pourStarts, origin: can.localToWorld(new THREE.Vector3(.896, .56, .015)),
      };
    }
  }

  private aimActivityArm(
    arm: Arm, target: THREE.Vector3, pole: THREE.Vector3,
  ): void {
    this.rememberPose(arm[0]);
    this.rememberPose(arm[1]);
    this.aimArm(arm, target, pole);
  }

  private rememberPose(joint: THREE.Object3D): void {
    if (this.posedJoints.has(joint)) return;
    this.posedJoints.set(joint, { position: joint.position.clone(), rotation: joint.quaternion.clone() });
  }

  private isIndoorAnchor(anchor: string): boolean {
    return ['room', 'hearth', 'stove', 'sink', 'desk', 'shelf', 'sofa', 'bed', 'table', 'bath_door', 'display'].includes(anchor);
  }

  private rest(anchor: string): void {
    this.description = this.isIndoorAnchor(anchor) ? '在屋里歇着' : '在院里歇着';
    if (this.visitorGreetTarget) {
      const toVisitor = this.visitorGreetTarget.clone().sub(this.routes.at(anchor));
      toVisitor.y = 0;
      if (toVisitor.lengthSq() > 1e-4) {
        this.poseDir('wake', 1, this.routes.at(anchor), toVisitor.normalize());
        return;
      }
    }
    this.poseDir('wake', 1, this.routes.at(anchor), this.routes.facing(anchor));
  }

  /** When a visitor is active, an idle host turns toward them; pass null to clear. */
  setVisitorGreetTarget(point: THREE.Vector3 | null): void {
    this.visitorGreetTarget = point ? point.clone() : null;
  }

  private restInPlace(anchor: string): void {
    this.description = this.isIndoorAnchor(anchor) ? '在屋里歇着' : '在院里歇着';
    this.poseDir('wake', 1, this.posePoint, this.poseFacing);
  }

  private walk(from: string, to: string, progress: number, carry = false): void {
    const route = this.routes.between(from, to);
    const ramp = 0.16;
    const p = THREE.MathUtils.clamp(progress, 0, 1);
    const eased =
      p < ramp
        ? (p * p) / (2 * ramp * (1 - ramp))
        : p > 1 - ramp
          ? 1 - ((1 - p) * (1 - p)) / (2 * ramp * (1 - ramp))
          : (p - ramp * 0.5) / (1 - ramp);

    const distance = route.length * eased;
    const stride = 0.6392534 * 50.20795 * (carry ? 0.91 : 1.0);
    const cycle = positiveRepeat(distance / stride, 1);
    const heading = route.heading(distance);
    const hasLength = route.length > 0.001;

    this.poseDir(
      hasLength ? 'walk' : 'wake',
      hasLength ? cycle : 1,
      route.point(distance),
      heading.lengthSq() > 1e-6 ? heading : this.routes.facing(to)
    );
  }

  private walkPhase(from: string, to: string, elapsed: number, duration: number): void {
    const route = this.routes.between(from, to);
    if (route.length < 0.01) {
      this.poseDir('wake', 1, route.point(0), this.routes.facing(to));
      return;
    }

    const startHeading = route.heading(0);
    const endHeading = route.heading(route.length);
    const startFacing = this.routes.facing(from);
    const endFacing = this.routes.facing(to);

    let turnIn = THREE.MathUtils.clamp(startFacing.angleTo(startHeading) / 4, 0.12, 0.76);
    let turnOut = THREE.MathUtils.clamp(endHeading.angleTo(endFacing) / 4, 0.12, 0.76);
    const turnScale = Math.min(1, (duration * 0.37) / (turnIn + turnOut));
    turnIn *= turnScale;
    turnOut *= turnScale;

    if (elapsed < turnIn || elapsed >= duration - turnOut) {
      const entering = elapsed < turnIn;
      const denom = entering ? Math.max(turnIn, 1e-4) : Math.max(turnOut, 1e-4);
      const rawT = entering ? elapsed / denom : (elapsed - duration + turnOut) / denom;
      const smooth = THREE.MathUtils.smoothstep(THREE.MathUtils.clamp(rawT, 0, 1), 0, 1);
      const facing = slerpDir(entering ? startFacing : endHeading, entering ? startHeading : endFacing, smooth);
      this.poseDir('wake', 1, route.point(entering ? 0 : route.length), facing);
      return;
    }

    const walkSpan = Math.max(duration - turnIn - turnOut, 1e-4);
    this.walk(from, to, (elapsed - turnIn) / walkSpan, this.phase === 'carry');
  }

  private findArm(side: 'L' | 'R'): Arm | null {
    const upper = this.model.getObjectByName(`${side}_Upperarm`);
    const fore = this.model.getObjectByName(`${side}_Forearm`);
    const hand = this.model.getObjectByName(`${side}_Hand`);
    if (!upper || !fore || !hand) return null;
    return [upper, fore, hand];
  }

  private gripCargo(): void {
    if (!this.leftArm || !this.rightArm) return;
    this.motion.updateMatrixWorld(true);
    const lateral = this.assets.direction([0, 0, 1]).normalize().applyQuaternion(this.rotation);
    const grip = this.carryPoint.addScaledVector(UP, 2.4 * this.assets.unit);
    const width = (this.phaseProp === 'book' ? 2.2 : 6.5) * this.assets.unit;
    const fwd = this.forward;

    this.aimArm(
      this.rightArm,
      grip.clone().addScaledVector(lateral, width),
      fwd.clone().multiplyScalar(-0.24).addScaledVector(UP, -0.85).addScaledVector(lateral, 0.5)
    );
    this.aimArm(
      this.leftArm,
      grip.clone().addScaledVector(lateral, -width),
      fwd.clone().multiplyScalar(-0.24).addScaledVector(UP, -0.85).addScaledVector(lateral, -0.5)
    );
  }

  private aimArm(
    arm: Arm,
    target: THREE.Vector3,
    pole: THREE.Vector3
  ): void {
    const shoulder = arm[0].getWorldPosition(new THREE.Vector3());
    const elbowPos = arm[1].getWorldPosition(new THREE.Vector3());
    const handPos = arm[2].getWorldPosition(new THREE.Vector3());
    const upper = elbowPos.clone().sub(shoulder);
    const lower = handPos.clone().sub(elbowPos);
    const a = upper.length();
    const b = lower.length();
    if (a < 1e-5 || b < 1e-5) return;

    const toTarget = target.clone().sub(shoulder);
    const dist = toTarget.length();
    if (dist < 1e-5) return;
    const direction = toTarget.divideScalar(dist);

    const bend = pole.clone().projectOnPlane(direction);
    if (bend.lengthSq() < 1e-8) bend.set(0, -1, 0).projectOnPlane(direction);
    bend.normalize();

    const reach = THREE.MathUtils.clamp(dist, Math.abs(a - b) + 0.001, a + b - 0.001);
    const projection = (a * a - b * b + reach * reach) / (2 * reach);
    const height = Math.sqrt(Math.max(0, a * a - projection * projection));
    const elbow = direction.clone().multiplyScalar(projection).addScaledVector(bend, height);

    const delta0 = new THREE.Quaternion().setFromUnitVectors(upper.normalize(), elbow.normalize());
    applyWorldDeltaRotation(arm[0], delta0);

    const newElbowPos = arm[1].getWorldPosition(new THREE.Vector3());
    const newHandPos = arm[2].getWorldPosition(new THREE.Vector3());
    const curLower = newHandPos.sub(newElbowPos);
    const wantedLower = shoulder.clone().addScaledVector(direction, reach).sub(newElbowPos);
    if (curLower.lengthSq() > 1e-8 && wantedLower.lengthSq() > 1e-8) {
      const delta1 = new THREE.Quaternion().setFromUnitVectors(curLower.normalize(), wantedLower.normalize());
      applyWorldDeltaRotation(arm[1], delta1);
    }
  }

  private sampleClip(clipName: string, fraction: number): void {
    const clip = this.clips.get(clipName);
    const action = this.actions.get(clipName);
    if (!clip || !action) return;

    if (this.activeAction && this.activeAction !== action) {
      this.activeAction.stop();
    }
    this.activeAction = action;
    action.reset();
    action.enabled = true;
    action.setEffectiveWeight(1);
    action.play();
    action.paused = true;
    action.time = THREE.MathUtils.clamp(fraction, 0, 1) * clip.duration;
    this.mixer.update(0);
  }

  private poseDir(
    clip: string,
    fraction: number,
    point: THREE.Vector3,
    direction: THREE.Vector3,
    opts?: PoseOptions
  ): void {
    const angle = signedAngleAroundY(this.authoredForward, direction);
    const rot = new THREE.Quaternion().setFromAxisAngle(UP, angle);
    this.poseQuat(clip, fraction, point, rot, opts);
  }

  private poseQuat(
    clip: string,
    fraction: number,
    point: THREE.Vector3,
    rotation: THREE.Quaternion,
    opts?: PoseOptions
  ): void {
    const alpha = opts?.alpha ?? 1;
    const meal = opts?.meal ?? false;
    const bed = opts?.bed ?? false;
    const visible = (opts?.visible ?? true) && alpha > 0.001;

    const quiltCovered = opts?.quiltCovered;
    this.isQuiltCovered = quiltCovered ?? false;
    this.quilt?.show(quiltCovered ?? false, quiltCovered === undefined ? 1 : alpha);
    if (this.model.visible !== visible) this.model.visible = visible;
    this.poseAlphaUniform.value = alpha;
    this.rig.visible = alpha > 0.001;
    if (!visible && quiltCovered === undefined) return;

    const rotatedOrigin = this.modelOrigin.clone().applyQuaternion(rotation);
    this.motion.position.copy(point).sub(rotatedOrigin);
    this.motion.quaternion.copy(rotation);

    this.sampleClip(clip, fraction);

    if (!meal && !bed) {
      // Travel and choreography position the outer actor at the manor anchor.
      // Keep the sampled bone poses in the walking clip's coordinate frame.
      this.rig.position.copy(this.rigAnchorPosition);
      this.rig.quaternion.copy(this.rigAnchorRotation);
      this.rig.scale.copy(this.rigAnchorScale);
      this.hasPose = true;
      this.poseBaked = false;
      this.posePoint.copy(point);
      this.poseFacing.copy(this.authoredForward).applyQuaternion(rotation).normalize();
    } else {
      this.poseBaked = true;
    }

    if (this.bowl) this.bowl.visible = meal;
    if (this.berries) this.berries.visible = meal;
    this.motion.updateMatrixWorld(true);
  }

  private ratio(now: number, begin: number, end: number): number {
    if (end <= begin) return 1;
    return THREE.MathUtils.clamp((now - begin) / (end - begin), 0, 1);
  }

  private updateRaincoat(): void {
    if (!this.raincoat) return;
    const shouldShow =
      this.raincoatEnabled &&
      this.model.visible &&
      this.poseAlphaUniform.value > 0.15 &&
      !this.isQuiltCovered &&
      this.phase !== 'privacy';
    this.raincoat.visible = shouldShow;
    if (!shouldShow) return;

    const perfNow = performance.now() * 0.001;
    const dt = this.raincoatLastPerf > 0 ? Math.min(0.1, Math.max(0.001, perfNow - this.raincoatLastPerf)) : 1 / 60;
    this.raincoatLastPerf = perfNow;

    const seated =
      this.everyday.mode === 'swing' ||
      this.everyday.mode === 'watchFish' ||
      this.phase === 'meal' ||
      this.phase === 'sit' ||
      this.phase === 'read' ||
      this.phase === 'device' ||
      this.phase === 'write';
    const targetSeated = seated ? 1 : 0;
    this.raincoatSeatedEase += (targetSeated - this.raincoatSeatedEase) * (1 - Math.exp(-dt * 10));

    const windMul =
      this.everyday.mode === 'swing'
        ? 1.45
        : this.everyday.mode === 'phoneBed'
          ? 0.16
          : this.everyday.mode === 'carryBasin' || this.phase === 'walk' || this.phase === 'carry'
            ? 1.1
            : 0.72;
    let chopBillow = 0;
    if (this.everyday.mode === 'chopWood') {
      const ct = this.everyday.chopCyclePhase;
      chopBillow =
        THREE.MathUtils.smoothstep(ct, 1.80, 1.94) * (1 - THREE.MathUtils.smoothstep(ct, 2.16, 2.52)) * 0.85;
    }
    const sway = (Math.sin(perfNow * 2.2) * 0.55 + Math.sin(perfNow * 3.9) * 0.25) * windMul + chopBillow;
    this.raincoat.animate(sway, this.raincoatSeatedEase);
  }

  dispose(): void {
    this.mixer.stopAllAction();
    this.everyday.dispose();
    this.raincoat?.dispose();
    this.quilt?.dispose();
    this.sleepEyes?.dispose();
  }
}
