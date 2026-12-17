import * as T from 'three';
import {MAP, TANK_RADIUS} from '../../shared/game.js';
import {createTank} from './tank.js';
import {makeIndustry} from './industry.js';
import {makeTerrain, random, SUN_DIRECTION} from './terrain.js';
import {makeEffects} from './effects.js';
import './art.css';

const TILT = T.MathUtils.degToRad(18);
const EMITTER_Y = 1.45;
const TANK_SCALE = 0.078; // Native chassis ~42 × 30; normalized to 3.28 × 2.34 arcade units.
const DEFAULT_COLOR = '#27dffa';
const isHex = /^#[0-9a-f]{6}$/i;
const safeColor = color => typeof color === 'string' && isHex.test(color) ? color : DEFAULT_COLOR;
const yaw = aim => Math.PI / 2 - (Number.isFinite(aim) ? aim : 0);
const clamp = T.MathUtils.clamp;
const pos = new T.Vector3();
const mapBounds = Object.freeze({minX:0,minZ:0,maxX:MAP.width,maxZ:MAP.height});
// These baffles are reclaimed rock rather than fabrication. Only the skin
// changes: the source map still owns the visible footprint and collision.
const sandstone = new Set(['north-rimwall','south-rimwall','west-baffle','east-baffle']);
const mapSolids = MAP.obstacles.map(o => ({
  ...o,z:o.y,d:o.h,h:o.height ?? 3,kind:sandstone.has(o.id) ? 'rock' : o.type,
}));
const padSites = (MAP.pickups ?? []).map(p => ({...p,z:p.y,kind:p.type,radius:2.65}));
const padById = new Map(padSites.map(p => [p.id,p]));
const roads = [
  {width:9.2, points:[[-10,70],[22,70],[43,74],[64,75],[78,69],[94,66],[112,62],[137,57],[162,58],[193,62]], color:'#908373',edge:'#d6b58d'},
  {width:5.5, points:[[10,36],[31,26],[47,27],[69,36],[90,44],[115,45],[135,41],[157,28],[177,27]],color:'#b09b82',isSpur:true},
  {width:6, points:[[7,110],[32,106],[60,96],[83,95],[103,100],[121,107],[145,104],[174,95],[189,94]],color:'#ab947c',isSpur:true},
  {width:6.3, points:[[55,134],[52,118],[50,102],[49,90],[52,76],[64,59],[65,43],[70,24],[68,9],[69,-9]],color:'#b4a58d',isSpur:true},
  {width:6.3, points:[[115,142],[114,121],[116,103],[119,91],[131,77],[135,62],[129,46],[126,31],[127,8],[123,-8]],color:'#b4a58d',isSpur:true},
  {width:4.4, points:[[72,79],[86,86],[110,88],[129,79]],color:'#b49e86',isSpur:true},
  {width:4.4, points:[[62,61],[76,58],[95,50],[113,49],[127,53]],color:'#b49e86',isSpur:true},
];

function circle(radius, depth, color, opacity = 1) {
  return new T.Mesh(new T.RingGeometry(radius - depth, radius, 48).rotateX(-Math.PI / 2), new T.MeshBasicMaterial({color,
    opacity, transparent:opacity < 1, depthWrite:false, side:T.DoubleSide, toneMapped:false}));
}

function makePickupModels(scene, simple) {
  const pedestalGeo = new T.CylinderGeometry(0.93,1.09,.18,8);
  const gasketGeo = new T.CylinderGeometry(0.71,.79,.11,8);
  const glassGeo = new T.OctahedronGeometry(.65,0);
  const crossGeo = new T.BoxGeometry(1,.20,.31);
  const shaded = (options,roughness) => simple ? new T.MeshLambertMaterial(options) : new T.MeshStandardMaterial({...options,roughness});
  const dark = shaded({color:0x2a3a3b},.73);
  const cream = shaded({color:0xf9e9c7},.78);
  const neon = {};
  for (const [key,color] of Object.entries({repair:0x90ffda, flux:0xffc281})) {
    neon[key] = shaded({color,emissive:color,emissiveIntensity:.42},.26);
  }
  const models = new Map();
  for (const p of padSites) {
    const base = new T.Group(); base.position.set(p.x,0,p.z); scene.add(base);
    const plate = new T.Mesh(pedestalGeo,dark); plate.position.y = .091; plate.receiveShadow = true;
    const lip = new T.Mesh(gasketGeo,cream); lip.position.y = .22;
    const carrier = new T.Group(); carrier.position.y = 1.14;
    const repair = p.kind === 'repair';
    const gem = new T.Mesh(glassGeo,neon[repair ? 'repair' : 'flux']);
    gem.scale.set(repair ? .54 : .91,repair ? .67 : 1.16,repair ? .54 : .91);
    carrier.add(gem); base.add(plate,lip,carrier);
    if (repair) {
      const crossA = new T.Mesh(crossGeo,neon.repair);
      const crossB = new T.Mesh(crossGeo,neon.repair); crossB.rotation.y = Math.PI / 2;
      carrier.add(crossA,crossB);
    } else {
      const outline = circle(1.26,.18,0x22413f); outline.position.y = .051; base.add(outline);
      const ring = circle(.82,.1,0xffb262,.88); ring.rotation.x = Math.PI / 7; carrier.add(ring);
    }
    models.set(p.id,{carrier,gem});
  }
  return models;
}

