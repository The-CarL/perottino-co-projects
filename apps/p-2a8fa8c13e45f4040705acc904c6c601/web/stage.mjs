import * as THREE from '/vendor/three.module.js';

// A standalone preview (never used to determine collision or client movement).
export const PREVIEW = {width:110,height:82,seed:359,obstacles:[
  {x:49,y:36,w:13,h:8,kind:'building'},{x:63,y:47,w:13,h:8,kind:'building'},
  {x:27,y:40,w:7,h:14,kind:'building'},{x:83,y:42,w:7,h:14,kind:'building'},
  {x:22,y:22,w:14,h:3,kind:'wall'},{x:88,y:60,w:14,h:3,kind:'wall'},
  {x:52,y:16,w:11,h:3,kind:'barrier'},{x:58,y:66,w:11,h:3,kind:'barrier'},
  {x:83,y:22,w:5,h:7,kind:'rock'},{x:27,y:60,w:5,h:7,kind:'rock'},
  {x:8,y:51,w:4,h:6,kind:'rock'},{x:102,y:31,w:4,h:6,kind:'rock'},
  {x:37,y:52,w:4,h:4,kind:'crate'},{x:73,y:30,w:4,h:4,kind:'crate'},
  {x:68,y:12,w:4,h:5,kind:'crate'},{x:42,y:70,w:4,h:5,kind:'crate'},
]};
const MATS = {sand:0x9f805b, berm:0x7a6248, earth:0x58483d, shell:0x676e61, edge:0x393e3a, roof:0x879080, tile:0x505a55, dusk:0x412f25, rust:0xa75c32, gold:0xd7aa57, cream:0xc4b791, concrete:0x938d74, black:0x242927, teal:0x79c3ad, amber:0xe6a961, railing:0xaf844f};
const SHAPE = {box:new THREE.BoxGeometry(1,1,1),cyl:new THREE.CylinderGeometry(.5,.5,1,12),rock:new THREE.DodecahedronGeometry(.55,0)};
const dummy = new THREE.Object3D();
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
function randomizer(seed) {
  let t = seed >>> 0;
  return () => {t += 0x6D2B79F5;let z=t;z=Math.imul(z^z>>>15,z|1);z^=z+Math.imul(z^z>>>7,z|61);return ((z^z>>>14)>>>0)/4294967296;};
}
function canvasTexture(c) {
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
  return tex;
}

