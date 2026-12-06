import * as THREE from 'three';
import { PhaseState, WorldSnapshot } from '../types/world';

export interface RehearsalPreset {
  index: number;
  label: string;
  focus: THREE.Vector3;
  height: number;
  span: number;
  snapshot: WorldSnapshot;
}

export const REHEARSAL_LABELS = [
  '鱼缸放鱼',
  '火箭施工',
  '火箭发射',
  '电脑打字',
  '沙发看书',
  '做饭洗碗',
] as const;

function step(kind: string, anchor: string, prop: string, duration: number, at = 0): PhaseState {
  return {
    kind,
    from: anchor,
    to: anchor,
    prop,
    start_at: at,
    end_at: at + duration,
  };
}

/**
 * 1:1 port of Unity's ManorRehearsal.cs for staged close-up inspection of all 6 hero activities.
 * Never mutates backend state.
 */
export function buildRehearsalPreset(index: number): RehearsalPreset {
  const safeIdx = ((index % REHEARSAL_LABELS.length) + REHEARSAL_LABELS.length) % REHEARSAL_LABELS.length;
  const label = REHEARSAL_LABELS[safeIdx];

  let focus = new THREE.Vector3(211, 26, 149);
  let height = 148;
  let stage = 0;
  let rocketStatus = 'building';
  let fish: string[] = [];
  let phases: PhaseState[];

  switch (safeIdx) {
    case 0:
      fish = ['rehearsal-fish-01', 'rehearsal-fish-02'];
      phases = [step('drop', 'tank', 'fish_basket', 1.55)];
      break;
    case 1:
      focus = new THREE.Vector3(1260, 30, -346);
      height = 190;
      stage = 3;
      phases = [step('construct', 'site', '', 6)];
      break;
    case 2:
      focus = new THREE.Vector3(1285, 45, -347);
      height = 210;
      stage = 4;
      rocketStatus = 'ready';
      phases = [step('ignite', 'ignite', '', 1.4), step('launch', 'ignite', '', 4.6, 1.4)];
      break;
    case 3:
      focus = new THREE.Vector3(240, 84, -327);
      phases = [
        step('sit', 'desk', '', 0.65),
        step('device', 'desk', '', 6.4, 0.65),
        step('work_rise', 'desk', '', 2.8, 7.05),
      ];
      break;
    case 4:
      focus = new THREE.Vector3(251, 71, -151);
      phases = [
        step('sit', 'sofa', 'book', 0.65),
        step('read', 'sofa', 'book', 10, 0.65),
        step('rise', 'sofa', 'book', 0.65, 10.65),
      ];
      break;
    default:
      focus = new THREE.Vector3(148, 45, -60);
      height = 196;
      phases = [step('cook', 'stove', '', 12), step('wash', 'sink', 'dish', 9, 12)];
      break;
  }

  const span = phases[phases.length - 1].end_at;
  const snapshot: WorldSnapshot = {
    world_id: 'rehearsal',
    character: { id: 'rehearsal', name: '小深' },
    land: { id: 'rehearsal', objects: [] },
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
        id: `three-rehearsal-${safeIdx}`,
        action: label,
        label,
        status: 'acting',
        start_at: 0,
        end_at: span,
        phases,
      },
      manor: {
        fish,
        firewood: 2,
        rocket: { stage, status: rocketStatus, box_at_site: safeIdx === 1 },
      },
      objects: {
        meal: { state: safeIdx === 5 ? 'ready' : '' },
        dish: { at: safeIdx === 5 ? 'table' : '' },
      },
    },
  };

  return { index: safeIdx, label, focus, height, span, snapshot };
}
