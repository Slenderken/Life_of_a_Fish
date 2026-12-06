import * as THREE from 'three';

/**
 * Handcrafted stylized low-poly outdoor garden & courtyard asset collection
 * for Life of a Fish (48 distinct freestanding ground-origin models).
 *
 * Disposal contract:
 * - CanvasTextures and MeshStandardMaterials are lazily created once and shared
 *   across instances for low memory & draw overhead.
 * - BufferGeometries are created fresh per buildOutdoorGardenModel() call so
 *   FurnishingPreview.thumbnails() and ManorActivityScenery.disposeNodeGeometries()
 *   can safely dispose individual instances without corrupting other meshes.
 */

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeCanvasTexture(
  size: number,
  drawFn: (ctx: CanvasRenderingContext2D, s: number) => void,
  repeatX = 1,
  repeatY = 1
): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d')!;
  drawFn(ctx, size);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.anisotropy = 4;
  return tex;
}

function createWoodTexture(baseHex: string, grainHex: string, lightHex: string, seed: number): THREE.CanvasTexture {
  return makeCanvasTexture(256, (ctx, s) => {
    const rand = mulberry32(seed);
    ctx.fillStyle = baseHex;
    ctx.fillRect(0, 0, s, s);
    for (let i = 0; i < 6; i++) {
      ctx.fillStyle = i % 2 === 0 ? 'rgba(255,245,230,0.035)' : 'rgba(25,14,8,0.045)';
      ctx.fillRect(0, (i / 6) * s, s, s / 6);
    }
    for (let i = 0; i < 140; i++) {
      const y = rand() * s;
      const h = 0.8 + rand() * 2.2;
      ctx.fillStyle = rand() > 0.35 ? grainHex : lightHex;
      ctx.globalAlpha = 0.08 + rand() * 0.14;
      ctx.fillRect(0, y, s, h);
    }
    ctx.globalAlpha = 0.16;
    for (let k = 0; k < 3; k++) {
      const kx = rand() * s;
      const ky = rand() * s;
      ctx.fillStyle = grainHex;
      ctx.beginPath();
      ctx.ellipse(kx, ky, 9 + rand() * 8, 3 + rand() * 2.5, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  });
}

function createStoneTexture(baseHex: string, darkHex: string, lightHex: string, seed: number): THREE.CanvasTexture {
  return makeCanvasTexture(256, (ctx, s) => {
    const rand = mulberry32(seed);
    ctx.fillStyle = baseHex;
    ctx.fillRect(0, 0, s, s);
    for (let i = 0; i < 400; i++) {
      const x = rand() * s;
      const y = rand() * s;
      const r = 1 + rand() * 5.5;
      ctx.fillStyle = rand() > 0.5 ? darkHex : lightHex;
      ctx.globalAlpha = 0.06 + rand() * 0.11;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }
    for (let i = 0; i < 600; i++) {
      ctx.fillStyle = rand() > 0.4 ? darkHex : '#f4eee2';
      ctx.globalAlpha = 0.09;
      ctx.fillRect(rand() * s, rand() * s, 1.5, 1.5);
    }
    ctx.globalAlpha = 1;
  });
}

function createFabricTexture(baseHex: string, weaveHex: string, seed: number): THREE.CanvasTexture {
  return makeCanvasTexture(
    128,
    (ctx, s) => {
      const rand = mulberry32(seed);
      ctx.fillStyle = baseHex;
      ctx.fillRect(0, 0, s, s);
      ctx.fillStyle = weaveHex;
      for (let i = 0; i < s; i += 4) {
        ctx.globalAlpha = 0.08 + rand() * 0.05;
        ctx.fillRect(i, 0, 1.5, s);
        ctx.fillRect(0, i, s, 1.5);
      }
      ctx.globalAlpha = 1;
    },
    2,
    2
  );
}

function createShingleTexture(baseHex: string, darkHex: string, lightHex: string): THREE.CanvasTexture {
  return makeCanvasTexture(
    256,
    (ctx, s) => {
      const rand = mulberry32(77);
      ctx.fillStyle = baseHex;
      ctx.fillRect(0, 0, s, s);
      const rows = 8;
      const cols = 6;
      const rh = s / rows;
      const cw = s / cols;
      for (let r = 0; r < rows; r++) {
        const offset = (r % 2) * (cw * 0.5);
        for (let c = -1; c <= cols; c++) {
          const x = c * cw + offset;
          const y = r * rh;
          ctx.fillStyle = rand() > 0.5 ? lightHex : darkHex;
          ctx.globalAlpha = 0.07 + rand() * 0.12;
          ctx.fillRect(x + 1, y + 1, cw - 2, rh - 2);
          ctx.strokeStyle = darkHex;
          ctx.globalAlpha = 0.28;
          ctx.lineWidth = 1.5;
          ctx.strokeRect(x + 0.5, y + 0.5, cw - 1, rh - 1);
        }
      }
      ctx.globalAlpha = 1;
    },
    1.5,
    1.5
  );
}

function createGlowTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const ctx = c.getContext('2d')!;
  const g = ctx.createRadialGradient(64, 64, 2, 64, 64, 62);
  g.addColorStop(0.0, 'rgba(255, 232, 175, 0.92)');
  g.addColorStop(0.3, 'rgba(246, 186, 98, 0.46)');
  g.addColorStop(0.7, 'rgba(220, 140, 56, 0.11)');
  g.addColorStop(1.0, 'rgba(220, 140, 56, 0.0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function stdMat(opts: THREE.MeshStandardMaterialParameters): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ roughness: 0.84, metalness: 0.02, ...opts });
}

interface MaterialBank {
  woodWalnut: THREE.MeshStandardMaterial;
  woodCedar: THREE.MeshStandardMaterial;
  woodOak: THREE.MeshStandardMaterial;
  woodPale: THREE.MeshStandardMaterial;
  woodBark: THREE.MeshStandardMaterial;
  woodCut: THREE.MeshStandardMaterial;
  stoneWarm: THREE.MeshStandardMaterial;
  stoneLight: THREE.MeshStandardMaterial;
  stoneSlate: THREE.MeshStandardMaterial;
  stoneMossy: THREE.MeshStandardMaterial;
  roofOlive: THREE.MeshStandardMaterial;
  terracotta: THREE.MeshStandardMaterial;
  clayPale: THREE.MeshStandardMaterial;
  ceramicSage: THREE.MeshStandardMaterial;
  ceramicBlue: THREE.MeshStandardMaterial;
  ceramicCream: THREE.MeshStandardMaterial;
  ironDark: THREE.MeshStandardMaterial;
  bronzeAged: THREE.MeshStandardMaterial;
  copperMuted: THREE.MeshStandardMaterial;
  galvanized: THREE.MeshStandardMaterial;
  fabricCream: THREE.MeshStandardMaterial;
  fabricBlue: THREE.MeshStandardMaterial;
  fabricSage: THREE.MeshStandardMaterial;
  wicker: THREE.MeshStandardMaterial;
  rope: THREE.MeshStandardMaterial;
  straw: THREE.MeshStandardMaterial;
  soil: THREE.MeshStandardMaterial;
  moss: THREE.MeshStandardMaterial;
  leafDeep: THREE.MeshStandardMaterial;
  leafMid: THREE.MeshStandardMaterial;
  leafSage: THREE.MeshStandardMaterial;
  leafFresh: THREE.MeshStandardMaterial;
  bambooGreen: THREE.MeshStandardMaterial;
  waterClear: THREE.MeshStandardMaterial;
  flowerBlue: THREE.MeshStandardMaterial;
  flowerLilac: THREE.MeshStandardMaterial;
  flowerLav: THREE.MeshStandardMaterial;
  flowerRose: THREE.MeshStandardMaterial;
  flowerCoral: THREE.MeshStandardMaterial;
  flowerGold: THREE.MeshStandardMaterial;
  flowerCream: THREE.MeshStandardMaterial;
  veggieOrange: THREE.MeshStandardMaterial;
  veggieRed: THREE.MeshStandardMaterial;
  lanternGlow: THREE.MeshStandardMaterial;
  candleWax: THREE.MeshStandardMaterial;
  candleFlame: THREE.MeshStandardMaterial;
  glassSoft: THREE.MeshStandardMaterial;
  glowTex: THREE.CanvasTexture;
  glowSpriteMat: THREE.SpriteMaterial;
  poolDecalMat: THREE.MeshBasicMaterial;
}

let cachedMaterials: MaterialBank | null = null;

function getMaterials(): MaterialBank {
  if (cachedMaterials) return cachedMaterials;
  const woodWalnutTex = createWoodTexture('#6b4b37', '#3f291c', '#88634a', 11);
  const woodCedarTex = createWoodTexture('#8a5f42', '#5b3c27', '#a97b58', 17);
  const woodOakTex = createWoodTexture('#b08962', '#7e5d3e', '#cca57c', 23);
  const woodBarkTex = createWoodTexture('#4e3a2c', '#2d2018', '#684f3d', 29);
  const stoneWarmTex = createStoneTexture('#969084', '#6d685f', '#b5afa2', 31);
  const stoneLightTex = createStoneTexture('#aea799', '#878175', '#cac3b5', 37);
  const stoneSlateTex = createStoneTexture('#585d63', '#3b3f44', '#747a80', 41);
  const terracottaTex = createStoneTexture('#b96c4d', '#8c4b32', '#d2896a', 47);
  const fabricCreamTex = createFabricTexture('#efe6d2', '#c8bba1', 53);
  const fabricBlueTex = createFabricTexture('#789bb8', '#527490', 59);
  const fabricSageTex = createFabricTexture('#8ca382', '#64795c', 61);
  const wickerTex = createFabricTexture('#b89260', '#7e5c34', 67);
  const shingleTex = createShingleTexture('#6d7c54', '#4d593a', '#87966b');
  const glowTex = createGlowTexture();

  cachedMaterials = {
    woodWalnut: stdMat({ map: woodWalnutTex, roughness: 0.78 }),
    woodCedar: stdMat({ map: woodCedarTex, roughness: 0.76 }),
    woodOak: stdMat({ map: woodOakTex, roughness: 0.74 }),
    woodPale: stdMat({ color: 0xc9ab84, roughness: 0.8 }),
    woodBark: stdMat({ map: woodBarkTex, roughness: 0.92, flatShading: true }),
    woodCut: stdMat({ color: 0xd9be96, roughness: 0.84 }),
    stoneWarm: stdMat({ map: stoneWarmTex, roughness: 0.88, flatShading: true }),
    stoneLight: stdMat({ map: stoneLightTex, roughness: 0.86, flatShading: true }),
    stoneSlate: stdMat({ map: stoneSlateTex, roughness: 0.82, flatShading: true }),
    stoneMossy: stdMat({ color: 0x7e8772, map: stoneWarmTex, roughness: 0.9, flatShading: true }),
    roofOlive: stdMat({ map: shingleTex, roughness: 0.82, metalness: 0.04 }),
    terracotta: stdMat({ map: terracottaTex, roughness: 0.82 }),
    clayPale: stdMat({ color: 0xc98b6c, roughness: 0.84 }),
    ceramicSage: stdMat({ color: 0x7e9b8c, roughness: 0.34, metalness: 0.05 }),
    ceramicBlue: stdMat({ color: 0x6f93b2, roughness: 0.32, metalness: 0.06 }),
    ceramicCream: stdMat({ color: 0xebe2ce, roughness: 0.36, metalness: 0.04 }),
    ironDark: stdMat({ color: 0x3b3e42, roughness: 0.56, metalness: 0.62 }),
    bronzeAged: stdMat({ color: 0x9b7c4e, roughness: 0.44, metalness: 0.66 }),
    copperMuted: stdMat({ color: 0xa66d4f, roughness: 0.46, metalness: 0.62 }),
    galvanized: stdMat({ color: 0x87958e, roughness: 0.48, metalness: 0.54 }),
    fabricCream: stdMat({ map: fabricCreamTex, roughness: 0.94, metalness: 0 }),
    fabricBlue: stdMat({ map: fabricBlueTex, roughness: 0.94, metalness: 0 }),
    fabricSage: stdMat({ map: fabricSageTex, roughness: 0.94, metalness: 0 }),
    wicker: stdMat({ map: wickerTex, roughness: 0.88, metalness: 0 }),
    rope: stdMat({ color: 0xc2ab82, roughness: 0.94, metalness: 0 }),
    straw: stdMat({ color: 0xd4b66c, roughness: 0.92, metalness: 0 }),
    soil: stdMat({ color: 0x4b382a, roughness: 0.96, flatShading: true }),
    moss: stdMat({ color: 0x688249, roughness: 0.94, flatShading: true }),
    leafDeep: stdMat({ color: 0x3d593e, roughness: 0.84, flatShading: true }),
    leafMid: stdMat({ color: 0x5c7c4e, roughness: 0.82, flatShading: true }),
    leafSage: stdMat({ color: 0x849e72, roughness: 0.84, flatShading: true }),
    leafFresh: stdMat({ color: 0x6d9054, roughness: 0.8, flatShading: true }),
    bambooGreen: stdMat({ color: 0x708f52, roughness: 0.56, metalness: 0.04 }),
    waterClear: new THREE.MeshStandardMaterial({
      color: 0x64979c,
      roughness: 0.16,
      metalness: 0.12,
      transparent: true,
      opacity: 0.84,
    }),
    flowerBlue: stdMat({ color: 0x7ea1c6, roughness: 0.78, flatShading: true }),
    flowerLilac: stdMat({ color: 0xa490be, roughness: 0.78, flatShading: true }),
    flowerLav: stdMat({ color: 0x8a72b4, roughness: 0.8, flatShading: true }),
    flowerRose: stdMat({ color: 0xd88981, roughness: 0.78, flatShading: true }),
    flowerCoral: stdMat({ color: 0xcf6c58, roughness: 0.78, flatShading: true }),
    flowerGold: stdMat({ color: 0xe6bc5d, roughness: 0.76, flatShading: true }),
    flowerCream: stdMat({ color: 0xf4ead3, roughness: 0.8, flatShading: true }),
    veggieOrange: stdMat({ color: 0xd9793a, roughness: 0.78, flatShading: true }),
    veggieRed: stdMat({ color: 0xb94c42, roughness: 0.72, flatShading: true }),
    lanternGlow: new THREE.MeshStandardMaterial({
      color: 0xfff0cc,
      emissive: new THREE.Color(0xffbe5c),
      emissiveIntensity: 0.4,
      roughness: 0.28,
      metalness: 0,
    }),
    candleWax: stdMat({ color: 0xf5ebd2, roughness: 0.72 }),
    candleFlame: new THREE.MeshStandardMaterial({
      color: 0xffe49e,
      emissive: new THREE.Color(0xffaa33),
      emissiveIntensity: 1.5,
      roughness: 0.2,
    }),
    glassSoft: new THREE.MeshStandardMaterial({
      color: 0xf2ead6,
      roughness: 0.2,
      metalness: 0.06,
      transparent: true,
      opacity: 0.22,
      depthWrite: false,
    }),
    glowTex,
    glowSpriteMat: new THREE.SpriteMaterial({
      map: glowTex,
      color: 0xffcc77,
      transparent: true,
      opacity: 0.05,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }),
    poolDecalMat: new THREE.MeshBasicMaterial({
      map: glowTex,
      color: 0xffbc66,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }),
  };
  return cachedMaterials;
}

/** Update shared outdoor lantern emissive intensity & warm glow halos from real day/night state. */
export function updateOutdoorGardenAtmosphere(nightMix: number): void {
  if (!cachedMaterials) return;
  const n = THREE.MathUtils.clamp(nightMix, 0, 1);
  cachedMaterials.lanternGlow.emissiveIntensity = 0.22 + n * 2.4;
  cachedMaterials.candleFlame.emissiveIntensity = 1.1 + n * 2.1;
  cachedMaterials.glowSpriteMat.opacity = 0.04 + n * 0.68;
  cachedMaterials.poolDecalMat.opacity = n * 0.42;
}

/* ---------------- Disposal-Safe Geometry Craft Helpers ---------------- */

function makeMesh(geo: THREE.BufferGeometry, mat: THREE.Material, cast = true, receive = true): THREE.Mesh {
  const m = new THREE.Mesh(geo, mat);
  m.castShadow = cast;
  m.receiveShadow = receive;
  return m;
}

function bevelBoxGeo(w: number, h: number, d: number, bevel = 0.008): THREE.BufferGeometry {
  const b = Math.min(bevel, w * 0.22, h * 0.22, d * 0.22);
  const sw = Math.max(0.004, w - b * 2);
  const sh = Math.max(0.004, h - b * 2);
  const sd = Math.max(0.004, d - b * 2);
  const shape = new THREE.Shape();
  shape.moveTo(-sw / 2, -sh / 2);
  shape.lineTo(sw / 2, -sh / 2);
  shape.lineTo(sw / 2, sh / 2);
  shape.lineTo(-sw / 2, sh / 2);
  shape.closePath();
  const g = new THREE.ExtrudeGeometry(shape, {
    depth: sd,
    bevelEnabled: true,
    bevelThickness: b,
    bevelSize: b,
    bevelSegments: 1,
  });
  g.center();
  return g;
}

function addBox(
  parent: THREE.Object3D,
  w: number,
  h: number,
  d: number,
  mat: THREE.Material,
  x = 0,
  y = 0,
  z = 0,
  rx = 0,
  ry = 0,
  rz = 0,
  bevel = 0.007
): THREE.Mesh {
  const m = makeMesh(bevelBoxGeo(w, h, d, bevel), mat);
  m.position.set(x, y, z);
  m.rotation.set(rx, ry, rz);
  parent.add(m);
  return m;
}

function addCyl(
  parent: THREE.Object3D,
  rt: number,
  rb: number,
  h: number,
  segs: number,
  mat: THREE.Material,
  x = 0,
  y = 0,
  z = 0,
  rx = 0,
  ry = 0,
  rz = 0
): THREE.Mesh {
  const m = makeMesh(new THREE.CylinderGeometry(rt, rb, h, segs), mat);
  m.position.set(x, y, z);
  m.rotation.set(rx, ry, rz);
  parent.add(m);
  return m;
}

function addBlob(
  parent: THREE.Object3D,
  radius: number,
  mat: THREE.Material,
  x: number,
  y: number,
  z: number,
  seed = 1,
  sx = 1,
  sy = 1,
  sz = 1,
  detail = 1,
  jitter = 0.16
): THREE.Mesh {
  const g = new THREE.IcosahedronGeometry(radius, detail);
  const pos = g.attributes.position;
  const rand = mulberry32(seed * 97 + 13);
  const map = new Map<string, number>();
  for (let i = 0; i < pos.count; i++) {
    const vx = pos.getX(i);
    const vy = pos.getY(i);
    const vz = pos.getZ(i);
    const k = `${Math.round(vx * 100)},${Math.round(vy * 100)},${Math.round(vz * 100)}`;
    let f = map.get(k);
    if (f === undefined) {
      f = 1 + (rand() - 0.5) * 2 * jitter;
      map.set(k, f);
    }
    pos.setXYZ(i, vx * f * sx, vy * f * sy, vz * f * sz);
  }
  g.computeVertexNormals();
  const m = makeMesh(g, mat);
  m.position.set(x, y, z);
  parent.add(m);
  return m;
}

function addLathe(
  parent: THREE.Object3D,
  pts: [number, number][],
  segs: number,
  mat: THREE.Material,
  x = 0,
  y = 0,
  z = 0
): THREE.Mesh {
  const g = new THREE.LatheGeometry(
    pts.map(([r, py]) => new THREE.Vector2(r, py)),
    segs
  );
  g.computeVertexNormals();
  const m = makeMesh(g, mat);
  m.position.set(x, y, z);
  parent.add(m);
  return m;
}

function addFlowerCluster(
  parent: THREE.Object3D,
  x: number,
  y: number,
  z: number,
  petalMat: THREE.Material,
  centerMat: THREE.Material,
  scale = 1,
  seed = 1
): THREE.Group {
  const rand = mulberry32(seed * 31);
  const g = new THREE.Group();
  g.position.set(x, y, z);
  const count = 4 + Math.floor(rand() * 3);
  for (let i = 0; i < count; i++) {
    const a = (i / count) * Math.PI * 2 + rand() * 0.4;
    const rad = (0.018 + rand() * 0.025) * scale;
    const px = Math.cos(a) * rad;
    const pz = Math.sin(a) * rad;
    const py = (rand() - 0.3) * 0.022 * scale;
    addBlob(g, 0.024 * scale, petalMat, px, py, pz, seed + i, 1, 0.72, 1, 0, 0.12);
  }
  addBlob(g, 0.015 * scale, centerMat, 0, 0.014 * scale, 0, seed + 9, 1, 0.8, 1, 0, 0.08);
  parent.add(g);
  return g;
}

function attachLanternGlow(
  parent: THREE.Object3D,
  M: MaterialBank,
  x: number,
  y: number,
  z: number,
  haloScale = 0.65,
  poolRadius = 1.25
): THREE.Sprite {
  const sp = new THREE.Sprite(M.glowSpriteMat);
  sp.position.set(x, y, z);
  sp.scale.set(haloScale, haloScale, 1);
  sp.userData.isLanternHalo = true;
  parent.add(sp);
  if (poolRadius > 0) {
    const pool = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), M.poolDecalMat);
    pool.rotation.x = -Math.PI / 2;
    pool.position.set(x, 0.014, z);
    pool.scale.set(poolRadius * 2, poolRadius * 2, 1);
    pool.userData.isLanternHalo = true;
    parent.add(pool);
  }
  return sp;
}