function paintTerrain(map, rand) {
  const c=document.createElement('canvas');c.width=1024;c.height=768;
  const ctx=c.getContext('2d');
  const sizeX=c.width/map.width, sizeY=c.height/map.height;
  const pix=ctx.createImageData(c.width,c.height);
  for(let i=0;i<pix.data.length;i+=4){
    const x=(i/4)%c.width, y=(i/4/c.width)|0;
    const f=(rand()-.5)*16+3*Math.sin(x*.026+y*.008)+4*Math.sin(y*.047+x*.009)+7*Math.cos((x+y)*.007)+3*Math.sin((x-y)*.013);
    pix.data[i]=163+f;pix.data[i+1]=130+f*.9;pix.data[i+2]=91+f*.8;pix.data[i+3]=255;
  }
  ctx.putImageData(pix,0,0);
  ctx.scale(sizeX,sizeY);
  // Packed transit lanes leave a different soil color and paint surviving the sand.
  const lane=(points)=>{
    ctx.beginPath();ctx.moveTo(...points[0]);points.slice(1).forEach(p=>ctx.lineTo(...p));ctx.lineWidth=8;ctx.lineJoin='bevel';ctx.strokeStyle='#695e4577';ctx.stroke();
    ctx.lineWidth=.18;ctx.setLineDash([2.5,2]);ctx.strokeStyle='#d5ba7a8c';ctx.stroke();ctx.setLineDash([]);
  };
  const W=map.width,H=map.height;
  lane([[W*.06,H*.61],[W*.29,H*.61],[W*.39,H*.49],[W*.73,H*.49],[W*.87,H*.63],[W*.93,H*.63]]);
  lane([[W*.7,H*.08],[W*.7,H*.25],[W*.54,H*.43],[W*.54,H*.73],[W*.63,H*.83],[W*.82,H*.83]]);
  for(let i=0;i<2100;i++){
    const x=rand()*W,y=rand()*H,r=.1+rand()*.72;
    ctx.fillStyle=rand()<.5?'#60412720':'#f5d39825'; ctx.beginPath();ctx.ellipse(x,y,r,r*(.22+rand()*.30),.2+rand()*.5,0,Math.PI*2);ctx.fill();
  }
  map.obstacles.forEach((o,i)=>{
    const pad=(o.kind==='building' || o.kind==='crate')?1.25:.58;
    ctx.fillStyle=o.kind==='rock'?'#b195656d':'#6459457c';
    ctx.fillRect(o.x-o.w*.5-pad,o.y-o.h*.5-pad,o.w+2*pad,o.h+2*pad);
    if(o.kind==='building'){
      ctx.lineWidth=.12;ctx.strokeStyle='#e2bf7ba8';ctx.strokeRect(o.x-o.w*.5-pad,o.y-o.h*.5-pad,o.w+2*pad,o.h+2*pad);
      ctx.fillStyle='#d6b978aa';ctx.font='700 2.0px monospace';ctx.fillText(`S${(i+1).toString().padStart(2,'0')}`,o.x-o.w*.46,o.y+o.h*.5+1.12);
    }
  });
  // Bake stable directional and contact shadows into the terrain atlas. This
  // avoids a second GPU pass and shadow-map shader for every live frame.
  for (const o of map.obstacles) {
    const rise=o.kind==='building'?clamp(Math.min(o.w,o.h)*.43,2.4,5.5):o.kind==='crate'?2.35:1.25;
    const dx=rise*.59,dz=rise*.72,l=o.x-o.w*.50,r=o.x+o.w*.50,t=o.y-o.h*.50,b=o.y+o.h*.50;
    ctx.beginPath();ctx.moveTo(r,t);ctx.lineTo(r+dx,t+dz);ctx.lineTo(r+dx,b+dz);ctx.lineTo(l+dx,b+dz);ctx.lineTo(l,b);ctx.lineTo(l,t);ctx.closePath();
    ctx.fillStyle='#3c3f3b70';ctx.fill();
    ctx.fillStyle='#43392f63';ctx.fillRect(l-.23,t-.19,o.w+.46,o.h+.38);
  }
  // Paint yard boundary and high-contrast corner hatch areas, no fake cover.
  ctx.lineWidth=.24;ctx.strokeStyle='#453e2fb3';ctx.strokeRect(.8,.8,W-1.6,H-1.6);
  ctx.lineWidth=.14;ctx.strokeStyle='#ebc779df';ctx.strokeRect(1.13,1.13,W-2.26,H-2.26);
  for (const side of [1,W-3.8]) for(let i=0;i<20;i++){
    const y=2+i*(H-5)/20;
    ctx.fillStyle=i%5?'#d9b0739e':'#f3d387cc';ctx.fillRect(side,y,i%5?1.2:2.8,.13);
  }
  return canvasTexture(c);
}

