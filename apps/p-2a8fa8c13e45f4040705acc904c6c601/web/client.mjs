import * as THREE from '/vendor/three.module.js';
import {createStage} from '/stage.mjs';
import {createTank} from '/tanks.mjs';
import {createAudio} from '/audio.mjs';
import {createControls} from '/controls.mjs';
import {createEffects} from '/effects.mjs';

const $=id=>document.getElementById(id);
const arena=$('arena'), deploy=$('deploy-button'), note=$('brief-note'), brief=$('brief'), hud=$('hud');
const badge=$('connection'), badgeText=badge.querySelector('span'), message=$('field-message');
const minimap=$('minimap'), mc=minimap.getContext('2d'), help=$('controls-dialog'), helpButton=$('help-button'), sound=$('sound-button');
const audio=createAudio(), motion=matchMedia('(prefers-reduced-motion:reduce)');
const getStored=(key,fallback)=>{try{return localStorage.getItem(key) ?? fallback;}catch{return fallback;}};
const putStored=(key,value)=>{try{localStorage.setItem(key,value);}catch{}};
const defined=(n,def)=>Number.isFinite(n)?n:def;
let wantsSound=getStored('iron-sound','on')!=='off', accountReduced=false, audioUnlocked=false;
let stage, controls, fx, id=null, map=null, ws=null, joined=false, welcomed=false, latest=null, reception=0;
let retries=0, retryTimer=0, openDeadline=0, closeMode='', seq=0, stateName='standby', tank=null, input=null;
let lastFrame=0, lastInbound=0, feedUntil=0, flashUntil=0, lastLocalFire=-Infinity, enteredAt=0, lastScout=0;
let lastSent=-Infinity, lastPulse=performance.now(), resumeGraceUntil=0;
let cfg={}, vibration=0, worldLost=false, motionReduced=false, controlsTimer=0;
const tanks=new Map(), shots=new Map(), eventIds=new Set(), events=[], preview=[];
const hpBar=$('health-bar').firstElementChild, weapon=$('weapon');
const shipColor=local=>local?0x82e0ca:0xebad6b;
const labelColor=local=>local?'#c8f6e9':'#ffe3bb';
const normalize=(x,a,b)=>Math.max(a,Math.min(b,x));
const blendAngle=(a,b,k)=>a+Math.atan2(Math.sin(b-a),Math.cos(b-a))*k;
const skinVariant=s=>s==='carbon'?'heavy':s==='cobalt'?'scout':s==='ember'?'heavy':'standard';
const setText=(el,t)=>{const str=String(t);if(el.textContent!==str)el.textContent=str;};