function addPitchedRoof(
  parent: THREE.Object3D,
  M: MaterialBank,
  width: number,
  depth: number,
  ridgeH: number,
  overhang: number,
  mat: THREE.Material,
  yBase: number,
  zCenter = 0
): THREE.Group {
  const g = new THREE.Group();
  g.position.set(0, yBase, zCenter);
  const halfW = width / 2 + overhang;
  const slopeLen = Math.hypot(halfW, ridgeH);
  const angle = Math.atan2(ridgeH, halfW);
  const lenZ = depth + overhang * 2;
  const thick = 0.036;
  addBox(g, slopeLen, thick, lenZ, mat, -halfW / 2, ridgeH / 2, 0, 0, 0, angle, 0.005);
  addBox(g, slopeLen, thick, lenZ, mat, halfW / 2, ridgeH / 2, 0, 0, 0, -angle, 0.005);
  addBox(g, 0.065, 0.055, lenZ + 0.03, M.woodWalnut, 0, ridgeH + 0.015, 0, 0, 0, 0, 0.008);
  parent.add(g);
  return g;
}

/* ==================== 1. OUTDOOR FURNITURE (9) ==================== */

function createBenchRustic(M: MaterialBank): THREE.Group {
  const g = new THREE.Group();
  for (const sx of [-0.66, 0.66]) {
    addBox(g, 0.065, 0.44, 0.065, M.woodWalnut, sx, 0.22, 0.2, -0.08);
    addBox(g, 0.065, 0.88, 0.065, M.woodWalnut, sx, 0.43, -0.22, -0.14);
    addBox(g, 0.05, 0.055, 0.48, M.woodWalnut, sx, 0.41, -0.01);
    addBox(g, 0.045, 0.045, 0.42, M.woodWalnut, sx, 0.16, -0.01);
    addBox(g, 0.075, 0.036, 0.46, M.woodCedar, sx, 0.63, -0.01, -0.03, 0, 0, 0.01);
    addBox(g, 0.045, 0.22, 0.05, M.woodWalnut, sx, 0.52, 0.19, 0.05);
  }
  addBox(g, 1.32, 0.05, 0.05, M.woodWalnut, 0, 0.18, -0.02);
  addBox(g, 1.3, 0.045, 0.045, M.woodWalnut, 0, 0.37, 0.02);
  const seatMats = [M.woodCedar, M.woodOak, M.woodCedar, M.woodCedar];
  for (let i = 0; i < 4; i++) {
    addBox(g, 1.54, 0.034, 0.098, seatMats[i], 0, 0.445 + (i === 3 ? -0.005 : 0), -0.15 + i * 0.115, i === 3 ? 0.08 : 0, 0, 0, 0.008);
  }
  addBox(g, 1.48, 0.055, 0.038, M.woodWalnut, 0, 0.85, -0.27, -0.14, 0, 0, 0.01);
  addBox(g, 1.44, 0.045, 0.034, M.woodWalnut, 0, 0.55, -0.225, -0.14, 0, 0, 0.007);
  for (let i = -5; i <= 5; i++) {
    const h = 0.27 + Math.cos((i / 5) * Math.PI * 0.5) * 0.035;
    addBox(g, 0.072, h, 0.022, i % 2 === 0 ? M.woodCedar : M.woodOak, i * 0.118, 0.7, -0.245, -0.14, 0, 0, 0.005);
  }
  for (const sx of [-0.66, 0.66]) addBox(g, 0.072, 0.025, 0.072, M.ironDark, sx, 0.42, 0.19, 0, 0, 0, 0.003);
  return g;
}

function createBenchCurved(M: MaterialBank): THREE.Group {
  const g = new THREE.Group();
  const R = 1.15;
  const segs = 3;
  const totalArc = 1.25;
  const startA = -totalArc / 2;
  const zOffset = -R * 0.88;
  for (let i = 0; i <= segs; i++) {
    const a = startA + (i / segs) * totalArc;
    const legG = new THREE.Group();
    legG.position.set(Math.sin(a) * R, 0, Math.cos(a) * R + zOffset);
    legG.rotation.y = a;
    addBox(legG, 0.12, 0.08, 0.44, M.stoneWarm, 0, 0.04, 0, 0, 0, 0, 0.012);
    addBox(legG, 0.06, 0.36, 0.06, M.woodWalnut, 0, 0.24, 0.15);
    addBox(legG, 0.06, 0.76, 0.06, M.woodWalnut, 0, 0.44, -0.17, -0.12);
    addBox(legG, 0.055, 0.055, 0.4, M.woodWalnut, 0, 0.4, -0.01);
    if (i === 0 || i === segs) addBlob(legG, 0.042, M.woodOak, 0, 0.84, -0.215, 7 + i, 1, 1.15, 1, 1, 0.05);
    g.add(legG);
  }
  for (let i = 0; i < segs; i++) {
    const aMid = startA + ((i + 0.5) / segs) * totalArc;
    const chord = 2 * R * Math.sin(totalArc / segs / 2) + 0.03;
    const segG = new THREE.Group();
    segG.position.set(Math.sin(aMid) * R, 0, Math.cos(aMid) * R + zOffset);
    segG.rotation.y = aMid;
    for (let p = 0; p < 3; p++) {
      addBox(segG, chord, 0.034, 0.098, p === 1 ? M.woodOak : M.woodCedar, 0, 0.44, -0.11 + p * 0.115, 0, 0, 0, 0.007);
    }
    addBox(segG, chord * 0.92, 0.085, 0.028, M.woodCedar, 0, 0.74, -0.2, -0.12, 0, 0, 0.007);
    addBox(segG, chord * 0.94, 0.07, 0.026, M.woodOak, 0, 0.61, -0.185, -0.12, 0, 0, 0.006);
    g.add(segG);
  }
  return g;
}

function createChairGarden(M: MaterialBank): THREE.Group {
  const g = new THREE.Group();
  for (const sx of [-0.28, 0.28]) {
    addBox(g, 0.055, 0.48, 0.055, M.woodWalnut, sx, 0.24, 0.21);
    addBox(g, 0.055, 0.06, 0.68, M.woodWalnut, sx, 0.24, -0.06, 0.34);
    addBox(g, 0.115, 0.032, 0.54, M.woodCedar, sx * 1.08, 0.51, 0.02, -0.02, 0, 0, 0.009);
    addBox(g, 0.04, 0.09, 0.07, M.woodWalnut, sx, 0.46, 0.22);
  }
  addBox(g, 0.56, 0.045, 0.045, M.woodWalnut, 0, 0.16, 0.18);
  addBox(g, 0.56, 0.045, 0.045, M.woodWalnut, 0, 0.34, -0.18);
  for (let i = 0; i < 4; i++) {
    addBox(g, 0.54, 0.028, 0.092, i % 2 === 0 ? M.woodOak : M.woodCedar, 0, 0.34 + i * 0.026, -0.14 + i * 0.11, -0.22, 0, 0, 0.006);
  }
  const backG = new THREE.Group();
  backG.position.set(0, 0.36, -0.2);
  backG.rotation.x = -0.28;
  for (let i = -2; i <= 2; i++) {
    const h = 0.58 - Math.abs(i) * 0.045;
    addBox(backG, 0.088, h, 0.022, i === 0 ? M.woodOak : M.woodCedar, i * 0.096, h / 2, 0, 0, 0, -i * 0.04, 0.006);
  }
  addBox(backG, 0.52, 0.048, 0.028, M.woodWalnut, 0, 0.18, -0.02);
  addBox(backG, 0.54, 0.048, 0.028, M.woodWalnut, 0, 0.42, -0.02);
  g.add(backG);
  return g;
}

function createTableTea(M: MaterialBank): THREE.Group {
  const g = new THREE.Group();
  addBox(g, 0.68, 0.055, 0.075, M.woodWalnut, 0, 0.028, 0, 0, 0, 0, 0.008);
  addBox(g, 0.075, 0.055, 0.68, M.woodWalnut, 0, 0.028, 0, 0, 0, 0, 0.008);
  addLathe(
    g,
    [
      [0.095, 0.05], [0.085, 0.1], [0.055, 0.16], [0.048, 0.34],
      [0.075, 0.38], [0.048, 0.42], [0.052, 0.6], [0.095, 0.66], [0.095, 0.68],
    ],
    10,
    M.woodWalnut
  );
  addCyl(g, 0.24, 0.24, 0.026, 12, M.woodCedar, 0, 0.26, 0);
  addCyl(g, 0.46, 0.44, 0.044, 16, M.woodWalnut, 0, 0.695, 0);
  addCyl(g, 0.45, 0.45, 0.024, 16, M.woodOak, 0, 0.722, 0);
  for (let i = -2; i <= 2; i++) {
    const w = Math.sqrt(Math.max(0.05, 0.43 * 0.43 - i * 0.15 * i * 0.15)) * 1.92;
    addBox(g, w, 0.008, 0.008, M.woodWalnut, 0, 0.734, i * 0.15, 0, 0, 0, 0.002);
  }
  return g;
}

function createStoolStump(M: MaterialBank): THREE.Group {
  const g = new THREE.Group();
  const pts: [number, number][] = [
    [0.3, 0], [0.26, 0.06], [0.22, 0.16], [0.21, 0.3], [0.225, 0.41], [0.21, 0.43],
  ];
  const latheGeo = new THREE.LatheGeometry(pts.map(([r, y]) => new THREE.Vector2(r, y)), 11);
  const pos = latheGeo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const a = Math.atan2(z, x);
    const flare = (1 - y / 0.44) * 0.16 * Math.sin(a * 5 + 0.5);
    const ridge = 1 + 0.06 * Math.cos(a * 7) + flare;
    pos.setXYZ(i, x * ridge, y, z * ridge);
  }
  latheGeo.computeVertexNormals();
  g.add(makeMesh(latheGeo, M.woodBark));
  addCyl(g, 0.205, 0.205, 0.014, 11, M.woodCut, 0, 0.428, 0);
  addCyl(g, 0.135, 0.135, 0.016, 11, M.woodOak, 0.01, 0.429, -0.005);
  addCyl(g, 0.06, 0.06, 0.017, 9, M.woodCedar, 0.01, 0.43, -0.005);
  addBlob(g, 0.075, M.moss, 0.18, 0.06, 0.11, 21, 1.3, 0.55, 1.1, 1, 0.18);
  addBlob(g, 0.055, M.moss, -0.17, 0.05, 0.14, 22, 1.2, 0.5, 1.0, 1, 0.18);
  addBlob(g, 0.042, M.fabricCream, -0.21, 0.23, 0.04, 23, 1.2, 0.35, 0.9, 1, 0.1);
  addBlob(g, 0.03, M.clayPale, -0.205, 0.27, 0.07, 24, 1.1, 0.35, 0.85, 1, 0.1);
  return g;
}