function createMap(scene, map) {
  const group=new THREE.Group(), pool = new Map(), materials = new Map();
  scene.add(group);
  const rand=randomizer(Number(map.seed)||359), W=map.width,H=map.height;
  const {width,height,obstacles}=map;
  const tex=paintTerrain(map,rand);
  const ground=new THREE.Mesh(new THREE.PlaneGeometry(width,height), new THREE.MeshLambertMaterial({map:tex}));
  ground.rotation.x=-Math.PI/2;ground.position.set(width*.5,-.04,height*.5);ground.receiveShadow=true;group.add(ground);
  const soil=new THREE.Mesh(new THREE.PlaneGeometry(W+270,H+270),new THREE.MeshLambertMaterial({color:0x8a6d52}));
  soil.rotation.x=-Math.PI/2;soil.position.set(W*.5,-.14,H*.5);soil.receiveShadow=true;group.add(soil);
  function add(key,x,y,z,w,h,d,yaw=0,shape='box',cast=true,tilt=0) {
    const batch=`${key}/${shape}`;
    if (!pool.has(batch)) pool.set(batch,{key,shape,list:[]});
    dummy.position.set(x,y,z);dummy.scale.set(w,h,d);dummy.rotation.set(tilt,yaw,0);dummy.updateMatrix();pool.get(batch).list.push(dummy.matrix.clone());
  }
  function capsule(x,y,z,w,h,d,key='rust',turn=0){add(key,x,y,z,w,h,d,turn,'cyl');}
  for(const [i,o] of obstacles.entries()){
    const {x,z,w,d}={x:o.x,z:o.y,w:o.w,d:o.h};
    const style=o.kind||'building';
    if(style==='rock'){
      add('earth',x,.47,z,w*.96,1.20,d*.95,.15,'rock');
      for(let j=0;j<5;j++){
        const s=.45+rand()*1.1;
        add(j%2?'berm':'sand',x+(rand()-.5)*w*.63,.55+rand()*.60,z+(rand()-.5)*d*.63,Math.min(w*.7,s*2.3),s*1.5,Math.min(d*.8,s*2.2),rand()*6,'rock');
      }
    } else if(style==='crate'){
      const cells=Math.max(1,Math.floor(w/2.4)), cellW=w/cells;
      for(let j=0;j<cells;j++){
        const cx=x-w/2+cellW*(j+.5), h=(j%2?1.8:2.5)+rand()*.40;
        add('black',cx,.13,z,cellW*.91,.26,d*.98);
        add((j+i)%2?'rust':'tile',cx,.26+h*.5,z,cellW*.94,h,d*.98);
        add('edge',cx,h+.25,z,cellW*.98,.12,d);
        for(let k=0;k<Math.min(9,Math.ceil(d/.64));k++){
          const zz=z-d*.42+k*d*.84/Math.max(1,Math.min(8,Math.ceil(d/.64)-1));
          add('shell',cx,h+.34,zz,cellW*.93,.08,.07,0,'box',false);
          add('edge',cx-cellW*.465,h*.53,zz,.08,h*.9,.08,0,'box',false);
          add('edge',cx+cellW*.465,h*.53,zz,.08,h*.9,.08,0,'box',false);
        }
        add('gold',cx,h*.76,z+d*.49,cellW*.5,.17,.06,0,'box',false);
      }
    } else if(style==='wall'||style==='barrier'){
      const h=style==='wall'?1.6:1.02, along=w>d;
      add('edge',x,h*.18,z,w,h*.36,d);add('concrete',x,h*.60,z,w*.96,h*.82,d*.94);add('cream',x,h*1.05,z,w*.92,.1,d*.89);
      const n=Math.floor(Math.max(w,d)/1.25);
      for(let k=0;k<n;k++){
        const t=(k+.5)/n-.5;
        add(k%2?'gold':'dusk',x+(along?w*t:0),h*.86,z+(along?0:d*t),along?.53:w*.97,.25,along?d*.97:.53,0,'box',false);
      }
    } else {
      const top=clamp(Math.min(w,d)*.43,2.4,5.5), quarter=top*.25;
      add('edge',x,.22,z,w,.44,d);
      add('shell',x,top*.5,z,w*.97,top,d*.97);
      add('edge',x,top-.45,z,w,quarter*.25,d);
      add('roof',x,top,z,w,quarter*.20,d);
      add('tile',x,top+.12,z,w*.91,.09,d*.91);
      for (const side of [-1,1]){
        add('edge',x+w*.482*side,top+.25,z,.17,.48,d);
        add('edge',x,top+.25,z+d*.482*side,w,.48,.16);
        add('rust',x,top*.69,z+d*.492*side,w*.87,.23,.08,0,'box',false);
        for (let j=0;j<Math.max(2,Math.floor(w/1.45));j++){
          const xx=x+w*((j+.5)/Math.max(2,Math.floor(w/1.45))-.5);
          add('edge',xx,top*.42,z+d*.487*side,.13,top*.73,.13,0,'box',false);
          add(j%4===i%4?'teal':'black',xx,top*.82,z+d*.492*side,Math.min(.73,w*.15),.20,.07,0,'box',false);
        }
        add('cream',x+w*.485*side,top*.53,z,.08,.14,d*.83,0,'box',false);
      }
      add('black',x-w*.12,top*.3,z+d*.491,Math.min(3.1,w*.52),top*.58,.13);
      add('edge',x-w*.12,top*.29,z+d*.504,Math.min(2.8,w*.47),top*.50,.10);
      add('amber',x-w*.12,top*.62,z+d*.506,Math.min(2.9,w*.48),.08,.13,0,'box',false);
      const hvacX=x-w*.25,hvacZ=z-d*.20;
      add('edge',hvacX,top+.38,hvacZ,w*.29,.57,d*.26);
      add('concrete',hvacX,top+.71,hvacZ,w*.31,.13,d*.29);
      if(w>5&&d>4){
        for(let t=0;t<5;t++) add('black',hvacX+(t-2)*w*.053,top+.785,hvacZ,w*.018,.03,d*.24,0,'box',false);
        add('cream',x+w*.26,top+.16,z+d*.24,w*.21,.025,d*.27,0,'box',false);
        add('dusk',x+w*.26,top+.175,z+d*.24,w*.175,.03,d*.22,0,'box',false);
        add('gold',x+w*.26,top+.20,z+d*.24,w*.065,.014,d*.16,0,'box',false);
        const ventX=x+w*.22,ventZ=z-d*.22;
        capsule(ventX,top+.35,ventZ,.85,.44,.85,'black');capsule(ventX,top+.63,ventZ,.69,.21,.69,'cream');
        capsule(ventX,top+.76,ventZ,.55,.07,.55,'black');
      }
      if(i%3===0 && d>3 && w>4){
        const towerX=x+w*.28,towerZ=z+d*.09;
        add('edge',towerX,top+1.32,towerZ,.17,2.6,.17);
        add('railing',towerX,top+1.99,towerZ,1.62,.09,.20,.1);
        add('edge',towerX,top+2.35,towerZ,1.05,.42,.24,-.32);
        add('amber',towerX,top+2.68,towerZ,.14,.18,.14,0,'box',false);
      }
    }
  }
  // The perimeter remains distinct from the collision footprint.
  add('earth',W*.5,-.13,-.30,W+1,.44,.6);add('earth',W*.5,-.13,H+.3,W+1,.44,.6);
  add('earth',-.30,-.13,H*.5,.6,.44,H);add('earth',W+.30,-.13,H*.5,.6,.44,H);
  for(let i=0;i<84;i++){
    const edge=i%4,x=edge<2?rand()*W:(edge===2?-.62:W+.62),z=edge>=2?rand()*H:(edge===0?-.62:H+.62);
    add(i%3?'edge':'gold',x,.5,z,.23,1,.23);if(i%7===0) add('amber',x,1.015,z,.21,.10,.21,0,'box',false);
  }
  for(let i=0;i<96;i++){
    const side=i%4,j=(rand()-.5)*2, gap=1+rand()*12;
    const x=side<2?W*(.5+j*.65):side===2?-gap:W+gap;
    const z=side>=2?H*(.5+j*.65):side===0?-gap:H+gap;
    const s=.21+rand()*2.3;
    add(i%3?'berm':'earth',x,(rand()*.45)*s,z,s*1.7,s*.62,s*1.0,rand()*6,'rock',false);
  }
  // Low-profile grit within navigable space; never a false obstruction.
  for(let i=0;i<250;i++){
    const x=rand()*W,z=rand()*H,s=.06+rand()*.25;
    add(i%3?'berm':'sand',x,.02,z,s*1.9,s*.12,s*1.0,rand()*6,'rock',false);
  }
  for(const {key,shape,list} of pool.values()){
    if(!materials.has(key)) {
      materials.set(key,new THREE.MeshLambertMaterial({color:MATS[key],emissive:key==='teal'?0x336e52:key==='amber'?0xbc581c:0,emissiveIntensity:.35}));
    }
    const mesh=new THREE.InstancedMesh(SHAPE[shape],materials.get(key),list.length);
    list.forEach((m,i)=>mesh.setMatrixAt(i,m));mesh.instanceMatrix.needsUpdate=true;
    group.add(mesh);
  }
  const dispose=()=>{scene.remove(group);ground.geometry.dispose();ground.material.dispose();soil.geometry.dispose();soil.material.dispose();tex.dispose();materials.forEach(m=>m.dispose());group.traverse(x=>{if(x.isInstancedMesh) x.dispose();});};
  return {dispose};
}

