import * as THREE from 'three';
import { ChoresData, PropSample } from '../types/world';
import { EstateAssets } from '../world/EstateAssets';

const REPEATING_PHASES = new Set([
  'fish_wait',
  'device',
  'read',
  'write',
  'phone',
  'swing',
  'construct',
  'dig',
  'sow',
  'cook',
  'wash',
  'chop',
]);

function slerpVec3(a: THREE.Vector3, b: THREE.Vector3, t: number): THREE.Vector3 {
  const va = a.clone();
  const vb = b.clone();
  const la = va.length();
  const lb = vb.length();
  if (la < 1e-6 || lb < 1e-6) {
    return va.lerp(vb, t);
  }
  va.divideScalar(la);
  vb.divideScalar(lb);
  const dot = THREE.MathUtils.clamp(va.dot(vb), -1, 1);
  const theta = Math.acos(dot) * t;
  const rel = vb.clone().addScaledVector(va, -dot);
  if (rel.lengthSq() < 1e-10) {
    return va.multiplyScalar(THREE.MathUtils.lerp(la, lb, t));
  }
  rel.normalize();
  return va
    .multiplyScalar(Math.cos(theta))
    .addScaledVector(rel, Math.sin(theta))
    .multiplyScalar(THREE.MathUtils.lerp(la, lb, t));
}

function positiveRepeat(t: number, length: number): number {
  if (length <= 1e-6) return 0;
  return ((t % length) + length) % length;
}

/**
 * 1:1 port of Unity's ChoreMotion.cs sampling Chores.json actor & prop tracks.
 */
export class ChoreMotion {
  private readonly clips: ChoresData;

  name = '';
  props: Record<string, PropSample> = {};
  nextProps: Record<string, PropSample> = {};
  blend = 0;
  position = new THREE.Vector3();
  forward = new THREE.Vector3(0, 0, 1);
  up = new THREE.Vector3(0, 1, 0);
  alpha = 1;
  fraction = 0;

  constructor(chores: ChoresData) {
    this.clips = chores;
  }

  sample(
    phase: string,
    anchor: string,
    prop: string,
    progress: number,
    elapsed: number,
    duration: number
  ): boolean {
    this.name = `${phase}_${anchor}${prop.length === 0 ? '' : '_' + prop}`;
    const track = this.clips[this.name];
    if (!track || !track.actor || track.actor.length === 0) return false;

    const seconds = track.seconds || 1;
    // Long utility activities keep their authored cadence. Entry and exit
    // poses still play once over their own server phase.
    const repeats = REPEATING_PHASES.has(phase);
    this.fraction =
      repeats && duration > seconds + 0.05 ? positiveRepeat(elapsed, seconds) / seconds : progress;

    const frames = track.actor;
    const index = THREE.MathUtils.clamp(this.fraction, 0, 1) * (frames.length - 1);
    const previous = Math.floor(index);
    const next = Math.min(previous + 1, frames.length - 1);
    const weight = index - previous;

    const first = frames[previous];
    const second = frames[next];

    this.position.copy(EstateAssets.vec(first[0])).lerp(EstateAssets.vec(second[0]), weight);
    this.forward.copy(slerpVec3(EstateAssets.vec(first[1]), EstateAssets.vec(second[1]), weight));
    this.up.copy(slerpVec3(EstateAssets.vec(first[2]), EstateAssets.vec(second[2]), weight));
    this.alpha = THREE.MathUtils.lerp(first[3] ?? 1, second[3] ?? 1, weight);

    this.props = track.props[previous] ?? {};
    this.nextProps = track.props[next] ?? {};
    this.blend = weight;
    return true;
  }
}