function createTablePicnic(M: MaterialBank): THREE.Group {
  const g = new THREE.Group();
  for (const sx of [-0.66, 0.66]) {
    addBox(g, 0.065, 0.82, 0.075, M.woodWalnut, sx, 0.37, 0.22, -0.34);
    addBox(g, 0.065, 0.82, 0.075, M.woodWalnut, sx, 0.37, -0.22, 0.34);
    addBox(g, 0.065, 0.065, 1.44, M.woodWalnut, sx, 0.39, 0);
    addBox(g, 0.06, 0.06, 0.78, M.woodWalnut, sx, 0.7, 0);
  }
  addBox(g, 0.55, 0.045, 0.055, M.woodWalnut, -0.34, 0.55, 0, 0, 0, 0.52);
  addBox(g, 0.55, 0.045, 0.055, M.woodWalnut, 0.34, 0.55, 0, 0, 0, -0.52);
  for (let i = 0; i < 4; i++) {
    addBox(g, 1.72, 0.038, 0.16, i % 2 === 0 ? M.woodCedar : M.woodOak, 0, 0.745, -0.27 + i * 0.18, 0, 0, 0, 0.008);
  }
  for (const sz of [-0.6, 0.6]) {
    addBox(g, 1.7, 0.036, 0.125, M.woodCedar, 0, 0.44, sz - 0.068, 0, 0, 0, 0.007);
    addBox(g, 1.7, 0.036, 0.125, M.woodOak, 0, 0.44, sz + 0.068, 0, 0, 0, 0.007);
  }
  return g;
}

function createSwingGarden(M: MaterialBank): THREE.Group {
  const g = new THREE.Group();
  for (const sx of [-1.05, 1.05]) {
    addBox(g, 0.095, 2.24, 0.095, M.woodWalnut, sx, 1.07, 0.38, -0.22, 0, 0, 0.01);
    addBox(g, 0.095, 2.24, 0.095, M.woodWalnut, sx, 1.07, -0.38, 0.22, 0, 0, 0.01);
    addBox(g, 0.16, 0.07, 0.16, M.stoneWarm, sx, 0.035, 0.62, 0, 0, 0, 0.01);
    addBox(g, 0.16, 0.07, 0.16, M.stoneWarm, sx, 0.035, -0.62, 0, 0, 0, 0.01);
    addBox(g, 0.07, 0.07, 0.88, M.woodCedar, sx, 0.95, 0);
    addBox(g, 0.42, 0.065, 0.065, M.woodWalnut, sx * 0.78, 1.95, 0, 0, 0, sx > 0 ? 0.68 : -0.68);
  }
  addBox(g, 2.46, 0.115, 0.115, M.woodWalnut, 0, 2.12, 0, 0, 0, 0, 0.012);
  addBox(g, 2.54, 0.04, 0.16, M.woodCedar, 0, 2.19, 0, 0, 0, 0, 0.008);
  const pivot = new THREE.Group();
  pivot.position.set(0, 2.08, 0);
  g.add(pivot);
  for (const sx of [-0.66, 0.66]) {
    const ring = makeMesh(new THREE.TorusGeometry(0.038, 0.01, 6, 12), M.ironDark);
    ring.position.set(sx, -0.02, 0);
    ring.rotation.y = Math.PI / 2;
    pivot.add(ring);
    addCyl(pivot, 0.014, 0.014, 1.56, 6, M.rope, sx, -0.82, 0.12, -0.14);
    addCyl(pivot, 0.014, 0.014, 1.56, 6, M.rope, sx, -0.82, -0.12, 0.14);
  }
  const seatY = -1.58;
  for (let i = 0; i < 3; i++) {
    addBox(pivot, 1.38, 0.032, 0.125, i === 1 ? M.woodOak : M.woodCedar, 0, seatY, -0.14 + i * 0.14, 0, 0, 0, 0.007);
  }
  addBox(pivot, 1.38, 0.05, 0.032, M.woodWalnut, 0, seatY + 0.42, -0.25, -0.14);
  for (let i = -4; i <= 4; i++) {
    addBox(pivot, 0.075, 0.36, 0.022, M.woodCedar, i * 0.145, seatY + 0.22, -0.22, -0.14);
  }
  for (const sx of [-0.68, 0.68]) {
    addBox(pivot, 0.06, 0.034, 0.48, M.woodWalnut, sx, seatY + 0.2, -0.02);
    addBox(pivot, 0.045, 0.2, 0.045, M.woodWalnut, sx, seatY + 0.1, 0.19);
  }
  addBox(pivot, 1.24, 0.065, 0.4, M.fabricSage, 0, seatY + 0.048, -0.01, 0, 0, 0, 0.024);
  addBox(pivot, 0.24, 0.22, 0.09, M.fabricCream, -0.44, seatY + 0.18, -0.13, -0.18, 0.25, 0.12, 0.032);
  addBox(pivot, 0.22, 0.2, 0.085, M.fabricBlue, 0.44, seatY + 0.17, -0.13, -0.2, -0.22, -0.1, 0.03);
  g.userData.animate = (t: number) => { pivot.rotation.x = Math.sin(t * 1.15) * 0.055; };
  return g;
}

function createChairLounge(M: MaterialBank): THREE.Group {
  const g = new THREE.Group();
  for (const sx of [-0.32, 0.32]) {
    addBox(g, 0.05, 0.075, 1.76, M.woodWalnut, sx, 0.29, 0, 0, 0, 0, 0.008);
    addBox(g, 0.05, 0.28, 0.055, M.woodWalnut, sx, 0.14, 0.72);
    addBox(g, 0.05, 0.18, 0.055, M.woodWalnut, sx, 0.21, -0.68);
    addCyl(g, 0.115, 0.115, 0.036, 12, M.woodCedar, sx + (sx > 0 ? 0.045 : -0.045), 0.115, -0.68, 0, 0, Math.PI / 2);
    addCyl(g, 0.035, 0.035, 0.048, 8, M.ironDark, sx + (sx > 0 ? 0.045 : -0.045), 0.115, -0.68, 0, 0, Math.PI / 2);
    addBox(g, 0.065, 0.03, 0.64, M.woodCedar, sx * 1.05, 0.5, -0.02, 0, 0, 0, 0.008);
    addBox(g, 0.042, 0.19, 0.042, M.woodWalnut, sx, 0.4, 0.24);
    addBox(g, 0.042, 0.19, 0.042, M.woodWalnut, sx, 0.4, -0.26);
  }
  for (let i = 0; i < 8; i++) {
    addBox(g, 0.6, 0.024, 0.095, i % 2 === 0 ? M.woodOak : M.woodCedar, 0, 0.33, -0.1 + i * 0.125, 0, 0, 0, 0.005);
  }
  const backG = new THREE.Group();
  backG.position.set(0, 0.33, -0.2);
  backG.rotation.x = -0.62;
  for (const sx of [-0.29, 0.29]) addBox(backG, 0.04, 0.72, 0.04, M.woodWalnut, sx, 0.36, 0);
  for (let i = 0; i < 5; i++) addBox(backG, 0.54, 0.09, 0.022, M.woodCedar, 0, 0.11 + i * 0.135, 0.01, 0, 0, 0, 0.005);
  addBox(backG, 0.54, 0.66, 0.065, M.fabricCream, 0, 0.35, 0.048, 0, 0, 0, 0.025);
  addCyl(backG, 0.062, 0.062, 0.44, 10, M.fabricBlue, 0, 0.6, 0.095, 0, 0, Math.PI / 2);
  g.add(backG);
  addBox(g, 0.56, 0.065, 1.02, M.fabricCream, 0, 0.37, 0.32, 0, 0, 0, 0.025);
  addBox(g, 0.57, 0.067, 0.18, M.fabricBlue, 0, 0.371, 0.66, 0, 0, 0, 0.024);
  return g;
}

function createPergolaWooden(M: MaterialBank): THREE.Group {
  const g = new THREE.Group();
  const W = 2.15;
  const D = 1.95;
  const H = 2.38;
  for (const sx of [-W / 2, W / 2]) {
    for (const sz of [-D / 2, D / 2]) {
      addBox(g, 0.24, 0.18, 0.24, M.stoneWarm, sx, 0.09, sz, 0, 0, 0, 0.016);
      addBox(g, 0.2, 0.05, 0.2, M.stoneLight, sx, 0.2, sz, 0, 0, 0, 0.01);
      addBox(g, 0.12, H - 0.18, 0.12, M.woodWalnut, sx, 0.2 + (H - 0.18) / 2, sz, 0, 0, 0, 0.012);
      addBox(g, 0.42, 0.065, 0.065, M.woodCedar, sx + (sx > 0 ? -0.18 : 0.18), H - 0.26, sz, 0, 0, sx > 0 ? 0.78 : -0.78);
      addBox(g, 0.065, 0.065, 0.42, M.woodCedar, sx, H - 0.26, sz + (sz > 0 ? -0.18 : 0.18), sz > 0 ? -0.78 : 0.78);
    }
  }
  for (const sz of [-D / 2, D / 2]) {
    addBox(g, W + 0.56, 0.13, 0.06, M.woodWalnut, 0, H, sz - 0.07, 0, 0, 0, 0.01);
    addBox(g, W + 0.56, 0.13, 0.06, M.woodWalnut, 0, H, sz + 0.07, 0, 0, 0, 0.01);
  }
  for (let i = -3; i <= 3; i++) addBox(g, 0.065, 0.105, D + 0.56, M.woodCedar, i * 0.36, H + 0.1, 0, 0, 0, 0, 0.008);
  for (let i = -3; i <= 3; i++) addBox(g, W + 0.44, 0.036, 0.04, M.woodOak, 0, H + 0.165, i * 0.32, 0, 0, 0, 0.005);
  const vineG = new THREE.Group();
  const vPos: [number, number, number][] = [
    [-W / 2, 0.45, D / 2 + 0.08], [-W / 2 - 0.07, 0.95, D / 2 + 0.04],
    [-W / 2 + 0.04, 1.5, D / 2 + 0.08], [-W / 2 - 0.02, 2.05, D / 2 + 0.05],
    [-W / 2 + 0.28, H + 0.18, D / 2], [-W / 2 + 0.68, H + 0.19, D / 2 - 0.12],
    [-W / 2 + 0.12, H + 0.18, D / 2 - 0.45], [-W / 2 + 0.42, H + 0.18, D / 2 - 0.72],
  ];
  vPos.forEach(([vx, vy, vz], idx) => {
    addBlob(vineG, 0.14 + (idx % 3) * 0.04, idx % 2 === 0 ? M.leafMid : M.leafSage, vx, vy, vz, 40 + idx, 1.3, 0.75, 1.1);
    if (idx >= 3 && idx % 2 === 1) {
      addFlowerCluster(vineG, vx + 0.04, vy + 0.06, vz + 0.06, idx === 5 ? M.flowerLilac : M.flowerRose, M.flowerCream, 1.1, 60 + idx);
    }
  });
  g.add(vineG);
  g.userData.animate = (t: number) => { vineG.rotation.z = Math.sin(t * 1.4) * 0.008; };
  return g;
}

/* ==================== 2. PLANTS & GARDENING (13) ==================== */

function createPlanterWooden(M: MaterialBank): THREE.Group {
  const g = new THREE.Group();
  for (const sx of [-0.46, 0.46]) {
    for (const sz of [-0.2, 0.2]) {
      addBox(g, 0.065, 0.44, 0.065, M.woodWalnut, sx, 0.22, sz, 0, 0, 0, 0.008);
      addBox(g, 0.072, 0.032, 0.072, M.ironDark, sx, 0.34, sz, 0, 0, 0, 0.003);
    }
  }
  for (let row = 0; row < 3; row++) {
    const y = 0.11 + row * 0.105;
    addBox(g, 0.88, 0.09, 0.028, row === 1 ? M.woodOak : M.woodCedar, 0, y, 0.2, 0, 0, 0, 0.005);
    addBox(g, 0.88, 0.09, 0.028, row === 1 ? M.woodOak : M.woodCedar, 0, y, -0.2, 0, 0, 0, 0.005);
    addBox(g, 0.028, 0.09, 0.36, M.woodCedar, -0.46, y, 0, 0, 0, 0, 0.005);
    addBox(g, 0.028, 0.09, 0.36, M.woodCedar, 0.46, y, 0, 0, 0, 0, 0.005);
  }
  addBox(g, 1.0, 0.035, 0.48, M.woodWalnut, 0, 0.435, 0, 0, 0, 0, 0.007);
  addBox(g, 0.86, 0.06, 0.34, M.soil, 0, 0.43, 0, 0, 0, 0, 0.015);
  const fol = new THREE.Group();
  const mats = [M.flowerGold, M.flowerRose, M.flowerCream, M.flowerBlue];
  for (let i = 0; i < 7; i++) {
    const x = -0.34 + i * 0.112;
    const z = ((i % 2) - 0.5) * 0.11;
    addBlob(fol, 0.095, i % 2 === 0 ? M.leafMid : M.leafFresh, x, 0.5, z, 80 + i, 1.15, 0.78, 1.1);
    addFlowerCluster(fol, x, 0.59 + (i % 3) * 0.035, z, mats[i % mats.length], M.flowerGold, 1.05, 90 + i);
  }
  addBlob(fol, 0.065, M.leafSage, -0.22, 0.41, 0.24, 99, 1.2, 0.9, 0.7);
  addBlob(fol, 0.055, M.leafMid, 0.25, 0.38, 0.24, 100, 1.1, 1.1, 0.7);
  g.add(fol);
  g.userData.animate = (t: number) => { fol.rotation.z = Math.sin(t * 1.9) * 0.015; };
  return g;
}

function createPlantWildflowers(M: MaterialBank): THREE.Group {
  const g = new THREE.Group();
  const rand = mulberry32(121);
  for (let i = 0; i < 9; i++) {
    const a = (i / 9) * Math.PI * 2 + rand() * 0.2;
    addBlob(g, 0.07 + rand() * 0.025, i % 3 === 0 ? M.stoneMossy : M.stoneWarm, Math.cos(a) * 0.34, 0.045, Math.sin(a) * 0.32, 130 + i, 1.25, 0.62, 1.0, 1, 0.18);
  }
  addBlob(g, 0.28, M.soil, 0, 0.04, 0, 140, 1.15, 0.28, 1.05, 1, 0.1);
  const sway = new THREE.Group();
  const petalMats = [M.flowerBlue, M.flowerGold, M.flowerRose, M.flowerCream, M.flowerLilac];
  for (let i = 0; i < 16; i++) {
    const a = rand() * Math.PI * 2;
    const r = 0.05 + rand() * 0.22;
    const h = 0.18 + rand() * 0.18;
    addCyl(sway, 0.004, 0.018, h, 4, i % 2 === 0 ? M.leafFresh : M.leafMid, Math.cos(a) * r, h * 0.48, Math.sin(a) * r, (rand() - 0.5) * 0.4, a, (rand() - 0.5) * 0.4);
  }
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2 + rand() * 0.35;
    const r = 0.04 + rand() * 0.22;
    const h = 0.26 + rand() * 0.26;
    const tiltX = Math.sin(a) * 0.18;
    const tiltZ = -Math.cos(a) * 0.18;
    const sx = Math.cos(a) * r;
    const sz = Math.sin(a) * r;
    addCyl(sway, 0.008, 0.011, h, 5, M.leafMid, sx, h * 0.5, sz, tiltX, 0, tiltZ);
    addFlowerCluster(sway, sx + tiltZ * -h * 0.35, h + 0.02, sz + tiltX * h * 0.35, petalMats[i % petalMats.length], M.flowerGold, 0.85 + rand() * 0.35, 150 + i);
  }
  g.add(sway);
  g.userData.animate = (t: number) => {
    sway.rotation.z = Math.sin(t * 2.1) * 0.032;
    sway.rotation.x = Math.cos(t * 1.6) * 0.022;
  };
  return g;
}

