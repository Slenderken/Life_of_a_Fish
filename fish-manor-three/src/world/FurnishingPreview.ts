import * as THREE from 'three';
import type { ManorEngine } from '../engine/ManorEngine';
import type { FurnishingTarget } from '../types/world';
import { FurnishingGroundGrid } from './FurnishingGroundGrid';
import { outdoorGridFootprint } from './OutdoorGardenAssets';

export class FurnishingPreview {
  private readonly ground: FurnishingGroundGrid;
  private readonly ring = new THREE.Mesh(new THREE.RingGeometry(.72, 1, 40).rotateX(-Math.PI / 2),
    this.ink('#ffe4a1', .86));
  private readonly ray = new THREE.Raycaster();
  private readonly plane = new THREE.Plane(new THREE.Vector3(0, 1, 0));
  private readonly hit = new THREE.Vector3();
  private ghost: THREE.Group | null = null;
  private ghostKind = '';
  private hiddenId: string | null = null;
  private bounds: [number, number, number, number] = [0, 0, 7, 5];
  private readonly invalidColor = new THREE.Color('#ef8d64');
  private readonly thumbs = new Map<string, string>();

  constructor(private readonly engine: ManorEngine) {
    this.ground = new FurnishingGroundGrid(engine.scene);
    engine.scene.add(this.ring);
    this.ring.visible = false;
  }

  setParcel(outline: [number, number][], bounds: [number, number, number, number], blocked: [number, number][]): void {
    this.bounds = bounds;
    this.ground.setParcel(outline, bounds, blocked, (x, y) => this.engine.scenery.gridPoint(x, y));
  }

  private ink(color: string, opacity: number): THREE.MeshBasicMaterial {
    return new THREE.MeshBasicMaterial({ color, opacity, transparent: true, depthWrite: false, toneMapped: false,
      polygonOffset: true, polygonOffsetFactor: -4 });
  }

  point(target: FurnishingTarget, kind?: string, turns = 0): THREE.Vector3 {
    return 'grid' in target
      ? (kind ? this.engine.scenery.gridFootprintPoint(target.grid[0], target.grid[1], kind, turns)
        : this.engine.scenery.gridPoint(...target.grid))
      : this.engine.assets.point(this.engine.assets.layout.placements[target.anchor]);
  }

  showGrid(show: boolean, target: FurnishingTarget | null, blocked: boolean, span: [number, number] = [1, 1]): void {
    this.ground.show(show, target && 'grid' in target ? target.grid : null, blocked, span);
  }

  begin(kind: string, hiddenId?: string): void {
    this.clear();
    this.ghostKind = kind;
    this.hiddenId = hiddenId ?? null;
    this.ghost = this.engine.scenery.makeFurnishing(kind);
    this.ghost.visible = false;
    this.ghost.traverse((obj) => {
      if (obj.userData?.isLanternHalo) {
        obj.visible = false;
        return;
      }
      if (!(obj instanceof THREE.Mesh)) return;
      obj.material = obj.material.clone();
      obj.userData.previewColor = obj.material.color.clone();
      obj.material.transparent = true;
      obj.material.depthWrite = false;
      obj.castShadow = false;
      obj.receiveShadow = false;
      obj.renderOrder = 6;
    });
    this.engine.scene.add(this.ghost);
  }

  update(target: FurnishingTarget | null, turns: number, valid: boolean): void {
    if (this.hiddenId) {
      const original = this.engine.scenery.furnishingNode(this.hiddenId);
      if (original) original.visible = !target;
    }
    if (!this.ghost) return;
    this.ghost.visible = Boolean(target);
    if (!target) return;
    this.ghost.position.copy(this.point(target, this.ghostKind, turns));
    this.ghost.rotation.y = turns * Math.PI / 2;
    this.ghost.traverse((obj) => {
      if (obj.userData?.isLanternHalo) return;
      if (!(obj instanceof THREE.Mesh)) return;
      obj.material.color.copy(obj.userData.previewColor);
      if (!valid) obj.material.color.lerp(this.invalidColor, .75);
      obj.material.opacity = valid ? .76 : .56;
    });
  }

  mark(node?: THREE.Group, kind?: string, turns = 0): void {
    this.ring.visible = Boolean(node);
    if (!node) return;
    this.ring.position.copy(node.getWorldPosition(this.hit));
    this.ring.position.y += .023;
    const [w, d] = kind ? outdoorGridFootprint(kind, turns) : [1, 1];
    this.ring.scale.set(.23 * w, 1, .19 * d);
  }

