import * as T from './vendor/three.module.mjs';

const TAU=Math.PI*2;
const clamp=(v,a,b)=>Math.min(b,Math.max(a,v));
const colors={ink:0x211b18,iron:0x3d4240,steel:0x64665a,sand:0x8c6848,rust:0x754332,amber:0xffbd56,teal:0x6cebd1,enemy:0xff8a64};
function seeded(seed=1857){return ()=>((seed=Math.imul(seed,1664525)+1013904223|0)>>>0)/4294967296;}
const cinderGeometry=[
  [800,480,152,156,'relay'],[558,480,122,64,'railcar'],[1042,480,122,64,'railcar'],
  [262.5,480,55,148,'barrier'],[1337.5,480,55,148,'barrier'],
  [318,244,148,78,'depot'],[1282,716,148,78,'depot'],[315.5,709,121,82,'depot'],[1284.5,251,121,82,'depot'],
  [733.5,237,157,64,'barrier'],[866.5,723,157,64,'barrier'],[589,631.5,82,63,'cargo'],[1011,328.5,82,63,'cargo'],
  [599.5,348,61,52,'cargo'],[1000.5,612,61,52,'cargo'],[496,115,106,58,'slag'],[1104,845,106,58,'slag'],[518,838.5,112,59,'slag'],[1082,121.5,112,59,'slag']
];
// Only used before the server manifest arrives. Live colliders always come from the welcome packet.
const cinderPads=[[112,144],[118,338],[118,622],[112,816],[1488,816],[1482,622],[1482,338],[1488,144],[656,102],[944,858],[973,112],[627,848],[352,388],[1248,572],[360,570],[1240,390]].map(([x,y])=>({x,y}));
const pendingMap={id:'cinder-relay',width:1600,height:960,railY:480,tankRadius:19,obstacles:cinderGeometry.map(([x,y,w,h,type])=>({x,y,w,h,type})),spawns:cinderPads};

function groundTexture(){
  const c=document.createElement('canvas');c.width=c.height=512;const g=c.getContext('2d');const n=512;
  const r=seeded(915),samples=[8,18,43,99].map(k=>({k,p:Array.from({length:k*k},r)}));
  function sample({k,p},x,y){const u=x*k/n,v=y*k/n,ai=Math.floor(u),bi=Math.floor(v),a=u-ai,b=v-bi;
    const ix=ai%k,iy=bi%k,jx=(ix+1)%k,jy=(iy+1)%k,tx=a*a*(3-2*a),ty=b*b*(3-2*b);
    const l=p[iy*k+ix]*(1-tx)+p[iy*k+jx]*tx,rr=p[jy*k+ix]*(1-tx)+p[jy*k+jx]*tx;return l*(1-ty)+rr*ty;}
  const im=g.createImageData(n,n);
  for(let y=0;y<n;y++)for(let x=0;x<n;x++){
    const f=sample(samples[0],x,y)*26+sample(samples[1],x,y)*19+sample(samples[2],x,y)*13+sample(samples[3],x,y)*10+(r()-.5)*25;
    const i=(y*n+x)*4;im.data[i]=105+f;im.data[i+1]=77+f*.83;im.data[i+2]=54+f*.69;im.data[i+3]=255;
  }g.putImageData(im,0,0);
  for(let i=0;i<750;i++){const x=r()*n,y=r()*n,d=1+r()*2.4;g.fillStyle=r()>.26?'#2e21164a':'#d0a47965';g.fillRect(x,y,d,d*.62);}
  const tex=new T.CanvasTexture(c);tex.colorSpace=T.SRGBColorSpace;tex.wrapS=tex.wrapT=T.RepeatWrapping;tex.anisotropy=2;return tex;
}
function softTexture(kind){
  const c=document.createElement('canvas');c.width=c.height=96;const g=c.getContext('2d');
  const grad=g.createRadialGradient(48,48,1,48,48,47);
  if(kind==='dust'){grad.addColorStop(0,'#fff8');grad.addColorStop(.46,'#fff5');grad.addColorStop(1,'#fff0');}
  else{grad.addColorStop(0,'#130d09de');grad.addColorStop(.53,'#15100bc9');grad.addColorStop(.81,'#21150e48');grad.addColorStop(1,'#26170c00');}
  g.fillStyle=grad;g.fillRect(0,0,96,96);const map=new T.CanvasTexture(c);map.colorSpace=T.SRGBColorSpace;return map;
}

const boxGeo=new T.BoxGeometry(1,1,1);
const cylGeo=new T.CylinderGeometry(1,1,1,10,1);
const bevelGeo=(()=>{
  const s=new T.Shape();s.moveTo(-.37,-.5);s.lineTo(.37,-.5);s.lineTo(.5,-.32);s.lineTo(.5,.32);s.lineTo(.37,.5);s.lineTo(-.37,.5);s.lineTo(-.5,.32);s.lineTo(-.5,-.32);s.closePath();
  const g=new T.ExtrudeGeometry(s,{depth:.83,bevelEnabled:true,steps:1,bevelSegments:1,bevelSize:.045,bevelThickness:.08});g.rotateX(-Math.PI/2);g.translate(0,-.415,0);return g;
})();
const rockA=new T.IcosahedronGeometry(1,0),rockB=new T.DodecahedronGeometry(1,0);
const yAxis=new T.Vector3(0,1,0);
const tmp=new T.Object3D();
class Batch {
  constructor(){this.data=new Map();}
  add(geom,x,y,z,w,h,d,color,ry=0,rx=0,rz=0,m=0){
    const key=`${geom.id}:${m}`;
    if(!this.data.has(key))this.data.set(key,{geom,m,items:[]});
    this.data.get(key).items.push([x,y,z,w,h,d,color,ry,rx,rz]);
  }
  box(...args){this.add(boxGeo,...args);}
  cyl(...args){this.add(cylGeo,...args);}
  baked(shading=true){
    const g=new T.BufferGeometry(),vertices=Array.from(this.data.values()).reduce((n,{geom,items})=>n+(geom.index?.count||geom.attributes.position.count)*items.length,0);
    const ps=new Float32Array(vertices*3),cs=new Float32Array(vertices*3);
    const normalMat=new T.Matrix3(),p=new T.Vector3(),norm=new T.Vector3(),sun=new T.Vector3(-.55,.86,-.34).normalize(),tint=new T.Color();let offset=0;
    for(const {geom,m,items} of this.data.values()){
      const pos=geom.attributes.position,normal=geom.attributes.normal,index=geom.index,count=index?.count||pos.count;
      for(const [x,y,z,w,h,d,color,ry,rx,rz] of items){
        tmp.position.set(x,y,z);tmp.scale.set(w,h,d);tmp.rotation.set(rx,ry,rz);tmp.updateMatrix();normalMat.getNormalMatrix(tmp.matrix);tint.set(color);
        for(let j=0;j<count;j++){
          const k=index?index.getX(j):j;
          p.fromBufferAttribute(pos,k).applyMatrix4(tmp.matrix);ps[offset]=p.x;ps[offset+1]=p.y;ps[offset+2]=p.z;
          if(m||!shading){cs[offset]=tint.r;cs[offset+1]=tint.g;cs[offset+2]=tint.b;}
          else{
            norm.fromBufferAttribute(normal,k).applyNormalMatrix(normalMat);
            const warm=Math.max(0,norm.dot(sun)),sky=Math.max(0,norm.y);
            cs[offset]=tint.r*(.56+warm*.53+sky*.22);cs[offset+1]=tint.g*(.54+warm*.45+sky*.22);cs[offset+2]=tint.b*(.49+warm*.36+sky*.23);
          }offset+=3;
        }
      }
    }
    g.setAttribute('position',new T.BufferAttribute(ps,3));g.setAttribute('color',new T.BufferAttribute(cs,3));return g;
  }
  flush(scene){
    const shade=new T.MeshBasicMaterial();
    // Flat industrial panels can be lit per vertex. This avoids a stack of per-pixel
    // Lambert lights and tone mapping in software WebGL while preserving lit 3D faces.
    shade.onBeforeCompile=shader=>{
      shader.vertexShader=shader.vertexShader.replace('#include <color_vertex>',`#include <color_vertex>
        mat3 im = mat3(instanceMatrix);
        vec3 nn = normalize(mat3(modelMatrix) * (im * (normal / vec3(dot(im[0],im[0]),dot(im[1],im[1]),dot(im[2],im[2])))));
        float sun = max(0.0, dot(nn,normalize(vec3(-0.55,0.86,-0.34))));
        float sky = max(0.0,nn.y);
        vColor.rgb *= vec3(0.53,0.51,0.46) + sun * vec3(0.53,0.45,0.36) + sky * vec3(0.22,0.22,0.23);
      `);
    };
    shade.customProgramCacheKey=()=> 'meridian-baked-sun-v1';
    const mats=[shade,new T.MeshBasicMaterial()];const tint=new T.Color();
    for(const {geom,m,items} of this.data.values()){
      const mesh=new T.InstancedMesh(geom,mats[m],items.length);let i=0;
      for(const [x,y,z,w,h,d,color,ry,rx,rz] of items){
        tmp.position.set(x,y,z);tmp.scale.set(w,h,d);tmp.rotation.set(rx,ry,rz);tmp.updateMatrix();mesh.setMatrixAt(i,tmp.matrix);mesh.setColorAt(i++,tint.set(color));
      }scene.add(mesh);
    }
  }
}
function paintedLabel(scene,txt,x,y,z,w,angle=0,kind='roof'){
  const c=document.createElement('canvas');c.width=512;c.height=160;const g=c.getContext('2d');
  g.fillStyle=kind==='roof'?'#e6ae69dc':'#f4b868dc';g.strokeStyle='#e5ad698e';g.lineWidth=4;
  g.font='900 104px monospace';g.textAlign='center';g.textBaseline='middle';g.fillText(txt,256,85,430);
  g.strokeRect(3,9,506,142);g.fillRect(15,20,12,120);g.fillRect(485,20,12,120);
  const tex=new T.CanvasTexture(c);tex.colorSpace=T.SRGBColorSpace;
  const mesh=new T.Mesh(new T.PlaneGeometry(1,1),new T.MeshBasicMaterial({map:tex,transparent:true,depthWrite:false,polygonOffset:true,polygonOffsetFactor:-2,side:T.DoubleSide}));
  mesh.rotation.set(-Math.PI/2,0,-angle);mesh.position.set(x,y,z);mesh.scale.set(w,w*.3125,1);scene.add(mesh);
}