function createPlanterHerb(M: MaterialBank): THREE.Group {
  const g = new THREE.Group();
  addBox(g, 0.84, 0.24, 0.28, M.woodCedar, 0, 0.12, 0.16, 0, 0, 0, 0.008);
  addBox(g, 0.88, 0.03, 0.31, M.woodWalnut, 0, 0.24, 0.16, 0, 0, 0, 0.006);
  addBox(g, 0.76, 0.04, 0.21, M.soil, 0, 0.245, 0.16);
  addBox(g, 0.84, 0.42, 0.28, M.woodCedar, 0, 0.21, -0.14, 0, 0, 0, 0.008);
  addBox(g, 0.88, 0.03, 0.31, M.woodWalnut, 0, 0.42, -0.14, 0, 0, 0, 0.006);
  addBox(g, 0.76, 0.04, 0.21, M.soil, 0, 0.425, -0.14);
  for (const sx of [-0.41, 0.41]) {
    addBox(g, 0.05, 0.44, 0.05, M.woodWalnut, sx, 0.22, -0.27);
    addBox(g, 0.05, 0.26, 0.05, M.woodWalnut, sx, 0.13, 0.29);
  }
  for (let i = 0; i < 6; i++) addCyl(g, 0.006, 0.028, 0.24, 5, M.leafSage, -0.28 + i * 0.055, 0.54, -0.14 + ((i % 2) - 0.5) * 0.07, ((i % 3) - 1) * 0.12, 0, (i - 2.5) * 0.08);
  for (let i = 0; i < 5; i++) addBlob(g, 0.075, M.leafFresh, 0.08 + i * 0.07, 0.51 + (i % 2) * 0.04, -0.14 + ((i % 2) - 0.5) * 0.06, 170 + i, 1.1, 0.9, 1.0);
  for (let i = 0; i < 6; i++) addBlob(g, 0.068, i < 3 ? M.leafMid : M.leafSage, -0.28 + i * 0.11, 0.31, 0.16 + ((i % 2) - 0.5) * 0.05, 180 + i, 1.25, 0.65, 1.1);
  for (const [mx, my, mz] of [[-0.26, 0.56, -0.05], [0.22, 0.56, -0.05], [-0.14, 0.35, 0.23]]) {
    addBox(g, 0.012, 0.14, 0.008, M.woodPale, mx, my, mz, 0.15, 0, 0, 0.002);
    addBox(g, 0.085, 0.042, 0.01, M.fabricCream, mx, my + 0.06, mz + 0.01, 0.15, 0, 0, 0.003);
  }
  return g;
}

function createPotTerracotta(M: MaterialBank): THREE.Group {
  const g = new THREE.Group();
  addLathe(g, [[0, 0], [0.16, 0], [0.19, 0.038], [0.175, 0.042], [0.145, 0.016], [0, 0.016]], 14, M.clayPale);
  addLathe(g, [[0, 0.018], [0.135, 0.018], [0.195, 0.27], [0.218, 0.28], [0.222, 0.345], [0.205, 0.352], [0.185, 0.345], [0.175, 0.28]], 14, M.terracotta);
  addBlob(g, 0.17, M.soil, 0, 0.31, 0, 190, 1, 0.25, 1, 1, 0.08);
  const plant = new THREE.Group();
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    addBlob(plant, 0.085, i % 2 === 0 ? M.leafMid : M.leafDeep, Math.cos(a) * 0.11, 0.39 + (i % 2) * 0.03, Math.sin(a) * 0.11, 195 + i, 1.15, 0.72, 1.15);
  }
  addBlob(plant, 0.09, M.leafFresh, 0, 0.45, 0, 202, 1.1, 0.8, 1.1);
  addFlowerCluster(plant, 0.05, 0.55, 0.04, M.flowerCoral, M.flowerGold, 1.2, 205);
  addFlowerCluster(plant, -0.08, 0.51, -0.03, M.flowerCoral, M.flowerGold, 1.0, 206);
  addFlowerCluster(plant, 0.01, 0.52, -0.09, M.flowerRose, M.flowerGold, 0.95, 207);
  g.add(plant);
  g.userData.animate = (t: number) => { plant.rotation.z = Math.sin(t * 1.8) * 0.018; };
  return g;
}

function createPotCeramic(M: MaterialBank): THREE.Group {
  const g = new THREE.Group();
  addLathe(g, [[0, 0], [0.15, 0], [0.165, 0.04], [0.245, 0.17], [0.255, 0.29], [0.215, 0.39], [0.235, 0.42], [0.232, 0.45], [0.2, 0.45], [0.19, 0.38]], 16, M.ceramicSage);
  addCyl(g, 0.242, 0.254, 0.065, 16, M.ceramicBlue, 0, 0.32, 0);
  addBlob(g, 0.18, M.soil, 0, 0.4, 0, 210, 1, 0.25, 1);
  const fern = new THREE.Group();
  for (let ring = 0; ring < 2; ring++) {
    const count = ring === 0 ? 7 : 5;
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2 + ring * 0.45;
      const frondG = new THREE.Group();
      frondG.position.set(0, 0.42, 0);
      frondG.rotation.y = a;
      const tilt = ring === 0 ? 0.65 : 0.32;
      const len = ring === 0 ? 0.36 : 0.28;
      addBox(frondG, 0.095, 0.014, len * 0.55, ring === 0 ? M.leafMid : M.leafFresh, 0, Math.cos(tilt) * 0.12, Math.sin(tilt) * 0.12, -tilt, 0, 0, 0.004);
      addBox(frondG, 0.072, 0.012, len * 0.5, ring === 0 ? M.leafSage : M.leafFresh, 0, Math.cos(tilt) * 0.21, Math.sin(tilt) * 0.28, -tilt + 0.45, 0, 0, 0.004);
      fern.add(frondG);
    }
  }
  g.add(fern);
  g.userData.animate = (t: number) => { fern.rotation.z = Math.sin(t * 1.5) * 0.02; };
  return g;
}

function createPlantBamboo(M: MaterialBank): THREE.Group {
  const g = new THREE.Group();
  addBox(g, 0.78, 0.28, 0.36, M.stoneSlate, 0, 0.14, 0, 0, 0, 0, 0.014);
  addBox(g, 0.84, 0.045, 0.42, M.stoneWarm, 0, 0.28, 0, 0, 0, 0, 0.01);
  addBox(g, 0.7, 0.04, 0.28, M.soil, 0, 0.285, 0);
  for (let i = 0; i < 8; i++) addBlob(g, 0.036, i % 2 === 0 ? M.stoneLight : M.stoneWarm, -0.26 + i * 0.075, 0.305, ((i % 2) - 0.5) * 0.14, 220 + i, 1.3, 0.5, 1.0);
  const sway = new THREE.Group();
  const culms: [number, number, number, number, number][] = [
    [-0.24, -0.05, 1.35, 0.024, 0.04], [-0.14, 0.06, 1.62, 0.026, -0.03],
    [-0.02, -0.04, 1.78, 0.028, 0.02], [0.1, 0.05, 1.48, 0.024, -0.04],
    [0.22, -0.03, 1.24, 0.022, 0.05], [0.04, 0.07, 1.05, 0.02, 0.03], [-0.18, 0.02, 0.92, 0.019, -0.05],
  ];
  culms.forEach(([x, z, h, r, lean], idx) => {
    const cg = new THREE.Group();
    cg.position.set(x, 0.3, z);
    cg.rotation.z = lean;
    const segs = Math.floor(h / 0.24);
    const sh = h / segs;
    for (let s = 0; s < segs; s++) {
      addCyl(cg, r * (1 - s * 0.05), r * (1 - (s - 0.2) * 0.05), sh * 0.94, 7, M.bambooGreen, 0, s * sh + sh / 2, 0);
      addCyl(cg, r * 1.18, r * 1.18, 0.016, 7, M.woodPale, 0, (s + 1) * sh, 0);
      if (s >= Math.floor(segs * 0.45)) {
        const side = (s + idx) % 2 === 0 ? 1 : -1;
        addBlob(cg, 0.075, s % 2 === 0 ? M.leafFresh : M.leafSage, side * 0.09, (s + 0.9) * sh, side * 0.03, 240 + idx * 7 + s, 1.6, 0.38, 0.75, 0, 0.12);
      }
    }
    sway.add(cg);
  });
  g.add(sway);
  g.userData.animate = (t: number) => { sway.rotation.z = Math.sin(t * 1.45) * 0.026; };
  return g;
}

function createBasketHangingStand(M: MaterialBank): THREE.Group {
  const g = new THREE.Group();
  addCyl(g, 0.22, 0.26, 0.1, 8, M.stoneWarm, 0, 0.05, -0.14);
  addBox(g, 0.085, 1.62, 0.085, M.woodWalnut, 0, 0.88, -0.14, 0, 0, 0, 0.009);
  addBox(g, 0.12, 0.05, 0.12, M.woodCedar, 0, 1.7, -0.14, 0, 0, 0, 0.008);
  addBox(g, 0.035, 0.04, 0.46, M.ironDark, 0, 1.62, 0.06);
  addBox(g, 0.03, 0.035, 0.36, M.ironDark, 0, 1.46, 0.01, -0.78);
  const hang = new THREE.Group();
  hang.position.set(0, 1.6, 0.26);
  g.add(hang);
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2;
    addCyl(hang, 0.006, 0.006, 0.42, 5, M.ironDark, Math.cos(a) * 0.085, -0.21, Math.sin(a) * 0.085, Math.sin(a) * 0.38, 0, -Math.cos(a) * 0.38);
  }
  addLathe(hang, [[0, -0.58], [0.09, -0.56], [0.16, -0.49], [0.19, -0.4], [0.175, -0.39]], 12, M.wicker);
  addCyl(hang, 0.195, 0.195, 0.025, 12, M.ironDark, 0, -0.4, 0);
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    addBlob(hang, 0.085, i % 2 === 0 ? M.leafFresh : M.leafMid, Math.cos(a) * 0.14, -0.37, Math.sin(a) * 0.14, 270 + i, 1.2, 0.8, 1.1);
    addFlowerCluster(hang, Math.cos(a) * 0.17, -0.35 + (i % 2) * 0.04, Math.sin(a) * 0.17, i % 2 === 0 ? M.flowerRose : M.flowerCream, M.flowerGold, 0.95, 280 + i);
  }
  addBlob(hang, 0.1, M.leafMid, 0, -0.33, 0, 290, 1.1, 0.7, 1.1);
  addFlowerCluster(hang, 0, -0.27, 0, M.flowerRose, M.flowerGold, 1.1, 291);
  addBlob(hang, 0.048, M.leafSage, 0.14, -0.48, 0.11, 292, 0.7, 1.5, 0.7);
  addBlob(hang, 0.044, M.leafMid, -0.15, -0.47, 0.08, 293, 0.7, 1.4, 0.7);
  g.userData.animate = (t: number) => {
    hang.rotation.z = Math.sin(t * 1.35) * 0.05;
    hang.rotation.x = Math.cos(t * 1.05) * 0.03;
  };
  return g;
}

function createBushHydrangea(M: MaterialBank): THREE.Group {
  const g = new THREE.Group();
  const sway = new THREE.Group();
  addCyl(sway, 0.04, 0.06, 0.24, 6, M.woodBark, 0, 0.12, 0);
  const lobes: [number, number, number, number, THREE.Material][] = [
    [0, 0.34, 0, 0.34, M.leafDeep], [-0.24, 0.26, 0.14, 0.24, M.leafMid],
    [0.25, 0.28, 0.12, 0.25, M.leafMid], [0.04, 0.27, -0.24, 0.26, M.leafDeep],
    [-0.18, 0.42, -0.1, 0.22, M.leafSage], [0.18, 0.44, -0.06, 0.21, M.leafFresh],
  ];
  lobes.forEach(([x, y, z, r, mat], idx) => addBlob(sway, r, mat, x, y, z, 300 + idx, 1.15, 0.85, 1.12, 1, 0.16));
  const blooms: [number, number, number, number, THREE.Material][] = [
    [-0.22, 0.5, 0.16, 0.115, M.flowerBlue], [0.2, 0.56, 0.12, 0.125, M.flowerBlue],
    [0.02, 0.64, -0.04, 0.13, M.flowerLilac], [-0.16, 0.55, -0.18, 0.11, M.flowerBlue],
    [0.24, 0.44, -0.16, 0.105, M.flowerLilac], [-0.02, 0.42, 0.26, 0.108, M.flowerBlue],
  ];
  blooms.forEach(([x, y, z, r, mat], idx) => {
    addBlob(sway, r, mat, x, y, z, 320 + idx, 1.05, 0.92, 1.05, 1, 0.14);
    addBlob(sway, r * 0.42, M.flowerCream, x + 0.03, y + 0.04, z + 0.04, 330 + idx, 1, 1, 1, 0, 0.12);
  });
  g.add(sway);
  g.userData.animate = (t: number) => { sway.rotation.z = Math.sin(t * 1.6) * 0.016; };
  return g;
}

function createBushLavender(M: MaterialBank): THREE.Group {
  const g = new THREE.Group();
  const rand = mulberry32(341);
  const sway = new THREE.Group();
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    addBlob(sway, 0.17, i % 2 === 0 ? M.leafSage : M.leafMid, Math.cos(a) * 0.14, 0.15, Math.sin(a) * 0.14, 345 + i, 1.1, 0.85, 1.1);
  }
  addBlob(sway, 0.19, M.leafSage, 0, 0.22, 0, 355, 1.15, 0.9, 1.15);
  for (let i = 0; i < 22; i++) {
    const a = (i / 22) * Math.PI * 2 + rand() * 0.25;
    const r = 0.03 + rand() * 0.22;
    const h = 0.24 + rand() * 0.18;
    const lean = 0.12 + (r / 0.25) * 0.34;
    const spG = new THREE.Group();
    spG.position.set(Math.cos(a) * r, 0.22, Math.sin(a) * r);
    spG.rotation.y = -a;
    spG.rotation.z = -lean;
    addCyl(spG, 0.005, 0.008, h * 0.65, 4, M.leafSage, 0, h * 0.32, 0);
    addCyl(spG, 0.004, 0.022, h * 0.52, 5, i % 3 === 0 ? M.flowerLilac : M.flowerLav, 0, h * 0.78, 0);
    sway.add(spG);
  }
  g.add(sway);
  g.userData.animate = (t: number) => {
    sway.rotation.z = Math.sin(t * 2.2) * 0.03;
    sway.rotation.x = Math.cos(t * 1.7) * 0.02;
  };
  return g;
}

function createShrubOrnamental(M: MaterialBank): THREE.Group {
  const g = new THREE.Group();
  const sway = new THREE.Group();
  addCyl(sway, 0.05, 0.07, 0.22, 6, M.woodBark, 0, 0.11, 0);
  const clusters: [number, number, number, number, THREE.Material][] = [
    [0, 0.3, 0, 0.35, M.leafDeep], [-0.24, 0.26, 0.14, 0.24, M.leafMid],
    [0.24, 0.28, -0.1, 0.25, M.leafMid], [0.08, 0.24, 0.24, 0.22, M.leafDeep],
    [-0.12, 0.48, -0.08, 0.26, M.leafMid], [0.14, 0.52, 0.06, 0.24, M.leafFresh], [0, 0.7, 0, 0.22, M.leafSage],
  ];
  clusters.forEach(([x, y, z, r, mat], idx) => addBlob(sway, r, mat, x, y, z, 370 + idx, 1.12, 0.9, 1.12, 1, 0.15));
  const flowers: [number, number, number][] = [[0.22, 0.42, 0.16], [-0.2, 0.5, 0.12], [0.06, 0.76, 0.12], [-0.14, 0.62, -0.14], [0.24, 0.36, -0.16]];
  flowers.forEach(([fx, fy, fz], i) => addFlowerCluster(sway, fx, fy, fz, M.flowerCream, M.flowerGold, 0.95, 385 + i));
  g.add(sway);
  g.userData.animate = (t: number) => { sway.rotation.z = Math.sin(t * 1.4) * 0.014; };
  return g;
}

