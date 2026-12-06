// Procedural geometry, palettes, seeds and animation from Cottage in Bloom.
import * as T from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { FlowerPotState } from '../types/world';

type XYZ = [number, number, number];
type Species = (typeof species)[FlowerSpecies];
type PlantMaterials = ReturnType<typeof makePlantMaterials>;
type FlowerHead = ReturnType<typeof flowerHead>;
type Petal = { petal: T.Mesh; l: number; w: number } & (
  { bell: true; rank: number; d: number } | { bell?: false; tilt: number }
);
type StemFlower = { model: FlowerHead; x: number; y: number; z: number; size: number; delay: number; connector?: T.Mesh };

const clamp = T.MathUtils.clamp;
const lerp = T.MathUtils.lerp;
const TAU = Math.PI * 2;
const smooth = (min: number, max: number, n: number) => {
  const t = clamp((n - min) / (max - min), 0, 1);
  return t * t * (3 - 2 * t);
};
const seeded = (seed: number) => () => {
  seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
  return seed / 4294967296;
};
const hex = (value: string) => new T.Color(value);
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;

const species = {
  daisy: {
    name:'Oxeye Daisy', color:'#fff3ce', accent:'#e5a520', clay:'#bb6742', edge:'#d58154',
    silhouette:'classic', width:.71, height:.86, size:1.44, spread:.74, stalks:7, leaves:6, pace:1.06,
    greens:['#416933','#66863b','#7c974c'], petals:['#fffbdf','#f5f2d2','#fff9e8'],
    pair:false, shape:'ray', position:[-2.47,1.20], seed:25
  },
  calendula: {
    name:'Calendula', color:'#ffa940', accent:'#d87b23', clay:'#a85539', edge:'#cf7752',
    silhouette:'bowl', width:.84, height:.67, size:1.11, spread:.79, stalks:7, leaves:7, pace:1.12,
    greens:['#597132','#6e883f','#829444'], petals:['#ff9428','#ffc044','#f37a27'],
    pair:false, shape:'ray', position:[-.21,1.60], seed:154
  },
  lavender: {
    name:'Lavender', color:'#ad94d3', accent:'#76559e', clay:'#b78a65', edge:'#dbaf7e',
    silhouette:'urn', width:.69, height:1.08, size:1.86, spread:.64, stalks:10, leaves:7, pace:.91,
    greens:['#596b48','#7c8b63','#8f9b70'], petals:['#a87bc3','#cab0e1','#805b9d'],
    pair:true, shape:'needle', position:[-2.19,-1.27], seed:53
  },
  forget: {
    name:'Forget-me-not', color:'#94c4f2', accent:'#f4d779', clay:'#9c765b', edge:'#c59b76',
    silhouette:'banded', width:.70, height:.64, size:1.05, spread:.70, stalks:8, leaves:6, pace:1.02,
    greens:['#456834','#5d8146','#739852'], petals:['#83baf1','#a4d3fb','#739fdc'],
    pair:false, shape:'oval', position:[2.01,1.46], seed:945
  },
  cosmos: {
    name:'Pink Cosmos', color:'#ee9cb9', accent:'#f0bd55', clay:'#98533b', edge:'#b77555',
    silhouette:'tall', width:.74, height:1.07, size:1.91, spread:.86, stalks:6, leaves:7, pace:.97,
    greens:['#477134','#65924a','#82a65a'], petals:['#f3a9c6','#e881a7','#f6bdd1'],
    pair:true, shape:'fern', position:[.25,-1.35], seed:731
  },
  viola: {
    name:'Viola', color:'#c3a1ed', accent:'#f6cc54', clay:'#b68455', edge:'#d7a475',
    silhouette:'ripple', width:.78, height:.73, size:.98, spread:.79, stalks:7, leaves:6, pace:.95,
    greens:['#496d31','#628343','#789447'], petals:['#9674c5','#ccb0f3','#5e4391','#ffe083'],
    pair:false, shape:'round', position:[2.66,-.83], seed:419
  }
} as const;

export type FlowerSpecies = keyof typeof species;

