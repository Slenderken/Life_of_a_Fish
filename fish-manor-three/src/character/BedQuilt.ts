import * as THREE from 'three';

const { lerp, smoothstep } = THREE.MathUtils;

function madeBedHeight(x: number, z: number): number {
  const side = smoothstep(Math.abs(z - 1.035), 0.75, 0.875);
  const foot = 1 - smoothstep(x, 7.62, 7.8);
  return 1.62 - 0.045 * side - 0.028 * foot;
}

function coveredHeight(x: number, z: number): number {
  const crestZ = 1.12;
  const halfWidth = z < crestZ ? crestZ - 0.16 : 1.91 - crestZ;
  const across = (z - crestZ) / halfWidth;
  const crossSection = Math.max(0, 1 - across * across) ** 1.12;

  const crestX = 9.04;
  const along = (x - crestX) / (x < crestX ? crestX - 7.62 : 2.55);
  const lengthCurve = Math.max(0, Math.cos(along * Math.PI / 2));
  return madeBedHeight(x, z) + 0.565 * crossSection * lengthCurve;
}

function makeSurface(
  source: THREE.BufferGeometry,
  cover: THREE.BufferAttribute | THREE.InterleavedBufferAttribute,
  height: (x: number, z: number) => number,
): THREE.BufferGeometry {
  const base = source.getAttribute('position');
  const geometry = source.clone();
  geometry.morphAttributes = {};
  const positions = geometry.getAttribute('position');
  const normals = geometry.getAttribute('normal');
  const normal = new THREE.Vector3();
  const sample = 0.002;
  for (let i = 0; i < positions.count; i++) {
    // Both poses share the full spread outline and the same patch boundaries.
    const x = lerp(7.62, 9.57, (base.getX(i) + cover.getX(i) - 7.7) / 1.94);
    const z = lerp(0.16, 1.91, (base.getZ(i) + cover.getZ(i) - 0.475) / 1.26);
    positions.setXYZ(i, x, height(x, z), z);
    const slopeX = height(x + sample, z) - height(x - sample, z);
    const slopeZ = height(x, z + sample) - height(x, z - sample);
    normal.set(-slopeX, 2 * sample, -slopeZ).normalize();
    normals.setXYZ(i, normal.x, normal.y, normal.z);
  }
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}

export class BedQuilt {
  readonly detachedNodes = new Set<string>();
  private readonly flat = new THREE.Group();
  private readonly surfaces: THREE.BufferGeometry[] = [];

  constructor(
    private readonly draped: THREE.Object3D,
    parent: THREE.Object3D,
    private readonly alpha: { value: number },
  ) {
    parent.attach(draped);
    this.flat.name = 'MadeBedQuilt';
    this.flat.position.copy(draped.position);
    this.flat.quaternion.copy(draped.quaternion);
    this.flat.scale.copy(draped.scale);
    parent.add(this.flat);

    draped.traverse((part) => {
      this.detachedNodes.add(part.name);
      if (!(part instanceof THREE.Mesh) || !part.morphTargetInfluences) return;
      const coverIndex = part.morphTargetDictionary?.['Cover the sleeper'];
      if (coverIndex === undefined) return;
      const source = part.geometry;
      const cover = source.morphAttributes.position?.[coverIndex];
      if (!cover) return;
      const madeBed = makeSurface(source, cover, madeBedHeight);
      part.geometry = makeSurface(source, cover, coveredHeight);
      part.morphTargetInfluences = undefined;
      part.morphTargetDictionary = undefined;
      this.surfaces.push(madeBed, part.geometry);
      const flatPart = new THREE.Mesh(madeBed, part.material);
      flatPart.position.copy(part.position);
      flatPart.quaternion.copy(part.quaternion);
      flatPart.scale.copy(part.scale);
      flatPart.receiveShadow = part.receiveShadow;
      this.flat.add(flatPart);
    });

    this.show(false, 1);
  }

  show(covered: boolean, alpha: number): void {
    this.alpha.value = alpha;
    this.draped.visible = covered && alpha > 0.001;
    this.flat.visible = !covered && alpha > 0.001;
  }

  dispose(): void {
    for (const surface of this.surfaces) surface.dispose();
    this.flat.removeFromParent();
    this.draped.removeFromParent();
  }
}