function createTreeDecorative(M: MaterialBank): THREE.Group {
  const g = new THREE.Group();
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + 0.4;
    addCyl(g, 0.035, 0.085, 0.38, 6, M.woodBark, Math.cos(a) * 0.12, 0.1, Math.sin(a) * 0.12, Math.sin(a) * 0.75, 0, -Math.cos(a) * 0.75);
  }
  addCyl(g, 0.085, 0.135, 0.85, 7, M.woodBark, 0, 0.42, 0, 0, 0, 0.05);
  addCyl(g, 0.06, 0.085, 0.7, 7, M.woodBark, -0.04, 1.12, 0.02, -0.06, 0, -0.08);
  addCyl(g, 0.032, 0.058, 0.68, 6, M.woodBark, 0.22, 1.38, 0.1, 0.22, 0, -0.58);
  addCyl(g, 0.03, 0.055, 0.64, 6, M.woodBark, -0.26, 1.44, -0.08, -0.18, 0, 0.62);
  addCyl(g, 0.028, 0.05, 0.56, 6, M.woodBark, 0.04, 1.46, -0.24, -0.54, 0, -0.08);
  const canopy = new THREE.Group();
  canopy.position.set(0, 1.55, 0);
  const clouds: [number, number, number, number, THREE.Material][] = [
    [0, 0.42, 0, 0.54, M.leafMid], [0.44, 0.14, 0.22, 0.42, M.leafFresh],
    [-0.46, 0.22, -0.12, 0.44, M.leafDeep], [0.08, 0.2, -0.44, 0.4, M.leafMid],
    [-0.18, 0.1, 0.38, 0.36, M.leafSage], [0.24, 0.56, -0.14, 0.35, M.leafSage], [-0.22, 0.58, 0.16, 0.34, M.leafFresh],
  ];
  clouds.forEach(([x, y, z, r, mat], idx) => addBlob(canopy, r, mat, x, y, z, 400 + idx, 1.25, 0.74, 1.18, 1, 0.16));
  const bPos: [number, number, number][] = [[0.45, 0.32, 0.34], [-0.42, 0.38, 0.1], [0.12, 0.72, 0.16], [-0.14, 0.28, 0.46], [0.28, 0.48, -0.32], [-0.28, 0.66, -0.18]];
  bPos.forEach(([bx, by, bz], i) => addFlowerCluster(canopy, bx, by, bz, i % 2 === 0 ? M.flowerRose : M.flowerCream, M.flowerGold, 1.3, 420 + i));
  g.add(canopy);
  g.userData.animate = (t: number) => {
    canopy.rotation.z = Math.sin(t * 1.1) * 0.022;
    canopy.rotation.x = Math.cos(t * 0.85) * 0.015;
  };
  return g;
}

function createTrellisRoses(M: MaterialBank): THREE.Group {
  const g = new THREE.Group();
  addBox(g, 0.96, 0.36, 0.36, M.woodCedar, 0, 0.18, 0, 0, 0, 0, 0.01);
  addBox(g, 1.02, 0.04, 0.42, M.woodWalnut, 0, 0.36, 0, 0, 0, 0, 0.008);
  addBox(g, 0.88, 0.04, 0.28, M.soil, 0, 0.365, 0);
  for (const sx of [-0.44, 0.44]) {
    addBox(g, 0.055, 1.76, 0.055, M.woodWalnut, sx, 1.06, -0.06, 0, 0, 0, 0.007);
    addBlob(g, 0.036, M.woodOak, sx, 1.97, -0.06, 440, 1, 1.2, 1, 1, 0.06);
  }
  addBox(g, 0.96, 0.055, 0.055, M.woodWalnut, 0, 1.92, -0.06, 0, 0, 0, 0.007);
  addBox(g, 0.88, 0.04, 0.04, M.woodWalnut, 0, 0.46, -0.06);
  for (let i = -3; i <= 3; i++) {
    addBox(g, 0.02, 1.15, 0.014, M.woodOak, i * 0.11, 1.18, -0.06, 0, 0, 0.54, 0.002);
    addBox(g, 0.02, 1.15, 0.014, M.woodOak, i * 0.11, 1.18, -0.06, 0, 0, -0.54, 0.002);
  }
  const roses = new THREE.Group();
  const vinePts: [number, number, number][] = [
    [-0.28, 0.5, 0.02], [-0.12, 0.78, 0.01], [0.18, 0.62, 0.03],
    [0.24, 1.02, 0], [-0.24, 1.2, 0.01], [0.02, 1.38, 0.02],
    [0.28, 1.58, 0], [-0.14, 1.72, 0.01], [0.12, 1.84, 0],
  ];
  vinePts.forEach(([vx, vy, vz], idx) => {
    addBlob(roses, 0.11 + (idx % 2) * 0.03, idx % 2 === 0 ? M.leafDeep : M.leafMid, vx, vy, vz, 450 + idx, 1.25, 0.9, 0.72);
    addFlowerCluster(roses, vx + 0.03, vy + 0.03, vz + 0.07, idx % 3 === 0 ? M.flowerCream : M.flowerRose, M.flowerGold, 1.05, 465 + idx);
  });
  g.add(roses);
  g.userData.animate = (t: number) => { roses.rotation.z = Math.sin(t * 1.7) * 0.012; };
  return g;
}

function createBedVegetable(M: MaterialBank): THREE.Group {
  const g = new THREE.Group();
  for (const sx of [-0.78, 0.78]) {
    for (const sz of [-0.46, 0.46]) addBox(g, 0.085, 0.36, 0.085, M.woodWalnut, sx, 0.18, sz, 0, 0, 0, 0.01);
  }
  for (let row = 0; row < 2; row++) {
    const y = 0.095 + row * 0.14;
    addBox(g, 1.54, 0.125, 0.045, row === 0 ? M.woodCedar : M.woodOak, 0, y, 0.46, 0, 0, 0, 0.007);
    addBox(g, 1.54, 0.125, 0.045, row === 0 ? M.woodCedar : M.woodOak, 0, y, -0.46, 0, 0, 0, 0.007);
    addBox(g, 0.045, 0.125, 0.88, M.woodCedar, -0.78, y, 0, 0, 0, 0, 0.007);
    addBox(g, 0.045, 0.125, 0.88, M.woodCedar, 0.78, y, 0, 0, 0, 0, 0.007);
  }
  addBox(g, 1.48, 0.24, 0.84, M.soil, 0, 0.14, 0, 0, 0, 0, 0.015);
  for (const rz of [-0.24, 0, 0.24]) addBox(g, 1.38, 0.055, 0.15, M.soil, 0, 0.275, rz, 0, 0, 0, 0.02);
  for (let i = 0; i < 4; i++) {
    const cx = -0.5 + i * 0.33;
    addBlob(g, 0.088, M.leafSage, cx, 0.34, 0.24, 480 + i, 1.05, 0.82, 1.05);
    addBlob(g, 0.105, M.leafMid, cx, 0.32, 0.24, 485 + i, 1.25, 0.52, 1.2);
  }
  for (let i = 0; i < 5; i++) {
    const cx = -0.52 + i * 0.26;
    addCyl(g, 0.028, 0.018, 0.05, 6, M.veggieOrange, cx, 0.31, 0);
    addBlob(g, 0.06, M.leafFresh, cx, 0.39, 0, 495 + i, 0.9, 1.25, 0.9);
  }
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + 0.4;
    addCyl(g, 0.01, 0.014, 0.78, 5, M.bambooGreen, -0.35 + Math.cos(a) * 0.12, 0.62, -0.24 + Math.sin(a) * 0.1, -Math.sin(a) * 0.24, 0, Math.cos(a) * 0.24);
  }
  addBlob(g, 0.12, M.leafFresh, -0.35, 0.56, -0.24, 505, 1.1, 1.4, 1.0);
  addBlob(g, 0.085, M.veggieOrange, 0.32, 0.35, -0.23, 508, 1.15, 0.82, 1.15);
  addBlob(g, 0.068, M.veggieRed, 0.54, 0.34, -0.22, 509, 1.05, 0.85, 1.05);
  addBlob(g, 0.095, M.leafMid, 0.42, 0.36, -0.26, 510, 1.4, 0.6, 1.1);
  return g;
}

/* ==================== 3. OUTDOOR LIGHTING (6) ==================== */

function createLanternPostWood(M: MaterialBank): THREE.Group {
  const g = new THREE.Group();
  addCyl(g, 0.14, 0.19, 0.18, 6, M.stoneWarm, 0, 0.09, -0.06);
  addBox(g, 0.1, 1.72, 0.1, M.woodWalnut, 0, 1.0, -0.06, 0, 0, 0, 0.012);
  addBox(g, 0.14, 0.055, 0.14, M.woodCedar, 0, 1.88, -0.06, 0, 0, 0, 0.01);
  addBox(g, 0.075, 0.075, 0.54, M.woodWalnut, 0, 1.72, 0.16, 0, 0, 0, 0.009);
  addBox(g, 0.055, 0.055, 0.38, M.woodCedar, 0, 1.54, 0.09, -0.78, 0, 0, 0.007);
  const lan = new THREE.Group();
  lan.position.set(0, 1.68, 0.36);
  g.add(lan);
  addCyl(lan, 0.012, 0.012, 0.14, 6, M.ironDark, 0, -0.07, 0);
  addCyl(lan, 0.02, 0.165, 0.11, 6, M.roofOlive, 0, -0.18, 0);
  addCyl(lan, 0.018, 0.025, 0.05, 6, M.ironDark, 0, -0.12, 0);
  addCyl(lan, 0.088, 0.074, 0.21, 6, M.lanternGlow, 0, -0.33, 0);
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    addBox(lan, 0.018, 0.22, 0.018, M.woodWalnut, Math.cos(a) * 0.095, -0.33, Math.sin(a) * 0.095, 0, -a, 0, 0.002);
  }
  addCyl(lan, 0.105, 0.075, 0.045, 6, M.woodWalnut, 0, -0.45, 0);
  const halo = attachLanternGlow(lan, M, 0, -0.33, 0, 0.95, 1.6);
  g.userData.animate = (t: number) => {
    lan.rotation.z = Math.sin(t * 1.45) * 0.032;
    halo.scale.setScalar(0.95 + Math.sin(t * 4.2) * 0.04);
  };
  return g;
}

function createLanternStoneJP(M: MaterialBank): THREE.Group {
  const g = new THREE.Group();
  addCyl(g, 0.25, 0.3, 0.11, 6, M.stoneWarm, 0, 0.055, 0);
  addCyl(g, 0.2, 0.23, 0.07, 6, M.stoneLight, 0, 0.145, 0);
  addLathe(g, [[0.12, 0.18], [0.095, 0.28], [0.088, 0.48], [0.105, 0.64], [0.125, 0.68]], 6, M.stoneWarm);
  addCyl(g, 0.22, 0.13, 0.1, 6, M.stoneLight, 0, 0.73, 0);
  addCyl(g, 0.24, 0.22, 0.04, 6, M.stoneWarm, 0, 0.8, 0);
  addCyl(g, 0.11, 0.11, 0.22, 6, M.lanternGlow, 0, 0.93, 0);
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    addBox(g, 0.042, 0.23, 0.042, M.stoneWarm, Math.cos(a) * 0.145, 0.93, Math.sin(a) * 0.145, 0, -a, 0, 0.005);
  }
  addLathe(g, [[0.33, 1.04], [0.27, 1.09], [0.18, 1.18], [0.09, 1.25], [0, 1.26]], 6, M.stoneMossy);
  addLathe(g, [[0.06, 1.26], [0.075, 1.3], [0.05, 1.37], [0, 1.43]], 8, M.stoneLight);
  addBlob(g, 0.065, M.moss, 0.16, 1.1, 0.12, 520, 1.4, 0.45, 1.1);
  addBlob(g, 0.055, M.moss, -0.18, 0.1, 0.15, 521, 1.3, 0.45, 1.0);
  attachLanternGlow(g, M, 0, 0.93, 0, 0.85, 1.4);
  return g;
}

function createLanternHanging(M: MaterialBank): THREE.Group {
  const g = new THREE.Group();
  addCyl(g, 0.18, 0.22, 0.08, 8, M.stoneSlate, 0, 0.04, -0.1);
  addCyl(g, 0.024, 0.032, 1.44, 8, M.ironDark, 0, 0.78, -0.1);
  addCyl(g, 0.02, 0.022, 0.24, 7, M.ironDark, 0, 1.56, -0.02, 0.65);
  addCyl(g, 0.018, 0.02, 0.24, 7, M.ironDark, 0, 1.62, 0.16, 1.42);
  addCyl(g, 0.016, 0.018, 0.14, 7, M.ironDark, 0, 1.58, 0.28, 2.35);
  const lan = new THREE.Group();
  lan.position.set(0, 1.53, 0.3);
  g.add(lan);
  addCyl(lan, 0.008, 0.008, 0.14, 5, M.bronzeAged, 0, -0.07, 0);
  addLathe(lan, [[0, -0.12], [0.04, -0.15], [0.11, -0.22], [0.13, -0.24]], 8, M.bronzeAged);
  addCyl(lan, 0.082, 0.068, 0.21, 8, M.lanternGlow, 0, -0.35, 0);
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
    addBox(lan, 0.014, 0.22, 0.014, M.bronzeAged, Math.cos(a) * 0.086, -0.35, Math.sin(a) * 0.086, 0, -a, 0, 0.002);
  }
  addLathe(lan, [[0.085, -0.45], [0.065, -0.49], [0, -0.53]], 8, M.bronzeAged);
  attachLanternGlow(lan, M, 0, -0.35, 0, 0.85, 1.4);
  g.userData.animate = (t: number) => {
    lan.rotation.z = Math.sin(t * 1.65) * 0.048;
    lan.rotation.x = Math.cos(t * 1.25) * 0.025;
  };
  return g;
}

function createLightsString(M: MaterialBank): THREE.Group {
  const g = new THREE.Group();
  const span = 2.1;
  for (const sx of [-span / 2, span / 2]) {
    addBox(g, 0.34, 0.26, 0.34, M.woodCedar, sx, 0.13, 0, 0, 0, 0, 0.01);
    addBox(g, 0.38, 0.038, 0.38, M.woodWalnut, sx, 0.26, 0, 0, 0, 0, 0.008);
    addBox(g, 0.28, 0.04, 0.28, M.soil, sx, 0.265, 0);
    addBlob(g, 0.09, M.leafMid, sx + (sx > 0 ? -0.07 : 0.07), 0.32, 0.07, 540 + (sx > 0 ? 1 : 0), 1.1, 0.7, 1.0);
    addBox(g, 0.085, 1.98, 0.085, M.woodWalnut, sx, 1.12, 0, 0, 0, 0, 0.01);
    addBox(g, 0.12, 0.045, 0.12, M.woodCedar, sx, 2.12, 0, 0, 0, 0, 0.008);
    addBox(g, 0.05, 0.03, 0.05, M.ironDark, sx, 2.02, 0);
  }
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i <= 16; i++) {
    const u = i / 16;
    pts.push(new THREE.Vector3(-span / 2 + u * span, 2.0 - Math.sin(u * Math.PI) * 0.34, 0));
  }
  const curve = new THREE.CatmullRomCurve3(pts);
  g.add(makeMesh(new THREE.TubeGeometry(curve, 20, 0.009, 5, false), M.ironDark));
  const bulbs: THREE.Group[] = [];
  for (let i = 1; i <= 7; i++) {
    const p = curve.getPoint(i / 8);
    const bg = new THREE.Group();
    bg.position.copy(p);
    addCyl(bg, 0.005, 0.005, 0.08, 4, M.ironDark, 0, -0.04, 0);
    addCyl(bg, 0.018, 0.055, 0.032, 8, M.ironDark, 0, -0.085, 0);
    addBlob(bg, 0.036, M.lanternGlow, 0, -0.118, 0, 550 + i, 0.9, 1.15, 0.9, 1, 0.04);
    attachLanternGlow(bg, M, 0, -0.12, 0, 0.44, i === 4 ? 1.7 : 0);
    g.add(bg);
    bulbs.push(bg);
  }
  g.userData.animate = (t: number) => {
    bulbs.forEach((b, idx) => { b.rotation.z = Math.sin(t * 1.9 + idx * 0.6) * 0.055; });
  };
  return g;
}

function createLanternPathway(M: MaterialBank): THREE.Group {
  const g = new THREE.Group();
  addBox(g, 0.22, 0.08, 0.22, M.stoneWarm, 0, 0.04, 0, 0, 0, 0, 0.012);
  addBox(g, 0.11, 0.34, 0.11, M.woodWalnut, 0, 0.24, 0, 0, 0, 0, 0.01);
  addBox(g, 0.18, 0.032, 0.18, M.woodCedar, 0, 0.42, 0, 0, 0, 0, 0.006);
  addBox(g, 0.105, 0.15, 0.105, M.lanternGlow, 0, 0.51, 0, 0, 0, 0, 0.006);
  for (const sx of [-0.072, 0.072]) {
    for (const sz of [-0.072, 0.072]) addBox(g, 0.02, 0.16, 0.02, M.woodWalnut, sx, 0.51, sz, 0, 0, 0, 0.002);
  }
  addCyl(g, 0.025, 0.19, 0.095, 4, M.roofOlive, 0, 0.635, 0, 0, Math.PI / 4);
  addBlob(g, 0.024, M.bronzeAged, 0, 0.695, 0, 560, 1, 1.1, 1, 0, 0.05);
  attachLanternGlow(g, M, 0, 0.51, 0, 0.72, 1.3);
  return g;
}