function setSound(next) {
  wantsSound=next;audio.setMuted(!next);sound.setAttribute('aria-pressed',String(next));
  sound.setAttribute('aria-label',next?'Mute sound':'Unmute sound');sound.title=!next?'Unmute sound':audioUnlocked?'Mute sound':'Audio starts with your first game input';
}
setSound(wantsSound);
function startAudio() {
  if (!wantsSound || audioUnlocked) return;
  void audio.unlock().then(ok=>{
    if(!ok || audioUnlocked)return;
    audioUnlocked=true;if(wantsSound)sound.title='Mute sound';
    document.removeEventListener('pointerdown',unlockOnInteraction,true);
    document.removeEventListener('keydown',unlockOnInteraction,true);
    if(joined&&stateName==='ready')audio.cue('ready',.62);
  });
}
function unlockOnInteraction(e) {if(e.isTrusted&&!e.target?.closest?.('#sound-button'))startAudio();}
document.addEventListener('pointerdown',unlockOnInteraction,true);
document.addEventListener('keydown',unlockOnInteraction,true);
sound.addEventListener('click',()=>{setSound(!wantsSound);putStored('iron-sound',wantsSound?'on':'off');if(wantsSound)startAudio();});
function updateMotion(){motionReduced=motion.matches||accountReduced;document.body.classList.toggle('reduce-motion',motionReduced);stage?.setReduced?.(motionReduced);}
motion.addEventListener('change',updateMotion);
document.addEventListener('iron:account',e=>{
  const prefs=e.detail?.account?.preferences;accountReduced=!!prefs?.reducedMotion;updateMotion();
  setSound(typeof prefs?.sound==='boolean'?prefs.sound:getStored('iron-sound','on')!=='off');
});
helpButton.addEventListener('click',()=>{controls?.clear();help.showModal();});
$('account-button').addEventListener('click',()=>controls?.clear());
help.addEventListener('close',()=>helpButton.focus({preventScroll:true}));
function status(name, text) {stateName=name;badge.dataset.state=name;setText(badgeText,text);}
function field(title='',subtitle='',action=null) {
  message.hidden=!title;
  if(!title)return;
  setText($('field-title'),title);setText($('field-subtitle'),subtitle);
  $('field-action').hidden=!action;if(action)setText($('field-action'),action);
}
function clearInput(){controls?.clear();input=null;audio.motor(0);}
function showLobbyError(text, unavailable=false) {
  brief.hidden=false;deploy.hidden=false;deploy.disabled=unavailable;
  setText(deploy.querySelector('span'),unavailable?'WEBGL REQUIRED':'RETRY DEPLOYMENT');setText(note,text);
  // The scenic fallback is for offline/error state only. First-load shader
  // compilation must not compete with an in-progress connection.
  if(!unavailable)requestAnimationFrame(()=>{
    if(!joined&&!enteredAt&&!worldLost&&!preview.length){makePreview();stage.invalidate();}
  });
}
try {
  stage=createStage($('world'));fx=createEffects(stage.scene);
  controls=createControls({canvas:stage.canvas,arena,reticle:$('reticle'),moveStick:$('move-stick'),aimStick:$('aim-stick'),screenAim:stage.aimFromScreen});
  updateMotion();
  stage.canvas.addEventListener('webglcontextlost',e=>{e.preventDefault();worldLost=true;clearInput();controls.setEnabled(false);status('offline','GRAPHICS INTERRUPTED');if(joined)field('Graphics interrupted','Waiting for your browser to restore WebGL.');});
  stage.canvas.addEventListener('webglcontextrestored',()=>{worldLost=false;stage.invalidate();if(joined&&welcomed&&latest&&ws?.readyState===WebSocket.OPEN)markReady(performance.now());else if(!joined)begin();});
} catch(e) {
  console.warn('Iron Meridian could not initialize its 3D renderer.',e?.name);
  stage=null;
  status('offline','GRAPHICS OFFLINE');showLobbyError('Enable hardware acceleration or try a WebGL 2 capable browser.',true);
}
function makePreview() {
  const models=[
    {x:69,y:38,a:-.31,aim:-.64,team:'cyan',variant:'heavy'},
    {x:73,y:51,a:-.65,aim:-.87,team:'cyan',variant:'scout'},
    {x:85,y:56,a:-2.27,aim:-2.24,team:'amber',variant:'standard'},
    {x:86,y:34,a:2.15,aim:2.50,team:'amber',variant:'heavy'},
  ];
  for(const [i,pos] of models.entries()){
    const t=createTank(pos);t.root.scale.setScalar(i===0?1.26:1.08);t.root.position.set(pos.x,0,pos.y);
    t.root.rotation.y=Math.PI*.5-pos.a;t.turret.rotation.y=pos.a-pos.aim;
    stage.scene.add(t.root);preview.push(t);
    const ring=new THREE.Mesh(new THREE.RingGeometry(1.55,1.61,36),new THREE.MeshBasicMaterial({color:shipColor(pos.team==='cyan'),transparent:true,opacity:.68,side:THREE.DoubleSide}));
    ring.rotation.x=-Math.PI*.5;ring.position.set(pos.x,.02,pos.y);stage.scene.add(ring);t.previewRing=ring;
  }
}
function removePreview(){for(const t of preview){t.dispose();stage.scene.remove(t.root,t.previewRing);t.previewRing.material.dispose();t.previewRing.geometry.dispose();}preview.length=0;}

