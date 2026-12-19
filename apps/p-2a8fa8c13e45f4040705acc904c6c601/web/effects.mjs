import * as THREE from '/vendor/three.module.js';

const colors={spark:0xffac62,ember:0xffe5a8,smoke:0x5b5243,dust:0xb5966b,shield:0x83ead1};
export function createEffects(scene) {
  const obj=new THREE.Object3D(), tint=new THREE.Color(), origin=new THREE.Vector3();
  const kinds={
    spark:{geo:new THREE.OctahedronGeometry(1,0),particles:[],count:96,opts:{toneMapped:false}},
    smoke:{geo:new THREE.IcosahedronGeometry(1,0),particles:[],count:90,opts:{transparent:true,opacity:.26,depthWrite:false}},
    ring:{geo:new THREE.RingGeometry(.80,1,28),particles:[],count:32,opts:{transparent:true,opacity:.68,depthWrite:false,toneMapped:false}},
  };
  for(const b of Object.values(kinds)){
    b.mesh=new THREE.InstancedMesh(b.geo,new THREE.MeshBasicMaterial(b.opts),b.count);b.mesh.count=0;b.mesh.visible=false;b.mesh.frustumCulled=false;
    b.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);scene.add(b.mesh);
  }
  function particle(kind,x,y,z,options) {
    const b=kinds[kind];if(b.particles.length>=b.count)b.particles.shift();
    b.particles.push({x,y,z,age:0,vx:0,vy:0,vz:0,s:.2,life:.4,spin:0,color:colors.spark,...options});
  }
  function emit(kind,x,z,{a=0,muzzle,reduced=false}={}) {
    if(kind==='fire'){
      const xx=muzzle?muzzle.x:x, yy=muzzle?muzzle.y:.88, zz=muzzle?muzzle.z:z;
      particle('spark',xx,yy,zz,{s:.46,life:.105,color:colors.ember});
      if(!reduced)for(let i=0;i<4;i++)particle('spark',xx,yy,zz,{vx:Math.cos(a)*5+(Math.random()-.5)*2,vy:Math.random()*1.7,vz:Math.sin(a)*5+(Math.random()-.5)*2,life:.13+Math.random()*.15,s:.15,color:colors.ember});
    }else if(kind==='hit'||kind==='explode'){
      const big=kind==='explode';
      if(big)particle('ring',x,.12,z,{s:1.7,life:.38,color:0xf4b073});
      for(let i=0;i<(big?(reduced?7:23):(reduced?3:9));i++){
        const az=Math.random()*Math.PI*2, speed=2+Math.random()*(big?12:5);
        particle('spark',x,.66,z,{vx:Math.cos(az)*speed,vz:Math.sin(az)*speed,vy:Math.random()*(big?6:2.8),life:.27+Math.random()*.45,s:big?.29:.16,color:i%3?colors.spark:colors.ember});
      }
      if(!reduced)for(let i=0;i<(big?14:4);i++)particle('smoke',x,.72,z,{vx:(Math.random()-.5)*4,vz:(Math.random()-.5)*4,vy:1+Math.random()*2,s:.52+Math.random()*.39,spin:(Math.random()-.5)*5,life:.6+Math.random()*.6,color:colors.smoke});
    }else if(kind==='spawn'){
      particle('ring',x,.08,z,{s:1.9,life:.8,color:colors.shield});
    }else if(kind==='dust'&&!reduced){
      particle('smoke',x,.13,z,{vx:(Math.random()-.5)*.75,vz:(Math.random()-.5)*.75,vy:.14+Math.random()*.19,s:.23+Math.random()*.20,spin:(Math.random()-.5)*3,life:.45+Math.random()*.25,color:colors.dust});
    }
  }
  function update(dt){
    for(const [kind,b] of Object.entries(kinds)){
      let index=0;
      for(const p of b.particles){
        p.age+=dt;if(p.age>=p.life)continue;
        p.x+=p.vx*dt;p.y=Math.max(.09,p.y+p.vy*dt);p.z+=p.vz*dt;if(kind==='spark')p.vy-=12*dt;
        const t=p.age/p.life, s=kind==='ring'?p.s*(.5+t*.7):kind==='smoke'?p.s*(.58+t*1.1)*(1-.85*t**5):p.s*(1-t*.84);
        obj.position.set(p.x,p.y,p.z);obj.rotation.set(kind==='ring'?-Math.PI*.5:t*p.spin,t*p.spin,0);obj.scale.set(s,s,kind==='spark'?s*1.5:s);obj.updateMatrix();
        tint.setHex(p.color).multiplyScalar(1-t*.65);
        b.mesh.setColorAt(index,tint);b.mesh.setMatrixAt(index,obj.matrix);b.particles[index++]=p;
      }
      b.particles.length=index;b.mesh.count=index;b.mesh.visible=index>0;
      if(index){b.mesh.instanceMatrix.needsUpdate=true;b.mesh.instanceColor.needsUpdate=true;}
    }
  }
  return {emit,update,muzzle(model){return model?.barrel?.getObjectByName('muzzle')?.getWorldPosition(origin) || null;}};
}