function canvasTexture(canvas: HTMLCanvasElement, color = true) {
  const texture = new T.CanvasTexture(canvas);
  if (color) texture.colorSpace = T.SRGBColorSpace;
  texture.anisotropy = 4;
  texture.wrapS = texture.wrapT = T.RepeatWrapping;
  return texture;
}
function makeClayGrain() {
  const canvas = document.createElement('canvas');
  canvas.width = 192;
  canvas.height = 192;
  const { width, height } = canvas;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(width, height);
  const rand = seeded(96);
  for (let y = 0; y < height; y++) rand(); // Match the grain texture RNG offset.
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      let base = 232 + (rand() - .5) * 31 + 8*Math.sin(x*.083 + Math.sin(y*.10)) + 4*Math.sin(y*.42);
      if (rand() < .011) base -= 26;
      img.data[i] = base; img.data[i+1] = base; img.data[i+2] = base; img.data[i+3] = 255;
    }
  }
  ctx.putImageData(img,0,0);
  return { color:canvasTexture(canvas), bump:canvasTexture(canvas,false) };
}
let clayGrain: ReturnType<typeof makeClayGrain>;
const grain = () => clayGrain ??= makeClayGrain();
const mat = (color: string, roughness = .83) => new T.MeshStandardMaterial({color,roughness});
const naturalMesh = <M extends T.Material>(geometry: T.BufferGeometry, material: M, parent: T.Object3D, position?: XYZ, cast = true) => {
  const mesh = new T.Mesh(geometry,material);
  if (position) mesh.position.set(...position);
  mesh.castShadow = cast;
  mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
};
const ellipsoid = new T.SphereGeometry(1,12,8);
const tinyGeo = new T.IcosahedronGeometry(1,0);
function oval(parent: T.Object3D, material: T.MeshStandardMaterial, position: XYZ, scale: XYZ, cast = true) {
  const m = naturalMesh(ellipsoid,material,parent,position,cast);
  m.scale.set(...scale);
  return m;
}
function beadRing(parent: T.Object3D, radius: number, y: number, minor: number, material: T.Material) {
  const ring = naturalMesh(new T.TorusGeometry(radius,minor,9,64),material,parent,[0,y,0]);
  ring.rotation.x = -Math.PI/2;
  return ring;
}
type PotOutline = [number, number][];
type PotProfile = {
  sides: number;
  lip: number;
  bands?: PotOutline;
  fluted?: boolean;
  shape?: PotOutline;
};

const profiles = {
  classic:{sides:10,lip:.87,shape:[[.60,.07],[.62,.15],[.79,.68],[.86,.87],[.98,.89],[1,.94],[.99,1]]},
  bowl:{sides:8,lip:.87,shape:[[.51,.07],[.53,.16],[.77,.36],[.93,.66],[.97,.87],[1,.94],[.99,1]]},
  urn:{sides:12,lip:.88,shape:[[.54,.07],[.60,.18],[.81,.37],[.89,.57],[.81,.79],[.84,.88],[.98,.91],[1,.96],[.99,1]]},
  banded:{sides:12,lip:.86,bands:[[.34,.39],[.68,.74]],
    shape:[[.69,.07],[.73,.16],[.83,.34],[.85,.39],[.92,.68],[.94,.74],[.96,.86],[1,.93],[.99,1]]},
  tall:{sides:8,lip:.87,shape:[[.65,.07],[.66,.16],[.73,.55],[.82,.82],[.88,.87],[.98,.89],[1,.95],[.99,1]]},
  ripple:{sides:12,lip:.89,fluted:true,
    shape:[[.64,.07],[.71,.18],[.89,.59],[.95,.79],[.98,.89],[1,.95],[.99,1]]}
} satisfies Record<Species['silhouette'], PotProfile>;
const claySurface = new T.MeshStandardMaterial({vertexColors:true,flatShading:true,roughness:.89});
function potGeometry(outline: PotOutline, profile: PotProfile, width: number, height: number, baseColor: string, accentColor: string) {
  const points=outline.map(([radius,y])=>new T.Vector2(radius*width,y*height));
  const lathe=new T.LatheGeometry(points,profile.sides);
  const geometry=lathe.toNonIndexed();
  lathe.dispose();
  const positions=geometry.attributes.position;
  const colors=new Float32Array(positions.count*3);
  const sections=outline.length-1;
  const base=hex(baseColor),accent=hex(accentColor),tone=new T.Color();
  for(let side=0;side<profile.sides;side++){
    const variation=1+.055*Math.sin(side*2.4)+.03*Math.cos(side*1.47);
    for(let section=0;section<sections;section++){
      const y=(outline[section][1]+outline[section+1][1])/2;
      const isTrim=section>0&&y>=profile.lip;
      const isBand=profile.bands?.some(([lo,hi])=>y>lo&&y<hi);
      tone.copy(isTrim ? accent : base);
      if(isBand) tone.lerp(accent,.76);
      if(y<.13) tone.multiplyScalar(.90);
      tone.multiplyScalar(variation);
      const first=(side*sections+section)*6;
      for(let vertex=first;vertex<first+6;vertex++){
        tone.toArray(colors,vertex*3);
        if(profile.fluted && profile.shape && section<=profile.shape.length){
          const normalizedY=positions.getY(vertex)/height;
          const flute=1-.082*(1-smooth(.73,.89,normalizedY));
          const theta=Math.atan2(positions.getX(vertex),positions.getZ(vertex));
          const corner=Math.round(theta/TAU*profile.sides);
          if(corner%2!==0){
            positions.setX(vertex,positions.getX(vertex)*flute);
            positions.setZ(vertex,positions.getZ(vertex)*flute);
          }
        }
      }
    }
  }
  geometry.setAttribute('color',new T.BufferAttribute(colors,3));
  return geometry;
}
function makePotShell(root: T.Group, plant: Species) {
  const {width,height,silhouette,clay,edge}=plant;
  const profile=profiles[silhouette];
  const outline: PotOutline=[[0,.07],...profile.shape,[.94,1.018],[.88,.997],[.86,.95],[.81,.76],[.65,.31],[.50,.20],[0,.20]];
  naturalMesh(potGeometry(outline,profile,width,height,clay,edge),claySurface,root);
  const saucer: PotOutline=[[0,0],[.69,0],[.805,.02],[.865,.065],[.839,.103],[.780,.096],[.743,.048],[0,.048]];
  const saucerProfile={sides:profile.sides,lip:.058};
  naturalMesh(potGeometry(saucer,saucerProfile,width,1,clay,edge),claySurface,root);
}
function makeSoil(root: T.Group, plant: Species) {
  const material = new T.MeshStandardMaterial({vertexColors:true,flatShading:true,roughness:.99});
  const sides=profiles[plant.silhouette].sides;
  const radius=plant.width*.858;
  const rand=seeded(plant.seed*18);
  const rings=[.47,1].map((ratio)=>Array.from({length:sides},(_,i): XYZ => {
    const angle=i/sides*TAU;
    return [Math.sin(angle)*radius*ratio,(rand()-.5)*(ratio===1?.014:.047),Math.cos(angle)*radius*ratio];
  }));
  const [middle,rim]=rings;
  const positions: number[] = [], colors: number[] = [];
  const color=hex('#523628');
  function triangle(a: XYZ, b: XYZ, c: XYZ, shade: number) {
    positions.push(...a,...b,...c);
    const tone=color.clone().multiplyScalar(shade+rand()*.13);
    for(let i=0;i<3;i++) colors.push(tone.r,tone.g,tone.b);
  }
  for(let i=0;i<sides;i++){
    const next=(i+1)%sides;
    triangle([0,-.023,0],middle[i],middle[next],.80);
    triangle(middle[i],rim[i],rim[next],.93);
    triangle(middle[i],rim[next],middle[next],.87);
  }
  const geometry=new T.BufferGeometry();
  geometry.setAttribute('position',new T.Float32BufferAttribute(positions,3));
  geometry.setAttribute('color',new T.Float32BufferAttribute(colors,3));
  geometry.computeVertexNormals();
  const soil=naturalMesh(geometry,material,root,[0,plant.height*.878,0]);
  const fleckMat=new T.MeshStandardMaterial({roughness:1,flatShading:true});
  const flecks=new T.InstancedMesh(tinyGeo,fleckMat,52);
  const dummy=new T.Object3D();
  const earth=['#674332','#36231e','#77513c','#624336','#8a664d'].map(hex);
  for(let i=0;i<flecks.count;i++){
    const face=Math.floor(rand()*positions.length/9)*9;
    const a=Math.sqrt(rand()),b=rand();
    const weights=[1-a,a*(1-b),a*b];
    const point=[0,0,0];
    for(let corner=0;corner<3;corner++){
      for(let axis=0;axis<3;axis++) point[axis]+=positions[face+corner*3+axis]*weights[corner];
    }
    const size=.012+rand()*.018;
    dummy.position.set(point[0]*.96,soil.position.y+point[1],point[2]*.96);
    dummy.scale.set(size*1.25,size*.66,size);
    dummy.rotation.set(rand(),rand()*TAU,rand());
    dummy.updateMatrix();
    flecks.setMatrixAt(i,dummy.matrix);
    flecks.setColorAt(i,earth[Math.floor(rand()*earth.length)]);
  }
  flecks.receiveShadow=true;
  root.add(flecks);
  return {soil,flecks};
}