function buildMap(map,groundTex,shadowTex,dustTex,compact){
  const {obstacles,spawns}=map, ww=map.width, hh=map.height, edge=map.edge??5;
  const group=new T.Group(),r=seeded(611),b=new Batch(),shadows=[],glows=[];
  function shadow(x,z,w,d,a=.55){shadows.push([x,z,w,d,a]);}
  function glow(x,y,z,s,c){if(!compact)glows.push({x,y,z,s,c});}
  const ground=new T.Mesh(new T.PlaneGeometry(ww+190,hh+190),new T.MeshBasicMaterial({map:groundTex,color:0xffead4}));
  ground.rotation.x=-Math.PI/2;ground.position.set(ww/2,-.035,hh/2);groundTex.repeat.set((ww+190)/51,(hh+190)/51);group.add(ground);
  // Outboard geology frames the yard. These shapes stay outside the collision perimeter.
  for(let i=0;i<(compact?48:126);i++){
    const side=i%4, of=3+r()*28,p=r();
    const x=side===0?-of:side===1?ww+of:-24+p*(ww+48);
    const z=side===2?-of:side===3?hh+of:-20+p*(hh+40);
    if(x>-1&&x<ww+1&&z>-1&&z<hh+1)continue;
    const w=1+r()*9,h=.25+r()*Math.min(5,of*.37),d=1+r()*8;
    b.add(i%2?rockA:rockB,x,h*.25,z,w,h,d,[0x64452f,0x8b6445,0x80593b,0x9b7050,0x443627][i%5],r()*TAU,r()*.45,r()*.3);
    if(i%3!==0)shadow(x+w*.25,z+d*.15,w*2.3,d*2.15,.4);
    if(!compact&&i%4===0){ for(let j=0;j<3;j++)b.add(rockA,x+(r()-.5)*w*3,r()*.3,z+(r()-.5)*d*2,r()*2,.2+r()*.5,r()*1.8,0x705039,r()*TAU); }
  }
  // Sparse scree and worn shallow track details are deliberately driveable.
  for(let i=0;i<(compact?103:780);i++){
    const x=r()*ww,z=r()*hh,k=r();const w=(.1+r()*.75)*(k>.94?2:1),d=w*(.3+r()*.8);
    if(k<.44)b.box(x,.005,z,w,.025,d,[0x6b4c35,0x8e6548,0xa17c57,0x4f3c2b][i%4],r()*TAU);
    else if(k<.66)b.add(rockA,x,.035,z,w,.035+r()*.12,d,[0x856144,0xb08a64,0x614530][i%3],r()*TAU);
    else if(k<.80){const tall=.06+r()*.19;b.box(x,tall*.35,z,.025,tall,.025,0x664e36,0,(r()-.5)*1.3,(r()-.5)*1.4);b.box(x+.06,tall*.3,z+.035,.026,tall*.9,.024,0xae8b56,0,(r()-.5)*1.3,(r()-.5)*1.4);}
    else if(k>.97)shadow(x,z,2+r()*4,1+r()*2,.19);
  }
  // Survey pins and boundary posts establish the operational perimeter without a UI overlay.
  for(let pass=0;pass<4;pass++){
    const horiz=pass%2===0,len=horiz?ww:hh,base=pass<2?.62:(horiz?hh:ww)-.62;
    for(let t=0;t<=len;t+=compact?6.4:3.2){
      const x=horiz?t:base,z=horiz?base:t;
      b.box(x,.025,z,horiz?1.7:.12,.046,horiz?.12:1.7,0xaf8558);
      if(Math.round(t/(compact?6.4:3.2))%4===0){
        b.box(x,.5,z,.24,1.1,.24,0x322c24);b.box(x,.91,z,.28,.18,.28,0xd8a45e);b.box(x,1.04,z,.23,.11,.23,0x423d30);
        b.box(x,.03,z,horiz?1.4:.74,.035,horiz?.74:1.4,0x64462f);
      }
    }
  }
  // Rail geometry follows the manifest's east-west centerline. Low-profile sleepers stay driveable.
  const ry=map.railY??hh*.52;
  if(Number.isFinite(ry)&&ry>0&&ry<hh){
    // Ballast reads as a broad driveable corridor, not an artificial floor grid.
    for(const [lo,hi] of [[-10,ww*.455],[ww*.545,ww+10]]){
      b.box((lo+hi)/2,-.008,ry,hi-lo,.06,3.40,0x73553d);
      b.box((lo+hi)/2,-.014,ry-.06,hi-lo,.046,4.7,0x806046);
    }
    b.box(ww*.32,-.009,ry-4.17,ww*.40,.05,2.8,0x775a42);
    for(const z of [ry,ry-4.2]){
      for(let x=-10;x<ww+10;x+=compact?1.5:.93){
        if(z!==ry&&(x>ww*.52||x<ww*.12))continue;
        if(z===ry&&x>ww*.47&&x<ww*.52)continue;
        b.box(x,.02,z,.31+r()*.1,.09,2.42,[0x302420,0x493227,0x51372a,0x624331][Math.floor(r()*4)],(r()-.5)*.11);
        if(!compact&&(Math.floor((x+10)/.93)&1)===0){b.box(x,.079,z-.68,.11,.068,.29,0x37332e);b.box(x,.079,z+.68,.11,.068,.29,0x37332e);}
      }
      const segments=z===ry?[[-10,ww*.47],[ww*.52,ww+10]]:[[ww*.12,ww*.52]];
      for(const [lo,hi] of segments)for(const q of [-.69,.69]){
        b.box((lo+hi)/2,.104,z+q,hi-lo,.125,.13,0x544339);b.box((lo+hi)/2,.173,z+q,hi-lo,.028,.072,0xa0866c);
      }
    }
  }
  const materialSets={depot:[0x5d6053,0x87836e,0x343c3a],relay:[0x4e5c54,0x596f65,0x273535],container:[0x7c533f,0x9b694d,0x4c362a],railcar:[0x655044,0x80604f,0x332e2a],barrier:[0x81705b,0xa48a6a,0x4e473c],crates:[0x67634b,0x807859,0x454636]};
  const materialFor=tag=>materialSets[tag]||materialSets.barrier;
  function striped(x,y,z,w,rot=0){
    b.box(x,y,z,w,.065,.37,0x3b3529,rot);
    for(let j=.32;j<w/2;j+=compact?1.15:.59)for(const sign of [-1,1]){
      const t=j*sign;b.box(x+Math.cos(rot)*t,y+.042,z-Math.sin(rot)*t,.26,.036,.36,0xce9250,rot+.47);
    }
  }
  function fan(x,y,z,s){
    b.box(x,y-.03,z,s,.24,s,0x443f35);b.cyl(x,y+.105,z,s*.36,.07,s*.36,0x242a28);
    for(let i=0;i<(compact?3:6);i++)b.box(x,y+.15,z,s*.66,.036,s*.056,0x83816f,i*Math.PI/6);
    b.cyl(x,y+.19,z,s*.115,.055,s*.115,0x35332b);
  }
  function lamp(x,y,z,amber=true){
    b.box(x,y,z,.32,.22,.25,0x393830);b.box(x,y+.105,z,.22,.061,.18,amber?0xffb760:0x73e8c8,0,0,0,1);
    glow(x,y+.23,z,1.6,amber?0xffbc57:0x72ead0);
  }
  for(const [i,o] of obstacles.entries()){
    const {x,z,w,d}=o;const type=/relay|tower|core|station|generator/.test(o.kind)?'relay':/rock|cliff|boulder|berm|slag/.test(o.kind)?'rocks':/rail|wagon|carriage/.test(o.kind)?'railcar':/depot|warehouse|shed|hangar|bunker|building|concrete/.test(o.kind)?'depot':/crate|cargo|supply|scrap/.test(o.kind)?'crates':/container|stack/.test(o.kind)?'container':'barrier';
    const [wall,roof,trim]=materialFor(type);
    const sm=Math.min(w,d),h=type==='relay'?clamp(sm*.53,1.25,5.7):type==='depot'?clamp(sm*.47,1.2,4.2):type==='barrier'?clamp(sm*.36,.76,1.65):type==='railcar'?clamp(sm*.37,1.15,3.3):clamp(sm*.42,1.05,3.6);
    shadow(x+w*.09,z+d*.16,w*1.63,d*1.68,.74);
    if(type==='rocks'){
      // Broad ballast crib marks the real, rectangular rubble collision footprint.
      b.box(x,.061,z,w,.111,d,0x625443);b.box(x,.131,z,w*.96,.09,d*.935,0x796249);
      for(const side of [-1,1]){
        b.box(x,.21,z+side*d*.486,w*.982,.19,.14,0x92744f);
        b.box(x+side*w*.485,.21,z,.14,.19,d*.99,0x92744f);
      }
      b.add(rockB,x,h*.3,z,w*.51,h*.78,d*.51,0x79583f,i*.4);
      for(let j=0;j<(compact?3:7);j++)b.add(j%2?rockB:rockA,x+(r()-.5)*w*.82,h*(.16+r()*.19),z+(r()-.5)*d*.75,w*(.1+r()*.19),h*(.3+r()*.55),d*(.15+r()*.18),[0x9c7754,0x644832,0x826448][j%3],r()*TAU);
      continue;
    }
    if(type==='crates'){
      const n=w>d?3:2,m=d>w?3:2;
      b.box(x,.16,z,w,.29,d,0x54422e);
      for(let a=0;a<n;a++)for(let f=0;f<m;f++){
        const cx=x-w/2+(a+.5)*w/n,cz=z-d/2+(f+.5)*d/m,cw=w/n*.89,cd=d/m*.89,ch=h*(.44+r()*.56);
        b.box(cx,ch*.5,cz,cw,ch,cd,[wall,0x655344,0x665b41][(a*2+f)%3]);
        b.box(cx,ch+.02,cz,cw*.91,.1,cd*.85,roof);for(const dt of [-.27,.27])b.box(cx+dt*cw,ch+.095,cz,cw*.075,.075,cd,trim);
      }
      continue;
    }
    if(type==='container'||type==='railcar'){
      const train=type==='railcar', split=(w>d&&d>7)?2:1,len=w>d?w:d,wide=w>d?d:w,rot=w>d?0:Math.PI/2;
      for(let s=0;s<split;s++){
        const zf=(s-(split-1)/2)*wide/split,xx=x+Math.sin(rot)*zf,zz=z+Math.cos(rot)*zf,wd=wide/split*.94,df=train?.33:0;
        b.box(xx,.23,zz, len*.97,.42,wd*.91,trim,rot);
        b.box(xx,h*.51+df,zz,len*.97,h*.86,wd*.98,wall,rot);
        b.box(xx,h*.96+df,zz,len*.99,.13,wd*.98,roof,rot);
        for(let j=-len*.46;j<=len*.46;j+=Math.max(compact?1.35:.48,len/(compact?8:27))){
          const cx=xx+Math.cos(rot)*j,cz=zz-Math.sin(rot)*j, rr=Math.sin(rot)*wd*.491, rs=Math.cos(rot)*wd*.491;
          b.box(cx+rr,h*.50+df,cz+rs,.18,h*.84,.10,roof,rot);
          b.box(cx-rr,h*.50+df,cz-rs,.18,h*.84,.10,roof,rot);
          b.box(cx,h*.966+df+.08,cz,.12,.09,wd*.89,wall,rot);
        }
        for(const f of [-.45,.45]){
          const dx=Math.cos(rot)*len*f,dz=-Math.sin(rot)*len*f;
          b.box(xx+dx,h*.57+df,zz+dz,.16,h,wd*1.02,trim,rot);
          if(train)for(const q of [-.31,.31])b.cyl(xx+dx+Math.sin(rot)*q*wd,.29,zz+dz+Math.cos(rot)*q*wd,.32,.19,.32,0x242521,rot,Math.PI/2);
        }
        if(!compact&&len>5&&i%3!==2)paintedLabel(group,train?`M / ${20+i}`:`CX–${2+i}`,xx,h*.966+df+.142,zz,Math.min(len*.5,wd*2.2),rot);
      }
      continue;
    }
    b.box(x,.2,z,w,.37,d,trim);
    b.box(x,h*.50,z,w*.97,h*.91,d*.96,wall);
    b.box(x,h*.965,z,w*.99,.24,d*.98,roof);
    // Girders, service conduits, crash strips, hatches and rooftop plant.
    for(const side of [-1,1]){
      const sz=z+side*d*.479,sx=x+side*w*.479;
      b.box(x,h*.17,sz,w*.985,.16,.125,0x444039);b.box(sx,h*.17,z,.125,.16,d*.984,0x444039);
      b.box(x,h*.846,sz,w*.98,.15,.12,trim);b.box(sx,h*.848,z,.135,.14,d*.985,trim);
      for(let j=-w*.43;j<w*.48;j+=Math.max(compact?2.1:.8,w/(compact?4:9)))b.box(x+j,h*.48,sz,.115,h*.81,.115,trim);
      for(let j=-d*.44;j<d*.48;j+=Math.max(compact?1.9:.8,d/(compact?4:7)))b.box(sx,h*.47,z+j,.115,h*.80,.115,trim);
    }
    if(type==='barrier'){
      const along=w>=d;
      striped(x,h+0.13,z,Math.max(w,d)*.8,along?0:Math.PI/2);
      for(const s of [-1,1])b.box(x+s*w*.42,h*.62,z,.27,h*.9,d*.94,trim);
    }else{
      striped(x,h*.965+.15,z+d*.37,w*.89);
      b.box(x,h*.97+.23,z-d*.42,w*.9,.27,.3,trim);
      b.box(x,h*.42,z+d*.489,w*.31,h*.61,.11,trim);
      for(let k=0;k<6;k++)b.box(x,h*.2+k*h*.083,z+d*.504,w*.29,.065,.052,wall);
      lamp(x-w*.37,h*.94,z+d*.425);lamp(x+w*.37,h*.94,z+d*.425,type!=='relay');
      if(w>4.2&&d>3.3){
        const f=Math.min(w*.19,d*.28,1.75);
        fan(x+w*.32,h*1.0+.24,z-d*.19,f);fan(x+w*.32,h*1.0+.24,z+.09*d,f);
        b.box(x-w*.33,h*1.0+.21,z-d*.16,w*.16,.54,d*.23,trim);
        for(let j=0;j<4;j++)b.box(x-w*.38+j*w*.025,h*1.0+.51,z-d*.16,.073,.12,d*.2,0x8b8068);
        if(!compact||type==='relay')paintedLabel(group,type==='relay'?'RLY–07':`0${(i%9)+1}`,x-w*.08,h*.965+.126,z-d*.17,Math.min(w*.47,d*1.3));
      }
    }
    if(type==='relay'){
      const mx=x+w*.34,mz=z-d*.34,h2=h+Math.min(7.2,sm*.54);
      b.box(mx,h+.15,mz,1.25,.37,1.25,0x403d30);
      for(const dx of [-.43,.43])for(const dz of [-.43,.43])b.box(mx+dx,(h+h2)/2,mz+dz,.12,h2-h,.12,0x383b35);
      for(let j=h+.7;j<h2;j+=.83){b.box(mx,j,mz,.99,.1,.99,0x625542);b.box(mx,j+.39,mz+.43,.08,1.05,.09,0x454139,0,0,.64);}
      b.cyl(mx,h2+.17,mz,.58,.25,.58,0x525549);b.cyl(mx,h2+.72,mz,.065,.95,.065,0x48453b);lamp(mx,h2+1.25,mz,false);
      b.box(mx+.5,h2-.58,mz,1.48,.28,.47,0x767968,.32,.12);shadow(mx+.8,mz+.4,4,4,.34);
    }
  }
  // Faded airframe-size pad marks and edge lights anchor the end yards.
  for(const [i,p] of spawns.entries()){
    const {x,z}=p,s=map.unitRadius*2.7;
    if(!Number.isFinite(x)||!Number.isFinite(z))continue;
    for(const dx of [-1,1])for(const dz of [-1,1]){
      b.box(x+dx*s,.038,z+dz*(s-.54),.13,.05,1.2,0x9a8f69);
      b.box(x+dx*(s-.54),.038,z+dz*s,1.2,.05,.13,0x9a8f69);
      b.box(x+dx*s,.048,z+dz*s,.19,.06,.19,0xb7ad74,0,0,0,1);
    }
    b.box(x,.03,z-s,s*.57,.065,.17,0xb49867);b.box(x,.03,z+s,s*.57,.065,.17,0xb49867);
    if(!compact&&i<3)paintedLabel(group,`P–${i+1}`,x,.047,z+s*.57,Math.min(2.35,s*.7));
  }
  // Fence runs outside the live yard, poles and visual-only catenary.
  for(const side of [-1,1]){
    const z=side<0?-1.45:hh+1.45;
    for(let x=2;x<ww-1;x+=compact?9.2:4.6){
      if(x>ww*.35&&x<ww*.48)continue;
      b.box(x,.68,z,.13,1.32,.14,0x37342c);b.box(x,1.31,z,.19,.11,.19,0x817354);
      b.box(x-(compact?4.55:2.25),.77,z,compact?9.07:4.46,.035,.055,0x60503a);if(!compact)b.box(x-2.25,1.08,z,4.46,.035,.045,0x524533);
      if(x<4||x>ww-10||Math.floor(x/4.6)%7===0)lamp(x,1.39,z);
    }
  }
  if(compact)group.add(new T.Mesh(b.baked(),new T.MeshBasicMaterial({vertexColors:true})));else b.flush(group);
  if(shadows.length){
    const sm=new T.InstancedMesh(new T.PlaneGeometry(1,1),new T.MeshBasicMaterial({map:shadowTex,transparent:true,depthWrite:false,opacity:.58,polygonOffset:true,polygonOffsetFactor:-2}),shadows.length);
    shadows.forEach(([x,z,w,d,a],i)=>{tmp.rotation.set(-Math.PI/2,0,0);tmp.position.set(x,.008+i*.00001,z);tmp.scale.set(w,d,1);tmp.updateMatrix();sm.setMatrixAt(i,tmp.matrix);sm.setColorAt(i,new T.Color(a,a,a));});group.add(sm);
  }
  if(glows.length){
    const gm=new T.InstancedMesh(new T.PlaneGeometry(1,1),new T.MeshBasicMaterial({map:dustTex,transparent:true,depthWrite:false,opacity:.35,blending:T.AdditiveBlending,side:T.DoubleSide}),glows.length);
    glows.forEach(({x,y,z,s,c},i)=>{tmp.rotation.set(-Math.PI/2,0,0);tmp.position.set(x,y,z);tmp.scale.set(s,s,1);tmp.updateMatrix();gm.setMatrixAt(i,tmp.matrix);gm.setColorAt(i,new T.Color(c));});group.add(gm);
  }
  return group;
}

