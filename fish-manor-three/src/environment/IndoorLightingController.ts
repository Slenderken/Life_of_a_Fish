import * as THREE from 'three';

export type IndoorZoneId =
  | 'kitchen'
  | 'dining'
  | 'bedroom'
  | 'living'
  | 'reading'
  | 'desk'
  | 'porch';

export type FixtureZoneId = IndoorZoneId | 'outdoor';

export const INDOOR_ZONE_IDS: readonly IndoorZoneId[] = [
  'kitchen',
  'dining',
  'bedroom',
  'living',
  'reading',
  'desk',
  'porch',
];

export interface ResidentActivityEvent {
  action: string;
  phase: string;
  from: string;
  to: string;
  idleAnchor: string;
}

export interface IndoorLightingState {
  zones: Record<IndoorZoneId, number>;
  hearthFlame: number;
  hearthEmbers: number;
  aquarium: number;
  monitor: number;
  interiorLightLevel: number;
  windowAttic: number;
  windowTall: number;
  windowKitchen: number;
  isSleeping: boolean;
  stateKey: string;
}

const INDOOR_ANCHORS = new Set([
  'room',
  'hearth',
  'stove',
  'sink',
  'desk',
  'shelf',
  'sofa',
  'bed',
  'table',
  'bath_door',
  'display',
]);

const OFF_EPSILON = 0.004;

interface ZoneTargets {
  kitchen: number;
  dining: number;
  bedroom: number;
  living: number;
  reading: number;
  desk: number;
  porch: number;
  hearthFlame: number;
  hearthEmbers: number;
  monitor: number;
  aquariumScale: number;
  isSleeping: boolean;
}

function createZeroZones(): Record<IndoorZoneId, number> {
  return {
    kitchen: 0,
    dining: 0,
    bedroom: 0,
    living: 0,
    reading: 0,
    desk: 0,
    porch: 0,
  };
}

function createDefaultTargets(): ZoneTargets {
  return {
    kitchen: 0,
    dining: 0.18,
    bedroom: 0,
    living: 0.22,
    reading: 0,
    desk: 0,
    porch: 0.95,
    hearthFlame: 0.65,
    hearthEmbers: 0.85,
    monitor: 0.12,
    aquariumScale: 1.0,
    isSleeping: false,
  };
}

function applyAnchorProfile(anchor: string, out: ZoneTargets, scale = 1.0): void {
  const s = (v: number) => v * scale;
  switch (anchor) {
    case 'stove':
    case 'sink':
      out.kitchen = Math.max(out.kitchen, s(1.0));
      out.dining = Math.max(out.dining, s(0.42));
      out.living = Math.max(out.living, s(0.18));
      out.hearthFlame = Math.max(out.hearthFlame, s(0.75));
      out.hearthEmbers = Math.max(out.hearthEmbers, s(0.9));
      break;

    case 'table':
      out.dining = Math.max(out.dining, s(1.0));
      out.kitchen = Math.max(out.kitchen, s(0.30));
      out.living = Math.max(out.living, s(0.24));
      out.hearthFlame = Math.max(out.hearthFlame, s(0.85));
      out.hearthEmbers = Math.max(out.hearthEmbers, s(0.95));
      break;

    case 'desk':
      out.desk = Math.max(out.desk, s(1.0));
      out.living = Math.max(out.living, s(0.26));
      out.reading = Math.max(out.reading, s(0.16));
      out.hearthFlame = Math.max(out.hearthFlame, s(0.85));
      out.hearthEmbers = Math.max(out.hearthEmbers, s(0.95));
      out.monitor = Math.max(out.monitor, s(1.0));
      break;

    case 'sofa':
      out.living = Math.max(out.living, s(0.95));
      out.bedroom = Math.max(out.bedroom, s(0.22));
      out.reading = Math.max(out.reading, s(0.24));
      out.hearthFlame = Math.max(out.hearthFlame, s(1.0));
      out.hearthEmbers = Math.max(out.hearthEmbers, s(1.0));
      break;

    case 'shelf':
    case 'display':
      out.reading = Math.max(out.reading, s(1.0));
      out.living = Math.max(out.living, s(0.42));
      out.hearthFlame = Math.max(out.hearthFlame, s(0.80));
      out.hearthEmbers = Math.max(out.hearthEmbers, s(0.90));
      break;

    case 'bed':
      out.bedroom = Math.max(out.bedroom, s(1.0));
      out.living = Math.max(out.living, s(0.22));
      out.hearthFlame = Math.max(out.hearthFlame, s(0.70));
      out.hearthEmbers = Math.max(out.hearthEmbers, s(0.85));
      break;

    case 'hearth':
      out.living = Math.max(out.living, s(0.85));
      out.bedroom = Math.max(out.bedroom, s(0.24));
      out.hearthFlame = Math.max(out.hearthFlame, s(1.0));
      out.hearthEmbers = Math.max(out.hearthEmbers, s(1.0));
      break;

    case 'bath_door':
      out.living = Math.max(out.living, s(0.55));
      out.bedroom = Math.max(out.bedroom, s(0.35));
      out.hearthFlame = Math.max(out.hearthFlame, s(0.70));
      out.hearthEmbers = Math.max(out.hearthEmbers, s(0.85));
      break;

    case 'room':
      out.dining = Math.max(out.dining, s(0.62));
      out.living = Math.max(out.living, s(0.55));
      out.kitchen = Math.max(out.kitchen, s(0.24));
      out.porch = Math.max(out.porch, s(0.65));
      out.hearthFlame = Math.max(out.hearthFlame, s(0.85));
      out.hearthEmbers = Math.max(out.hearthEmbers, s(0.92));
      break;

    default:
      // Outdoor yard, dock, tank, garden, swing, workshop, etc.:
      // Welcoming porch light + subtle lived-in warm glow inside so cottage feels inhabited, not abandoned.
      out.porch = Math.max(out.porch, s(0.95));
      out.living = Math.max(out.living, s(0.22));
      out.dining = Math.max(out.dining, s(0.18));
      out.hearthFlame = Math.max(out.hearthFlame, s(0.65));
      out.hearthEmbers = Math.max(out.hearthEmbers, s(0.85));
      break;
  }
}