// Each outline is folded around a raised center, so the facets follow the leaf or petal.
const bladeOutlines = {
  oval:[[0,0],[.35,.23],[.52,.51],[.31,.80],[0,1],[-.28,.79],[-.49,.49],[-.32,.19]],
  round:[[0,0],[.36,.16],[.53,.42],[.46,.72],[.23,.91],[0,1],[-.29,.92],[-.50,.63],[-.53,.36],[-.30,.13]],
  needle:[[0,0],[.13,.24],[.17,.55],[0,1],[-.14,.56],[-.10,.22]],
  ray:[[0,0],[.24,.18],[.43,.55],[.45,.81],[.22,1],[-.26,.98],[-.49,.80],[-.41,.48],[-.23,.15]],
  petal:[[0,0],[.39,.29],[.54,.58],[.47,.82],[.23,1],[-.26,1],[-.49,.84],[-.54,.58],[-.33,.26]],
  cosmos:[[0,0],[.38,.30],[.53,.69],[.46,.94],[.23,1],[.05,.91],[-.17,1],[-.43,.96],[-.53,.71],[-.34,.29]]
};
type BladeShape = keyof typeof bladeOutlines;
const blades = new Map<BladeShape, T.BufferGeometry>();
function blade(shape: BladeShape) {
  const cached = blades.get(shape);
  if (cached) return cached;
  const outline=bladeOutlines[shape];
  const positions=[],colors=[];
  const ridge=[0,.51,.175];
  for(let i=0;i<outline.length;i++){
    const a=outline[i],b=outline[(i+1)%outline.length];
    positions.push(...ridge,a[0],a[1],-.15*a[1]*a[1],b[0],b[1],-.15*b[1]*b[1]);
    const tone=.91+.09*Math.sign(a[0]+b[0])+.035*Math.cos(i*1.7);
    for(let j=0;j<3;j++) colors.push(tone,tone,tone);
  }
  const geometry=new T.BufferGeometry();
  geometry.setAttribute('position',new T.Float32BufferAttribute(positions,3));
  geometry.setAttribute('color',new T.Float32BufferAttribute(colors,3));
  geometry.computeVertexNormals();
  blades.set(shape,geometry);
  return geometry;
}
function plantPiece(parent: T.Object3D, material: T.MeshStandardMaterial, position: XYZ, scale: XYZ) {
  const mesh=naturalMesh(tinyGeo,material,parent,position,false);
  mesh.scale.set(...scale);
  return mesh;
}
const plantMats = new Map<Species, PlantMaterials>();
function makePlantMaterials(plant: Species) {
  const surface = (color: string) => new T.MeshStandardMaterial({color,side:T.DoubleSide,vertexColors:true,flatShading:true,roughness:.83});
  const solid = (color: string) => new T.MeshStandardMaterial({color,flatShading:true,roughness:.87});
  return {
    leaves:plant.greens.map(surface), stem:solid(plant.greens[0]), buds:solid(plant.greens[1]),
    petals:plant.petals.map(surface), bells:plant.petals.map(solid),
    yellow:solid('#e7a932'), pollen:solid('#ffd86b'), dark:solid('#875525'),
  };
}
function materialsFor(plant: Species): PlantMaterials {
  const cached = plantMats.get(plant);
  if (cached) return cached;
  const entry = makePlantMaterials(plant);
  plantMats.set(plant, entry);
  return entry;
}
let fernGeometry: T.BufferGeometry | null = null;
function fernBlade() {
  if(fernGeometry) return fernGeometry;
  const base=blade('needle');
  const parts=[base.clone().scale(.46,1,1)];
  for(let j=0;j<5;j++){
    for(const side of [-1,1]){
      const part=base.clone().scale(.61,lerp(.32,.12,j/4),.5)
        .rotateZ(side*(.86-j*.09)).translate(0,.20+j*.14,0);
      parts.push(part);
    }
  }
  fernGeometry=mergeGeometries(parts);
  parts.forEach((part)=>part.dispose());
  return fernGeometry;
}
function makeLeaf(parent: T.Group, plant: Species, materials: PlantMaterials, index: number) {
  const pivot = new T.Group();
  parent.add(pivot);
  const geometry = plant.shape==='fern' ? fernBlade() : blade(plant.shape);
  naturalMesh(geometry,materials.leaves[index%3],pivot,undefined,false);
  return pivot;
}
function flowerHead(parent: T.Group, kind: FlowerSpecies, mats: PlantMaterials, rand: () => number) {
  const head = new T.Group();
  parent.add(head);
  const bud = plantPiece(head,mats.buds,[0,.041,0],[.081,.12,.083]);
  const petals: Petal[] = [];
  const center = new T.Group();
  head.add(center);
  const flowerSize = kind==='forget' ? .60 : kind==='viola' ? .92 : 1;
  function ring(count: number, length: number, width: number, tilt: number, y: number, palette: (i: number) => number, shape: BladeShape='petal', offset=0) {
    for(let i=0;i<count;i++){
      const azimuth=i/count*TAU+offset+(rand()-.5)*.09;
      const pivot = new T.Group();
      pivot.position.set(.035*Math.sin(azimuth),y,.035*Math.cos(azimuth));
      pivot.rotation.y=azimuth;
      head.add(pivot);
      const petal=naturalMesh(blade(shape),mats.petals[palette(i)],pivot,undefined,false);
      const l=length*(.89+rand()*.20),w=width*(.93+rand()*.15);
      petals.push({petal,l,w,tilt:tilt+(rand()-.5)*.13});
    }
  }
  function disk(radius: number, y: number, color: T.MeshStandardMaterial, grains: number) {
    plantPiece(center,color,[0,y,0],[radius,radius*.42,radius]);
    const dots = new T.InstancedMesh(tinyGeo,mats.pollen,grains);
    const dummy = new T.Object3D();
    for(let i=0;i<grains;i++){
      const r=radius*.91*Math.sqrt((i+.5)/grains);
      const a=i*2.39996;
      const size=.008+rand()*.005;
      dummy.position.set(Math.cos(a)*r,y+radius*.32*(1-(r/radius)**2)+.008,Math.sin(a)*r);
      dummy.scale.set(size,size*.65,size);
      dummy.updateMatrix();
      dots.setMatrixAt(i,dummy.matrix);
    }
    center.add(dots);
  }
  if(kind==='lavender'){
    for(let tier=0;tier<7;tier++){
      const count=tier>4?3:4;
      for(let i=0;i<count;i++){
        const a=i/count*TAU+tier*.59;
        const length=.11-tier*.008;
        const petal=plantPiece(head,mats.bells[(i+tier)%3],[Math.sin(a)*length*.46,.027+tier*.059,Math.cos(a)*length*.46],[.049,.068-length*.11,.054]);
        petal.rotation.z=Math.sin(a)*.37;
        petal.rotation.x=Math.cos(a)*.37;
        petals.push({petal,bell:true,rank:tier/7,l:petal.scale.y,w:petal.scale.x,d:petal.scale.z});
      }
    }
  } else if (kind==='calendula'){
    ring(19,.295,.087,1.56,.035,i=>i%3,'ray');
    ring(15,.233,.080,1.32,.050,i=>(i+1)%3,'ray',.22);
    ring(10,.150,.068,1.05,.060,i=>i%2,'ray',.18);
    disk(.064,.105,mats.dark,16);
  } else if (kind==='daisy'){
    ring(14,.267,.092,1.65,.047,i=>i%3,'ray');
    disk(.110,.081,mats.yellow,32);
  } else if (kind==='cosmos'){
    ring(9,.330,.237,1.47,.046,i=>i%3,'cosmos');
    disk(.077,.079,mats.dark,24);
  } else if(kind==='viola'){
    ring(5,.228,.250,1.38,.036,i=>[0,2,3,0,2][i],'petal',.15);
    ring(3,.122,.104,1.51,.049,()=>3,'petal',.42);
    disk(.033,.064,mats.yellow,6);
  } else {
    ring(5,.207,.246,1.50,.04,i=>i%3);
    disk(.058,.062,mats.yellow,10);
  }
  head.scale.setScalar(flowerSize);
  return {head,bud,petals,center,flowerSize};
}
function showFlower(flower: FlowerHead, development: number, open: number, overall = 1) {
  flower.head.visible=development>.005;
  if(!flower.head.visible) return;
  flower.head.scale.setScalar(flower.flowerSize*overall);
  flower.bud.visible=open<.94;
  flower.bud.scale.set(.079*development,.117*development,.079*development);
  flower.center.visible=open>.21;
  flower.center.scale.setScalar(lerp(.36,1,open)*development);
  for(const item of flower.petals) {
    const p=item.petal;
    const reveal=item.bell ? smooth(item.rank*.55, .62+item.rank*.35, open) : open;
    p.visible=reveal>.012;
    if(item.bell){
      const scale=lerp(.30,1,reveal)*development;
      p.scale.set(item.w*scale,item.l*scale,item.d*scale);
    }else{
      p.rotation.x=lerp(.24,item.tilt,reveal);
      p.scale.set(item.w*development*lerp(.31,1,reveal),item.l*development*lerp(.37,1,reveal),.22*development);
    }
  }
}