export function createStage(container) {
  const coarse=matchMedia('(pointer:coarse)').matches;
  let reduced=matchMedia('(prefers-reduced-motion:reduce)').matches;
  const canvas=document.createElement('canvas');
  const context=canvas.getContext('webgl2',{alpha:false,antialias:false,powerPreference:'high-performance'});
  if(!context)throw new Error('WebGL 2 not available');
  const debug=context.getExtension('WEBGL_debug_renderer_info');
  const driver=debug?context.getParameter(debug.UNMASKED_RENDERER_WEBGL):'';
  const software=/swiftshader|llvmpipe|software rasterizer/i.test(driver);
  const renderer=new THREE.WebGLRenderer({canvas,context,alpha:false});
  const maxRatio=Math.min(devicePixelRatio||1,software?.70:coarse?1.35:1.65);
  let ratio=maxRatio, slowFrames=0, fastFrames=0, sinceDraw=0;
  renderer.setPixelRatio(ratio);
  renderer.toneMapping=THREE.ACESFilmicToneMapping;renderer.toneMappingExposure=1.16;
  renderer.outputColorSpace=THREE.SRGBColorSpace;container.replaceChildren(renderer.domElement);
  const scene=new THREE.Scene();scene.background=new THREE.Color(0x9d8060);scene.fog=new THREE.Fog(0xaf8c67,79,166);
  scene.add(new THREE.HemisphereLight(0xfff2d4,0x585f64,2.0));
  const sun=new THREE.DirectionalLight(0xffd0a0,2.65);sun.position.set(27,52,12);
  scene.add(sun,sun.target);
  const fill=new THREE.DirectionalLight(0xa1e5ea,.32);fill.position.set(40,20,65);scene.add(fill);
  let map=PREVIEW, land=null, mapKey=keyFor(map);
  const camera=new THREE.OrthographicCamera(-1,1,1,-1,.1,220);
  const focus=new THREE.Vector3(53,0,41);
  function keyFor(m){return `${m.width}/${m.height}/${m.seed}/`+m.obstacles.map(o=>[o.x,o.y,o.w,o.h,o.kind].join(':')).join('|');}
  const ray=new THREE.Raycaster(), pointer=new THREE.Vector2(), point=new THREE.Vector3(), groundPlane=new THREE.Plane(new THREE.Vector3(0,1,0),0);
  let width=1,height=1,elapsed=0,hasInvalidated=true,wasLobby=true,deviceAspect=1;
  const resize=()=>{width=container.clientWidth||1;height=container.clientHeight||1;deviceAspect=width/height;renderer.setSize(width,height,false);hasInvalidated=true;};
  const observer=new ResizeObserver(resize);observer.observe(container);resize();
  function setMap(next) {
    if (!next || !(next.width>0 && next.height>0) || !Array.isArray(next.obstacles)) return;
    const key=keyFor(next);
    if(mapKey===key)return;
    land?.dispose();land=null;map=next;mapKey=key;hasInvalidated=true;
  }
  function aimFromScreen(clientX, clientY, tank) {
    const rect=renderer.domElement.getBoundingClientRect();
    pointer.set((clientX-rect.left)/Math.max(1,rect.width)*2-1, -(clientY-rect.top)/Math.max(1,rect.height)*2+1);
    ray.setFromCamera(pointer,camera);
    if(!ray.ray.intersectPlane(groundPlane,point))return tank.aim;
    if(Math.hypot(point.x-tank.x,point.z-tank.y)<.3) return tank.aim;
    return Math.atan2(point.z-tank.y,point.x-tank.x);
  }
  let view=46;
  function draw(dt, tank, lobby, shake=0) {
    elapsed+=dt;sinceDraw+=dt;
    if(lobby&&reduced&&!hasInvalidated&&wasLobby)return;
    if(!hasInvalidated&&wasLobby===lobby&&sinceDraw<(software?.083:lobby?.032:0))return;
    sinceDraw=0;
    if(!software&&!lobby&&!hasInvalidated){
      if(dt>.026){slowFrames++;fastFrames=0;}else if(dt<.019){fastFrames++;slowFrames=Math.max(0,slowFrames-2);}else{fastFrames=0;slowFrames=Math.max(0,slowFrames-1);}
      if(slowFrames>=45&&ratio>.72){ratio=Math.max(.70,ratio*.84);renderer.setPixelRatio(ratio);slowFrames=0;}
      if(fastFrames>=420&&ratio<maxRatio){ratio=Math.min(maxRatio,ratio+.12);renderer.setPixelRatio(ratio);fastFrames=0;}
    }
    let cx,cy,spread;
    if(lobby){
      cx=map.width*(deviceAspect>1.1?.47:.61)+(reduced?0:Math.sin(elapsed*.19)*1.1);
      cy=map.height*.45+(reduced?0:Math.cos(elapsed*.21)*1.4);
      spread=deviceAspect>1.24?Math.max(47,59-Math.max(0,deviceAspect-1.6)*6):48;
    }else if(tank){
      cx=clamp(tank.x,-1,map.width+1);cy=clamp(tank.y,-1,map.height+1);spread=deviceAspect<.95?42:33;
    }else{cx=map.width*.53;cy=map.height*.52;spread=46;}
    const lerp=reduced||hasInvalidated||wasLobby!==lobby?1:1-Math.exp(-dt*(lobby?3:7));
    focus.x+=(cx-focus.x)*lerp;focus.z+=(cy-focus.z)*lerp;view+=(spread-view)*lerp;
    const jitter=reduced?0:shake;const x=focus.x+Math.sin(elapsed*122)*jitter,z=focus.z+Math.cos(elapsed*96)*jitter;
    camera.position.set(x,48,z+32);camera.lookAt(x,0,z);camera.updateMatrixWorld();
    camera.left=-view*deviceAspect*.5;camera.right=-camera.left;camera.top=view*.5;camera.bottom=-camera.top;camera.updateProjectionMatrix();
    sun.position.set(focus.x-26,46,focus.z-33);sun.target.position.copy(focus);
    if(!land)land=createMap(scene,map);
    renderer.render(scene,camera);hasInvalidated=false;wasLobby=lobby;
  }
  return {scene,camera,canvas:renderer.domElement,setMap,draw,aimFromScreen,invalidate(){hasInvalidated=true;},setReduced(value){reduced=!!value;hasInvalidated=true;},getMap:()=>map,dispose(){observer.disconnect();land?.dispose();renderer.dispose();}};
}