/**
 * Deterministic, event-driven indoor lighting & occupancy controller.
 *
 * Recomputes target functional-zone weights ONLY when the resident's discrete
 * activity/phase/anchor state changes, then smoothly damps each zone toward
 * its target multiplied by ambient darkness/overcast need.
 *
 * Outdoor garden, gate, and workshop lighting is intentionally NOT controlled here
 * so it remains completely independent of the character's sleeping state.
 */
export class IndoorLightingController {
  readonly state: IndoorLightingState = {
    zones: createZeroZones(),
    hearthFlame: 0.65,
    hearthEmbers: 0.85,
    aquarium: 0,
    monitor: 0.12,
    interiorLightLevel: 0,
    windowAttic: 0,
    windowTall: 0,
    windowKitchen: 0,
    isSleeping: false,
    stateKey: '',
  };

  private readonly targets: ZoneTargets = createDefaultTargets();
  private readonly currentZones: Record<IndoorZoneId, number> = {
    kitchen: 0,
    dining: 0.18,
    bedroom: 0,
    living: 0.22,
    reading: 0,
    desk: 0,
    porch: 0.95,
  };
  private currentHearthFlame = 0.65;
  private currentHearthEmbers = 0.85;
  private currentMonitor = 0.12;
  private currentAquariumScale = 1.0;

  /**
   * Event-driven entry point: called when the resident's discrete activity/phase/anchor changes.
   * No-ops immediately if the state key is unchanged.
   */
  onResidentActivityChanged(ev: ResidentActivityEvent): boolean {
    const key = `${ev.action}|${ev.phase}|${ev.from}|${ev.to}|${ev.idleAnchor}`;
    if (key === this.state.stateKey) return false;

    this.state.stateKey = key;
    this.recomputeTargets(ev);
    return true;
  }