function newStem(parent: T.Group, plant: Species, mats: PlantMaterials, kind: FlowerSpecies, index: number, rand: () => number) {
  const first=index===0;
  const theta=index*2.399963+rand()*.67;
  const reach=first ? .12 : plant.spread*(.62+rand()*.39);
  const height=plant.size*(first ? 1.04 : .63+rand()*.35);
  const fork=first ? 0 : .075+rand()*.080;
  const pivot = new T.Group();
  pivot.position.set(Math.cos(theta)*fork,0,Math.sin(theta)*fork);
  pivot.rotation.y=-theta;
  parent.add(pivot);
  const tube = new T.BufferGeometry();
  const segments=6,sides=5;
  const points = new T.BufferAttribute(new Float32Array((segments+1)*sides*3),3);
  points.setUsage(T.DynamicDrawUsage);
  tube.setAttribute('position',points);
  const faces=[];
  for(let j=0;j<segments;j++) for(let k=0;k<sides;k++){
    const a=j*sides+k,b=j*sides+(k+1)%sides;
    faces.push(a,a+sides,b,b,a+sides,b+sides);
  }
  tube.setIndex(faces);
  const stemMesh=naturalMesh(tube,mats.stem,pivot,undefined,false);
  stemMesh.frustumCulled=false;
  const leafCount = first ? plant.leaves+1 : plant.leaves;
  const leaves=Array.from({length:leafCount},(_,i)=>{
    const along=.14+i/(leafCount-1)*(kind==='lavender'?.53:.70);
    const angle=i*2.3999+rand()*.46;
    return {mesh:makeLeaf(pivot,plant,mats,i+index),along,angle,tilt:0,jitter:rand()*.14,
      length:(first ? 1.05 : .94)*(kind==='lavender'?.34:kind==='cosmos'?.47:.39)*(.70+rand()*.53)*(1-along*.40)};
  });
  const flowers: StemFlower[]=[{model:flowerHead(pivot,kind,mats,rand),x:0,y:0,z:0,size:1,delay:0}];
  if(kind==='forget'){
    for(let i=0;i<3;i++){
      const angle=i*TAU/3 + theta;
      const x=Math.cos(angle)*.160,z=Math.sin(angle)*.160,y=.012+rand()*.145;
      const connector = naturalMesh(new T.CylinderGeometry(.011,.015,1,5),mats.stem,pivot,undefined,false);
      flowers.push({model:flowerHead(pivot,kind,mats,rand),x,y,z,size:.78+rand()*.16,delay:.024*(i+1),connector});
    }
  }
  return {pivot,points,tube,leaves,flowers,segments,sides,reach,height,theta,index,phase:rand()*TAU,
    start:first?.07:.21+index*.029+rand()*.044,
    bud:first?.46:.51+index*.028+rand()*.033,
    lean:first?.23:.38+rand()*.32, bloomTilt:rand()*.3,
    last:-1
  };
}
const up = new T.Vector3(0,1,0);
const connectorDirection = new T.Vector3();
function bendStem(stem: ReturnType<typeof newStem>, progress: number, time: number) {
  const {pivot,index} = stem;
  const breeze = reduced ? 0 : Math.sin(time*1.43+stem.phase)*.018+Math.sin(time*.62+stem.theta)*.015;
  pivot.rotation.x=breeze;
  pivot.rotation.z=breeze*(index%2 ? .86 : -.90);
  if (Math.abs(progress-stem.last)>.0003 || progress===0&&stem.last!==0 || progress===1&&stem.last!==1) {
    stem.last=progress;
    const grow=smooth(stem.start,stem.index===0?.69:.89+index*.008,progress);
    pivot.visible=progress>stem.start;
    if(!pivot.visible) return;
    const reach=stem.reach*grow;
    const height=stem.height*(.060+.940*grow);
    const {points,sides,segments}=stem;
    for(let j=0;j<=segments;j++){
      const u=j/segments;
      const x=reach*(u**1.62),y=height*u,z=Math.sin(u*Math.PI)*.075*grow;
      const thickness=lerp(.022,.009,u)*lerp(.58,1,grow);
      for(let k=0;k<sides;k++){
        const a=k/sides*TAU;
        points.setXYZ(j*sides+k,x+Math.cos(a)*thickness,y,z+Math.sin(a)*thickness);
      }
    }
    points.needsUpdate=true;
    stem.tube.computeVertexNormals();
    for(const leaf of stem.leaves){
      const on=stem.start+.019+leaf.along*.39+(index>0?.043:0);
      const unfurl=smooth(on,on+.17,progress);
      leaf.mesh.visible = unfurl>.01;
      const u=leaf.along;
      leaf.mesh.position.set(reach*(u**1.62),height*u,Math.sin(u*Math.PI)*.075*grow);
      leaf.mesh.scale.set(leaf.length*lerp(.12,1,unfurl),leaf.length*unfurl,leaf.length*unfurl);
      leaf.tilt=lerp(.24,1.20+leaf.jitter,unfurl);
      leaf.mesh.rotation.order='YXZ';
      leaf.mesh.rotation.y=leaf.angle;
    }
    for(const flower of stem.flowers){
      const budAt=stem.bud+flower.delay;
      const dev=smooth(budAt,budAt+.125,progress);
      const reveal=smooth(budAt+.10,Math.min(.997,budAt+.245),progress);
      const x=flower.x*dev,y=flower.y*dev,z=flower.z*dev;
      const head=flower.model.head;
      head.position.set(reach+x,height+y,z);
      head.rotation.set(stem.bloomTilt+z*1.9,stem.theta, -stem.lean-x*1.9);
      if(flower.connector){
        flower.connector.visible=dev>.05;
        connectorDirection.set(x,y,z);
        flower.connector.position.set(reach+x/2,height+y/2,z/2);
        flower.connector.scale.y=connectorDirection.length();
        connectorDirection.normalize();
        flower.connector.quaternion.setFromUnitVectors(up,connectorDirection);
      }
      showFlower(flower.model,dev,reveal,flower.size);
    }
  }
  if(pivot.visible) for(const [i,leaf] of stem.leaves.entries()) {
    if(leaf.mesh.visible) leaf.mesh.rotation.x=leaf.tilt+(reduced ? 0 : .045*Math.sin(time*2.03+i*.70+stem.phase));
  }
}