const ringGeo=new THREE.RingGeometry(1.47,1.53,36), shotGeo=new THREE.CylinderGeometry(.08,.17,1.45,6), shotGlowGeo=new THREE.SphereGeometry(.15,7,5);
const ringMats=[false,true].map(local=>new THREE.MeshBasicMaterial({color:shipColor(local),side:THREE.DoubleSide,transparent:true,opacity:local?.9:.64}));
const shieldMat=new THREE.MeshBasicMaterial({color:0x83eac8,side:THREE.DoubleSide,transparent:true,opacity:.50});
const shadowGeo=new THREE.PlaneGeometry(3.9,4.5);
const shadowCanvas=document.createElement('canvas');shadowCanvas.width=shadowCanvas.height=64;
const shadowCtx=shadowCanvas.getContext('2d');
const shadowGradient=shadowCtx.createRadialGradient(32,32,7,32,32,31);
shadowGradient.addColorStop(0,'#2b271fa6');shadowGradient.addColorStop(.45,'#30271e73');shadowGradient.addColorStop(1,'#2b271f00');
shadowCtx.fillStyle=shadowGradient;shadowCtx.fillRect(0,0,64,64);
const shadowTex=new THREE.CanvasTexture(shadowCanvas);shadowTex.colorSpace=THREE.SRGBColorSpace;
const shadowMat=new THREE.MeshBasicMaterial({map:shadowTex,transparent:true,depthWrite:false,opacity:.8});
function contactShadow() {
  const mesh=new THREE.Mesh(shadowGeo,shadowMat);mesh.rotation.x=-Math.PI*.5;mesh.position.set(.23,.015,.34);return mesh;
}
const shotMats=[false,true].map(local=>new THREE.MeshBasicMaterial({color:local?0xffedb6:0xffab69,toneMapped:false}));
function createMarker(local) {
  const x=document.createElement('canvas');x.width=240;x.height=64;
  const tex=new THREE.CanvasTexture(x);tex.colorSpace=THREE.SRGBColorSpace;tex.generateMipmaps=false;tex.minFilter=THREE.LinearFilter;
  const sprite=new THREE.Sprite(new THREE.SpriteMaterial({map:tex,depthTest:true,depthWrite:false,transparent:true,toneMapped:false}));
  sprite.position.set(0,2.16,0);sprite.scale.set(4.3,1.14,1);
  if(local){sprite.material.depthTest=false;sprite.renderOrder=5;}
  const ctx=x.getContext('2d');let last='';
  return {sprite,update(player){
    const health=normalize(Math.ceil(10*player.hp/Math.max(1,player.maxHp)),0,10), name=local?'YOU':String(player.name||'Unit').slice(0,19);
    const key=health+':'+name;if(key===last)return;last=key;
    ctx.clearRect(0,0,x.width,x.height);ctx.font='600 24px monospace';
    const width=Math.min(235,Math.max(113,ctx.measureText(name).width+18));
    ctx.fillStyle='#101716de';ctx.fillRect(120-width*.5,7,width,44);
    ctx.fillStyle=labelColor(local);ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillText(name,120,24,width-12);
    ctx.fillStyle='#0009';ctx.fillRect(120-width*.5+5,41,width-10,5);
    ctx.fillStyle=local?'#87d4c8':'#e9ac68';ctx.fillRect(120-width*.5+5,41,(width-10)*health*.1,5);tex.needsUpdate=true;
  },dispose(){sprite.material.dispose();tex.dispose();}};
}
function clearWorld(){
  for(const [key,t] of tanks)destroyTank(t,key);
  for(const s of shots.values())stage?.scene.remove(s.view);shots.clear();events.length=0;eventIds.clear();
  latest=null;input=null;id=null;tank=null;reception=0;lastLocalFire=-Infinity;$('kill-feed').replaceChildren();
}
function addTank(p){
  const local=p.id===id;
  const t=createTank({team:local?'cyan':'amber',variant:skinVariant(p.skin),skin:p.skin});
  t.root.scale.setScalar(.97);
  const marker=createMarker(local);
  const pivot=new THREE.Group();pivot.add(contactShadow(),t.root,marker.sprite);
  const ring=new THREE.Mesh(ringGeo,ringMats[Number(local)]);ring.rotation.x=-Math.PI*.5;ring.position.y=.032;pivot.add(ring);
  const shield=new THREE.Mesh(ringGeo,shieldMat);shield.rotation.x=-Math.PI*.5;shield.position.y=.06;shield.scale.setScalar(1.2);pivot.add(shield);
  stage.scene.add(pivot);
  const model={...t,pivot,marker,ring,shield,p,x:p.x,y:p.y,a:p.a,aim:p.aim,alive:p.alive,local,lastDust:0,kick:0,barrelZ:t.barrel?.position.z ?? 0};
  tanks.set(p.id,model);return model;
}
function destroyTank(t,key){t.marker.dispose();t.dispose();stage?.scene.remove(t.pivot);tanks.delete(key);}
function trackState(frame,now) {
  // Snapshots are complete; interpolate only display objects, never gameplay state.
  const present=new Set();
  let mine=null;
  for(const p of frame.players){
    if(!p || typeof p.id!=='string' || ![p.x,p.y,p.a,p.aim,p.hp,p.maxHp].every(Number.isFinite))continue;
    if(p.id===id)mine=p;
    present.add(p.id);
    let t=tanks.get(p.id);
    if(t?.p.skin!==p.skin&&t){destroyTank(t,p.id);t=null;}
    if(!t) t=addTank(p);
    if((!t.alive&&p.alive)||Math.hypot(p.x-t.x,p.y-t.y)>12){t.x=p.x;t.y=p.y;t.a=p.a;t.aim=p.aim;}
    t.p=p;t.alive=p.alive;t.marker.update(p);
  }
  for(const [key,t] of tanks)if(!present.has(key))destroyTank(t,key);
  if(!mine)return;
  const aliveBefore=tank?.alive;
  const priorHp=tank?.hp;
  tank=mine;
  if(mine.alive&&!aliveBefore){
    controls.syncAim(mine.aim);
    controls.setEnabled(!worldLost);
    if(aliveBefore===false)audio.cue('ready',.67);
  }else if(!mine.alive&&aliveBefore) {
    clearInput();controls.setEnabled(false);audio.cue('loss',.61);
  }
  if(mine.alive&&Number.isFinite(priorHp)&&mine.hp<priorHp){flashUntil=now+95;vibration=.15;}
  const existing=new Set();
  for(const p of frame.shots){
    if(!p||typeof p.id!=='string'||![p.x,p.y,p.a].every(Number.isFinite))continue;
    existing.add(p.id);let s=shots.get(p.id);
    if(!s){
      const view=new THREE.Group(),mat=shotMats[Number(p.owner===id)];
      const trace=new THREE.Mesh(shotGeo,mat);trace.rotation.z=-Math.PI*.5;trace.position.x=-.58;view.add(trace,new THREE.Mesh(shotGlowGeo,mat));
      stage.scene.add(view);s={view,x:p.x,y:p.y};shots.set(p.id,s);
    }
    s.p=p;
  }
  for(const [key,s] of shots)if(!existing.has(key)){stage.scene.remove(s.view);shots.delete(key);}
  for(const e of (frame.events||[])){
    if(e.id==null||eventIds.has(e.id)||!Number.isFinite(e.x)||!Number.isFinite(e.y))continue;
    eventIds.add(e.id);events.push(e.id);if(events.length>256)eventIds.delete(events.shift());
    playEvent(e,now);
  }
}
function feed(e,now) {
  const list=$('kill-feed');const li=document.createElement('li');
  const displayName=(actor, fallback)=>tanks.get(actor)?.p.name || fallback;
  const attacker=String(e.actor===id?'YOU':(e.name||displayName(e.actor,'FIELD'))).slice(0,18);
  const victim=String(e.target===id?'YOU':(e.targetName||displayName(e.target,'UNIT'))).slice(0,18);
  li.dataset.local=String(e.actor===id||e.target===id);li.textContent=`${attacker}  ›  ${victim}`;
  list.prepend(li);if(list.children.length>4)list.lastElementChild.remove();feedUntil=now+4600;
}
function playEvent(e,now){
  const actor=tanks.get(e.actor), local=e.actor===id, dist=tank?Math.hypot(e.x-tank.x,e.y-tank.y):40;
  const strength=local||e.target===id?1:Math.max(0,1-dist/41)*.61;
  const muzzle=actor?.pivot.visible&&actor.p.alive?fx.muzzle(actor):null;
  fx.emit(e.kind,e.x,e.y,{a:defined(e.a,actor?.aim||0),muzzle,reduced:motionReduced});
  if(e.kind==='fire') {
    if(actor)actor.kick=.20;
    if(local){lastLocalFire=now;vibration=.055;}
    audio.cue('fire',strength);
  }else if(e.kind==='hit')audio.cue('impact',strength);
  else if(e.kind==='explode'){
    audio.cue('ko',strength);feed(e,now);
    if(local)audio.cue('win',.46);
  }
}