  private recomputeTargets(ev: ResidentActivityEvent): void {
    const t = this.targets;
    t.kitchen = 0;
    t.dining = 0;
    t.bedroom = 0;
    t.living = 0;
    t.reading = 0;
    t.desk = 0;
    t.porch = 0;
    t.hearthFlame = 0;
    t.hearthEmbers = 0;
    t.monitor = 0;
    t.aquariumScale = 1.0;
    t.isSleeping = false;

    const { action, phase, from, to, idleAnchor } = ev;

    // 1. Deep sleep: turn off all domestic indoor lighting & porch light; leave only glowing hearth embers.
    if (phase === 'sleep') {
      t.hearthFlame = 0.0;
      t.hearthEmbers = 0.44;
      t.monitor = 0.0;
      t.aquariumScale = 0.38;
      t.isSleeping = true;
      return;
    }

    // 2. Settling into bed: dim bedside sconce softly as she lies down, bank the fire toward embers.
    if (phase === 'sleep_enter') {
      t.bedroom = 0.35;
      t.hearthFlame = 0.16;
      t.hearthEmbers = 0.58;
      t.monitor = 0.0;
      t.aquariumScale = 0.55;
      t.isSleeping = false;
      return;
    }

    // 3. Waking up: gently restore bedside lamp & soft living spill, rekindle hearth gradually.
    if (phase === 'wake') {
      t.bedroom = 0.85;
      t.living = 0.25;
      t.hearthFlame = 0.35;
      t.hearthEmbers = 0.68;
      t.monitor = 0.08;
      t.aquariumScale = 0.85;
      return;
    }

    // 4. Walking or carrying between anchors: softly dim departure zone while anticipating destination zone.
    if (phase === 'walk' || phase === 'carry') {
      const fromAnchor = from || idleAnchor || 'yard';
      const toAnchor = to || fromAnchor;
      applyAnchorProfile(fromAnchor, t, 0.55);
      applyAnchorProfile(toAnchor, t, 0.90);
      const fromIndoor = INDOOR_ANCHORS.has(fromAnchor);
      const toIndoor = INDOOR_ANCHORS.has(toAnchor);
      if (fromIndoor !== toIndoor) {
        t.porch = Math.max(t.porch, 0.88);
      }
      if (t.monitor === 0) t.monitor = 0.14;
      return;
    }

    // 5. Active stationary phase or idle anchor
    const activeAnchor = to || from || idleAnchor || 'yard';
    applyAnchorProfile(activeAnchor, t, 1.0);

    // Subtle activity-specific refinements
    if (action === 'use_computer' || phase === 'device') {
      t.desk = 1.0;
      t.monitor = 1.0;
    } else if (action === 'read_book' && phase === 'read') {
      t.living = Math.max(t.living, 0.95);
      t.hearthFlame = 1.0;
      t.hearthEmbers = 1.0;
    } else if (action === 'write_notes' || phase === 'write' || phase === 'meal') {
      t.dining = 1.0;
    } else if (action === 'prepare_meal' || action === 'wash_dishes' || phase === 'cook' || phase === 'wash') {
      t.kitchen = 1.0;
    } else if (action === 'use_phone' || phase === 'phone' || phase === 'lie') {
      t.bedroom = 1.0;
    }

    // Gentle standby monitor glow only when awake indoors
    if (t.monitor === 0 && INDOOR_ANCHORS.has(activeAnchor)) {
      t.monitor = 0.16;
    }
  }