/**
 * Batch identical leaf and petal meshes. Their source transforms still follow
 * the demo's individual unfurling, head tilt and stem sway.
 */
class PlantInstances {
  private readonly batches: {mesh: T.InstancedMesh; sources: T.Mesh[]}[] = [];
  private readonly local = new T.Matrix4();
  private readonly inverse = new T.Matrix4();

  constructor(private readonly root: T.Group, private readonly stalks: T.Group, plant: Species) {
    const byGeometry = new Map<T.BufferGeometry, Map<T.Material, T.Mesh[]>>();
    stalks.traverse(node => {
      if (!(node instanceof T.Mesh) || node instanceof T.InstancedMesh || Array.isArray(node.material)) return;
      let materials = byGeometry.get(node.geometry);
      if (!materials) byGeometry.set(node.geometry, materials = new Map());
      let sources = materials.get(node.material);
      if (!sources) materials.set(node.material, sources = []);
      sources.push(node);
    });
    for (const [geometry, materials] of byGeometry) {
      for (const [material, sources] of materials) {
        if (sources.length < 2) continue;
        const mesh = new T.InstancedMesh(geometry, material, sources.length);
        mesh.instanceMatrix.setUsage(T.DynamicDrawUsage);
        mesh.count = 0;
        mesh.receiveShadow = sources[0].receiveShadow;
        mesh.castShadow = sources[0].castShadow;
        const height = plant.height + plant.size * 1.04 + .6;
        mesh.boundingSphere = new T.Sphere(new T.Vector3(0, height / 2, 0), Math.hypot(height / 2, plant.spread + .65));
        for (const source of sources) source.layers.disableAll();
        root.add(mesh);
        this.batches.push({mesh, sources});
      }
    }
  }

