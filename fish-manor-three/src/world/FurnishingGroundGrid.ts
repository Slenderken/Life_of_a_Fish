import * as THREE from 'three';

type Cell = [number, number];
type Bounds = [number, number, number, number];

const TEXELS_PER_CELL = 14;
const EDGE_FADE_CELLS = .58;

/** The ground grid and its hover tint share one feathered coverage mask. */
export class FurnishingGroundGrid {
  private readonly uniforms = {
    mask: { value: null as THREE.DataTexture | null },
    corner: { value: new THREE.Vector2() },
    size: { value: new THREE.Vector2() },
    hover: { value: new THREE.Vector2() },
    hoverSpan: { value: new THREE.Vector2(1, 1) },
    hasHover: { value: 0 },
    gridInk: { value: new THREE.Color('#f9ebbc') },
    hoverInk: { value: new THREE.Color() },
  };
  private readonly allowedInk = new THREE.Color('#d8ee9b');
  private readonly blockedInk = new THREE.Color('#ef8866');
  private readonly mesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.ShaderMaterial({
    uniforms: this.uniforms,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    toneMapped: false,
    vertexShader: `
      varying vec2 maskUv;
      void main() {
        maskUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform sampler2D mask;
      uniform vec2 corner, size, hover, hoverSpan;
      uniform float hasHover;
      uniform vec3 gridInk, hoverInk;
      varying vec2 maskUv;

      void main() {
        vec2 field = texture2D(mask, maskUv).rg;
        if (field.r < .004) discard;

        vec2 p = corner + maskUv * size;
        vec2 f = fract(p + .5);
        vec2 edge = min(f, 1.0 - f) / max(fwidth(p), vec2(.001));
        float line = 1.0 - smoothstep(.25, 1.05, min(edge.x, edge.y));
        vec2 center = hover + (hoverSpan - 1.0) * 0.5;
        vec2 hoverDistance = abs(p - center) - (hoverSpan - 1.0) * 0.5;
        float picked = hasHover * (1.0 - smoothstep(.455, .495, max(hoverDistance.x, hoverDistance.y)));

        float ambient = (.025 + line * .23) * mix(.28, 1.0, field.g);
        gl_FragColor = vec4(mix(gridInk, hoverInk, picked), field.r * mix(ambient, .62, picked));
        #include <colorspace_fragment>
      }
    `,
  }));

  constructor(scene: THREE.Scene) {
    this.mesh.name = 'FurnishingGroundGrid';
    this.mesh.visible = false;
    this.mesh.renderOrder = 5;
    scene.add(this.mesh);
  }

  setParcel(outline: Cell[], bounds: Bounds, blockedCells: Cell[], at: (x: number, y: number) => THREE.Vector3): void {
    this.uniforms.mask.value?.dispose();
    this.uniforms.mask.value = null;
    if (outline.length < 3) {
      this.mesh.visible = false;
      return;
    }
    const [x0, y0, x1, y1] = bounds;
    const left = x0 - .5, top = y0 - .5;
    const width = x1 - x0 + 1, height = y1 - y0 + 1;
    const points = [at(left, top), at(left + width, top), at(left, top + height), at(left + width, top + height)];
    for (const point of points) point.y += .021;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(points.flatMap((p) => p.toArray()), 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 1, 1], 2));
    geometry.setIndex([0, 2, 1, 1, 2, 3]);
    this.mesh.geometry.dispose();
    this.mesh.geometry = geometry;
    this.uniforms.corner.value.set(left, top);
    this.uniforms.size.value.set(width, height);
    this.uniforms.mask.value = this.coverageTexture(outline, left, top, width, height, blockedCells);
  }

  show(visible: boolean, target: Cell | null, blocked: boolean, span: [number, number] = [1, 1]): void {
    this.mesh.visible = visible && Boolean(this.uniforms.mask.value);
    this.uniforms.hasHover.value = target ? 1 : 0;
    this.uniforms.hoverSpan.value.set(span[0], span[1]);
    if (target) {
      this.uniforms.hover.value.set(...target);
      this.uniforms.hoverInk.value.copy(blocked ? this.blockedInk : this.allowedInk);
    }
  }

  private coverageTexture(outline: Cell[], left: number, top: number, width: number, height: number,
    blockedCells: Cell[]): THREE.DataTexture {
    const cols = width * TEXELS_PER_CELL, rows = height * TEXELS_PER_CELL;
    const pixels = new Uint8Array(cols * rows * 2);
    const blocked = new Set(blockedCells.map(([x, y]) => Math.round(y - top - .5) * width + Math.round(x - left - .5)));
    const edges = outline.map(([x, y], i) => {
      const [bx, by] = outline[(i + 1) % outline.length];
      return { x, y, dx: bx - x, dy: by - y, minY: Math.min(y, by), maxY: Math.max(y, by),
        inverseLength: 1 / (Math.hypot(bx - x, by - y) ** 2 || 1) };
    });
    for (let row = 0; row < rows; row++) {
      const y = top + (row + .5) / TEXELS_PER_CELL;
      const crossings = edges.filter((edge) => edge.minY <= y && y < edge.maxY)
        .map(({ x, y: ay, dx, dy }) => x + (y - ay) * dx / dy).sort((a, b) => a - b);
      const nearEdges = edges.filter((edge) => y >= edge.minY - EDGE_FADE_CELLS && y <= edge.maxY + EDGE_FADE_CELLS);
      for (let i = 0; i < crossings.length - 1; i += 2) {
        const first = Math.max(0, Math.ceil((crossings[i] - left) * TEXELS_PER_CELL - .5));
        const last = Math.min(cols, Math.ceil((crossings[i + 1] - left) * TEXELS_PER_CELL - .5));
        for (let col = first; col < last; col++) {
          const x = left + (col + .5) / TEXELS_PER_CELL;
          let nearest = EDGE_FADE_CELLS ** 2;
          for (const edge of nearEdges) {
            const dx = x - edge.x, dy = y - edge.y;
            const t = THREE.MathUtils.clamp((dx * edge.dx + dy * edge.dy) * edge.inverseLength, 0, 1);
            nearest = Math.min(nearest, (dx - t * edge.dx) ** 2 + (dy - t * edge.dy) ** 2);
          }
          const fade = Math.sqrt(nearest) / EDGE_FADE_CELLS;
          const offset = (row * cols + col) * 2;
          pixels[offset] = Math.round(255 * fade * fade * (3 - 2 * fade));
          pixels[offset + 1] = blocked.has(Math.floor(row / TEXELS_PER_CELL) * width
            + Math.floor(col / TEXELS_PER_CELL)) ? 0 : 255;
        }
      }
    }
    const texture = new THREE.DataTexture(pixels, cols, rows, THREE.RGFormat);
    texture.minFilter = texture.magFilter = THREE.LinearFilter;
    texture.needsUpdate = true;
    return texture;
  }
}
