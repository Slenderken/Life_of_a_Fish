import * as THREE from 'three';
import { RoofVisibilityMode } from '../types/world';
import { EstateAssets } from './EstateAssets';

export interface RoofStateSnapshot {
  mode: RoofVisibilityMode;
  effectiveMode: RoofVisibilityMode;
  isIndoors: boolean;
  alpha: number;
  visible: boolean;
  overrides: string[];
}

// Authoritative cottage interior layout bounds (matching EstateAssets uManorInteriorMin/Max):
// Cabin interior: X[108..374], Z[-442..92]. Doorway threshold crosses Z~79..92 at X~335..362.
// Asymmetric enter/exit hysteresis boxes prevent flickering when resident pauses or turns near the door.
const ENTER_BOX = { minX: 106, maxX: 368, minZ: -445, maxZ: 84 };
const EXIT_BOX = { minX: 96, maxX: 386, minZ: -455, maxZ: 102 };
const HYSTERESIS_HOLD_SEC = 0.16;
const LIFT_METERS = 0.12;
const SHADOW_CUTOFF_ALPHA = 0.38;
const VISIBLE_CUTOFF_ALPHA = 0.015;

const MODE_ORDER: readonly RoofVisibilityMode[] = ['auto', 'show', 'hide'];

/**
 * Context-aware cottage roof & near-exterior visibility controller.
 *
 * - Reuses the original cottage complete roof (`CabinRoof.glb`) aligned 1:1 with `CabinSurfaces`.
 * - Supports three player modes: `auto` (default), `show`, and `hide`.
 * - Detects indoor/outdoor occupancy from the resident's actual spatial position with spatial
 *   and temporal hysteresis to avoid entrance flicker.
 * - Supports non-destructive temporary overrides (`pushOverride` / `popOverride`) so main menu
 *   or camera cinematics can show the complete house without altering the player's gameplay mode.
 */
export class CabinRoofController {
  readonly root: THREE.Group;

  private readonly assets: EstateAssets;
  private readonly alphaUniform = { value: 1.0 };
  private readonly opaqueMeshes: THREE.Mesh[];
  private readonly glassMaterials: THREE.MeshPhysicalMaterial[];
  private readonly basePosition = new THREE.Vector3();

  private playerMode: RoofVisibilityMode = 'auto';
  private readonly overrides = new Map<string, RoofVisibilityMode>();
  private readonly overrideOrder: string[] = [];

  private isIndoors = false;
  private holdTimer = 0;
  private initializedOccupancy = false;

  private currentAlpha = 1.0;
  private shadowActive = true;
  private readonly tmpLayoutPos = new THREE.Vector3();

  constructor(assets: EstateAssets, cabinAnchor: THREE.Object3D, parent: THREE.Object3D) {
    this.assets = assets;
    const built = assets.instantiateCabinRoof(cabinAnchor, parent, this.alphaUniform);
    this.root = built.root;
    this.opaqueMeshes = built.opaqueMeshes;
    this.glassMaterials = built.glassMaterials;
    this.basePosition.copy(this.root.position);
    this.applyAlpha(1.0);
  }

  get mode(): RoofVisibilityMode {
    return this.playerMode;
  }

  get effectiveMode(): RoofVisibilityMode {
    if (this.overrideOrder.length > 0) {
      const topKey = this.overrideOrder[this.overrideOrder.length - 1];
      const topMode = this.overrides.get(topKey);
      if (topMode) return topMode;
    }
    return this.playerMode;
  }

  get residentIndoors(): boolean {
    return this.isIndoors;
  }

  get alpha(): number {
    return this.currentAlpha;
  }

  setMode(mode: RoofVisibilityMode, snap = false): void {
    this.playerMode = mode;
    if (snap) {
      this.applyAlpha(this.computeTargetAlpha());
    }
  }

  cycleMode(): RoofVisibilityMode {
    const idx = MODE_ORDER.indexOf(this.playerMode);
    const next = MODE_ORDER[(idx + 1) % MODE_ORDER.length];
    this.playerMode = next;
    return next;
  }

  /**
   * Temporarily override the effective roof visibility mode (e.g. main menu showing complete house)
   * without modifying the player's selected gameplay mode.
   */
  pushOverride(key: string, mode: RoofVisibilityMode, snap = false): void {
    this.overrides.set(key, mode);
    const existingIdx = this.overrideOrder.indexOf(key);
    if (existingIdx >= 0) this.overrideOrder.splice(existingIdx, 1);
    this.overrideOrder.push(key);
    if (snap) {
      this.applyAlpha(this.computeTargetAlpha());
    }
  }