  update(): void {
    if (this.stalks.visible) {
      this.stalks.updateWorldMatrix(true, true);
      this.inverse.copy(this.root.matrixWorld).invert();
    }
    for (const {mesh, sources} of this.batches) {
      let count = 0;
      if (this.stalks.visible) {
        for (const source of sources) {
          let ancestor: T.Object3D | null = source;
          while (ancestor !== this.stalks && ancestor?.visible) ancestor = ancestor.parent;
          if (ancestor !== this.stalks) continue;
          mesh.setMatrixAt(count++, this.local.multiplyMatrices(this.inverse, source.matrixWorld));
        }
      }
      mesh.count = count;
      mesh.visible = count > 0;
      if (count) mesh.instanceMatrix.needsUpdate = true;
    }
  }
}

const moistureColor = hex('#67514a');
const dryColor = hex('#ffffff');
const dropGeometry = new T.SphereGeometry(1,7,5);
const dropMat = new T.MeshStandardMaterial({color:'#a5d9df',emissive:'#3c8a97',emissiveIntensity:.25,roughness:.18,metalness:.20,transparent:true,opacity:.85});
const waveGeometry = new T.RingGeometry(.82,1,22).rotateX(-Math.PI/2);
class Rainfall {
  private readonly group = new T.Group();
  private readonly drops = new T.InstancedMesh(dropGeometry, dropMat, 55);
  private readonly dummy = new T.Object3D();
  private readonly paths: {x: number; z: number; launch: number; fall: number; s: number}[];
  private readonly waves: T.Mesh<T.BufferGeometry, T.MeshBasicMaterial>[];
  constructor(root: T.Group, private readonly height: number, width: number, seed: number){
    this.group.visible=false;
    root.add(this.group);
    this.drops.frustumCulled=false;
    this.group.add(this.drops);
    const random=seeded(seed*782);
    this.paths=Array.from({length:this.drops.count},(_,i)=>{
      const r=width*.66*Math.sqrt(random()),a=random()*TAU;
      return {x:r*Math.cos(a),z:r*Math.sin(a),launch:i*.014,fall:.33+random()*.18,s:.014+random()*.014};
    });
    this.waves=Array.from({length:6},(_,i)=>{
      const material=new T.MeshBasicMaterial({color:'#96d3db',transparent:true,opacity:0,depthWrite:false,side:T.DoubleSide});
      const {x,z}=this.paths[i*7];
      const mesh=naturalMesh(waveGeometry,material,this.group,[x,height+.019,z],false);
      mesh.visible=false;
      return mesh;
    });
  }
  update(now: number, origin: T.Vector3){
    this.group.visible=now>=0 && now<1.50;
    if(!this.group.visible) return;
    for(const [i,p] of this.paths.entries()){
      const t=(now-p.launch)/p.fall, visible=t>=0&&t<1;
      const s=visible?p.s:0;
      const drift=clamp(t,0,1);
      this.dummy.scale.set(s*.65,s*(1.16+drift*2),s*.65);
      this.dummy.position.set(lerp(origin.x,p.x,drift),lerp(origin.y,this.height,drift*drift),lerp(origin.z,p.z,drift));
      this.dummy.updateMatrix();
      this.drops.setMatrixAt(i,this.dummy.matrix);
    }
    this.drops.instanceMatrix.needsUpdate=true;
    for(const [i,wave] of this.waves.entries()){
      const p=this.paths[i*7];
      const t=(now-p.launch-p.fall)/.29;
      wave.visible=t>=0&&t<1;
      if(wave.visible){
        wave.scale.setScalar(.022+t*.094);
        wave.material.opacity=.70*(1-t);
      }
    }
  }
}