function createLanternCandle(M: MaterialBank): THREE.Group {
  const g = new THREE.Group();
  addCyl(g, 0.22, 0.25, 0.06, 7, M.stoneMossy, 0, 0.03, 0);
  addBox(g, 0.24, 0.038, 0.24, M.woodWalnut, 0, 0.078, 0, 0, 0, 0, 0.006);
  for (const sx of [-0.098, 0.098]) {
    for (const sz of [-0.098, 0.098]) addBox(g, 0.022, 0.28, 0.022, M.woodWalnut, sx, 0.23, sz, 0, 0, 0, 0.003);
  }
  addCyl(g, 0.048, 0.052, 0.145, 10, M.candleWax, 0, 0.168, 0);
  addCyl(g, 0.054, 0.054, 0.055, 10, M.lanternGlow, 0, 0.225, 0);
  const flame = addBlob(g, 0.032, M.candleFlame, 0, 0.275, 0, 570, 0.8, 1.65, 0.8, 1, 0.06);
  addBox(g, 0.185, 0.26, 0.185, M.glassSoft, 0, 0.23, 0, 0, 0, 0, 0.002);
  addCyl(g, 0.055, 0.18, 0.1, 4, M.ironDark, 0, 0.415, 0, 0, Math.PI / 4);
  addCyl(g, 0.055, 0.055, 0.04, 8, M.bronzeAged, 0, 0.48, 0);
  const ring = makeMesh(new THREE.TorusGeometry(0.042, 0.008, 6, 12), M.bronzeAged);
  ring.position.set(0, 0.535, 0);
  g.add(ring);
  const halo = attachLanternGlow(g, M, 0, 0.26, 0, 0.65, 1.15);
  g.userData.animate = (t: number) => {
    const f = 1 + Math.sin(t * 9.5) * 0.09 + Math.cos(t * 14.3) * 0.05;
    flame.scale.set(0.8, 1.65 * f, 0.8);
    halo.scale.setScalar(0.65 * (0.94 + f * 0.06));
  };
  return g;
}

/* ==================== 4. LANDSCAPE DECORATIONS (11) ==================== */

function createDecorBirdbath(M: MaterialBank): THREE.Group {
  const g = new THREE.Group();
  addLathe(g, [[0, 0], [0.28, 0], [0.27, 0.07], [0.2, 0.11], [0.13, 0.16], [0.105, 0.36], [0.125, 0.56], [0.18, 0.64], [0.35, 0.72], [0.39, 0.77], [0.37, 0.8], [0.32, 0.79], [0.24, 0.74], [0, 0.72]], 10, M.stoneLight);
  const water = addCyl(g, 0.31, 0.26, 0.025, 12, M.waterClear, 0, 0.76, 0);
  addBlob(g, 0.065, M.moss, -0.22, 0.06, 0.15, 580, 1.3, 0.5, 1.1);
  const bird = new THREE.Group();
  bird.position.set(0.28, 0.825, 0.16);
  bird.rotation.y = -2.1;
  addBlob(bird, 0.042, M.flowerBlue, 0, 0.02, 0, 585, 1, 0.85, 1.35, 1, 0.06);
  addBlob(bird, 0.028, M.flowerBlue, 0, 0.055, 0.042, 586, 1, 1, 1, 1, 0.05);
  addCyl(bird, 0.002, 0.009, 0.026, 4, M.flowerGold, 0, 0.052, 0.072, Math.PI / 2);
  addBox(bird, 0.026, 0.01, 0.055, M.ceramicBlue, 0, 0.022, -0.062, 0.28, 0, 0, 0.003);
  g.add(bird);
  g.userData.animate = (t: number) => {
    water.position.y = 0.76 + Math.sin(t * 2.4) * 0.003;
    bird.rotation.x = Math.max(0, Math.sin(t * 1.3)) * 0.14;
  };
  return g;
}

function createDecorFountain(M: MaterialBank): THREE.Group {
  const g = new THREE.Group();
  addLathe(g, [[0, 0], [0.76, 0], [0.78, 0.28], [0.82, 0.31], [0.82, 0.36], [0.7, 0.36], [0.68, 0.32], [0.66, 0.08], [0, 0.08]], 8, M.stoneWarm);
  const poolWater = addCyl(g, 0.68, 0.68, 0.025, 12, M.waterClear, 0, 0.29, 0);
  addLathe(g, [[0.2, 0.08], [0.16, 0.26], [0.13, 0.56], [0.19, 0.68], [0.38, 0.76], [0.4, 0.81], [0.35, 0.81], [0.28, 0.75], [0.1, 0.74]], 10, M.stoneLight);
  addCyl(g, 0.33, 0.3, 0.02, 10, M.waterClear, 0, 0.78, 0);
  addLathe(g, [[0.09, 0.78], [0.07, 0.92], [0.04, 1.04], [0.065, 1.08], [0.03, 1.15]], 8, M.bronzeAged);
  const drops: { mesh: THREE.Mesh; a: number; phase: number; tier: number }[] = [];
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    const d = addBlob(g, 0.024, M.waterClear, Math.cos(a) * 0.14, 0.95, Math.sin(a) * 0.14, 600 + i, 0.75, 1.4, 0.75, 0, 0.08);
    drops.push({ mesh: d, a, phase: i * 0.78, tier: i % 2 });
  }
  g.userData.animate = (t: number) => {
    poolWater.position.y = 0.29 + Math.sin(t * 3.1) * 0.004;
    drops.forEach((d) => {
      const u = (t * 1.45 + d.phase) % 1;
      if (d.tier === 0) {
        const r = 0.04 + u * 0.24;
        d.mesh.position.set(Math.cos(d.a) * r, 1.14 + Math.sin(u * Math.PI) * 0.14 - u * u * 0.38, Math.sin(d.a) * r);
      } else {
        const r = 0.37 + u * 0.16;
        d.mesh.position.set(Math.cos(d.a) * r, 0.78 - u * u * 0.49, Math.sin(d.a) * r);
      }
      const s = 0.7 + Math.sin(u * Math.PI) * 0.5;
      d.mesh.scale.set(0.75 * s, 1.4 * s, 0.75 * s);
    });
  };
  return g;
}

function createDecorWishingWell(M: MaterialBank): THREE.Group {
  const g = new THREE.Group();
  for (let row = 0; row < 3; row++) {
    const count = 10;
    const y = 0.11 + row * 0.19;
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2 + (row % 2) * 0.31;
      const mat = (i + row) % 4 === 0 ? M.stoneMossy : (i + row) % 2 === 0 ? M.stoneWarm : M.stoneLight;
      addBox(g, 0.27, 0.17, 0.16, mat, Math.cos(a) * 0.48, y, Math.sin(a) * 0.48, 0, -a + Math.PI / 2, 0, 0.018);
    }
  }
  addLathe(g, [[0.4, 0.44], [0.4, 0.655], [0.6, 0.655], [0.6, 0.585], [0.43, 0.585], [0.43, 0.44]], 12, M.stoneLight);
  addCyl(g, 0.41, 0.41, 0.04, 12, M.waterClear, 0, 0.46, 0);
  for (const sx of [-0.5, 0.5]) {
    addBox(g, 0.095, 1.06, 0.095, M.woodWalnut, sx, 1.16, 0, 0, 0, 0, 0.01);
    addBox(g, 0.06, 0.28, 0.06, M.woodCedar, sx * 0.8, 1.52, 0, 0, 0, sx > 0 ? 0.72 : -0.72);
  }
  addCyl(g, 0.055, 0.055, 1.04, 8, M.woodOak, 0, 1.18, 0, 0, 0, Math.PI / 2);
  addCyl(g, 0.068, 0.068, 0.28, 8, M.rope, 0, 1.18, 0, 0, 0, Math.PI / 2);
  addBox(g, 0.03, 0.18, 0.03, M.ironDark, 0.6, 1.12, 0.04);
  addBox(g, 0.12, 0.03, 0.03, M.woodCedar, 0.66, 1.04, 0.04);
  const bkt = new THREE.Group();
  bkt.position.set(0, 1.18, 0);
  addCyl(bkt, 0.01, 0.01, 0.34, 5, M.rope, 0, -0.17, 0);
  addCyl(bkt, 0.105, 0.082, 0.17, 9, M.woodCedar, 0, -0.42, 0);
  addCyl(bkt, 0.104, 0.104, 0.018, 9, M.ironDark, 0, -0.36, 0);
  addCyl(bkt, 0.088, 0.088, 0.018, 9, M.ironDark, 0, -0.47, 0);
  g.add(bkt);
  addPitchedRoof(g, M, 1.18, 0.96, 0.44, 0.16, M.roofOlive, 1.62, 0);
  g.userData.animate = (t: number) => { bkt.rotation.z = Math.sin(t * 1.2) * 0.04; };
  return g;
}

function createDecorBirdhouse(M: MaterialBank): THREE.Group {
  const g = new THREE.Group();
  addCyl(g, 0.14, 0.18, 0.1, 6, M.stoneWarm, 0, 0.05, 0);
  addBox(g, 0.08, 1.38, 0.08, M.woodWalnut, 0, 0.74, 0, 0, 0, 0, 0.009);
  addBox(g, 0.3, 0.04, 0.3, M.woodCedar, 0, 1.44, 0, 0, 0, 0, 0.008);
  addBox(g, 0.26, 0.26, 0.24, M.fabricCream, 0, 1.59, 0, 0, 0, 0, 0.01);
  for (const sx of [-0.125, 0.125]) {
    for (const sz of [-0.115, 0.115]) addBox(g, 0.025, 0.26, 0.025, M.woodWalnut, sx, 1.59, sz, 0, 0, 0, 0.003);
  }
  addCyl(g, 0.042, 0.042, 0.02, 10, M.ironDark, 0, 1.61, 0.118, Math.PI / 2);
  addCyl(g, 0.01, 0.01, 0.09, 6, M.woodOak, 0, 1.53, 0.155, Math.PI / 2);
  addPitchedRoof(g, M, 0.28, 0.26, 0.14, 0.07, M.roofOlive, 1.71, 0);
  for (let i = 0; i < 4; i++) {
    const a = i * 1.4;
    addBlob(g, 0.055, i % 2 === 0 ? M.leafFresh : M.leafMid, Math.cos(a) * 0.06, 0.25 + i * 0.28, Math.sin(a) * 0.06, 620 + i, 1.1, 0.85, 1.1);
  }
  return g;
}

function createDecorWindchimes(M: MaterialBank): THREE.Group {
  const g = new THREE.Group();
  for (const sx of [-0.36, 0.36]) {
    addBox(g, 0.14, 0.08, 0.26, M.stoneWarm, sx, 0.04, 0, 0, 0, 0, 0.012);
    addBox(g, 0.065, 1.66, 0.065, M.woodWalnut, sx, 0.88, 0, 0, 0, 0, 0.008);
    addBox(g, 0.22, 0.045, 0.045, M.woodCedar, sx * 0.72, 1.56, 0, 0, 0, sx > 0 ? 0.78 : -0.78);
  }
  addBox(g, 0.94, 0.075, 0.075, M.woodWalnut, 0, 1.72, 0, 0, 0, 0, 0.01);
  addBox(g, 1.02, 0.032, 0.11, M.woodCedar, 0, 1.77, 0, 0, 0, 0, 0.007);
  const chimeG = new THREE.Group();
  chimeG.position.set(0, 1.69, 0);
  g.add(chimeG);
  addCyl(chimeG, 0.007, 0.007, 0.14, 5, M.rope, 0, -0.07, 0);
  addCyl(chimeG, 0.105, 0.105, 0.026, 12, M.woodOak, 0, -0.15, 0);
  const tubes: THREE.Group[] = [];
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2;
    const len = 0.28 + i * 0.042;
    const tg = new THREE.Group();
    tg.position.set(Math.cos(a) * 0.078, -0.16, Math.sin(a) * 0.078);
    addCyl(tg, 0.011, 0.011, len, 7, M.bronzeAged, 0, -len / 2 - 0.04, 0);
    chimeG.add(tg);
    tubes.push(tg);
  }
  const sail = new THREE.Group();
  sail.position.set(0, -0.16, 0);
  addCyl(sail, 0.005, 0.005, 0.56, 4, M.rope, 0, -0.28, 0);
  addCyl(sail, 0.032, 0.032, 0.022, 8, M.woodWalnut, 0, -0.34, 0);
  addBlob(sail, 0.055, M.ceramicBlue, 0, -0.6, 0, 630, 0.35, 1.25, 0.85, 1, 0.05);
  addCyl(sail, 0.005, 0.045, 0.055, 4, M.ceramicBlue, 0, -0.68, 0);
  chimeG.add(sail);
  g.userData.animate = (t: number) => {
    chimeG.rotation.z = Math.sin(t * 1.6) * 0.06;
    sail.rotation.y = Math.sin(t * 1.1) * 0.5;
    tubes.forEach((tb, i) => { tb.rotation.z = Math.sin(t * 2.4 + i) * 0.05; });
  };
  return g;
}

function createDecorGardenSign(M: MaterialBank): THREE.Group {
  const g = new THREE.Group();
  addBox(g, 0.085, 1.32, 0.085, M.woodWalnut, 0, 0.66, 0, 0, 0, 0.02, 0.01);
  addBox(g, 0.62, 0.28, 0.038, M.woodOak, 0.04, 1.02, 0.05, 0, 0, -0.02, 0.008);
  addBox(g, 0.56, 0.22, 0.016, M.fabricCream, 0.04, 1.02, 0.068, 0, 0, -0.02, 0.004);
  addBox(g, 0.3, 0.022, 0.01, M.woodWalnut, 0.11, 1.06, 0.078, 0, 0, -0.02, 0.002);
  addBox(g, 0.22, 0.018, 0.01, M.woodCedar, 0.08, 0.99, 0.078, 0, 0, -0.02, 0.002);
  addBlob(g, 0.04, M.ceramicBlue, -0.14, 1.02, 0.078, 640, 1.25, 0.72, 0.35, 1, 0.04);
  addBox(g, 0.42, 0.11, 0.032, M.woodCedar, -0.12, 0.76, -0.045, 0, 0.25, 0.03, 0.006);
  addPitchedRoof(g, M, 0.24, 0.2, 0.09, 0.04, M.roofOlive, 1.28, 0.01);
  addBlob(g, 0.085, M.stoneWarm, -0.1, 0.045, 0.08, 645, 1.3, 0.55, 1.1);
  addBlob(g, 0.075, M.leafMid, 0.11, 0.06, 0.07, 646, 1.2, 0.8, 1.0);
  addFlowerCluster(g, 0.12, 0.12, 0.09, M.flowerGold, M.flowerCream, 0.85, 647);
  return g;
}

function createDecorSteppingStones(M: MaterialBank): THREE.Group {
  const g = new THREE.Group();
  const stones: [number, number, number, number, number, number, THREE.Material][] = [
    [-0.42, -0.26, 0.24, 0.18, 0.055, 0.3, M.stoneWarm],
    [0.02, -0.12, 0.28, 0.22, 0.06, -0.2, M.stoneLight],
    [0.44, 0.04, 0.22, 0.17, 0.052, 0.5, M.stoneMossy],
    [-0.18, 0.26, 0.25, 0.19, 0.056, -0.4, M.stoneLight],
    [0.26, 0.34, 0.19, 0.15, 0.048, 0.2, M.stoneWarm],
  ];
  stones.forEach(([x, z, rx, rz, h, rot, mat]) => {
    const sg = new THREE.CylinderGeometry(rx * 0.92, rx, h, 7);
    sg.scale(1, 1, rz / rx);
    const m = makeMesh(sg, mat);
    m.position.set(x, h / 2, z);
    m.rotation.y = rot;
    g.add(m);
  });
  addBlob(g, 0.06, M.moss, -0.2, 0.025, -0.02, 660, 1.4, 0.42, 1.1);
  addBlob(g, 0.055, M.moss, 0.22, 0.025, 0.14, 661, 1.3, 0.4, 1.2);
  addBlob(g, 0.05, M.leafFresh, 0.04, 0.03, 0.24, 662, 1.2, 0.55, 1.0);
  addFlowerCluster(g, 0.04, 0.065, 0.24, M.flowerCream, M.flowerGold, 0.7, 663);
  return g;
}

