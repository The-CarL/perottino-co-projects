import * as T from 'three';
import {random} from './terrain.js';

const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
const hex = /^#[0-9a-f]{6}$/i;
const shade = new T.Color();
const white = new T.Color(0xffffff), sandstone = new T.Color(0xeebc8e), ember = new T.Color(0xe5805f);
const axisY = new T.Vector3(0, 1, 0);

function radialTexture(stops) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 64;
  const ctx = canvas.getContext('2d');
  const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  stops.forEach(([p, alpha]) => g.addColorStop(p, `rgba(255,255,255,${alpha})`));
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  return new T.CanvasTexture(canvas);
}

function instances(group, geometry, material, capacity, renderOrder = 0) {
  const mesh = new T.InstancedMesh(geometry, material, capacity);
  mesh.instanceMatrix.setUsage(T.DynamicDrawUsage);
  mesh.frustumCulled = false;
  mesh.count = 0;
  mesh.renderOrder = renderOrder;
  group.add(mesh);
  return mesh;
}

export function makeEffects(camera) {
  const root = new T.Group(), rng = random(5608);
  const temp = new T.Object3D();
  const light = radialTexture([[0,0.90],[0.14,0.64],[0.28,0.34],[0.53,0.10],[0.78,0.025],[1,0]]);
  const soft = radialTexture([[0,0.57],[0.37,0.34],[0.65,0.097],[1,0]]);
  const shadeMap = radialTexture([[0,0.72],[0.45,0.56],[0.73,0.28],[1,0]]);
  const transparent = (map, extra = {}) => new T.MeshBasicMaterial({map, transparent:true, depthWrite:false, toneMapped:false, ...extra});
  const basic = extra => new T.MeshBasicMaterial({color:0xffffff, toneMapped:false,...extra});
  const ringGeo = new T.RingGeometry(0.89,1,36).rotateX(-Math.PI / 2);
  const shadowGeo = new T.PlaneGeometry(2,2).rotateX(-Math.PI / 2);
  const shadow = instances(root, shadowGeo, transparent(shadeMap,{color:0x523529}), 52, 1);
  const halo = instances(root, new T.PlaneGeometry(2,2), transparent(light,{blending:T.AdditiveBlending}), 184, 5);
  const dust = instances(root, new T.PlaneGeometry(2,2), transparent(soft,{opacity:0.62}), 200, 4);
  const path = instances(root, new T.SphereGeometry(1,10,6), basic(), 180, 3);
  const core = instances(root, new T.SphereGeometry(1,12,8), basic(), 180, 4);
  const spark = instances(root, new T.OctahedronGeometry(1,0), basic(), 224, 4);
  const wave = instances(root, ringGeo, transparent(null,{blending:T.AdditiveBlending, side:T.DoubleSide}), 60, 2);
  const particles = [], waves = [], flashes = [];
  const shotPositions = new Map();
  let tick = 0;

  function set(mesh, x,y,z, sx,sy,sz, color, orientation = null) {
    if (mesh.count >= mesh.instanceMatrix.count) return;
    temp.position.set(x,y,z); temp.scale.set(sx,sy,sz);
    if (orientation != null && typeof orientation !== 'number') temp.quaternion.copy(orientation);
    else if (orientation != null) temp.quaternion.setFromAxisAngle(axisY, orientation);
    else temp.quaternion.identity();
    temp.updateMatrix();
    mesh.setColorAt(mesh.count, color);
    mesh.setMatrixAt(mesh.count++,temp.matrix);
  }

  function emit(kind, x,y,z, color, count, direction = 0) {
    const max = kind === 'dust' ? 160 : 294;
    if (particles.length >= max) return;
    for (let j=0; j<count && particles.length < max; j++) {
      const a = direction + (rng() - 0.5) * (kind === 'dust' ? 2.0 : 6.28319);
      const p = kind === 'dust' ? 0.6 + rng()*2.3 : 4.1 + rng()*17.5;
      particles.push({kind,x,y,z,color, vx: Math.cos(a)*p, vz: Math.sin(a)*p,
        vy: kind === 'dust' ? 0.55 + rng()*1.0 : 1.75 + rng()*8.5,
        age:0, life: kind === 'dust' ? .38 + rng()*.24 : .22 + rng()*.47,
        size: kind === 'dust' ? .46 + rng()*.64 : .08 + rng()*.25, angle: a});
    }
  }

  function pulse(x,z,color,size, life=.43) {
    if (waves.length < 60) waves.push({x,z,color,size,age:0,life});
  }
  function glow(x,y,z,color,size, life=.17) {
    if (flashes.length < 36) flashes.push({x,y,z,color,size,age:0,life});
  }
  function event(e, player, height, reduced) {
    const x = e.x ?? player?.x, z = e.y ?? player?.y;
    if (!Number.isFinite(x) || !Number.isFinite(z)) return;
    const tint = e.color ?? player?.color;
    const color = hex.test(tint) ? tint : '#9afde6';
    if (e.type === 'shot') {
      glow(x, height, z, color, reduced ? 1.65 : 3.0, .13);
    } else if (e.type === 'hit' || e.type === 'impact') {
      const c = e.type === 'hit' ? '#ffcc7f' : '#fbe4a5';
      if (!reduced) emit('spark',x,1.05,z,c,e.type === 'hit' ? 8 : 5);
      glow(x,1.2,z,c,reduced ? 1.8 : 3.3,.18);
      if (!reduced) pulse(x,z,c,3.0,.28);
    } else if (e.type === 'kill') {
      if (!reduced) {
        emit('spark',x,1.2,z,'#fff5b1',26);
        emit('dust',x,.34,z,'#df9c73',14);
        pulse(x,z,'#ffeabc',8.9,.69);
      }
      glow(x,1.3,z,'#ff9a67',reduced ? 2.8 : 7.0,.27);
    } else if (e.type === 'pickup' || e.type === 'spawn' || e.type === 'respawn') {
      const c = e.pickup === 'flux' || e.kind === 'flux' ? '#fcd290' : '#73ffcd';
      if (!reduced) {
        emit('spark',x,0.64,z,c,11);
        pulse(x,z,c,e.type === 'pickup' ? 4.5 : 5.3,.48);
      }
      glow(x,0.82,z,c,reduced ? 2.0 : 4.1,.29);
    }
  }

  function update({dt, time, shots, owners, onGround, activePickups, reduced, height}) {
    tick++;
    for (const mesh of [shadow,halo,dust,path,core,spark,wave]) mesh.count = 0;
    const facing = camera.quaternion;
    shade.setHex(0xffffff);
    for (const {x,z,sx,sz,angle} of onGround) set(shadow,x + .16,.037,z+.18,sx,1,sz,shade,angle);
    for (const s of shots) {
      if (!Number.isFinite(s.x) || !Number.isFinite(s.y)) continue;
      const previous = shotPositions.get(s.id);
      const vx = previous ? s.x - previous.x : 0, vz = previous ? s.y - previous.z : 0;
      const a = s.angle ?? (previous && Math.hypot(vx,vz) > 0.003 ? Math.atan2(vz,vx) : previous?.angle ?? owners.get(s.owner)?.aim ?? 0);
      shotPositions.set(s.id,{x:s.x,z:s.y,tick,angle:a});
      const owner = owners.get(s.owner);
      const tint = s.color || owner?.color;
      const w = s.flux || s.overcharged || owner?.boost > 0 ? 1.28 : 1;
      shade.setStyle(hex.test(tint) ? tint : '#69f7ff').lerp(white, 0.21);
      const y = height + (reduced ? 0 : Math.sin(time * 10 + s.x) * 0.031);
      const tx = Math.cos(a), tz = Math.sin(a);
      set(path,s.x-tx*.69*w,y,s.y-tz*.69*w,1.00*w,.20*w,.20*w,shade,-a);
      set(halo,s.x-tx*.30*w,y,s.y-tz*.30*w,1.82*w,1.28*w,1,shade,facing);
      shade.setHex(0xfff8da);
      set(core,s.x+tx*.08,y,s.y+tz*.08,.43*w,.40*w,.40*w,shade,-a);
    }
    for (const [id, prev] of shotPositions) if (prev.tick < tick) shotPositions.delete(id);
    for (const p of activePickups) {
      shade.setStyle(p.kind === 'repair' || p.kind === 'health' ? '#8fffe1' : '#ffb051');
      const s = reduced ? 2.5 : 2.5 + Math.sin(time * 3.7 + p.x) * .29;
      set(halo,p.x,1.06,p.z,s,s,1,shade,facing);
    }
    for (let i=particles.length-1; i>=0; i--) {
      const p = particles[i]; p.age += dt;
      if (p.age >= p.life) { particles[i] = particles.at(-1); particles.pop(); continue; }
      const t = p.age / p.life;
      p.x += dt*p.vx; p.z+=dt*p.vz; p.y += dt*p.vy;
      if (p.kind === 'dust') {
        p.vy *= 1 - clamp(dt*2,0,.5);
        const s = p.size * (.75 + t * 1.3) * (1 - t) ** .48;
        shade.setStyle(p.color).lerp(sandstone, t);
        set(dust,p.x,p.y,p.z,s,s*.68,1,shade,facing);
      } else {
        p.vy -= dt*22;
        if (p.y < .055) { p.y = .055; p.vy = Math.abs(p.vy) * .24; }
        const s = p.size * (1 - t) ** .76;
        shade.setStyle(p.color).lerp(ember,t * .45);
        set(spark,p.x,p.y,p.z,s*1.9,s,s,shade,p.angle);
      }
    }
    for (let i=waves.length-1; i>=0; i--) {
      const p=waves[i]; p.age+=dt;
      if (p.age>=p.life) { waves[i]=waves.at(-1); waves.pop(); continue; }
      const t=p.age/p.life, s = p.size * (.28+.72*t);
      shade.setStyle(p.color).multiplyScalar((1-t)**1.3 * .78);
      set(wave,p.x,.052,p.z,s,1,s,shade);
    }
    for (let i=flashes.length-1; i>=0; i--) {
      const p=flashes[i]; p.age+=dt;
      if (p.age>=p.life) { flashes[i]=flashes.at(-1); flashes.pop(); continue; }
      const t=p.age/p.life, s = p.size * (.6+.4*t);
      shade.setStyle(p.color).multiplyScalar((1-t)**1.4);
      set(halo,p.x,p.y,p.z,s,s,1,shade,facing);
    }
    for (const mesh of [shadow,halo,dust,path,core,spark,wave]) {
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
  }
  return {root, update, event, glow, emit, pulse};
}