function begin(){
  if(!stage||worldLost||joined)return;
  removePreview();
  joined=true;retries=0;deploy.hidden=true;setText(note,'Establishing arena link');
  connect();
}
deploy.addEventListener('click',begin);
$('field-action').addEventListener('click',()=>{clearTimeout(retryTimer);retryTimer=0;if(!ws&&joined)connect();});
function markReady(now){
  retries=0;status('ready','LINK LIVE');brief.hidden=true;
  $('lobby-coords').parentElement.hidden=true;removePreview();hud.hidden=false;
  $('touch-controls').hidden=false;arena.classList.add('is-live');arena.tabIndex=0;field();
  controls.setEnabled(!!tank?.alive);
  if(!enteredAt){enteredAt=now;controlsTimer=now+9000;audio.cue('ready',.79);}
  if(document.activeElement===document.body&&!document.querySelector('dialog[open], [aria-modal="true"]')){
    arena.focus({preventScroll:true});
  }
}
function connect(){
  if(!joined||ws)return;
  clearTimeout(retryTimer);retryTimer=0;welcomed=false;seq=0;lastSent=-Infinity;lastInbound=performance.now();
  status(retries?'reconnecting':'connecting',retries?'RECONNECTING':'CONNECTING');
  if(!brief.hidden)setText(note,'Establishing arena link');
  else field('Reconnecting','Re-establishing your arena link…');
  const address=new URL('/play',location.href);address.protocol=location.protocol==='https:'?'wss:':'ws:';
  let sock;
  try {sock=new WebSocket(address);} catch {scheduleRetry();return;}
  ws=sock;closeMode='';openDeadline=performance.now()+6600;
  sock.addEventListener('message',e=>{
    if(ws!==sock||sock.readyState!==WebSocket.OPEN||!joined)return;
    let f;try{f=JSON.parse(e.data);}catch{return;}
    const now=performance.now();
    if(f.type==='welcome'&&!welcomed&&typeof f.id==='string'&&f.map?.width>0&&f.map?.height>0&&Array.isArray(f.map.obstacles)){
      clearWorld();id=f.id;map=f.map;cfg=f.config||{};welcomed=true;lastInbound=now;
      stage.setMap(map);
    }
    if(f.type==='state'&&welcomed&&Number.isFinite(f.now)&&Array.isArray(f.players)&&Array.isArray(f.shots)) {
      if(!f.players.some(p=>p?.id===id))return;
      lastInbound=now;openDeadline=0;reception=now;latest=f;if(f.config)cfg=f.config;
      trackState(f,now);
      if(stateName!=='ready'&&!worldLost)markReady(now);
    }
  });
  sock.addEventListener('error',()=>{if(ws===sock&&sock.readyState===WebSocket.OPEN)sock.close();});
  sock.addEventListener('close',()=>{
    if(ws!==sock)return;ws=null;openDeadline=0;clearInput();controls.setEnabled(false);
    if(!joined)return;
    if(closeMode==='identity'){connect();return;}
    scheduleRetry();
  });
}
function scheduleRetry(){
  retries++;
  if(!enteredAt&&retries>=3){
    joined=false;status('offline','ARENA UNAVAILABLE');showLobbyError('Check your connection or wait for an open seat, then retry.');return;
  }
  const ms=Math.min(10000,500*2**Math.min(retries-1,5))+Math.random()*150;
  status('reconnecting','LINK LOST');
  if(enteredAt)field('Link lost','Reconnecting automatically. Your controls are paused.','RETRY');
  else setText(note,'Link interrupted. Retrying…');
  clearTimeout(retryTimer);retryTimer=setTimeout(()=>{retryTimer=0;connect();},ms);
}
window.addEventListener('identitychange',()=>{
  if(!joined)return;clearInput();controls.setEnabled(false);
  if(ws){closeMode='identity';if(ws.readyState<WebSocket.CLOSING)ws.close();}
  else {clearTimeout(retryTimer);retryTimer=0;connect();}
});
window.addEventListener('pagehide',()=>{joined=false;clearInput();clearTimeout(retryTimer);openDeadline=0;ws?.close();});
window.addEventListener('pageshow',e=>{if(e.persisted&&!joined&&stage&&!worldLost){if(enteredAt){joined=true;if(!ws)connect();}else if(!ws)begin();else joined=true;}});
window.addEventListener('online',()=>{if(joined&&!ws){clearTimeout(retryTimer);retryTimer=0;connect();}});
window.addEventListener('blur',()=>{clearInput();transmit(true);});
document.addEventListener('visibilitychange',()=>{clearInput();if(document.hidden)transmit(true);else if(wantsSound&&joined)void audio.unlock();});
function transmit(neutral=false, now=performance.now()) {
  if(!ws||ws.readyState!==WebSocket.OPEN||!joined)return;
  if(!welcomed||ws.bufferedAmount>16384||now-lastSent<34)return;
  const isActive=stateName==='ready'&&!document.hidden&&!worldLost&&tank?.alive&&!neutral;
  const local=tanks.get(id);
  const visualTank=local?{x:local.x,y:local.y,aim:local.aim,alive:local.alive}:tank;
  const next=isActive?controls.sample(visualTank):{mx:0,my:0,aim:defined(tank?.aim,0),fire:false};
  ws.send(JSON.stringify({type:'input',seq:++seq,...next}));lastSent=now;
}
function pulse(){
  const now=performance.now();
  // A blocked or backgrounded main thread can resume its timer before
  // dispatching queued WebSocket messages. Let those messages catch up before
  // treating their stale JS timestamp as a network outage.
  if(now-lastPulse>1000)resumeGraceUntil=now+2000;
  lastPulse=now;
  if(!joined||!ws||ws.readyState>=WebSocket.CLOSING)return;
  if(now>=resumeGraceUntil&&((openDeadline&&now>=openDeadline)||(welcomed&&now-lastInbound>7900))){
    ws.close();return;
  }
  transmit(false,now);
}
setInterval(pulse,50);