const ringGeo=new T.RingGeometry(.933,1,36);ringGeo.rotateX(-Math.PI/2);
const ringBackdropGeo=new T.RingGeometry(.904,1.027,36);ringBackdropGeo.rotateX(-Math.PI/2);
const dashGeo=new T.RingGeometry(.89,1,10,1,Math.PI*.12,Math.PI*.25);dashGeo.rotateX(-Math.PI/2);
const markerGeo=new T.PlaneGeometry(1,1);
const healthGeo=new T.PlaneGeometry(1,1);
const roleColors={me:colors.teal,other:colors.enemy,ally:0xa3eddb};
function facing(a){return -a-Math.PI/2;}
const paints={olive:[0x5e6950,0x899476],sand:[0x9c7951,0xc1a67b],slate:[0x53626b,0x7e919b],crimson:[0x8f4141,0xae6460],arctic:[0x8b9799,0xc0c6bc],cobalt:[0x3b6488,0x648caf]};
const decalWhite=0xe1d2a8;
function stencil(b,decal){
  if(decal==='stripes'){
    b.box(-.23,1.505,-.19,.10,.017,.46,decalWhite,-.47);b.box(-.06,1.505,-.21,.095,.017,.46,decalWhite,-.47);
  }else if(decal==='chevron'){
    b.box(-.31,1.505,-.21,.36,.017,.065,decalWhite,-.55);b.box(-.014,1.505,-.21,.36,.017,.065,decalWhite,.55);
  }else if(decal==='star'){
    b.add(starGeo,-.19,1.509,-.24,.42,.07,.42,decalWhite);
  }
}
const starGeo=(()=>{
  const p=new T.Shape();for(let i=0;i<10;i++){const a=-Math.PI*.5+i*TAU*.1,rr=i%2?.24:.48,x=Math.cos(a)*rr,y=Math.sin(a)*rr;i===0?p.moveTo(x,y):p.lineTo(x,y);}p.closePath();
  const g=new T.ShapeGeometry(p);g.rotateX(-Math.PI/2);return g;
})();
function compactVehicleParts(){
  const hull=new Batch(),turret=new Batch();
  for(const side of [-1,1]){
    const x=side*.96;
    hull.box(x,.35,0,.59,.61,2.72,0x4a493e);
    hull.box(x,.68,0,.64,.23,2.55,0xe6e2d7);
    hull.box(x,.81,-.85,.34,.09,.37,0xf8ead0);
    for(const z of [-.86,0,.86])hull.box(x+side*.30,.32,z,.045,.29,.18,0x727163);
  }
  hull.add(bevelGeo,0,.58,0,1.57,.70,2.58,0xf8f1dd);hull.box(0,.96,.77,.70,.12,.57,0x555748);
  turret.add(bevelGeo,0,1.14,-.05,1.45,.52,1.18,0xfff8e9);
  turret.box(0,1.24,-1.28,.235,.165,1.55,0xd1c8b1);turret.box(0,1.24,-1.94,.325,.235,.42,0x999684);
  turret.box(.28,1.48,.06,.41,.11,.38,0xc7c5b9);turret.box(-.36,1.48,.15,.24,.105,.28,0x6d7063);
  return [hull.baked(),turret.baked()];
}