function makeBeacons(scene) {
  const group = new T.Group();
  const baseGeo = new T.BoxGeometry(.72,.24,.72), poleGeo = new T.CylinderGeometry(.085,.114,1.66,6);
  const lensGeo = new T.CylinderGeometry(.19,.19,.34,8);
  const hardware = new T.MeshLambertMaterial({color:0x3c4b4b});
  const cream = new T.MeshLambertMaterial({color:0xf8d797});
  const aqua = new T.MeshBasicMaterial({color:0x8fffe2,toneMapped:false});
  const peach = new T.MeshBasicMaterial({color:0xffca78,toneMapped:false});
  const points = [];
  for (const l of MAP.landmarks ?? []) {
    if (l.type !== 'gate') continue;
    const side = l.x > MAP.width / 2 ? 1 : -1;
    points.push([l.x,l.y-5.6,side],[l.x,l.y+5.6,side]);
  }
  // Mark low shoulders outside the arena; never add invisible collisions to the map.
  for (const x of [20,58,111,150,174]) points.push([x,-.8,-1],[x,MAP.height+.8,1]);
  const glows = [];
  for (const [x,z,side] of points) {
    const base = new T.Mesh(baseGeo,hardware), pole = new T.Mesh(poleGeo,cream), lamp = new T.Mesh(lensGeo,side > 0 ? peach : aqua);
    base.position.set(x,.12,z); pole.position.set(x,.92,z); lamp.position.set(x,1.88,z);
    group.add(base,pole,lamp);
    glows.push({x,z,color:side > 0 ? '#ffa05b' : '#86ffe8'});
  }
  scene.add(group);
  return glows;
}

function makePlayerLabel(layer) {
  const el = document.createElement('div'), title = document.createElement('div'), meter = document.createElement('div'), fill = document.createElement('i');
  title.className = 'flux-label__name'; meter.className = 'flux-label__meter';
  meter.append(fill); el.append(title,meter); el.className = 'flux-label';
  el.hidden = true; layer.append(el);
  return {el, title, fill, text:null, hp:-1};
}

function showPlayerLabel(label, screen, width, height, p, own, color, anchor) {
  pos.set(p.x,anchor,p.y-0.52).project(screen);
  const x = Math.round((pos.x * .5 + .5) * width), y = Math.round((.5 - pos.y * .5) * height);
  const show = !(x < -53 || x > width + 53 || y < -26 || y > height + 32);
  label.el.hidden = !show;
  if (!show) return;
  label.el.style.transform = `translate3d(${x}px,${y}px,0) translate(-50%,-100%)`;
  const text = own ? 'YOU' : (p.name || 'Rover');
  if (label.text !== text) { label.title.textContent = label.text = text; }
  const hp = clamp((Number(p.hp) || 0) / (Number(p.maxHp) || 100), 0, 1);
  if (label.hp !== hp || label.color !== color) {
    label.hp = hp; label.color = color;
    label.fill.style.transform = `scaleX(${hp.toFixed(3)})`;
    label.el.style.setProperty('--actor-color',hp <= .34 ? '#ffc268' : color);
  }
}