export interface FlowerWatering {
  anchor: string;
  origin: T.Vector3;
  seconds: number;
}

export class CottageFlowerPot {
  readonly root = new T.Group();
  private readonly soil: ReturnType<typeof makeSoil>['soil'];
  private readonly flecks: ReturnType<typeof makeSoil>['flecks'];
  private readonly stalkGroup = new T.Group();
  private readonly seedModel: ReturnType<typeof plantPiece>;
  private readonly stems: ReturnType<typeof newStem>[];
  private readonly rain: Rainfall;
  private readonly instances: PlantInstances;
  private state?: FlowerPotState;
  private displayGrowth = 0;
  private displayMoisture = 0;
  private time = 0;
  private readonly waterOrigin = new T.Vector3();
  private seedTime = -Infinity;

  constructor(kind: FlowerSpecies, id: string) {
    const plant = species[kind];
    this.root.name = id;
    makePotShell(this.root, plant);
    const {soil, flecks} = makeSoil(this.root, plant);
    this.soil = soil;
    this.flecks = flecks;
    this.stalkGroup.position.y = soil.position.y - .028;
    this.stalkGroup.visible = false;
    this.root.add(this.stalkGroup);
    this.seedModel = plantPiece(this.root, mat('#af804b'), [.03, soil.position.y + .016, .011], [.040, .026, .021]);
    this.seedModel.rotation.z = .39;
    this.seedModel.visible = false;
    const rand = seeded(plant.seed);
    const mats = materialsFor(plant);
    this.stems = Array.from({length: plant.stalks}, (_, i) => newStem(this.stalkGroup, plant, mats, kind, i, rand));
    this.instances = new PlantInstances(this.root, this.stalkGroup, plant);
    this.rain = new Rainfall(this.root, soil.position.y, plant.width, plant.seed);
  }