function createDecorWoodenFence(M: MaterialBank): THREE.Group {
  const g = new THREE.Group();
  for (const sx of [-0.74, 0.74]) {
    addBox(g, 0.105, 0.76, 0.105, M.woodWalnut, sx, 0.38, 0, 0, 0, 0, 0.012);
    addCyl(g, 0.015, 0.088, 0.075, 4, M.woodCedar, sx, 0.795, 0, 0, Math.PI / 4);
  }
  addBox(g, 1.44, 0.062, 0.042, M.woodWalnut, 0, 0.58, -0.01, 0, 0, 0, 0.006);
  addBox(g, 1.44, 0.062, 0.042, M.woodWalnut, 0, 0.24, -0.01, 0, 0, 0, 0.006);
  const offsets = [0.01, -0.015, 0.02, 0, -0.01, 0.018, -0.008];
  for (let i = 0; i < 7; i++) {
    const h = 0.64 + offsets[i];
    addBox(g, 0.092, h, 0.026, i % 2 === 0 ? M.woodCedar : M.woodOak, -0.54 + i * 0.18, h / 2 + 0.04, 0.024, 0, 0, offsets[i] * 0.4, 0.006);
  }
  addBlob(g, 0.075, M.leafMid, -0.7, 0.05, 0.09, 670, 1.2, 0.8, 1.0);
  addBlob(g, 0.06, M.stoneWarm, 0.72, 0.04, -0.08, 671, 1.2, 0.6, 1.0);
  return g;
}

function createDecorGardenArch(M: MaterialBank): THREE.Group {
  const g = new THREE.Group();
  const halfW = 0.82;
  const legH = 1.62;
  for (const sx of [-halfW, halfW]) {
    for (const sz of [-0.26, 0.26]) {
      addBox(g, 0.075, legH, 0.075, M.woodWalnut, sx, legH / 2, sz, 0, 0, 0, 0.009);
      addBox(g, 0.13, 0.07, 0.13, M.stoneWarm, sx, 0.035, sz, 0, 0, 0, 0.01);
    }
    for (let r = 0; r < 5; r++) addBox(g, 0.035, 0.035, 0.52, M.woodCedar, sx, 0.28 + r * 0.3, 0);
    addBox(g, 0.025, 0.95, 0.025, M.woodOak, sx, 0.85, 0, 0.48);
    addBox(g, 0.025, 0.95, 0.025, M.woodOak, sx, 0.85, 0, -0.48);
  }
  const segs = 8;
  for (let i = 0; i < segs; i++) {
    const am = ((i + 0.5) / segs) * Math.PI;
    const x = Math.cos(am) * halfW;
    const y = legH + Math.sin(am) * halfW * 0.85;
    const segLen = (Math.PI * halfW) / segs + 0.04;
    for (const sz of [-0.26, 0.26]) addBox(g, segLen, 0.068, 0.068, M.woodWalnut, x, y, sz, 0, 0, am - Math.PI / 2, 0.008);
    addBox(g, 0.05, 0.05, 0.66, M.woodCedar, x, y + 0.04, 0, 0, 0, am - Math.PI / 2, 0.006);
  }
  const fol = new THREE.Group();
  const bloomMats = [M.flowerRose, M.flowerCream, M.flowerBlue, M.flowerLilac];
  for (let i = 0; i <= 10; i++) {
    const a = (i / 10) * Math.PI;
    const x = Math.cos(a) * (halfW + 0.04);
    const y = legH - 0.15 + Math.sin(a) * (halfW * 0.92 + 0.14);
    const z = ((i % 2) - 0.5) * 0.36;
    addBlob(fol, 0.15 + (i % 3) * 0.03, i % 2 === 0 ? M.leafMid : M.leafFresh, x, y, z, 690 + i, 1.25, 0.88, 1.15);
    addFlowerCluster(fol, x * 1.04, y + 0.06, z + 0.1, bloomMats[i % bloomMats.length], M.flowerGold, 1.15, 705 + i);
  }
  for (const sx of [-halfW, halfW]) {
    addBlob(fol, 0.14, M.leafDeep, sx, 0.65, 0.12, 720 + (sx > 0 ? 1 : 0), 1.0, 1.3, 1.1);
    addBlob(fol, 0.13, M.leafSage, sx, 1.22, -0.1, 722 + (sx > 0 ? 1 : 0), 1.1, 1.2, 1.1);
  }
  g.add(fol);
  g.userData.animate = (t: number) => { fol.rotation.z = Math.sin(t * 1.3) * 0.01; };
  return g;
}

function createDecorRockCluster(M: MaterialBank): THREE.Group {
  const g = new THREE.Group();
  addBlob(g, 0.34, M.stoneWarm, -0.12, 0.22, -0.08, 730, 1.15, 0.88, 1.05, 1, 0.22);
  addBlob(g, 0.24, M.stoneMossy, 0.26, 0.15, 0.04, 731, 1.2, 0.76, 1.1, 1, 0.2);
  addBlob(g, 0.19, M.stoneLight, -0.34, 0.11, 0.2, 732, 1.25, 0.68, 1.05, 1, 0.18);
  addBlob(g, 0.15, M.stoneSlate, 0.1, 0.08, 0.28, 733, 1.35, 0.58, 1.0, 1, 0.18);
  addBlob(g, 0.12, M.stoneWarm, 0.34, 0.06, -0.22, 734, 1.2, 0.55, 1.15, 1, 0.16);
  addBlob(g, 0.11, M.moss, -0.08, 0.42, -0.05, 738, 1.4, 0.42, 1.2);
  addBlob(g, 0.09, M.moss, 0.22, 0.27, 0.02, 739, 1.3, 0.38, 1.1);
  for (let i = 0; i < 5; i++) {
    const a = -0.7 + i * 0.38;
    addBox(g, 0.06, 0.012, 0.26, i % 2 === 0 ? M.leafFresh : M.leafMid, 0.04 + Math.sin(a) * 0.12, 0.16 + i * 0.015, 0.14 + Math.cos(a) * 0.06, -0.55, a, 0, 0.003);
  }
  return g;
}

function createDecorStoneOrnament(M: MaterialBank): THREE.Group {
  const g = new THREE.Group();
  addBox(g, 0.46, 0.11, 0.46, M.stoneWarm, 0, 0.055, 0, 0, 0, 0, 0.016);
  addBox(g, 0.36, 0.28, 0.36, M.stoneLight, 0, 0.24, 0, 0, 0, 0, 0.018);
  addBox(g, 0.42, 0.07, 0.42, M.stoneMossy, 0, 0.4, 0, 0, 0, 0, 0.014);
  const sc = new THREE.Group();
  sc.position.set(0, 0.44, 0);
  addBlob(sc, 0.15, M.stoneLight, 0, 0.14, 0.02, 750, 0.85, 1.05, 1.35, 1, 0.12);
  addBlob(sc, 0.11, M.stoneMossy, 0, 0.25, -0.06, 751, 0.72, 1.15, 0.95, 1, 0.12);
  addBox(sc, 0.036, 0.12, 0.14, M.stoneWarm, 0, 0.28, 0.02, -0.3, 0, 0, 0.008);
  addBox(sc, 0.13, 0.14, 0.036, M.stoneLight, 0, 0.34, -0.14, 0.35, 0, 0, 0.008);
  addBox(sc, 0.1, 0.03, 0.09, M.stoneWarm, -0.12, 0.1, 0.08, 0.2, 0.3, -0.4, 0.006);
  addBox(sc, 0.1, 0.03, 0.09, M.stoneWarm, 0.12, 0.1, 0.08, 0.2, -0.3, 0.4, 0.006);
  g.add(sc);
  addBlob(g, 0.09, M.moss, -0.12, 0.44, 0.12, 755, 1.4, 0.45, 1.1);
  addBlob(g, 0.075, M.moss, 0.14, 0.12, 0.18, 756, 1.3, 0.45, 1.2);
  addBlob(g, 0.065, M.moss, 0.02, 0.72, -0.04, 757, 1.2, 0.42, 1.1);
  return g;
}

/* ==================== 5. OUTDOOR EVERYDAY PROPS (9) ==================== */

function createPropWateringCan(M: MaterialBank): THREE.Group {
  const g = new THREE.Group();
  addLathe(g, [[0, 0], [0.14, 0], [0.145, 0.02], [0.135, 0.25], [0.142, 0.27], [0.125, 0.27]], 14, M.galvanized);
  addCyl(g, 0.138, 0.138, 0.025, 14, M.bronzeAged, 0, 0.06, 0);
  addCyl(g, 0.136, 0.136, 0.022, 14, M.bronzeAged, 0, 0.24, 0);
  addBox(g, 0.24, 0.015, 0.13, M.galvanized, 0, 0.265, -0.05, 0, 0, 0, 0.004);
  addCyl(g, 0.016, 0.036, 0.34, 8, M.galvanized, 0, 0.18, 0.21, 0.88);
  addCyl(g, 0.058, 0.018, 0.065, 10, M.bronzeAged, 0, 0.3, 0.35, 0.88);
  const rearH = makeMesh(new THREE.TorusGeometry(0.105, 0.013, 6, 14, Math.PI * 1.15), M.galvanized);
  rearH.position.set(0, 0.15, -0.12);
  rearH.rotation.y = Math.PI / 2;
  rearH.rotation.z = -Math.PI * 0.55;
  g.add(rearH);
  const topH = makeMesh(new THREE.TorusGeometry(0.12, 0.012, 6, 14, Math.PI), M.bronzeAged);
  topH.position.set(0, 0.26, 0);
  g.add(topH);
  return g;
}

function createPropToolRack(M: MaterialBank): THREE.Group {
  const g = new THREE.Group();
  for (const sx of [-0.42, 0.42]) {
    addBox(g, 0.055, 0.96, 0.055, M.woodWalnut, sx, 0.46, 0.14, -0.18, 0, 0, 0.008);
    addBox(g, 0.055, 0.96, 0.055, M.woodWalnut, sx, 0.46, -0.14, 0.18, 0, 0, 0.008);
    addBox(g, 0.045, 0.045, 0.4, M.woodCedar, sx, 0.18, 0);
  }
  addBox(g, 0.96, 0.075, 0.14, M.woodCedar, 0, 0.9, 0, 0, 0, 0, 0.009);
  addBox(g, 0.86, 0.032, 0.34, M.woodOak, 0, 0.2, 0, 0, 0, 0, 0.006);
  addCyl(g, 0.016, 0.016, 0.92, 7, M.woodOak, -0.24, 0.68, 0.02, 0.05);
  addBox(g, 0.11, 0.026, 0.026, M.woodWalnut, -0.24, 1.15, 0.04);
  addBox(g, 0.16, 0.22, 0.018, M.ironDark, -0.24, 0.15, 0, 0.05, 0, 0, 0.005);
  addCyl(g, 0.015, 0.015, 1.04, 7, M.woodCedar, 0, 0.66, -0.02, -0.04);
  addBox(g, 0.24, 0.028, 0.026, M.ironDark, 0, 0.16, 0, 0, 0, 0, 0.004);
  for (let i = -2; i <= 2; i++) addBox(g, 0.014, 0.09, 0.014, M.ironDark, i * 0.052, 0.12, 0.02, 0.25, 0, 0, 0.002);
  addCyl(g, 0.014, 0.014, 0.86, 7, M.woodOak, 0.24, 0.64, 0.02, 0.06);
  addBox(g, 0.12, 0.024, 0.022, M.copperMuted, 0.24, 0.22, 0);
  for (let i = -1; i <= 1; i++) addBox(g, 0.014, 0.13, 0.014, M.copperMuted, 0.24 + i * 0.045, 0.15, 0);
  addCyl(g, 0.055, 0.055, 0.095, 10, M.rope, 0.3, 0.26, 0.09);
  addCyl(g, 0.062, 0.045, 0.1, 10, M.terracotta, -0.3, 0.265, 0.08);
  return g;
}

function createPropStorageCrate(M: MaterialBank): THREE.Group {
  const g = new THREE.Group();
  addBox(g, 0.66, 0.032, 0.46, M.woodWalnut, 0, 0.018, 0, 0, 0, 0, 0.005);
  for (const sx of [-0.31, 0.31]) {
    for (const sz of [-0.21, 0.21]) addBox(g, 0.045, 0.38, 0.045, M.woodWalnut, sx, 0.2, sz, 0, 0, 0, 0.006);
  }
  for (let row = 0; row < 3; row++) {
    const y = 0.09 + row * 0.115;
    const mat = row === 1 ? M.woodOak : M.woodCedar;
    addBox(g, 0.68, 0.086, 0.022, mat, 0, y, 0.225, 0, 0, 0, 0.004);
    addBox(g, 0.68, 0.086, 0.022, mat, 0, y, -0.225, 0, 0, 0, 0.004);
    addBox(g, 0.022, 0.086, 0.44, mat, -0.33, y, 0, 0, 0, 0, 0.004);
    addBox(g, 0.022, 0.086, 0.44, mat, 0.33, y, 0, 0, 0, 0, 0.004);
  }
  addBox(g, 0.58, 0.14, 0.38, M.straw, 0, 0.12, 0, 0, 0, 0, 0.02);
  addBlob(g, 0.095, M.veggieOrange, -0.14, 0.24, 0.04, 770, 1.15, 0.85, 1.12);
  addBlob(g, 0.072, M.veggieRed, 0.12, 0.23, -0.05, 771, 1.05, 0.92, 1.05);
  addBlob(g, 0.068, M.veggieRed, 0.22, 0.22, 0.07, 772, 1.02, 0.95, 1.02);
  addBlob(g, 0.075, M.leafFresh, 0.02, 0.24, 0.09, 773, 1.15, 0.82, 1.05);
  addBlob(g, 0.064, M.flowerGold, -0.02, 0.23, -0.09, 774, 1.0, 0.92, 1.0);
  return g;
}

function createPropHarvestBasket(M: MaterialBank): THREE.Group {
  const g = new THREE.Group();
  addLathe(g, [[0, 0], [0.16, 0], [0.22, 0.12], [0.26, 0.25], [0.275, 0.27], [0.245, 0.28], [0.23, 0.25], [0.19, 0.05], [0, 0.05]], 14, M.wicker);
  const rim = makeMesh(new THREE.TorusGeometry(0.26, 0.022, 6, 16), M.woodOak);
  rim.rotation.x = Math.PI / 2;
  rim.position.y = 0.265;
  g.add(rim);
  const handle = makeMesh(new THREE.TorusGeometry(0.24, 0.018, 6, 16, Math.PI), M.wicker);
  handle.position.y = 0.26;
  g.add(handle);
  addBlob(g, 0.16, M.straw, 0, 0.21, 0, 780, 1.1, 0.45, 1.1);
  addBlob(g, 0.085, M.leafFresh, -0.09, 0.29, -0.05, 781, 1.25, 0.9, 1.1);
  addBlob(g, 0.075, M.leafSage, 0.1, 0.28, 0.04, 782, 1.2, 0.85, 1.0);
  addBlob(g, 0.062, M.veggieRed, 0.02, 0.29, 0.09, 783, 1.05, 0.9, 1.05);
  addCyl(g, 0.026, 0.008, 0.16, 6, M.veggieOrange, -0.1, 0.3, 0.09, 0.65, 0.3, -0.4);
  addCyl(g, 0.024, 0.008, 0.15, 6, M.veggieOrange, -0.04, 0.31, 0.11, 0.72, -0.1, -0.2);
  addFlowerCluster(g, 0.12, 0.34, -0.06, M.flowerLav, M.flowerLilac, 0.9, 785);
  return g;
}