  /** Release a previously pushed temporary override, smoothly returning to the player's mode. */
  popOverride(key: string, snap = false): void {
    if (!this.overrides.has(key)) return;
    this.overrides.delete(key);
    const idx = this.overrideOrder.indexOf(key);
    if (idx >= 0) this.overrideOrder.splice(idx, 1);
    if (snap) {
      this.applyAlpha(this.computeTargetAlpha());
    }
  }

  hasOverride(key: string): boolean {
    return this.overrides.has(key);
  }

  getState(): RoofStateSnapshot {
    return {
      mode: this.playerMode,
      effectiveMode: this.effectiveMode,
      isIndoors: this.isIndoors,
      alpha: Number(this.currentAlpha.toFixed(3)),
      visible: this.root.visible,
      overrides: [...this.overrideOrder],
    };
  }

  /** Snap both spatial occupancy and visual alpha immediately (used at startup / teleport). */
  snapToResident(residentWorldPos: THREE.Vector3): boolean {
    this.evaluateOccupancy(residentWorldPos, 1.0, true);
    const target = this.computeTargetAlpha();
    const prevShadow = this.shadowActive;
    this.applyAlpha(target);
    return prevShadow !== this.shadowActive;
  }

  update(dt: number, residentWorldPos: THREE.Vector3): { shadowDirty: boolean } {
    this.evaluateOccupancy(residentWorldPos, dt, false);
    const target = this.computeTargetAlpha();
    const prevShadow = this.shadowActive;

    if (Math.abs(target - this.currentAlpha) > 0.0008) {
      const next = THREE.MathUtils.damp(this.currentAlpha, target, 7.5, dt);
      const snapped = Math.abs(target - next) < 0.002 ? target : next;
      this.applyAlpha(snapped);
    }

    return { shadowDirty: prevShadow !== this.shadowActive };
  }

  private evaluateOccupancy(residentWorldPos: THREE.Vector3, dt: number, immediate: boolean): void {
    const p = this.tmpLayoutPos.copy(this.assets.toLayout(residentWorldPos));

    if (!this.initializedOccupancy || immediate) {
      this.initializedOccupancy = true;
      this.isIndoors =
        p.x >= ENTER_BOX.minX &&
        p.x <= ENTER_BOX.maxX &&
        p.z >= ENTER_BOX.minZ &&
        p.z <= ENTER_BOX.maxZ;
      this.holdTimer = 0;
      return;
    }

    if (this.holdTimer > 0) {
      this.holdTimer = Math.max(0, this.holdTimer - dt);
      return;
    }

    if (!this.isIndoors) {
      const entered =
        p.x >= ENTER_BOX.minX &&
        p.x <= ENTER_BOX.maxX &&
        p.z >= ENTER_BOX.minZ &&
        p.z <= ENTER_BOX.maxZ;
      if (entered) {
        this.isIndoors = true;
        this.holdTimer = HYSTERESIS_HOLD_SEC;
      }
    } else {
      const stillInsideExit =
        p.x >= EXIT_BOX.minX &&
        p.x <= EXIT_BOX.maxX &&
        p.z >= EXIT_BOX.minZ &&
        p.z <= EXIT_BOX.maxZ;
      if (!stillInsideExit) {
        this.isIndoors = false;
        this.holdTimer = HYSTERESIS_HOLD_SEC;
      }
    }
  }

  private computeTargetAlpha(): number {
    const mode = this.effectiveMode;
    if (mode === 'show') return 1.0;
    if (mode === 'hide') return 0.0;
    return this.isIndoors ? 0.0 : 1.0;
  }

  private applyAlpha(alpha: number): void {
    const clamped = THREE.MathUtils.clamp(alpha, 0, 1);
    this.currentAlpha = clamped;
    this.alphaUniform.value = clamped;

    const visible = clamped > VISIBLE_CUTOFF_ALPHA;
    this.root.visible = visible;

    // Subtle upward architectural lift as the roof dissolves into cutaway
    const ease = clamped * clamped * (3 - 2 * clamped);
    this.root.position.set(
      this.basePosition.x,
      this.basePosition.y + (1 - ease) * LIFT_METERS,
      this.basePosition.z
    );

    const nextShadow = clamped > SHADOW_CUTOFF_ALPHA;
    if (nextShadow !== this.shadowActive) {
      this.shadowActive = nextShadow;
      for (const mesh of this.opaqueMeshes) {
        mesh.castShadow = nextShadow;
      }
    }

    for (const glass of this.glassMaterials) {
      glass.userData.roofAlpha = clamped;
    }
  }

  dispose(): void {
    this.root.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.geometry?.dispose();
      }
    });
    this.root.parent?.remove(this.root);
  }
}