function tankModel(role,shadowTex,skin,decal){
  const mine=role==='me',ally=role==='ally';
  const [base,armor]=paints[skin]||(mine?[0x4c735f,0x768978]:ally?[0x52684f,0x7f8c6e]:[0x8d5543,0xa2745b]);
  const accent=roleColors[role],lit=mine?0x9ce9cb:ally?accent:0xf99b70;
  const root=new T.Group(),hull=new T.Group(),turret=new T.Group();root.add(hull,turret);
  const sh=new T.Mesh(markerGeo,new T.MeshBasicMaterial({map:shadowTex,transparent:true,depthWrite:false,opacity:.76}));sh.position.set(.13,.016,.28);sh.scale.set(4.2,4.35,1);sh.rotation.x=-Math.PI/2;root.add(sh);
  const ringMat=new T.MeshBasicMaterial({color:accent,transparent:true,opacity:mine?.64:.42,depthWrite:false,side:T.DoubleSide});
  const ring=new T.Mesh(ringGeo,ringMat);ring.position.y=.055;ring.scale.setScalar(mine?1.82:1.74);root.add(ring);
  if(mine){const backing=new T.Mesh(ringBackdropGeo,new T.MeshBasicMaterial({color:0x20312a,transparent:true,opacity:.87,depthWrite:false,side:T.DoubleSide}));backing.position.y=.044;backing.scale.setScalar(1.82);root.add(backing);ring.renderOrder=2;}
  const dashMat=new T.MeshBasicMaterial({color:accent,transparent:true,opacity:.82,depthWrite:false,side:T.DoubleSide});
  for(let i=0;i<4;i++){const dash=new T.Mesh(dashGeo,dashMat);dash.rotation.y=i*Math.PI/2;dash.position.y=.069;dash.scale.setScalar(mine?1.84:1.76);hull.add(dash);}
  let b=new Batch();
  for(const side of [-1,1]){
    const x=side*.95;
    b.add(bevelGeo,x,.32,0,.57,.56,2.77,0x28302d);
    b.box(x,.52,0,.59,.15,2.52,0x393936);
    b.add(bevelGeo,x,.63,0,.65,.18,2.57,base);
    for(let i=0;i<10;i++){
      const z=(i-4.5)*.25;
      b.box(side*1.235,.33,z,.075,.30,.125,0x454540);
      b.box(x,.697,z,.51,.047,.106,i%3===0?armor:base);
    }
    for(const z of [-1.02,-.51,0,.51,1.02]){
      b.cyl(x+side*.20,.31,z,.215,.13,.215,0x646154,0,0,Math.PI/2);
      b.cyl(x+side*.283,.31,z,.108,.07,.108,0x2e302b,0,0,Math.PI/2);
    }
    b.box(side*.91,.756,-.97,.3,.07,.32,lit,0,0,0,1);
    b.box(side*.92,.755,.73,.22,.045,.63,0x555249);
    for(let i=0;i<5;i++)b.box(side*.92,.786,.54+i*.078,.195,.035,.016,0x373b34);
    b.box(side*1.075,.744,-.26,.10,.062,.68,lit);
  }
  b.add(bevelGeo,0,.54,.02,1.59,.51,2.60,base);
  b.add(bevelGeo,0,.792,-.08,1.47,.29,2.53,armor);
  b.box(0,.855,-1.23,1.03,.16,.095,0x4b594c,0,.26);
  b.box(0,.779,1.15,1.31,.17,.14,0x44443a);
  b.box(0,.958,.74,.76,.112,.54,0x454a3d);
  for(let i=-4;i<=4;i++)b.box(i*.067,1.021,.73,.027,.035,.45,0x777a62);
  b.cyl(.36,.682,1.28,.107,.57,.107,0x625848,0,0,Math.PI/2);
  b.flush(hull);
  b=new Batch();
  b.cyl(0,.998,0,.665,.167,.665,0x353c34);
  b.add(bevelGeo,0,1.184,-.04,1.45,.39,1.232,base);
  b.add(bevelGeo,0,1.398,-.05,1.298,.18,1.095,armor);
  b.add(bevelGeo,0,1.21,-.66,.54,.26,.31,0x454a3c);
  b.box(0,1.235,-1.26,.21,.16,1.46,0x58564a);
  b.box(0,1.326,-1.22,.145,.046,1.34,0xa19a7f);
  b.box(0,1.233,-1.93,.30,.228,.44,0x494841);
  b.box(0,1.349,-1.90,.236,.042,.32,lit);
  b.box(0,1.228,-2.163,.16,.102,.045,0x1d211e);
  b.cyl(.255,1.528,.033,.265,.102,.265,0x505948);
  b.cyl(.255,1.585,.033,.206,.051,.206,0x858879);
  b.box(-.35,1.55,.11,.265,.11,.31,0x45483c);
  b.box(-.35,1.62,.08,.122,.048,.225,lit,0,0,0,1);
  b.box(.474,1.57,.393,.12,.16,.12,0x404237);
  b.cyl(.481,1.775,.397,.023,.48,.023,0x373c34,0,0,-.13);
  stencil(b,decal);b.flush(turret);
  const hp=new T.Group(),hpBack=new T.Mesh(healthGeo,new T.MeshBasicMaterial({color:0x151414,transparent:true,opacity:.90,depthTest:false})),hpBar=new T.Mesh(healthGeo,new T.MeshBasicMaterial({color:accent,transparent:true,opacity:.95,depthTest:false}));
  hpBack.scale.set(1.93,.145,1);hpBar.position.z=.002;hpBar.scale.set(1.78,.064,1);hp.add(hpBack,hpBar);hp.position.set(0,2.20,-.37);hp.renderOrder=5;hpBack.renderOrder=5;hpBar.renderOrder=6;root.add(hp);
  return {root,hull,turret,hp,hpBar,ringMat,dashMat,at:null,role,skin,decal,pulse:0,stepped:0,simTime:0};
}
function clearGroup(group){
  const mats=new Set(),maps=new Set(),geos=new Set();
  group.traverse(o=>{if(o.material){mats.add(o.material);if(o.material.map)maps.add(o.material.map);}if(o.geometry)geos.add(o.geometry);if(o.isInstancedMesh)o.dispose();});
  const shared=new Set([boxGeo,cylGeo,bevelGeo,rockA,rockB,ringGeo,ringBackdropGeo,dashGeo,markerGeo,healthGeo,starGeo]);
  for(const g of geos)if(!shared.has(g))g.dispose();for(const m of mats)m.dispose();
  return maps;
}
function normalizedMap(raw={}){
  const width=Number(raw.width)||1600,height=Number(raw.height)||960,k=133.333/width;
  const ws=raw.obstacles||raw.cover||[],spawns=raw.spawns||raw.spawnPoints||(raw.id==='cinder-relay'?cinderPads:[]);
  return {width:width*k,height:height*k,k,raw,unitRadius:(Number(raw.tankRadius)||Number(raw.playerRadius)||width*.0094)*k,edge:(Number(raw.edge)||width*.025)*k,railY:(Number(raw.railY)||height*.5)*k,
    obstacles:ws.map(o=>({x:o.x*k,z:o.y*k,w:o.w*k,d:o.h*k,kind:String(o.type??o.kind??'barrier').toLowerCase()})).filter(o=>[o.x,o.z,o.w,o.d].every(Number.isFinite)),
    spawns:spawns.map(p=>({x:p.x*k,z:p.y*k}))};
}
function makeReticle(){
  const b=new Batch();
  for(const axis of [0,1])for(const side of [-1,1])b.box(axis?0:side*.54,0,axis?side*.54:0,axis?.047:.32,.012,axis?.32:.047,0xe7efca);
  b.box(0,0,0,.075,.01,.075,0xe7efca,Math.PI/4);
  const m=new T.Mesh(b.baked(false),new T.MeshBasicMaterial({vertexColors:true,transparent:true,opacity:.90,depthWrite:false,depthTest:false}));
  m.renderOrder=9;m.position.y=.15;m.visible=false;return m;
}