  clear(): void {
    if (this.hiddenId) {
      const node = this.engine.scenery.furnishingNode(this.hiddenId);
      if (node) node.visible = true;
      this.hiddenId = null;
    }
    if (!this.ghost) return;
    this.ghost.removeFromParent();
    this.ghost.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.material.dispose();
        obj.geometry.dispose();
      }
    });
    this.ghost = null;
  }

  private aim(x: number, y: number): void {
    const rect = this.engine.renderer.domElement.getBoundingClientRect();
    this.ray.setFromCamera(new THREE.Vector2((x - rect.left) / rect.width * 2 - 1,
      1 - (y - rect.top) / rect.height * 2), this.engine.camera);
  }

  gridAt(x: number, y: number): FurnishingTarget | null {
    this.aim(x, y);
    this.plane.constant = -this.engine.scenery.gridPoint(0, 0).y;
    if (!this.ray.ray.intersectPlane(this.plane, this.hit)) return null;
    const point = this.engine.assets.toLayout(this.hit);
    const gx = Math.round((point.x - 640) / 56);
    const gy = Math.round((point.z + 195) / 48);
    const [x0, y0, x1, y1] = this.bounds;
    return gx < x0 || gx > x1 || gy < y0 || gy > y1 ? null : { grid: [gx, gy] };
  }

  pick(x: number, y: number, ids: string[]): string | undefined {
    const nodes = new Map<THREE.Object3D, string>();
    for (const id of ids) {
      const node = this.engine.scenery.furnishingNode(id);
      if (node?.visible) nodes.set(node, id);
    }
    this.aim(x, y);
    for (const intersection of this.ray.intersectObjects([...nodes.keys()], true)) {
      for (let hit: THREE.Object3D | null = intersection.object; hit; hit = hit.parent) {
        if (nodes.has(hit)) return nodes.get(hit);
      }
    }
    // Small tabletop objects may occupy only a handful of pixels in the overview.
    return [...nodes].map(([node, id]) => {
      const center = new THREE.Box3().setFromObject(node).getCenter(new THREE.Vector3());
      const screen = this.screen(center);
      return { id, distance: Math.hypot(x - screen.x, y - screen.y) };
    }).filter((hit) => hit.distance < 17).sort((a, b) => a.distance - b.distance)[0]?.id;
  }

  screen(point: THREE.Vector3): { x: number; y: number; visible: boolean } {
    const rect = this.engine.renderer.domElement.getBoundingClientRect();
    const p = point.clone().project(this.engine.camera);
    return { x: rect.left + (1 + p.x) * rect.width / 2, y: rect.top + (1 - p.y) * rect.height / 2,
      visible: Math.abs(p.x) <= 1 && Math.abs(p.y) <= 1 && Math.abs(p.z) <= 1 };
  }

  thumbnails(kinds: string[]): Map<string, string> {
    const missing = kinds.filter((kind) => !this.thumbs.has(kind));
    if (!missing.length) return this.thumbs;
    const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true, preserveDrawingBuffer: true });
    try {
      renderer.setSize(160, 126);
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.25;
      const scene = new THREE.Scene();
      scene.add(new THREE.HemisphereLight('#fff6dc', '#bfa079', 2.5));
      const sun = new THREE.DirectionalLight('#fff0d2', 3.1);
      sun.position.set(-2, 4, 3);
      scene.add(sun);
      const camera = new THREE.OrthographicCamera(-.63, .63, .5, -.5, .01, 20);
      for (const kind of missing) {
        const model = this.engine.scenery.makeFurnishing(kind);
        const halos: THREE.Object3D[] = [];
        model.traverse((obj) => { if (obj.userData?.isLanternHalo) halos.push(obj); });
        for (const h of halos) {
          h.removeFromParent();
          if (h instanceof THREE.Mesh) h.geometry.dispose();
        }
        scene.add(model);
        const box = new THREE.Box3().setFromObject(model);
        const center = box.getCenter(new THREE.Vector3());
        camera.position.copy(center).add(new THREE.Vector3(.82, .55, 1));
        camera.lookAt(center);
        camera.zoom = .76 / Math.max(...box.getSize(new THREE.Vector3()).toArray());
        camera.updateProjectionMatrix();
        renderer.render(scene, camera);
        this.thumbs.set(kind, renderer.domElement.toDataURL('image/png'));
        scene.remove(model);
        model.traverse((obj) => { if (obj instanceof THREE.Mesh) obj.geometry.dispose(); });
      }
    } finally {
      renderer.dispose();
    }
    return this.thumbs;
  }
}