  sync(state: FlowerPotState | undefined, now: number, reset: boolean): void {
    if (reset) {
      this.displayGrowth = state?.development ?? 0;
      this.displayMoisture = state?.moisture ?? 0;
      this.seedTime = -Infinity;
    } else {
      if (state?.planted_at != null && this.state?.planted_at !== state.planted_at && now - state.planted_at < 2) {
        this.seedTime = this.time;
      }
    }
    this.state = state;
  }

  update(deltaSeconds: number, elapsedSeconds: number, watering?: FlowerWatering): void {
    this.time = elapsedSeconds;
    const target = this.state?.development ?? 0;
    const moisture = this.state?.moisture ?? 0;
    this.displayGrowth = reduced ? target : T.MathUtils.damp(this.displayGrowth,target,3.8,deltaSeconds);
    if(Math.abs(target-this.displayGrowth)<.00035) this.displayGrowth=target;
    const previousMoisture = this.displayMoisture;
    this.displayMoisture = reduced ? moisture : T.MathUtils.damp(previousMoisture,moisture,7,deltaSeconds);
    if(Math.abs(moisture-this.displayMoisture)<.00035) this.displayMoisture=moisture;
    if (previousMoisture !== this.displayMoisture || this.soil.material.roughness !== lerp(.99,.73,this.displayMoisture)) {
      this.soil.material.color.copy(dryColor).lerp(moistureColor,this.displayMoisture);
      this.flecks.material.color.copy(this.soil.material.color);
      this.soil.material.roughness=lerp(.99,.73,this.displayMoisture);
    }
    const seedAge=elapsedSeconds-this.seedTime;
    this.seedModel.visible=this.state?.planted_at != null && this.displayGrowth<.09;
    this.seedModel.position.y=this.soil.position.y+.019+ (reduced ? 0 : .54*Math.max(0,1-seedAge*2.7)**2);
    this.stalkGroup.visible=this.displayGrowth>.069;
    if(this.stalkGroup.visible) for(const stem of this.stems) bendStem(stem,this.displayGrowth,elapsedSeconds);
    this.instances.update();
    if (watering) this.root.worldToLocal(this.waterOrigin.copy(watering.origin));
    this.rain.update(watering?.seconds ?? -1, this.waterOrigin);
  }
}

function tubeCurve(points: XYZ[], radius: number, parent: T.Group, material: T.MeshStandardMaterial) {
  const curve=new T.CatmullRomCurve3(points.map((p)=>new T.Vector3(...p)));
  return naturalMesh(new T.TubeGeometry(curve,24,radius,9,false),material,parent);
}
export function createCottageWateringCan() {
  const group=new T.Group();
  const brass = mat('#ab7a42', .48);
  const paint = new T.MeshStandardMaterial({color:'#81937b',metalness:.21,roughness:.54,bumpMap:grain().bump,bumpScale:.009});
  const trim=mat('#abb396',.52),dark=mat('#3f594b');
  const canProfile=[[0,.025],[.30,.025],[.35,.05],[.37,.12],[.375,.52],[.35,.635],[.26,.69],[.19,.687],[.17,.66],[.20,.58],[.27,.56],[0,.56]];
  naturalMesh(new T.LatheGeometry(canProfile.map((p)=>new T.Vector2(p[0],p[1])),40),paint,group);
  beadRing(group,.333,.06,.022,trim);
  beadRing(group,.185,.671,.020,trim);
  oval(group,dark,[0,.567,0],[.23,.015,.23],false);
  tubeCurve([[-.25,.14,0],[-.51,.19,0],[-.61,.39,0],[-.49,.56,0],[-.30,.565,0]],.038,group,trim);
  tubeCurve([[-.19,.60,0],[-.18,.88,0],[.03,.95,0],[.22,.85,0],[.24,.61,0]],.031,group,trim);
  const spout=new T.CylinderGeometry(.043,.088,.70,18);
  const pipe=naturalMesh(spout,paint,group,[.56,.37,.015]);
  pipe.rotation.z=-1.02;
  const rose = oval(group,brass,[.87,.575,.015],[.121,.048,.120]);
  rose.rotation.z=-.91;
  const opening=oval(group,dark,[.896,.590,.015],[.096,.018,.097],false);
  opening.rotation.z=-.91;
  return group;
}