export function createView(canvas){
  let renderer;
  try{
    const attributes={antialias:true,alpha:false,stencil:false,depth:true,powerPreference:'high-performance',failIfMajorPerformanceCaveat:true};
    const context=canvas.getContext('webgl2',attributes);if(!context)return fallbackView(canvas);
    const adapter=context.getExtension('WEBGL_debug_renderer_info');
    if(adapter&&/swiftshader|llvmpipe|software/i.test(context.getParameter(adapter.UNMASKED_RENDERER_WEBGL))){context.getExtension('WEBGL_lose_context')?.loseContext();return fallbackView(canvas);}
    renderer=new T.WebGLRenderer({canvas,context,...attributes});
  }
  catch{return fallbackView(canvas);}
  canvas.dataset.renderer='webgl2';
  renderer.outputColorSpace=T.SRGBColorSpace;
  const scene=new T.Scene();scene.background=new T.Color(0x4d3428);
  const camera=new T.OrthographicCamera(-40,40,25,-25,.2,210);
  const dustTex=softTexture('dust'),shadowTex=softTexture('shadow'),groundTex=groundTexture();
  const r=seeded(442),models=new Map(),projectiles=new Map(),puffs=[],aimMarker=makeReticle();scene.add(aimMarker);
  const lightGeo=new T.SphereGeometry(.18,5,4),bulletGeo=new T.BoxGeometry(1,1,1),tracerCore=new T.MeshBasicMaterial({color:0xffeac4}),tracerGlow=new T.MeshBasicMaterial({color:0xff9d4c,transparent:true,opacity:.63,depthWrite:false});
  const ray=new T.Raycaster(),plane=new T.Plane(yAxis,0),hit=new T.Vector3(),anchor=new T.Vector2(),center=new T.Vector2(),viewAng=new T.Vector3(),camOffset=new T.Vector3(0,60,33),frac=new T.Vector2();
  const atmosphere=new T.Group();scene.add(atmosphere);
  for(let i=0;i<13;i++){
    const sm=new T.Sprite(new T.SpriteMaterial({map:dustTex,color:0xd9ab7a,opacity:.10,transparent:true,depthWrite:false}));
    const p={sm,x:r(),z:r(),phase:r()*TAU,scale:5+r()*13};atmosphere.add(sm);puffs.push(p);
  }
  const fx=[];
  for(let i=0;i<56;i++){
    const sm=new T.Sprite(new T.SpriteMaterial({map:dustTex,transparent:true,depthWrite:false,opacity:0}));sm.visible=false;scene.add(sm);fx.push({sm,age:0,life:0});
  }
  let map=normalizedMap(pendingMap), mapGroup, currentRaw=null, effectIdx=0, watchId=null, last=0, first=true, lost=false, surfaceW=1,surfaceH=1, lastDpr=0;
  canvas.addEventListener('webglcontextlost',e=>{e.preventDefault();lost=true;canvas.dataset.renderer='recovering';});
  canvas.addEventListener('webglcontextrestored',()=>{lost=false;canvas.dataset.renderer='webgl2';});
  function setMap(raw){
    raw=raw||pendingMap;if(raw===currentRaw)return;currentRaw=raw;map=normalizedMap(raw);
    if(mapGroup){scene.remove(mapGroup);for(const tex of clearGroup(mapGroup))if(![groundTex,shadowTex,dustTex].includes(tex))tex.dispose();}
    mapGroup=buildMap(map,groundTex,shadowTex,dustTex,false);scene.add(mapGroup);center.set(map.width*.5,map.height*.5);anchor.copy(center);first=true;
  }
  function resize(){
    const w=canvas.clientWidth,h=canvas.clientHeight;if(w<2||h<2)return;
    const dpr=Math.min(devicePixelRatio||1,1.42,Math.sqrt(1900000/(w*h)));
    if(w!==surfaceW||h!==surfaceH||Math.abs(dpr-lastDpr)>.01){surfaceW=w;surfaceH=h;lastDpr=dpr;renderer.setPixelRatio(dpr);renderer.setSize(w,h,false);}
  }
  function toWorld(clientX,clientY){
    const bounds=canvas.getBoundingClientRect();
    frac.set((clientX-bounds.left)/Math.max(1,bounds.width)*2-1,1-(clientY-bounds.top)/Math.max(1,bounds.height)*2);
    ray.setFromCamera(frac,camera);
    return ray.ray.intersectPlane(plane,hit)?{x:hit.x/map.k,y:hit.z/map.k}:null;
  }
  function toScreen(x,y,lift=0){
    viewAng.set(x*map.k,lift,y*map.k).project(camera);
    return {x:(viewAng.x*.5+.5)*surfaceW,y:(.5-viewAng.y*.5)*surfaceH,z:viewAng.z};
  }
  function emit(x,y,z,{tint,size,life,vx,vz,vy=0,flash=false,opacity=1}){
    const g=fx[(effectIdx++)%fx.length];Object.assign(g,{age:0,life,vx,vz,vy,size,flash,opacity});g.sm.position.set(x,y,z);g.sm.material.color.set(tint);g.sm.material.blending=flash?T.AdditiveBlending:T.NormalBlending;g.sm.material.opacity=1;g.sm.scale.set(size,size,1);g.sm.visible=true;
  }
  function flash(x,y,angle,theme='muzzle'){
    const sx=x*map.k,sz=y*map.k,a=Number(angle)||0;
    if(theme==='muzzle'){
      const nx=Math.cos(a),nz=Math.sin(a),rr=map.unitRadius*1.62;
      emit(sx+rr*nx,1.24,sz+rr*nz,{tint:0xffb861,size:1.8,life:.125,vx:nx*5,vz:nz*5,flash:true});
      emit(sx+rr*.85*nx,1.25,sz+rr*.85*nz,{tint:0xc1a083,size:.82,life:.36,vx:nx*2,vz:nz*2,vy:1,opacity:.8});
    }else{
      emit(sx,1.1,sz,{tint:0xffc879,size:theme==='kill'?3.0:1.66,life:.24,vx:0,vz:0,vy:1.3,flash:true});
      const n=theme==='kill'?9:4;
      for(let i=0;i<n;i++){const po=r()*TAU,s=1+r()*5;emit(sx,.6+r(),sz,{tint:i%3===0?0xffb66e:0x7c604b,size:.8+r()*1.1,life:.35+r()*.44,vx:Math.cos(po)*s,vz:Math.sin(po)*s,vy:r()*2,flash:i%3===0,opacity:.8});}
    }
  }
  function draw(players,shots,{me,aim,localAim,clock=performance.now(),idle=false,reduced=false}={}){
    if(lost)return;if(!mapGroup)setMap(pendingMap);resize();
    const dt=clamp((clock-last)*.001,.005,.055);last=clock;
    const focus=players.find(a=>a.id===me);
    if(!focus&&watchId!==null){first=true;watchId=null;}else if(focus&&watchId!==focus.id){first=true;watchId=focus.id;}
    const ar=surfaceW/Math.max(surfaceH,1), overview=idle||!focus;
    const targetWidth=overview?Math.max(map.width*1.14,map.height*1.13*ar):ar<1?map.width*.385:map.width*.64;
    const targetHeight=targetWidth/Math.max(.35,ar);
    const viewW=targetHeight*ar,viewH=targetHeight;
    if(overview){anchor.set(map.width*.5,map.height*.51);}
    else if(focus){anchor.set(focus.x*map.k,focus.y*map.k);if(aim&&!reduced){anchor.x+=clamp((aim.x-focus.x)*map.k*.065,-3.0,3.0);anchor.y+=clamp((aim.y-focus.y)*map.k*.06,-2.1,2.1);}}
    const halfW=viewW*.5,halfGround=viewH*.5/Math.cos(Math.atan2(camOffset.z,camOffset.y));
    anchor.x=halfW*2>map.width+8?map.width*.5:clamp(anchor.x,halfW-5,map.width-halfW+5);
    anchor.y=halfGround*2>map.height+9?map.height*.5:clamp(anchor.y,halfGround-5,map.height-halfGround+5);
    center.lerp(anchor,first?1:1-Math.exp(-8*dt));first=false;
    camera.left=-viewW*.5;camera.right=viewW*.5;camera.top=viewH*.5;camera.bottom=-viewH*.5;
    camera.position.set(center.x+camOffset.x,camOffset.y,center.y+camOffset.z);camera.lookAt(center.x,0,center.y);camera.updateProjectionMatrix();camera.updateMatrixWorld();
    const alive=new Set();
    for(const p of players){
      if(!Number.isFinite(p.x)||!Number.isFinite(p.y)||p.dead||p.hp<=0)continue;
      alive.add(p.id);
      const role=p.id===me?'me':p.ally?'ally':'other';
      let m=models.get(p.id);
      if(!m||m.role!==role||m.skin!==p.skin||m.decal!==p.decals){if(m){scene.remove(m.root);clearGroup(m.root);}m=tankModel(role,shadowTex,p.skin,p.decals);models.set(p.id,m);scene.add(m.root);}
      const s=clamp(map.unitRadius*.88,.54,2.15),px=p.x*map.k,pz=p.y*map.k, ch=p.heading??0, a=role==='me'&&Number.isFinite(localAim)?localAim:p.aim??ch;
      const move=m.at?Math.hypot(m.at.x-px,m.at.y-pz):0;
      const hp=clamp(p.hpFrac??p.hp/(p.maxHp||100),0,1);
      m.root.scale.setScalar(s);m.root.position.set(px,0,pz);m.hull.rotation.y=facing(ch);m.turret.rotation.y=facing(a);m.hp.visible=role!=='me'||hp<.99;
      m.hp.quaternion.copy(camera.quaternion);m.hpBar.scale.x=1.78*hp;m.hpBar.position.x=-.89*(1-hp);
      if(m.at&&hp<m.at.hp){flash(p.x,p.y,0,'hit');m.pulse=1;}
      m.ringMat.color.set(p.shield>.08?0xb6ded0:roleColors[role]);m.ringMat.opacity=(role==='me'?.55:.27)+m.pulse*.3; m.pulse=Math.max(0,m.pulse-5*dt);
      if(move>.015){m.stepped+=move;if(m.stepped>.37){m.stepped=0;if(pz>-2&&pz<map.height+2){
        const v=Math.cos(ch),vv=Math.sin(ch),side=(r()-.5)*1.6*s;
        emit(px-v*1.0*s+vv*side,.25,pz-vv*1.0*s-v*side,{tint:0xb79570,size:.65+r()*.6,life:.37+r()*.22,vx:-v*(.9+r()),vz:-vv*(.9+r()),vy:.68,opacity:.62});
      }}}
      m.at={x:px,y:pz,hp};
    }
    for(const [id,m] of models){if(!alive.has(id)){scene.remove(m.root);clearGroup(m.root);models.delete(id);}}
    const visible=new Set();
    for(const bullet of shots){
      const {id,x,y,angle=0}=bullet;if(!Number.isFinite(x)||!Number.isFinite(y))continue;
      visible.add(id);let m=projectiles.get(id);
      if(!m){m=new T.Group();const beam=new T.Mesh(bulletGeo,tracerCore),trail=new T.Mesh(bulletGeo,tracerGlow),tip=new T.Mesh(lightGeo,tracerCore);
        beam.scale.set(.83,.08,.12);trail.scale.set(2.45,.10,.20);trail.position.x=-.81;tip.position.x=.44;m.add(trail,beam,tip);projectiles.set(id,m);scene.add(m);}
      m.position.set(x*map.k,1.10,y*map.k);m.rotation.y=-angle;
    }
    for(const [id,m] of projectiles)if(!visible.has(id)){scene.remove(m);projectiles.delete(id);}
    if(aim&&focus&&!focus.dead){aimMarker.position.x=clamp(aim.x*map.k,-3,map.width+3);aimMarker.position.z=clamp(aim.y*map.k,-3,map.height+3);aimMarker.visible=true;}else aimMarker.visible=false;
    for(const p of puffs){p.sm.visible=!reduced;if(reduced)continue;const x=((p.x+clock*.000011)%1)*map.width,z=p.z*map.height;const drift=Math.sin(clock*.00092+p.phase);p.sm.position.set(x,.65+drift*.2,z+drift*2.2);p.sm.scale.set(p.scale*1.8,p.scale*.36,1);p.sm.material.opacity=.095+drift*.042;}
    for(const e of fx){if(!e.sm.visible)continue;e.age+=dt;if(e.age>=e.life){e.sm.visible=false;continue;}const f=e.age/e.life;e.sm.position.x+=e.vx*dt;e.sm.position.z+=e.vz*dt;e.sm.position.y+=e.vy*dt;e.sm.material.opacity=(1-f)*(e.flash?.97:.72)*e.opacity;const s=e.size*(e.flash?1+f*.51:1+f*2.5);e.sm.scale.set(s,s,1);}
    renderer.render(scene,camera);
  }
  return {setMap,draw,toWorld,toScreen,flash,get map(){return map;},get info(){return {mode:'webgl2',software:false,calls:renderer.info.render.calls,triangles:renderer.info.render.triangles};}};
}