function scan(now){
  if(!mc||!map||!latest||now-lastScout<105)return;
  lastScout=now;const sx=minimap.width/map.width,sy=minimap.height/map.height;
  mc.fillStyle='#272e2c';mc.fillRect(0,0,minimap.width,minimap.height);
  mc.strokeStyle='#cbd8c027';mc.lineWidth=1;
  for(let z=1;z<5;z++){mc.beginPath();mc.moveTo(minimap.width*z/5,0);mc.lineTo(minimap.width*z/5,minimap.height);mc.moveTo(0,minimap.height*z/5);mc.lineTo(minimap.width,minimap.height*z/5);mc.stroke();}
  mc.fillStyle='#74746a';
  for(const o of map.obstacles)mc.fillRect((o.x-o.w*.5)*sx,(o.y-o.h*.5)*sy,o.w*sx,o.h*sy);
  let n=0;
  for(const p of latest.players){
    if(!p.alive)continue;
    if(p.id!==id)n++;
    mc.fillStyle=p.id===id?'#a2f9df':p.bot?'#e9a969':'#ffd2a0';
    mc.beginPath();mc.arc(p.x*sx,p.y*sy,p.id===id?3.55:p.bot?2.1:2.8,0,Math.PI*2);mc.fill();
    if(p.id===id){mc.strokeStyle='#a2f9df';mc.beginPath();mc.moveTo(p.x*sx,p.y*sy);mc.lineTo(p.x*sx+8*Math.cos(p.aim),p.y*sy+8*Math.sin(p.aim));mc.stroke();}
  }
  setText($('round-time'),n);setText($('round-phase'),n===1?'CONTACT':'CONTACTS');
}
function renderHUD(now) {
  if(!latest||!tank)return;
  const hp=normalize(Math.round(100*tank.hp/Math.max(1,tank.maxHp)),0,100);
  setText($('health'),hp);hpBar.style.width=`${hp}%`;$('health-bar').dataset.danger=String(hp<33);
  setText($('score-a'),tank.kills??0);setText($('score-b'),tank.deaths??0);setText($('tank-id'),tank.name||'LOCAL UNIT');
  const remaining=Math.max(0,defined(cfg.fireIntervalMs,570)-(now-lastLocalFire)), reloading=remaining>20;
  weapon.dataset.state=tank.alive?(reloading?'reloading':'ready'):'down';
  setText(weapon,!tank.alive?'● UNIT DOWN':reloading?'◐ CYCLING':'● CANNON READY');
  if(stateName==='ready'&&!worldLost){
    const seconds=Math.ceil(Math.max(0,(tank.respawnAt||0)-latest.now-(now-reception))/1000);
    if(!tank.alive)field('Unit down',seconds?`Redeploying in ${seconds}s`:'Redeploying…');
    else if(!message.hidden)field();
  }
  if(feedUntil&&feedUntil<=now){$('kill-feed').replaceChildren();feedUntil=0;}
  $('flash').classList.toggle('is-hit',!motionReduced&&now<flashUntil);
  scan(now);
}
function updateScene(now,dt){
  const timely=v=>1-Math.exp(-dt*v);
  for(const t of tanks.values()) {
    const p=t.p, ox=t.x, oz=t.y;
    t.x+=(p.x-t.x)*timely(t.local?30:17);t.y+=(p.y-t.y)*timely(t.local?30:17);
    t.a=blendAngle(t.a,p.a,timely(16));t.aim=blendAngle(t.aim,t.local&&input?input.aim:p.aim,timely(t.local?31:20));
    t.pivot.visible=!!p.alive;
    t.pivot.position.set(t.x,0,t.y);t.root.rotation.y=Math.PI*.5-t.a;t.turret.rotation.y=t.a-t.aim;
    t.shield.visible=(p.shieldUntil||0)>latest.now+Math.max(0,now-reception);
    t.kick*=Math.exp(-dt*17);if(t.barrel)t.barrel.position.z=t.barrelZ-t.kick;
    if(p.alive&&now-t.lastDust>88&&dt>0&&Math.hypot(t.x-ox,t.y-oz)/dt>1.4){
      const age=now-t.lastDust;t.lastDust=now;
      if(age<2400) fx.emit('dust',t.x-Math.cos(t.a)*1.04,t.y-Math.sin(t.a)*1.04,{reduced:motionReduced});
    }
  }
  for(const s of shots.values()){
    s.x+=(s.p.x-s.x)*timely(34);s.y+=(s.p.y-s.y)*timely(34);
    s.view.position.set(s.x,.78,s.y);s.view.rotation.y=-s.p.a;
  }
  fx.update(dt);
}
function animate(now){
  requestAnimationFrame(animate);
  if(!stage||worldLost||document.hidden)return;
  const dt=Math.min(.055,(now-(lastFrame||now))/1000);lastFrame=now;
  const local=tanks.get(id);
  const visualTank=local?{x:local.x,y:local.y,aim:local.aim,alive:local.alive}:tank;
  if(stateName==='ready')input=controls.sample(visualTank,dt);
  vibration*=Math.exp(-dt*18);
  if(latest){updateScene(now,dt);renderHUD(now);}
  const level=input?Math.hypot(input.mx,input.my):0;
  if(input?.fire||level>.1)controlsTimer=0;
  $('field-controls-hint').hidden=!(controlsTimer>now&&tank?.alive&&stateName==='ready');
  audio.motor(document.hidden?0:level);
  if(enteredAt||preview.length)stage.draw(dt,visualTank,!enteredAt,motionReduced?0:vibration);;
}
if(stage){begin();requestAnimationFrame(animate);}