  /**
   * Advances smooth lighting transitions and computes effective zone intensities
   * modulated by ambient darkness / overcast need.
   */
  step(
    dt: number,
    ambientIndoorNeed: number,
    ambientHearthNeed: number,
    ambientWindowNeed: number,
    nightFactor: number,
    overcast: number,
    snap = false
  ): IndoorLightingState {
    const t = this.targets;
    const clampedDt = Math.max(0, Math.min(dt, 0.25));

    // Asymmetric natural transition rates:
    // - Turning on: warm, calm ~1.2-1.8s rise (lambda = 2.4)
    // - Turning off when leaving a room: soft ~2.0-2.5s fade (lambda = 1.4)
    // - Going to sleep: unhurried ~3.0-4.0s fade-out (lambda = 1.05)
    for (const id of INDOOR_ZONE_IDS) {
      const targetVal = t[id];
      const curVal = this.currentZones[id];
      if (snap) {
        this.currentZones[id] = targetVal;
      } else if (Math.abs(targetVal - curVal) > 1e-4) {
        const lambda =
          targetVal > curVal
            ? 2.4
            : t.isSleeping
              ? 1.05
              : 1.45;
        const nextVal = THREE.MathUtils.damp(curVal, targetVal, lambda, clampedDt);
        this.currentZones[id] = targetVal === 0 && nextVal < OFF_EPSILON ? 0 : nextVal;
      } else {
        this.currentZones[id] = targetVal;
      }

      const effective = this.currentZones[id] * ambientIndoorNeed;
      this.state.zones[id] = effective < OFF_EPSILON ? 0 : effective;
    }

    // Hearth flame & ember transitions (slower, physically plausible fire banking & rekindling)
    if (snap) {
      this.currentHearthFlame = t.hearthFlame;
      this.currentHearthEmbers = t.hearthEmbers;
      this.currentMonitor = t.monitor;
      this.currentAquariumScale = t.aquariumScale;
    } else {
      const flameLambda = t.hearthFlame < this.currentHearthFlame ? 0.85 : 1.35;
      this.currentHearthFlame = THREE.MathUtils.damp(
        this.currentHearthFlame,
        t.hearthFlame,
        flameLambda,
        clampedDt
      );
      if (t.hearthFlame === 0 && this.currentHearthFlame < OFF_EPSILON) {
        this.currentHearthFlame = 0;
      }
      this.currentHearthEmbers = THREE.MathUtils.damp(
        this.currentHearthEmbers,
        t.hearthEmbers,
        0.95,
        clampedDt
      );
      this.currentMonitor = THREE.MathUtils.damp(
        this.currentMonitor,
        t.monitor,
        t.isSleeping ? 1.8 : 3.2,
        clampedDt
      );
      if (t.monitor === 0 && this.currentMonitor < OFF_EPSILON) {
        this.currentMonitor = 0;
      }
      this.currentAquariumScale = THREE.MathUtils.damp(
        this.currentAquariumScale,
        t.aquariumScale,
        1.2,
        clampedDt
      );
    }

    const z = this.state.zones;

    // Fireplace:
    // - When awake: preserves cozy daytime fire look while blooming naturally at dusk/night/rain.
    // - When sleeping: flames die out cleanly (0), leaving calm smoldering embers in the firebox.
    const flameAmbient = THREE.MathUtils.lerp(0.76, 1.0, THREE.MathUtils.clamp(ambientHearthNeed, 0, 1));
    this.state.hearthFlame = this.currentHearthFlame * flameAmbient;
    const emberAmbient = THREE.MathUtils.lerp(0.72, 1.0, THREE.MathUtils.clamp(ambientHearthNeed, 0, 1));
    this.state.hearthEmbers = this.currentHearthEmbers * emberAmbient;

    // Aquarium subtle underwater glow (dimmed softly while sleeping)
    const baseAqua = THREE.MathUtils.clamp(nightFactor * 1.15 + overcast * 0.18, 0, 1);
    const effAqua = baseAqua * this.currentAquariumScale;
    this.state.aquarium = effAqua < OFF_EPSILON ? 0 : effAqua;

    // Computer monitor screen glow (brightest when actively using computer, off when sleeping)
    this.state.monitor = this.currentMonitor;

    // Synchronized per-window illumination driven by the rooms directly behind each window group:
    // - Attic gable windows: loft reading area + central chandelier spill
    // - Tall bedroom/living window: bedroom + living + hearth flame
    // - Kitchen/dining back windows: kitchen + dining
    const loftRoomLit = Math.max(z.reading, z.living * 0.55, z.desk * 0.35);
    const mainRoomLit = Math.max(z.bedroom, z.living, this.state.hearthFlame * ambientHearthNeed * 0.38);
    const kitchenRoomLit = Math.max(z.kitchen, z.dining);

    this.state.windowAttic = loftRoomLit * ambientWindowNeed;
    this.state.windowTall = mainRoomLit * ambientWindowNeed;
    this.state.windowKitchen = kitchenRoomLit * ambientWindowNeed;

    // Aggregate indoor illumination level for cabin interior GI shader (0 when sleeping/dark, up to 1 when lit)
    const maxIndoor = Math.max(z.kitchen, z.dining, z.bedroom, z.living, z.reading, z.desk);
    const avgIndoor = (z.kitchen + z.dining + z.bedroom + z.living + z.reading + z.desk) / 6;
    const hearthContribution = this.state.hearthFlame * ambientHearthNeed * 0.32 + this.state.hearthEmbers * ambientHearthNeed * 0.08;
    this.state.interiorLightLevel = THREE.MathUtils.clamp(
      maxIndoor * 0.62 + avgIndoor * 0.45 + hearthContribution,
      0,
      1
    );

    this.state.isSleeping = t.isSleeping;
    return this.state;
  }

  getActiveZoneNames(): string[] {
    const active: string[] = [];
    for (const id of INDOOR_ZONE_IDS) {
      if (this.state.zones[id] > 0.05) {
        active.push(id);
      }
    }
    return active;
  }
}