function createPropFirewoodStack(M: MaterialBank): THREE.Group {
  const g = new THREE.Group();
  addBox(g, 1.18, 0.06, 0.56, M.woodWalnut, 0, 0.06, 0, 0, 0, 0, 0.008);
  for (const sx of [-0.56, 0.56]) {
    addBox(g, 0.075, 1.12, 0.075, M.woodWalnut, sx, 0.58, 0.22, 0, 0, 0, 0.009);
    addBox(g, 0.075, 0.98, 0.075, M.woodWalnut, sx, 0.51, -0.22, 0, 0, 0, 0.009);
    for (let r = 0; r < 3; r++) addBox(g, 0.028, 0.09, 0.44, M.woodCedar, sx, 0.26 + r * 0.26, 0);
  }
  addBox(g, 1.38, 0.048, 0.78, M.roofOlive, 0, 1.09, 0, -0.24, 0, 0, 0.008);
  addBox(g, 1.34, 0.04, 0.06, M.woodWalnut, 0, 1.16, 0.32, 0, 0, 0, 0.006);
  const rand = mulberry32(801);
  for (let row = 0; row < 5; row++) {
    const cols = row % 2 === 0 ? 7 : 6;
    const y = 0.16 + row * 0.132;
    const startX = -((cols - 1) * 0.142) / 2;
    for (let c = 0; c < cols; c++) {
      const r = 0.056 + rand() * 0.015;
      const x = startX + c * 0.142 + (rand() - 0.5) * 0.015;
      const zOff = (rand() - 0.5) * 0.04;
      addCyl(g, r, r, 0.46, 7, M.woodBark, x, y, zOff, Math.PI / 2, 0, (rand() - 0.5) * 0.08);
      addCyl(g, r * 0.84, r * 0.84, 0.468, 7, M.woodCut, x, y, zOff, Math.PI / 2);
    }
  }
  return g;
}

function createPropTeaSetTable(M: MaterialBank): THREE.Group {
  const g = new THREE.Group();
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
    addBox(g, 0.046, 0.71, 0.046, M.woodWalnut, Math.cos(a) * 0.24, 0.34, Math.sin(a) * 0.24, Math.sin(a) * 0.14, 0, -Math.cos(a) * 0.14, 0.006);
  }
  addCyl(g, 0.2, 0.2, 0.025, 10, M.woodCedar, 0, 0.26, 0);
  addCyl(g, 0.42, 0.4, 0.036, 16, M.woodOak, 0, 0.695, 0);
  addBox(g, 0.26, 0.012, 0.84, M.fabricCream, 0, 0.716, 0, 0, 0.25, 0, 0.004);
  const tp = new THREE.Group();
  tp.position.set(-0.08, 0.72, -0.06);
  addLathe(tp, [[0, 0], [0.055, 0], [0.095, 0.055], [0.092, 0.11], [0.055, 0.145], [0.062, 0.155], [0, 0.165]], 12, M.ceramicBlue);
  addBlob(tp, 0.018, M.ceramicCream, 0, 0.175, 0, 820, 1, 0.9, 1, 0, 0.04);
  addCyl(tp, 0.01, 0.02, 0.085, 6, M.ceramicBlue, 0.085, 0.095, 0, 0, 0, -0.85);
  const tpH = makeMesh(new THREE.TorusGeometry(0.048, 0.01, 5, 10, Math.PI * 1.2), M.ceramicBlue);
  tpH.position.set(-0.085, 0.085, 0);
  tpH.rotation.z = Math.PI * 0.4;
  tp.add(tpH);
  g.add(tp);
  for (const [cx, cz] of [[0.14, 0.11], [-0.12, 0.18]]) {
    addCyl(g, 0.062, 0.042, 0.012, 10, M.ceramicCream, cx, 0.726, cz);
    addLathe(g, [[0, 0.73], [0.028, 0.73], [0.042, 0.775], [0.044, 0.79], [0.036, 0.79]], 10, M.ceramicSage, cx, 0, cz);
  }
  addCyl(g, 0.095, 0.072, 0.014, 12, M.ceramicCream, 0.14, 0.726, -0.12);
  addBlob(g, 0.034, M.woodOak, 0.115, 0.752, -0.11, 825, 1.1, 0.65, 1.0);
  addBlob(g, 0.032, M.clayPale, 0.168, 0.75, -0.14, 826, 1.05, 0.65, 1.0);
  return g;
}

function createPropWheelbarrow(M: MaterialBank): THREE.Group {
  const g = new THREE.Group();
  for (const sx of [-0.21, 0.21]) {
    addBox(g, 0.045, 0.048, 1.48, M.woodWalnut, sx, 0.34, -0.02, -0.14, 0, 0, 0.007);
    addBox(g, 0.044, 0.34, 0.048, M.woodWalnut, sx, 0.17, -0.34, 0.08, 0, 0, 0.006);
  }
  addBox(g, 0.44, 0.04, 0.04, M.woodWalnut, 0, 0.18, -0.34);
  const tray = new THREE.Group();
  tray.position.set(0, 0.44, -0.02);
  tray.rotation.x = -0.08;
  addBox(tray, 0.5, 0.032, 0.66, M.woodCedar, 0, 0, 0, 0, 0, 0, 0.006);
  addBox(tray, 0.032, 0.24, 0.72, M.woodOak, -0.29, 0.12, 0, 0, 0, 0.3, 0.006);
  addBox(tray, 0.032, 0.24, 0.72, M.woodOak, 0.29, 0.12, 0, 0, 0, -0.3, 0.006);
  addBox(tray, 0.62, 0.24, 0.032, M.woodCedar, 0, 0.12, 0.37, 0.26, 0, 0, 0.006);
  addBox(tray, 0.56, 0.22, 0.032, M.woodCedar, 0, 0.11, -0.34, -0.18, 0, 0, 0.006);
  addBlob(tray, 0.24, M.soil, 0, 0.14, 0.02, 840, 1.15, 0.62, 1.3, 1, 0.14);
  addBox(tray, 0.055, 0.015, 0.12, M.ironDark, 0.1, 0.26, 0.08, 0.45, 0.3);
  addCyl(tray, 0.012, 0.012, 0.11, 6, M.woodOak, 0.13, 0.3, -0.01, 1.15, 0, -0.3);
  g.add(tray);
  const wh = new THREE.Group();
  wh.position.set(0, 0.21, 0.64);
  const rim = makeMesh(new THREE.TorusGeometry(0.195, 0.022, 7, 16), M.ironDark);
  rim.rotation.y = Math.PI / 2;
  wh.add(rim);
  const woodRim = makeMesh(new THREE.TorusGeometry(0.175, 0.018, 6, 16), M.woodCedar);
  woodRim.rotation.y = Math.PI / 2;
  wh.add(woodRim);
  addCyl(wh, 0.045, 0.045, 0.08, 8, M.woodWalnut, 0, 0, 0, 0, 0, Math.PI / 2);
  for (let i = 0; i < 4; i++) addBox(wh, 0.022, 0.35, 0.022, M.woodOak, 0, 0, 0, (i / 4) * Math.PI, 0, 0, 0.003);
  g.add(wh);
  return g;
}

function createPropWaterBarrel(M: MaterialBank): THREE.Group {
  const g = new THREE.Group();
  addBox(g, 0.56, 0.07, 0.09, M.woodWalnut, 0, 0.035, 0.18, 0, 0, 0, 0.008);
  addBox(g, 0.56, 0.07, 0.09, M.woodWalnut, 0, 0.035, -0.18, 0, 0, 0, 0.008);
  addLathe(g, [[0, 0.07], [0.27, 0.07], [0.33, 0.32], [0.34, 0.48], [0.32, 0.66], [0.285, 0.84], [0.26, 0.84], [0.255, 0.72], [0, 0.72]], 14, M.woodCedar);
  addCyl(g, 0.295, 0.28, 0.032, 14, M.ironDark, 0, 0.16, 0);
  addCyl(g, 0.345, 0.345, 0.035, 14, M.ironDark, 0, 0.46, 0);
  addCyl(g, 0.302, 0.312, 0.032, 14, M.ironDark, 0, 0.74, 0);
  const water = addCyl(g, 0.272, 0.272, 0.02, 14, M.waterClear, 0, 0.77, 0);
  const leaf = addBlob(g, 0.042, M.leafFresh, 0.08, 0.785, 0.04, 860, 1.3, 0.25, 0.8, 0, 0.06);
  addCyl(g, 0.022, 0.026, 0.12, 8, M.bronzeAged, 0, 0.26, 0.35, Math.PI / 2);
  addCyl(g, 0.015, 0.015, 0.06, 6, M.bronzeAged, 0, 0.23, 0.4);
  addBox(g, 0.07, 0.018, 0.018, M.bronzeAged, 0, 0.3, 0.38);
  g.userData.animate = (t: number) => {
    water.position.y = 0.77 + Math.sin(t * 2.1) * 0.003;
    leaf.rotation.y = Math.sin(t * 0.9) * 0.35;
  };
  return g;
}

function createPropScarecrow(M: MaterialBank): THREE.Group {
  const g = new THREE.Group();
  addBlob(g, 0.14, M.stoneWarm, 0, 0.05, 0, 880, 1.25, 0.55, 1.2);
  addCyl(g, 0.032, 0.038, 1.54, 7, M.woodWalnut, 0, 0.77, 0);
  const body = new THREE.Group();
  body.position.set(0, 0.65, 0);
  g.add(body);
  addCyl(body, 0.024, 0.024, 1.04, 7, M.woodWalnut, 0, 0.48, 0, 0, 0, Math.PI / 2);
  addCyl(body, 0.14, 0.22, 0.52, 8, M.fabricBlue, 0, 0.34, 0);
  addCyl(body, 0.062, 0.075, 0.72, 7, M.fabricBlue, 0, 0.48, 0, 0, 0, Math.PI / 2);
  addCyl(body, 0.178, 0.184, 0.042, 10, M.rope, 0, 0.24, 0);
  addBox(body, 0.14, 0.15, 0.025, M.fabricCream, 0.04, 0.19, 0.18, -0.14, 0.2, 0.06, 0.006);
  for (const sx of [-0.42, 0.42]) addCyl(body, 0.055, 0.022, 0.14, 6, M.straw, sx, 0.48, 0, 0, 0, sx > 0 ? -Math.PI / 2 : Math.PI / 2);
  addCyl(body, 0.18, 0.21, 0.11, 9, M.straw, 0, 0.06, 0);
  addBlob(body, 0.135, M.fabricCream, 0, 0.73, 0, 885, 0.98, 1.06, 0.96, 1, 0.06);
  addBlob(body, 0.018, M.woodWalnut, -0.048, 0.75, 0.122, 886, 1, 1, 0.6, 0, 0.04);
  addBlob(body, 0.018, M.woodWalnut, 0.048, 0.75, 0.122, 887, 1, 1, 0.6, 0, 0.04);
  const hat = new THREE.Group();
  hat.position.set(0, 0.85, 0);
  hat.rotation.set(-0.08, 0, 0.12);
  addCyl(hat, 0.28, 0.3, 0.028, 12, M.straw, 0, 0, 0);
  addCyl(hat, 0.08, 0.15, 0.2, 10, M.straw, 0, 0.11, 0);
  addCyl(hat, 0.145, 0.152, 0.035, 10, M.fabricSage, 0, 0.04, 0);
  addFlowerCluster(hat, 0.14, 0.07, 0.06, M.flowerGold, M.flowerCoral, 0.85, 890);
  body.add(hat);
  g.userData.animate = (t: number) => { body.rotation.z = Math.sin(t * 1.35) * 0.032; };
  return g;
}

/* ==================== DISPATCH REGISTRY (ALL 48 ASSETS) ==================== */

/**
 * Uniform physical scale: 52 layout units per 1.0 meter.
 * Matches courtyard grid cells (56 × 48 layout units ≈ 1.0m × 1.0m) so every
 * asset's showroom meter dimensions align 1:1 with its grid cell footprint.
 */
export const UNIFORM_METER_SCALE = 52;

/** Exact grid-cell footprints [cols, rows] derived from showroom dimensions at 52u/m. */
export const OUTDOOR_GRID_FOOTPRINTS: Record<string, [number, number]> = {
  bench_curved: [2, 1],
  table_picnic: [2, 2],
  swing_garden: [2, 2],
  chair_lounge: [1, 2],
  pergola_wooden: [2, 2],
  bed_vegetable: [2, 1],
  string_lights: [2, 1],
  decor_fountain: [2, 2],
  decor_wishing_well: [2, 2],
  decor_wooden_fence: [2, 1],
  decor_garden_arch: [2, 1],
  tree_decorative: [2, 2],
  prop_firewood_stack: [2, 1],
  prop_wheelbarrow: [1, 2],
};

/** Compact 2-cell-wide scale for extra-wide structures so no outdoor asset exceeds 2×2 cells. */
const COMPACT_TWO_CELL_SCALE: Record<string, number> = {
  pergola_wooden: 40,
  swing_garden: 40,
  string_lights: 40,
};

export function outdoorGridFootprint(kind: string, turns = 0): [number, number] {
  const [w, d] = OUTDOOR_GRID_FOOTPRINTS[kind] ?? [1, 1];
  return turns % 2 !== 0 ? [d, w] : [w, d];
}

export function outdoorFootprintCells(kind: string, grid: [number, number], turns = 0): [number, number][] {
  const [w, d] = outdoorGridFootprint(kind, turns);
  const cells: [number, number][] = [];
  for (let dx = 0; dx < w; dx++) {
    for (let dy = 0; dy < d; dy++) {
      cells.push([grid[0] + dx, grid[1] + dy]);
    }
  }
  return cells;
}

const BUILDERS: Record<string, (M: MaterialBank) => THREE.Group> = {
  // 7 existing courtyard free-grid items upgraded seamlessly to handcrafted models
  wooden_bench:         createBenchRustic,
  tea_stool:            createStoolStump,
  herb_planter:         createPlanterHerb,
  bamboo_pot:           createPlantBamboo,
  garden_lantern:       createLanternStoneJP,
  string_lights:        createLightsString,
  stone_ornament:       createDecorStoneOrnament,

  // 41 additional handcrafted outdoor garden assets
  bench_curved:         createBenchCurved,
  chair_garden:         createChairGarden,
  table_tea:            createTableTea,
  table_picnic:         createTablePicnic,
  swing_garden:         createSwingGarden,
  chair_lounge:         createChairLounge,
  pergola_wooden:       createPergolaWooden,

  planter_wooden:       createPlanterWooden,
  plant_wildflowers:    createPlantWildflowers,
  pot_terracotta:       createPotTerracotta,
  pot_ceramic:          createPotCeramic,
  basket_hanging_stand: createBasketHangingStand,
  bush_hydrangea:       createBushHydrangea,
  bush_lavender:        createBushLavender,
  shrub_ornamental:     createShrubOrnamental,
  tree_decorative:      createTreeDecorative,
  trellis_roses:        createTrellisRoses,
  bed_vegetable:        createBedVegetable,

  lantern_post_wood:    createLanternPostWood,
  lantern_hanging:      createLanternHanging,
  lantern_pathway:      createLanternPathway,
  lantern_candle:       createLanternCandle,

  decor_birdbath:       createDecorBirdbath,
  decor_fountain:       createDecorFountain,
  decor_wishing_well:   createDecorWishingWell,
  decor_birdhouse:      createDecorBirdhouse,
  decor_windchimes:     createDecorWindchimes,
  decor_garden_sign:    createDecorGardenSign,
  decor_stepping_stones:createDecorSteppingStones,
  decor_wooden_fence:   createDecorWoodenFence,
  decor_garden_arch:    createDecorGardenArch,
  decor_rock_cluster:   createDecorRockCluster,

  prop_watering_can:    createPropWateringCan,
  prop_tool_rack:       createPropToolRack,
  prop_storage_crate:   createPropStorageCrate,
  prop_harvest_basket:  createPropHarvestBasket,
  prop_firewood_stack:  createPropFirewoodStack,
  prop_tea_set_table:   createPropTeaSetTable,
  prop_wheelbarrow:     createPropWheelbarrow,
  prop_water_barrel:    createPropWaterBarrel,
  prop_scarecrow:       createPropScarecrow,
};

export function isOutdoorGardenKind(kind: string): boolean {
  return Object.prototype.hasOwnProperty.call(BUILDERS, kind);
}

/**
 * Build a freestanding ground-origin outdoor garden asset at uniform
 * physical scale (`UNIFORM_METER_SCALE * unit`, where 1m = 1 courtyard grid cell).
 */
export function buildOutdoorGardenModel(kind: string, unit: number): THREE.Group | null {
  const build = BUILDERS[kind];
  if (!build) return null;
  const M = getMaterials();
  const group = build(M);
  group.name = `outdoor_${kind}`;
  group.scale.setScalar((COMPACT_TWO_CELL_SCALE[kind] ?? UNIFORM_METER_SCALE) * unit);
  return group;
}