/** Scene, projections, and effects are visuals only: never mutate frame or simulate hits. */
export function createArt(canvas) {
  const coarse = window.matchMedia?.('(pointer: coarse)').matches ?? false;
  const handheld = coarse || (navigator.hardwareConcurrency ?? 8) <= 4;
  const reducedQuery = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  const renderer = new T.WebGLRenderer({canvas,antialias:!handheld,alpha:false,powerPreference:'high-performance'});
  const gl = renderer.getContext();
  const adapterInfo = gl.getExtension('WEBGL_debug_renderer_info');
  const software = adapterInfo && /swiftshader|llvmpipe|software/i.test(gl.getParameter(adapterInfo.UNMASKED_RENDERER_WEBGL));
  const low = handheld || software;
  renderer.outputColorSpace = T.SRGBColorSpace;
  renderer.toneMapping = T.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.22;
  renderer.shadowMap.enabled = !low;
  renderer.shadowMap.type = T.PCFShadowMap;
  // Cache canyon/industry shadows. Tanks have live, projected soft contact shadows
  // (used on desktop and mobile) and never invalidate the full-arena shadow map.
  renderer.shadowMap.autoUpdate = false;
  renderer.shadowMap.needsUpdate = !low;
  // The HTML surface is already viewport-sized, so update its pixel backing store only.
  const scene = new T.Scene();
  scene.background = new T.Color(0xefb788);
  const camera = new T.OrthographicCamera(-44,44,26,-26,.1,235);
  const hLight = new T.HemisphereLight(0xfff3e4,0xb78478,2.05);
  const sun = new T.DirectionalLight(0xfff0d6,2.55);
  sun.target.position.set(MAP.width/2,0,MAP.height/2);
  sun.position.copy(sun.target.position).addScaledVector(SUN_DIRECTION,113);
  sun.castShadow = !low;
  sun.shadow.mapSize.set(2048,2048);
  Object.assign(sun.shadow.camera,{left:-133,right:133,top:101,bottom:-101,near:6,far:234});
  sun.shadow.bias = -.00029;
  sun.shadow.normalBias = .085;
  sun.shadow.radius = 2;
  scene.add(hLight,sun,sun.target);

  const terrain = makeTerrain({bounds:mapBounds,solids:mapSolids,roads,pickups:padSites,spawns:MAP.entry,landmarks:MAP.landmarks,
    maxAnisotropy:renderer.capabilities.getMaxAnisotropy()});
  const industry = makeIndustry({bounds:mapBounds,solids:mapSolids,simple:low});
  scene.add(terrain.root,industry.root);
  const pickupModels = makePickupModels(scene,low);
  const beacons = makeBeacons(scene);
  const fx = makeEffects(camera);
  scene.add(fx.root);

  const labels = document.createElement('div');
  labels.className = 'flux-labels'; labels.setAttribute('aria-hidden','true');
  canvas.insertAdjacentElement('afterend',labels);
  const actors = new Map();
  const track = new Map();
  const center = new T.Vector3(MAP.width / 2,EMITTER_Y,MAP.height / 2);
  const r = random(399);
  let time = 0, stamp = 0, cssWidth = 0, cssHeight = 0, impulse = 0, disposed = false;
  const clip = new T.Vector3(), rayOrigin = new T.Vector3(), rayFar = new T.Vector3();
  const activeOwners = new Map();
  const seen = new Set();
  const rings = [];
  const activePads = [];

  function resize() {
    const width = Math.max(1,canvas.clientWidth || window.innerWidth), height = Math.max(1,canvas.clientHeight || window.innerHeight);
    if (width === cssWidth && height === cssHeight) return;
    cssWidth=width; cssHeight=height;
    const a = width / height;
    const viewX = width < 560 ? 47 : a > 2.3 ? 105 : 90;
    const viewY = Math.min(a < 0.8 ? 68 : 65,viewX / a);
    camera.left = -viewY * a / 2; camera.right = viewY * a / 2;
    camera.bottom = -viewY / 2; camera.top = viewY / 2;
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(Math.min(devicePixelRatio || 1, software ? Math.min(1,Math.sqrt(720000/(width*height))) : low ? 1.35 : 1.75));
    renderer.setSize(width,height,false);
  }
  function poseCamera() {
    camera.position.set(center.x,center.y+102,center.z+Math.tan(TILT)*102);
    camera.lookAt(center); camera.updateMatrixWorld(true);
  }
  resize(); poseCamera();

  function makeActor(p, own, color) {
    const model = createTank(own ? 0 : 1,color,{simple:low});
    model.root.scale.set(TANK_SCALE,EMITTER_Y/14.23,TANK_SCALE);
    model.root.traverse(o => { if (o.isMesh) o.castShadow = false; });
    scene.add(model.root);
    const marks = new T.Group();
    scene.add(marks);
    const stroke = circle(1.93,.115,0x183f43,.88);
    const iris = circle(2.00,.078,color,own ? 1 : .72);
    const shield = circle(2.28,.125,0xa4fff0,.56);
    stroke.position.y=.059; iris.position.y=.073; shield.position.y=.082;
    const ticks = new T.Group();
    for (let k=0;k<4;k++) {
      const a = k * Math.PI*.5;
      const mark = new T.Mesh(new T.BoxGeometry(.17,.014,.42),iris.material);
      mark.position.set(Math.sin(a)*2.12,.071,Math.cos(a)*2.12); mark.rotation.y=a;
      ticks.add(mark);
    }
    marks.add(stroke,iris,shield,ticks);
    const label = makePlayerLabel(labels);
    label.el.dataset.own = own ? 'true' : 'false';
    return {model,marks,stroke,iris,shield,ticks, own,color,label,
      speed:0,recoil:0,flash:0,dustAt:0,x:p.x,z:p.y,dead:Boolean(p.respawn)};
  }

  function removeActor(a) {
    a.label.el.remove(); a.model.root.removeFromParent(); a.marks.removeFromParent();
    a.model.root.traverse(p => { if (p.isInstancedMesh) p.dispose(); });
    const mats = new Set();
    a.marks.traverse(p => {if (p.isMesh) {p.geometry.dispose(); mats.add(p.material);}});
    for (const m of mats) m.dispose();
  }

  function render(frame = {}, delta = 0) {
    if (disposed) return;
    const dt = clamp(Number(delta) || 0,0,.075);
    time += dt; stamp++;
    resize();
    const me = frame.me ?? frame.players?.find(p => p.id === frame.id);
    const reduced = reducedQuery?.matches ?? false;
    const canShake = !reduced && frame.profile?.preferences?.shake !== false;
    if (me && Number.isFinite(me.x) && Number.isFinite(me.y)) center.set(me.x,EMITTER_Y,me.y);
    impulse = Math.max(0,impulse-dt*2.9);
    // A centered impact pulse preserves the player's emitter-plane aiming origin.
    // Equal zoom on both axes also keeps the input's fixed yScale valid.
    const zoom = canShake ? 1 + impulse*.024 : 1;
    if (camera.zoom !== zoom) {
      camera.zoom = zoom;
      camera.updateProjectionMatrix();
    }
    poseCamera();

    activeOwners.clear(); seen.clear(); rings.length = 0; activePads.length = 0;
    for (const p of frame.players ?? []) {
      if (Number.isFinite(p.x) && Number.isFinite(p.y)) activeOwners.set(p.id,p);
    }
    if (me && Number.isFinite(me.x) && Number.isFinite(me.y)) activeOwners.set(me.id ?? frame.id,me);

    for (const e of frame.events ?? []) {
      const id = e.type === 'kill' ? e.victim : e.id ?? e.player;
      const p = activeOwners.get(id);
      fx.event(e,p,EMITTER_Y,reduced);
      const a = actors.get(id);
      if (a && e.type === 'shot') a.recoil = 1.0;
      if (a && e.type === 'hit') a.flash = .17;
      if (id === frame.id && (e.type === 'hit' || e.type === 'kill')) impulse = e.type === 'hit' ? .34 : .68;
    }
    for (const [id,p] of activeOwners) {
      seen.add(id);
      const own = id === frame.id;
      const color = safeColor(p.color);
      let a = actors.get(id);
      if (!a || a.color !== color || a.own !== own) {
        if (a) removeActor(a);
        a = makeActor(p,own,color); actors.set(id,a);
      }
      // Cull whole tank groups and labels before the world scene renders them; keep animation inexpensive.
      const inView = Math.abs(p.x-center.x) < camera.right+8 && Math.abs(p.y-center.z) < camera.top/Math.cos(TILT)+9;
      const alive = !(p.respawn > 0) && (p.hp == null || p.hp > 0);
      a.model.root.visible = a.marks.visible = inView && alive;
      if (!alive || !inView) {
        a.label.el.hidden = true;
        a.x = p.x; a.z = p.y; a.dead = !alive;
        continue;
      }
      const distance = Math.hypot(p.x-a.x,p.y-a.z);
      const moved = distance < 7 && dt > .0001 && !a.dead ? distance/dt : 0;
      a.speed += (Math.min(35,moved) - a.speed) * Math.min(1,dt*11);
      a.x=p.x; a.z=p.y; a.dead=false;
      const angle = Number.isFinite(p.angle) ? p.angle : 0;
      const aim = Number.isFinite(p.aim) ? p.aim : angle;
      a.model.root.position.set(p.x,0,p.y);
      a.model.root.rotation.y=yaw(angle);
      a.model.turret.rotation.y=yaw(aim)-yaw(angle);
      a.model.update({speed:a.speed/TANK_SCALE,dt,recoil:reduced ? 0 : a.recoil,time:reduced ? 0 : time});
      a.recoil *= Math.exp(-dt*14);
      a.flash = Math.max(0,a.flash - dt);
      a.marks.position.set(p.x,0,p.y);
      a.ticks.visible = own;
      a.stroke.visible = own;
      a.iris.visible = own || Boolean(p.boost || p.flux || a.flash);
      a.shield.visible = p.shield > 0;
      a.shield.material.opacity = reduced ? .54 : .42 + Math.sin(time*7) * .13;
      a.iris.material.color.set(a.flash ? '#ffbd76' : own ? '#b0ffeb' : color);
      rings.push({x:p.x,z:p.y,sx:TANK_RADIUS*.99,sz:TANK_RADIUS*1.24,angle:yaw(angle)});
      if (!reduced && a.speed > 3.8 && time > a.dustAt) {
        a.dustAt=time+(low ? .095 : .06) + r()*.055;
        fx.emit('dust',p.x-Math.cos(angle)*1.37,.15,p.y-Math.sin(angle)*1.37,'#b87a57',2,angle+Math.PI);
      }
      showPlayerLabel(a.label,camera,cssWidth,cssHeight,p,own,color,5.2);
    }
    for (const [id,a] of actors) if (!seen.has(id)) { removeActor(a); actors.delete(id); }

    const snapshots = Array.isArray(frame.pickups) ? frame.pickups : padSites;
    track.clear();
    for (const p of snapshots) track.set(p.id,p);
    for (const [id,model] of pickupModels) {
      const p = track.get(id), site = padById.get(id);
      const active = p && p.active !== false && p.available !== false && !(p.cooldown > 0) && !(p.respawn > 0);
      model.carrier.visible = Boolean(active);
      if (!active) continue;
      model.carrier.rotation.y = reduced ? .26 : time*.82 + site.x*.3;
      model.carrier.position.y = 1.16 + (reduced ? 0 : Math.sin(time*3.4 + site.x) * .21);
      activePads.push(site);
    }
    if (!low && !reduced && stamp % 32 === 0) {
      for (const b of beacons) {
        if (Math.abs(center.x-b.x) > camera.right+9 || Math.abs(center.z-b.z) > camera.top+8) continue;
        fx.glow(b.x,1.87,b.z,b.color,1.3,.32);
      }
    }
    industry.update(reduced ? 0 : time);
    terrain.update(time);
    fx.update({dt,time, shots:(frame.shots ?? []).filter(s => Math.abs(s.x-center.x) < camera.right+9 && Math.abs(s.y-center.z) < camera.top+9),
      owners:activeOwners,onGround:rings,activePickups:activePads,reduced,height:EMITTER_Y});
    renderer.render(scene,camera);
  }

  function worldToScreen(x,y,elevation=EMITTER_Y) {
    clip.set(x,elevation,y).project(camera);
    const rect = canvas.getBoundingClientRect();
    return {x:rect.left + (clip.x*.5+.5)*rect.width,y:rect.top + (.5-clip.y*.5)*rect.height};
  }
  function screenToWorld(clientX,clientY,elevation=EMITTER_Y) {
    const rect=canvas.getBoundingClientRect();
    const x=(clientX-rect.left)/Math.max(1,rect.width)*2-1, y=1-(clientY-rect.top)/Math.max(1,rect.height)*2;
    rayOrigin.set(x,y,-1).unproject(camera); rayFar.set(x,y,1).unproject(camera);
    const t = (elevation-rayOrigin.y)/(rayFar.y-rayOrigin.y);
    return {x:T.MathUtils.lerp(rayOrigin.x,rayFar.x,t),y:T.MathUtils.lerp(rayOrigin.z,rayFar.z,t)};
  }

  function dispose() {
    if (disposed) return;
    disposed=true;
    labels.remove();
    const geometries=new Set(), materials=new Set(), textures=new Set();
    scene.traverse(o => {
      if (o.geometry) geometries.add(o.geometry);
      if (o.material) for (const m of (Array.isArray(o.material) ? o.material : [o.material])) materials.add(m);
      if (o.isInstancedMesh) o.dispose();
    });
    for (const m of materials) {
      for (const o of Object.values(m)) if (o?.isTexture) textures.add(o);
      m.dispose();
    }
    for (const g of geometries) g.dispose();
    for (const t of textures) t.dispose();
    sun.shadow.dispose();
    renderer.dispose();
    actors.clear(); track.clear(); activeOwners.clear(); seen.clear();
    scene.clear();
  }
  return {render,dispose,worldToScreen,screenToWorld,yScale:Math.cos(TILT)};
}