/** CPU 3D backend: same y-up world, yawing models and orthographic projection as
 * WebGL. Static geometry is depth-sorted and cached because the camera never
 * rotates. Only vehicles, ordnance and feedback are projected each frame. */
function fallbackView(original){
  const direct=original.getContext('2d',{alpha:false,willReadFrequently:true});
  const canvas=direct?original:original.cloneNode();if(!direct)original.replaceWith(canvas);
  const g=direct||canvas.getContext('2d',{alpha:false,willReadFrequently:true});canvas.dataset.renderer='canvas3d';
  const cpuMap=document.createElement('canvas'),ground=groundTexture(),shadow=softTexture('shadow'),soft=softTexture('dust');
  const dustArt=document.createElement('canvas');dustArt.width=dustArt.height=soft.image.width;
  const dg=dustArt.getContext('2d');dg.drawImage(soft.image,0,0);dg.globalCompositeOperation='source-in';dg.fillStyle='#c2a680';dg.fillRect(0,0,dustArt.width,dustArt.height);
  const [hull,turret]=compactVehicleParts();
  const marks=new Map(['chevron','stripes','star'].map(key=>{const b=new Batch();stencil(b,key);return [key,b.baked(false)];}));
  const az=.55,COS=1/Math.hypot(1,az),SIN=az*COS,CACHE=8.6,margin=25;
  const asCss=new T.Color(),partColor=new T.Color(),px=new T.Vector3(),py=new T.Vector3(),pz=new T.Vector3(),mx=new T.Matrix4();
  let map=normalizedMap(pendingMap),source=null,cacheReady=false,occluders=[],fx=[],width=1,height=1,s=1,cx=map.width*.5,cz=map.height*.5,last=0,focusId=null;
  function tintAt(attr,i,t={r:1,g:1,b:1}){return `#${asCss.setRGB(attr.getX(i)*t.r,attr.getY(i)*t.g,attr.getZ(i)*t.b).getHexString()}`;}
  function keyTint(geo,t){
    const cache=geo.userData.palettes||(geo.userData.palettes=new Map());let color=cache.get(t);if(color)return color;
    const c=geo.attributes.color;partColor.set(t);color=Array.from({length:c.count/3},(_,i)=>tintAt(c,i*3,partColor));cache.set(t,color);return color;
  }
  function rasterize(g,faces){
    faces.sort((a,b)=>a[0]-b[0]);
    let style;
    for(const [,color,x1,y1,x2,y2,x3,y3] of faces){
      if(style!==color){style=color;g.fillStyle=color;g.strokeStyle=color;}
      g.beginPath();g.moveTo(x1,y1);g.lineTo(x2,y2);g.lineTo(x3,y3);g.closePath();g.fill();g.stroke();
    }
  }
  function cacheMap(){
    const W=map.width+margin*2,H=map.height*COS+margin*2;
    cpuMap.width=Math.round(W*CACHE);cpuMap.height=Math.round(H*CACHE);
    const c=cpuMap.getContext('2d',{alpha:false,willReadFrequently:true});c.setTransform(CACHE,0,0,CACHE,margin*CACHE,margin*CACHE);
    c.fillStyle='#866448';c.fillRect(-margin,-margin,W,H);
    const tile=c.createPattern(ground.image,'repeat');if(tile&&typeof DOMMatrix==='function'){
      tile.setTransform(new DOMMatrix().scale(52/512,52*COS/512));c.fillStyle=tile;c.fillRect(-margin,-margin,W,H);
    }
    const geom=buildMap(map,ground,shadow,soft,true);
    // The compact map contains the same obstacle footprints and architectural
    // silhouettes, with fewer tiny bolts for lower-power renderers.
    const decals=[],faces=[];occluders=[];
    geom.traverse(m=>{
      if(!m.isMesh||!m.geometry)return;
      if(m.isInstancedMesh&&m.material.map===shadow){
        const tr=new T.Vector3(),sc=new T.Vector3(),rot=new T.Quaternion();c.globalAlpha=.47;
        for(let i=0;i<m.count;i++){m.getMatrixAt(i,mx);mx.decompose(tr,rot,sc);c.drawImage(shadow.image,tr.x-sc.x*.5,tr.z*COS-sc.y*.5*COS,sc.x,sc.y*COS);}
        c.globalAlpha=1;return;
      }
      if(m.material.map){if(m.material.map!==ground&&!m.isInstancedMesh)decals.push(m);return;}
      const {position:p,color}=m.geometry.attributes;if(!color)return;
      for(let i=0;i<p.count;i+=3){
        px.fromBufferAttribute(p,i);py.fromBufferAttribute(p,i+1);pz.fromBufferAttribute(p,i+2);
        const a=px.z*COS-px.y*SIN,b=py.z*COS-py.y*SIN,d=pz.z*COS-pz.y*SIN;
        if((py.x-px.x)*(d-a)-(b-a)*(pz.x-px.x)>-.000004)continue;
        const dep=((px.z+py.z+pz.z)*SIN+(px.y+py.y+pz.y)*COS)/3;
        faces.push([dep,tintAt(color,i),px.x,a,py.x,b,pz.x,d]);
        if(Math.max(px.y,py.y,pz.y)>.20&&faces.length<18000)occluders.push([dep,px.x,a,py.x,b,pz.x,d]);
      }
    });
    c.lineJoin='round';c.lineWidth=.08;rasterize(c,faces);
    c.globalAlpha=.90;
    for(const m of decals){const {x,y,z}=m.position;c.save();c.translate(x,z*COS-y*SIN);c.scale(1,COS);c.rotate(-m.rotation.z);c.drawImage(m.material.map.image,-m.scale.x*.5,-m.scale.y*.5,m.scale.x,m.scale.y);c.restore();}
    c.globalAlpha=1;
    // Fixed-view software depth atlas. Meshes draw over the cached terrain, but
    // walls or roofing in front of a vehicle can still mask its far triangles.
    const dw=Math.ceil(W*3),dh=Math.ceil(H*3),depth=new Float32Array(dw*dh);depth.fill(-1000);
    for(const [dep,x1,y1,x2,y2,x3,y3] of occluders){
      const a=(x1+margin)*3,b=(y1+margin)*3,d=(x2+margin)*3,e=(y2+margin)*3,f=(x3+margin)*3,h=(y3+margin)*3;
      const bx=Math.max(0,Math.floor(Math.min(a,d,f))),ex=Math.min(dw-1,Math.ceil(Math.max(a,d,f))),by=Math.max(0,Math.floor(Math.min(b,e,h))),ey=Math.min(dh-1,Math.ceil(Math.max(b,e,h)));
      for(let y=by;y<=ey;y++)for(let x=bx;x<=ex;x++){
        const u=(d-a)*(y+.5-b)-(e-b)*(x+.5-a),v=(f-d)*(y+.5-e)-(h-e)*(x+.5-d),z=(a-f)*(y+.5-h)-(b-h)*(x+.5-f);
        if(u<=0&&v<=0&&z<=0){const i=y*dw+x;if(dep>depth[i])depth[i]=dep;}
      }
    }
    occluders={depth,dw,dh};
    for(const tex of clearGroup(geom))if(![ground,shadow,soft].includes(tex))tex.dispose();
    cacheReady=true;
  }
  function setMap(raw){if(raw===source)return;source=raw;map=normalizedMap(raw||pendingMap);cacheReady=false;focusId=null;cx=map.width*.5;cz=map.height*.5;}
  function toScreen(x,y,lift=0){return {x:width*.5+(x*map.k-cx)*s,y:height*.5+(y*map.k*COS-cz*COS-lift*SIN)*s,z:0};}
  function toWorld(clientX,clientY){const q=canvas.getBoundingClientRect();return {x:((clientX-q.left-width*.5)/s+cx)/map.k,y:((clientY-q.top-height*.5)/(s*COS)+cz)/map.k};}
  function shadeTank(parts,paint,yaw,x,z,scale,faces){
    const c=Math.cos(yaw),si=Math.sin(yaw),geo=parts.attributes.position,cols=keyTint(parts,paint),depth=occluders.depth;
    for(let i=0;i<geo.count;i+=3){
      const x1=(geo.getX(i)*c+geo.getZ(i)*si)*scale+x,z1=(geo.getZ(i)*c-geo.getX(i)*si)*scale+z,h1=geo.getY(i)*scale,y1=z1*COS-h1*SIN;
      const j=i+1,x2=(geo.getX(j)*c+geo.getZ(j)*si)*scale+x,z2=(geo.getZ(j)*c-geo.getX(j)*si)*scale+z,h2=geo.getY(j)*scale,y2=z2*COS-h2*SIN;
      const k=i+2,x3=(geo.getX(k)*c+geo.getZ(k)*si)*scale+x,z3=(geo.getZ(k)*c-geo.getX(k)*si)*scale+z,h3=geo.getY(k)*scale,y3=z3*COS-h3*SIN;
      if((x2-x1)*(y3-y1)-(y2-y1)*(x3-x1)>-.000003)continue;
      const d=((z1+z2+z3)*SIN+(h1+h2+h3)*COS)/3;
      if(depth){const xi=Math.floor((((x1+x2+x3)/3)+margin)*3),yi=Math.floor((((y1+y2+y3)/3)+margin)*3);
        if(xi>=0&&xi<occluders.dw&&yi>=0&&yi<occluders.dh&&depth[yi*occluders.dw+xi]>d+.42)continue;}
      faces.push([d,cols[i/3],x1,y1,x2,y2,x3,y3]);
    }
  }
  function draw(players,shots,{me,aim,localAim,clock=performance.now(),reduced=false}={}){
    if(!g)return;width=canvas.clientWidth;height=canvas.clientHeight;if(width<2||height<2)return;
    const ratio=Math.min(devicePixelRatio||1,1.35,Math.sqrt(1120000/(width*height)));
    const iw=Math.round(width*ratio),ih=Math.round(height*ratio);if(canvas.width!==iw||canvas.height!==ih){canvas.width=iw;canvas.height=ih;}
    if(!cacheReady)cacheMap();
    const p=players.find(p=>p.id===me),ar=width/height,dt=clamp((clock-last)*.001,.001,.13);last=clock;
    const viewW=p?map.width*(ar<1?.385:.64):Math.max(map.width*1.14,map.height*1.13*ar),viewH=viewW/ar;
    const tx=!p||viewW>map.width+8?map.width*.5:clamp(p.x*map.k,viewW*.5-5,map.width-viewW*.5+5);
    const ty=!p||viewH/COS>map.height+9?map.height*.5:clamp(p.y*map.k,viewH/(2*COS)-5,map.height-viewH/(2*COS)+5);
    const ease=focusId===me?1-Math.exp(-8*dt):1;focusId=me;cx+=(tx-cx)*ease;cz+=(ty-cz)*ease;s=width/viewW;
    g.setTransform(ratio,0,0,ratio,0,0);g.fillStyle='#5d4433';g.fillRect(0,0,width,height);
    g.translate(width*.5,height*.5);g.scale(s,s);g.translate(-cx,-cz*COS);
    g.drawImage(cpuMap,-margin,-margin,cpuMap.width/CACHE,cpuMap.height/CACHE);
    const faces=[],details=[],unit=clamp(map.unitRadius*.88,.54,2.15);
    for(const t of players){
      if(t.dead||t.hp<=0)continue;
      const x=t.x*map.k,z=t.y*map.k,y=z*COS;
      if(Math.abs(x-cx)>viewW*.55+3||Math.abs(y-cz*COS)>viewH*.55+3)continue;
      const own=t.id===me,accent=t.shield>.08?'#bfeddf':own?'#87e9d1':'#f8976e',palette=paints[t.skin]||(own?[0x6d9a82,0x88aa91]:[0xa16f55,0xb48769]);
      const h=t.heading??0,a=own&&Number.isFinite(localAim)?localAim:t.aim??h;
      g.globalAlpha=.67;g.drawImage(shadow.image,x-unit*1.68+.21,y-unit*1.35+.21,unit*3.36,unit*2.83);g.globalAlpha=.86;
      g.beginPath();g.ellipse(x,y,unit*1.66,unit*1.66*COS,0,0,TAU);
      if(own){g.strokeStyle='#263d34';g.lineWidth=.29;g.stroke();}
      g.strokeStyle=accent;g.lineWidth=own?.139:.095;g.stroke();g.globalAlpha=1;
      if(!reduced&&Math.hypot(t.vx||0,t.vy||0)>42){
        const trail=.75+Math.sin(clock*.011+x)*.20,dist=unit*(1.5+trail*.3);
        g.globalAlpha=trail*.38;
        const dx=x-Math.cos(h)*dist,dy=y-Math.sin(h)*dist*COS;
        g.drawImage(dustArt,dx-unit*2.4,dy-unit*.73,unit*4.5,unit*1.48);g.globalAlpha=1;
      }
      shadeTank(hull,palette[0],facing(h),x,z,unit,faces);shadeTank(turret,palette[1],facing(a),x,z,unit,faces);
      if(marks.has(t.decals))shadeTank(marks.get(t.decals),0xffffff,facing(a),x,z,unit,faces);
      if(!own||t.hp<(t.maxHp||100))details.push([x,y-unit*1.66,accent,clamp(t.hp/(t.maxHp||100),0,1)]);
    }
    g.lineWidth=.063;g.lineJoin='round';rasterize(g,faces);
    if(!reduced){
      const span=map.width+18;
      for(let i=0;i<3;i++){
        const x=((i*.317+clock*.000009)%1)*span-9, y=map.height*COS*(.24+i*.23)+Math.sin(clock*.00041+i)*2.1;
        g.globalAlpha=.17+Math.sin(clock*.00082+i)*.058;g.drawImage(dustArt,x-10,y-1.85,21.0,3.7);
      }g.globalAlpha=1;
    }
    for(const [x,y,a,health] of details){if(health>=.999&&players.length>12)continue;g.fillStyle='#221c15';g.fillRect(x-1.15,y-.16,2.30,.31);g.fillStyle=a;g.fillRect(x-1.10,y-.09,2.2*health,.16);}
    for(const sh of shots){
      const x=sh.x*map.k,y=sh.y*map.k*COS-.56,a=sh.angle||0,dx=Math.cos(a)*1.4,dy=Math.sin(a)*1.4*COS;
      g.strokeStyle='#ed9f51';g.lineWidth=.18;g.beginPath();g.moveTo(x-dx,y-dy);g.lineTo(x,y);g.stroke();g.strokeStyle='#ffe5b3';g.lineWidth=.10;g.beginPath();g.moveTo(x-.30*dx,y-.30*dy);g.lineTo(x+.13*dx,y+.13*dy);g.stroke();
    }
    if(aim&&p&&!p.dead){const x=aim.x*map.k,y=aim.y*map.k*COS;g.strokeStyle='#ece9c6';g.lineWidth=.065;g.beginPath();for(const i of [-1,1]){g.moveTo(x+i*.3,y);g.lineTo(x+i*.69,y);g.moveTo(x,y+i*.27);g.lineTo(x,y+i*.63);}g.stroke();}
    fx=fx.filter(e=>clock-e.at<e.life);
    for(const e of fx){const fade=clamp(1-(clock-e.at)/e.life,0,1),size=e.size*(1+(1-fade)*1.45);g.globalAlpha=fade*.76;g.fillStyle=e.tint;
      if(!reduced){g.globalCompositeOperation='lighter';g.drawImage(soft.image,e.x-size*.5,e.y-size*.5,size,size);g.globalCompositeOperation='source-over';}
      g.globalAlpha=fade*.84;g.beginPath();g.arc(e.x,e.y,.16*e.size*fade,0,TAU);g.fill();g.globalAlpha=1;
    }
  }
  function flash(x,y,a,theme='muzzle'){
    if(!Number.isFinite(x)||!Number.isFinite(y))return;
    const muzzle=theme==='muzzle',l=muzzle?map.unitRadius*1.8:0;
    fx.push({x:x*map.k+Math.cos(a||0)*l,y:(y*map.k+Math.sin(a||0)*l)*COS-.59,at:performance.now(),life:muzzle?150:350,size:theme==='kill'?5.2:muzzle?2.4:3.0,tint:theme==='kill'?'#ffa65b':'#ffdb92'});
    if(fx.length>22)fx.shift();
  }
  return {setMap,draw,toWorld,toScreen,flash,get map(){return map;},info:{mode:'canvas3d',software:true}};
}
