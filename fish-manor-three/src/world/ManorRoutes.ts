import * as THREE from 'three';
import { EstateAssets } from './EstateAssets';
import type { OutdoorMotion } from '../types/world';

const DIRECT_ANCHORS = new Set(['workshop', 'site', 'chopping_block', 'ignite']);
const EAST_YARD_ANCHORS = new Set(['workshop', 'site', 'chopping_block', 'ignite', 'swing', 'mailbox']);
const YARD_OUTER_ANCHORS = new Set([
  'dock',
  'vegetables',
  'workshop',
  'site',
  'chopping_block',
  'ignite',
  'swing',
  'mailbox',
]);

export class ManorRoute {
  private readonly positions: THREE.Vector3[] = [];
  private readonly distances: number[] = [];
  private readonly assets: EstateAssets;

  constructor(assets: EstateAssets, waypoints: THREE.Vector3[], smooth = true) {
    this.assets = assets;
    if (waypoints.length === 0) return;

    if (!smooth) {
      for (const waypoint of waypoints) this.add(waypoint);
      return;
    }
    this.add(waypoints[0]);
    for (let i = 1; i < waypoints.length - 1; i++) {
      const center = waypoints[i];
      const incoming = waypoints[i - 1].clone().sub(center);
      const outgoing = waypoints[i + 1].clone().sub(center);
      const inLen = incoming.length();
      const outLen = outgoing.length();
      const trim = Math.min(12, Math.min(inLen, outLen) * 0.25);

      if (trim < 0.1 || Math.abs(incoming.y) > 2 || Math.abs(outgoing.y) > 2) {
        this.add(center);
        continue;
      }

      const before = center.clone().addScaledVector(incoming.normalize(), trim);
      const after = center.clone().addScaledVector(outgoing.normalize(), trim);
      this.add(before);
      for (let sample = 1; sample <= 8; sample++) {
        const t = sample / 8;
        const p0 = before.clone().lerp(center, t);
        const p1 = center.clone().lerp(after, t);
        this.add(p0.lerp(p1, t));
      }
    }
    this.add(waypoints[waypoints.length - 1]);
  }

  get length(): number {
    return this.distances.length > 0 ? this.distances[this.distances.length - 1] : 0;
  }

  private add(point: THREE.Vector3): void {
    const gap = this.positions.length === 0 ? 0 : this.positions[this.positions.length - 1].distanceTo(point);
    if (this.positions.length > 0 && gap < 0.001) return;
    this.distances.push(this.positions.length === 0 ? 0 : this.length + gap);
    this.positions.push(point.clone());
  }

  private atDistance(distance: number): THREE.Vector3 {
    if (this.positions.length === 0) return new THREE.Vector3();
    if (distance <= 0) return this.positions[0].clone();
    for (let i = 1; i < this.distances.length; i++) {
      if (distance <= this.distances[i]) {
        const span = this.distances[i] - this.distances[i - 1];
        const t = span > 1e-6 ? (distance - this.distances[i - 1]) / span : 0;
        return this.positions[i - 1].clone().lerp(this.positions[i], THREE.MathUtils.clamp(t, 0, 1));
      }
    }
    return this.positions[this.positions.length - 1].clone();
  }

  point(distance: number): THREE.Vector3 {
    return this.assets.point(this.atDistance(distance));
  }

  heading(distance: number): THREE.Vector3 {
    const ahead = this.atDistance(distance + 11);
    const behind = this.atDistance(distance - 11);
    return this.assets.direction(ahead.sub(behind));
  }
}

/**
 * 1:1 port of Unity's ManorRoutes.cs reading authoritative anchors & waypoint legs from Layout.json.
 */
export class ManorRoutes {
  private readonly assets: EstateAssets;
  private readonly legs = new Map<string, THREE.Vector3[]>();
  private readonly cache = new Map<string, ManorRoute>();
  private readonly movement = new Map<string, ManorRoute>();
  private readonly receivedMovement = new WeakMap<OutdoorMotion, ManorRoute>();

  constructor(assets: EstateAssets) {
    this.assets = assets;
    for (const [key, def] of Object.entries(assets.layout.anchors)) {
      this.legs.set(
        key,
        def.leg.map((p) => EstateAssets.vec(p))
      );
    }
  }

  private known(key: string): string {
    return this.legs.has(key) ? key : 'yard';
  }

  at(key: string): THREE.Vector3 {
    return this.assets.point(this.assets.layout.anchors[this.known(key)].position);
  }

  facing(key: string): THREE.Vector3 {
    return this.assets.direction(this.assets.layout.anchors[this.known(key)].facing);
  }

  outdoorMovement(activityId: string, from: string, to: string, motion: OutdoorMotion): ManorRoute {
    const received = this.receivedMovement.get(motion);
    if (received) return received;
    const key = `${activityId}:${from}:${to}:${motion.at}`;
    let route = this.movement.get(key);
    if (!route) {
      route = new ManorRoute(this.assets, motion.points.map(EstateAssets.vec), false);
      if (this.movement.size >= 32) this.movement.delete(this.movement.keys().next().value!);
      this.movement.set(key, route);
    }
    this.receivedMovement.set(motion, route);
    return route;
  }

  between(sourceKey: string, destinationKey: string): ManorRoute {
    const source = this.known(sourceKey);
    const destination = this.known(destinationKey);
    const cacheKey = `${source}->${destination}`;
    const existing = this.cache.get(cacheKey);
    if (existing) return existing;

    let points: THREE.Vector3[];
    if (source === destination || (DIRECT_ANCHORS.has(source) && DIRECT_ANCHORS.has(destination))) {
      points = [
        EstateAssets.vec(this.assets.layout.anchors[source].position),
        EstateAssets.vec(this.assets.layout.anchors[destination].position),
      ];
    } else if (
      YARD_OUTER_ANCHORS.has(source) &&
      YARD_OUTER_ANCHORS.has(destination) &&
      !(EAST_YARD_ANCHORS.has(source) && EAST_YARD_ANCHORS.has(destination))
    ) {
      // Cross the open lawn between dock, vegetables, and east-yard paths
      // directly instead of backtracking to the porch hub.
      const skipFrom = source === 'vegetables' ? 2 : 1;
      const skipTo = destination === 'vegetables' ? 2 : 1;
      const fromSlice = (this.legs.get(source) ?? []).slice(skipFrom).reverse();
      const toSlice = (this.legs.get(destination) ?? []).slice(skipTo);
      points = [...fromSlice, ...toSlice];
    } else {
      const from = this.legs.get(source) ?? [];
      const to = this.legs.get(destination) ?? [];
      let intersection = 0;
      const limit = Math.min(from.length, to.length);
      while (intersection < limit && from[intersection].distanceToSquared(to[intersection]) < 1e-8) {
        intersection++;
      }
      const fromPart = from.slice(Math.max(intersection - 1, 0)).reverse();
      const toPart = to.slice(intersection);
      points = [...fromPart, ...toPart];
    }

    const route = new ManorRoute(this.assets, points);
    this.cache.set(cacheKey, route);
    return route;
  }
}
