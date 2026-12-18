import {createView} from './arena-view.mjs';
import {ArenaLink,SnapshotBuffer} from './arena-wire.mjs';
import {transmissionAudio} from './arena-audio.mjs';

const el=id=>document.getElementById(id);
const clamp=(v,a,b)=>Math.min(b,Math.max(a,v));
const norm=(x,y)=>{const l=Math.max(1,Math.hypot(x,y));return {x:x/l,y:y/l};};
const TAU=Math.PI*2;
const kb=new Set();
const view=createView(el('arena'));
const canvas=el('arena'),shell=el('shell')||document.body;
const layers=el('world-labels'),mapCanvas=el('minimap');
const mapCtx=mapCanvas?.getContext('2d');
const ui=Object.fromEntries(['hp-text','hp-fill','callsign','kill-count','death-count','match-time','status-label','roster','feed','connection','sound-button','rejoin-button','score-button','controls-button','score-panel','score-list','controls-panel','deploy-callout','online-count','latency','deploy-note','deploy-title','player-affiliation','match-link','player-skin','status-detail','reticle-label'].map(id=>[id,el(id)]));
const live=new SnapshotBuffer(),sound=transmissionAudio();
const playerTags=new Map(),seenEvents=new Set();
const movementCodes=new Set(['KeyW','KeyA','KeyS','KeyD','ArrowUp','ArrowDown','ArrowLeft','ArrowRight']);
const shotKeys=new Set(['KeyF','Space']);
const touchMode=matchMedia('(any-pointer: coarse)');
const reducedMotion=matchMedia('(prefers-reduced-motion: reduce)');
let accountReduceMotion=false;
const prefersStill=()=>reducedMotion.matches||accountReduceMotion;
function applyMotion(enabled){accountReduceMotion=enabled===true;shell.toggleAttribute('data-reduced-motion',prefersStill());}
reducedMotion.addEventListener?.('change',()=>applyMotion(accountReduceMotion));
let ident=null,world=null,profile=null,mode=null,netState='linking',joinedAt=0,lossAt=0,lastUi=0,lastScore=0,lastMini=0,lastRender=0,lastVisualFire=-Infinity;
let aim=0,aimInput=null,aimPosition=null,left={x:0,y:0},right={x:0,y:0},pointerFire=null,fireTap=false,firePad=false,startingIntent=false,impactTimer,firePointer=null;
let visualFireImpulse=0,lastFirePacket=0,showOwnTagUntil=0,lastTouchArea=0,touchAiming=false,previousSelf=null;
let rosterKey='',scoreKey='',mapRev=0,preferSound=true;
let reconnectLockedUntil=0,snapshotRtt=null;
const launchAt=performance.now();
const haptic=ms=>{if(mode==='touch'&&!prefersStill())navigator.vibrate?.(ms);};
const setText=(node,value)=>{if(node&&node.textContent!==String(value))node.textContent=String(value);};
const formatTime=s=>`${String(Math.max(0,Math.floor(s/60))).padStart(2,'0')}:${String(Math.max(0,Math.floor(s%60))).padStart(2,'0')}`;
const keyMove=(...codes)=>codes.some(k=>kb.has(k));
function settingRead(key){try{return localStorage.getItem(key);}catch{return null;}}
function settingWrite(key,value){try{localStorage.setItem(key,value);}catch{}}
const saved=settingRead('iron-meridian.audio');
if(saved!==null)preferSound=saved==='on';
sound.set(preferSound);

function soundButton(){
  ui['sound-button']?.setAttribute('aria-pressed',String(sound.enabled));
  if(ui['sound-button']){
    ui['sound-button'].dataset.sound=sound.enabled?'on':'off';
    ui['sound-button'].title=sound.enabled?'Mute audio (M)':'Unmute audio (M)';
    setText(ui['sound-button'].querySelector('[data-sound-label]'),sound.enabled?'Audio on':'Audio off');
  }
}
function toggleSound(){const on=!sound.enabled;sound.set(on,true);settingWrite('iron-meridian.audio',on?'on':'off');soundButton();}
ui['sound-button']?.addEventListener('click',toggleSound);soundButton();

const displays={
  linking:['ACQUIRING SIGNAL','Acquiring relay','Joining the shared arena…'],
  sync:['SYNCING FIELD','Synchronizing field','Waiting for your live tank position…'],
  live:['SIGNAL LIVE','',''],
  lost:['SIGNAL LOST','Signal interrupted','Rejoining automatically. You can also retry now.'],
  relink:['RECONNECTING','Reacquiring relay','Reestablishing your connection to the arena.'],
  offline:['DEVICE OFFLINE','Device offline','Reconnect your device to resume.']
};
function status(state){
  if(netState===state&&shell.dataset.connection===state)return;
  netState=state;shell.dataset.connection=state;
  const [brief,title,detail]=displays[state]||displays.lost;
  setText(ui.connection,brief);
  if(ui.connection)ui.connection.dataset.state=state;
  if(state!=='live'){
    clearIntent();if(!lossAt)lossAt=performance.now();
    setText(ui['status-label'],brief);
    setText(ui.latency,'—');
    callout(title,detail,state==='lost'||state==='offline');
  }else{
    lossAt=0; callout();
  }
}
function callout(title='',detail='',retry=false){
  const node=ui['deploy-callout'];
  if(node){
    node.hidden=!title;
    if(ui['deploy-title']){setText(ui['deploy-title'],title);setText(ui['deploy-note'],detail);}
    else if(title){if(node.contains(ui['rejoin-button'])){let line=node.querySelector('[data-deploy-copy]');if(!line){line=document.createElement('span');line.dataset.deployCopy='';node.prepend(line);}setText(line,`${title} · ${detail}`);}else setText(node,`${title} · ${detail}`);}
  }
  if(ui['rejoin-button'])ui['rejoin-button'].hidden=!retry;
}
function clearIntent(send=false){
  const engaged=kb.size||pointerFire!==null||firePad||left.x||left.y||right.x||right.y||fireTap;
  kb.clear();left={x:0,y:0};right={x:0,y:0};pointerFire=null;fireTap=false;firePad=false;firePointer=null;touchAiming=false;startingIntent=false;
  for(const ctrl of sticks)ctrl.reset();
  el('fire-button')?.removeAttribute('data-active');
  if(send&&engaged)link.input({mx:0,my:0,aim,fire:false});
}
const sticks=[];
const link=new ArenaLink({status,welcome,snapshot,ping:ms=>{snapshotRtt=ms;if(netState==='live')setText(ui.latency,`${ms} ms`);}});
let booted=false;
function retry(){
  if(netState==='live'||performance.now()<reconnectLockedUntil)return;
  reconnectLockedUntil=performance.now()+950;clearIntent(true);link.reset();
}
ui['rejoin-button']?.addEventListener('click',retry);
window.addEventListener('offline',()=>{link.reset({immediate:false});status('offline');});
window.addEventListener('online',()=>{link.reset();});
window.addEventListener('iron:account',e=>{if(e.detail?.profile)applyMotion(e.detail.profile.reduceMotion);});
window.addEventListener('iron-meridian:session-changed',()=>{if(booted){clearIntent(true);link.reset();}});
document.querySelector('[data-account-open]')?.addEventListener('click',()=>{clearIntent(true);sound.speed(0,false);});
window.addEventListener('pagehide',()=>{clearIntent(true);link.suspend();});
window.addEventListener('pageshow',()=>link.resume());
window.addEventListener('blur',()=>clearIntent(true));
document.addEventListener('visibilitychange',()=>{sound.visibility(!document.hidden);if(document.hidden)clearIntent(true);else link.watch();});

function welcome(m){
  ident=m.id;world=m.world;profile=m.profile||null;joinedAt=performance.now();previousSelf=null;lastVisualFire=-Infinity;lastFirePacket=0;showOwnTagUntil=joinedAt+3800;
  aim=0;aimPosition=null;live.clear();seenEvents.clear();clearIntent();
  if(typeof profile?.reduceMotion==='boolean')applyMotion(profile.reduceMotion);
  const currentMapKey=JSON.stringify(world);
  if(currentMapKey!==mapRev){mapRev=currentMapKey;view.setMap(world);}
  playerTags.forEach(n=>n.remove());playerTags.clear();
  ui.feed?.replaceChildren();rosterKey='';scoreKey='';
  setText(ui.callsign,profile?.name||'Operator');
  setText(ui['player-affiliation'],profile?.name?.startsWith('Rookie-')?'Guest pilot':'Operator');
  setText(ui['match-link'],'CINDER RELAY');
  setText(ui.latency,snapshotRtt===null?'—':`${snapshotRtt} ms`);
}
function pulse(kind){
  if(prefersStill())return;
  shell.dataset.pulse=kind;clearTimeout(impactTimer);impactTimer=setTimeout(()=>{delete shell.dataset.pulse;},kind==='loss'?350:180);
}
function pushFeed(killer,victim,mine=false){
  if(!ui.feed)return;
  if(!ui.feed.children.length)ui.feed.dataset.ready='true';
  const row=document.createElement('li');row.className='feed-event';if(mine)row.dataset.mine='true';
  const a=document.createElement('strong'),verb=document.createElement('span'),b=document.createElement('span');
  a.textContent=killer;verb.className='feed-verb';verb.textContent=' × ';verb.setAttribute('aria-label',' disabled ');b.textContent=victim;
  row.append(a,verb,b);ui.feed.prepend(row);
  while(ui.feed.childElementCount>4)ui.feed.lastElementChild.remove();
}
function snapshot(s,received){
  if(!live.push(s,received))return;
  const all=new Map(s.tanks.map(p=>[p.id,p])),self=all.get(ident);
  if(self&&!previousSelf){aim=self.aim??0;previousSelf=self;}
  const resolve=id=>all.get(id)?.name??'Unknown';
  const proximity=(x,y)=>self&&Number.isFinite(x)&&Number.isFinite(y)?clamp(1-Math.hypot(self.x-x,self.y-y)/660,0,1):0;
  for(const e of Array.isArray(s.events)?s.events:[]){
    const key=e.id??`${e.tick}:${e.type}:${e.owner??e.killer??e.attacker??e.tank}:${e.shot??e.victim??e.target??''}`;
    if(seenEvents.has(key))continue;seenEvents.add(key);
    if(seenEvents.size>320)seenEvents.delete(seenEvents.values().next().value);
    const x=e.x,y=e.y,near=proximity(x,y),vis=near>.05;
    if(e.type==='fire'){
      const p=all.get(e.owner),mine=e.owner===ident;
      if(p&&(mine||vis)&&(!mine||received-lastVisualFire>230)){view.flash(p.x,p.y,e.angle??p.aim);sound.play('fire',mine?1:near*.46);}
      if(mine){visualFireImpulse=1;lastFirePacket=received;}
    }else if(e.type==='kill'){
      const mine=e.killer===ident,victim=e.victim===ident;pushFeed(resolve(e.killer),resolve(e.victim),mine||victim);
      if(vis||victim||mine){if(Number.isFinite(x)&&Number.isFinite(y))view.flash(x,y,0,'kill');sound.play('kill',victim?.9:mine?.64:near*.58);}
      if(victim){pulse('loss');haptic(38);}
      else if(mine){pulse('confirmed');haptic(18);}
    }else if(e.type==='damage'||e.type==='shield'){
      const mine=e.target===ident;
      if(mine){pulse(e.type==='shield'?'shield':'damage');sound.play('hit',e.type==='shield'?.21:.84);haptic(e.type==='shield'?8:29);}
      else if(e.attacker===ident){pulse('confirmed');sound.play('hit',.31);haptic(8);}
    }else if(e.type==='respawn'&&e.tank===ident){
      if(!previousSelf||previousSelf.respawn>0){sound.play('respawn',.66);showOwnTagUntil=received+2700;}
    }else if(e.type==='impact'&&vis&&Number.isFinite(x)&&Number.isFinite(y))view.flash(x,y,0,'impact');
  }
  if(self)previousSelf=self;
}

function makeRow(p,rank,isScore=false){
  const container=isScore?ui['score-list']:ui.roster;
  const table=container?.tagName==='TBODY';
  const row=document.createElement(table?'tr':container?.matches('ul,ol')?'li':'div');row.className=isScore?'score-entry':'roster-entry';
  const player=p.id===ident;row.dataset.mine=String(player);row.dataset.bot=String(Boolean(p.bot));
  const add=(cl,txt)=>{const e=document.createElement(table?'td':'span');e.className=cl;e.textContent=txt;row.append(e);return e;};
  add('row-rank',String(rank).padStart(2,'0'));
  add('row-name',p.name||'Operator');
  if(isScore){add('row-role',player?'YOU':p.bot?'BOT':'LIVE');add('row-kills',p.kills??0);add('row-deaths',p.deaths??0);}
  else add('row-kills',String(p.kills??0).padStart(2,'0'));
  return row;
}
function getRanking(max=Infinity){return (live.last?.tanks??[]).slice().sort((a,b)=>(b.kills||0)-(a.kills||0)||(a.deaths||0)-(b.deaths||0)||Number(a.bot)-Number(b.bot)||String(a.name).localeCompare(String(b.name))).slice(0,max);}
function renderRanking(score){
  const target=score?ui['score-list']:ui.roster;if(!target)return;
  const full=getRanking(),mine=full.findIndex(p=>p.id===ident),list=full.length<=6||score?full.map((p,i)=>[p,i+1]):[...full.slice(0,mine>=6?5:6).map((p,i)=>[p,i+1]),...(mine>=6?[[full[mine],mine+1]]:[])];
  const key=list.map(([p,rank])=>`${p.id}\0${p.name}\0${p.kills}\0${p.deaths}\0${rank}`).join('\n');
  if(key===(score?scoreKey:rosterKey))return;
  if(score)scoreKey=key;else rosterKey=key;
  target.replaceChildren(...list.map(([p,rank])=>makeRow(p,rank,score)));
}
function dashboard(s,now){
  if(!s)return;
  const p=s.tanks.find(a=>a.id===ident);if(!p)return;
  const respawn=(p.respawn||0)>0||p.hp<=0;
  setText(ui.callsign,p.name||profile?.name||'Operator');
  const hp=Math.max(0,Math.round(p.hp||0)),max=Math.max(1,Math.round(p.maxHp||100)),hpFrac=clamp(hp/max,0,1);
  setText(ui['hp-text'],`${hp} / ${max}`);ui['hp-fill']?.style.setProperty('width',`${hpFrac*100}%`);
  if(ui['hp-fill'])ui['hp-fill'].dataset.level=hpFrac<.34?'danger':hpFrac<.64?'caution':'nominal';
  setText(ui['kill-count'],String(p.kills||0).padStart(2,'0'));setText(ui['death-count'],String(p.deaths||0).padStart(2,'0'));
  setText(ui['online-count'],String(s.tanks.filter(a=>!a.bot).length).padStart(2,'0'));
  setText(ui['match-time'],formatTime(Math.max(0,now-joinedAt)*.001));
  if(netState==='live'){
    const condition=respawn?'REDEPLOYING':p.shield>.08?'SPAWN SHIELD':hpFrac<.34?'CRITICAL':'ACTIVE';
    setText(ui['status-label'],condition);
    shell.dataset.player=respawn?'respawn':hpFrac<.34?'critical':'active';
    if(respawn)callout('Rearm in progress',`Back in the field in ${Math.max(1,Math.ceil(p.respawn||0))}s.`);
    else if(!ui['deploy-callout']?.hidden)callout();
  }
  if(now-lastScore>265){lastScore=now;renderRanking(false);if(dialogOpen(ui['score-panel']))renderRanking(true);}
}
function dialogOpen(dialog){return Boolean(dialog&&(dialog instanceof HTMLDialogElement?dialog.open:!dialog.hidden));}
function show(dialog){if(!dialog||dialogOpen(dialog))return;clearIntent(true);if(dialog instanceof HTMLDialogElement){try{dialog.showModal();}catch{dialog.show();}}else dialog.hidden=false;}
function close(dialog){if(!dialogOpen(dialog))return;if(dialog instanceof HTMLDialogElement)dialog.close();else dialog.hidden=true;}
function toggleScore(){if(dialogOpen(ui['score-panel']))close(ui['score-panel']);else{close(ui['controls-panel']);renderRanking(true);show(ui['score-panel']);}}
ui['score-button']?.addEventListener('click',toggleScore);
ui['controls-button']?.addEventListener('click',()=>{if(dialogOpen(ui['controls-panel']))close(ui['controls-panel']);else{close(ui['score-panel']);show(ui['controls-panel']);}});
for(const d of [ui['score-panel'],ui['controls-panel']]){
  d?.querySelectorAll('[data-close], [data-dialog-close]').forEach(b=>b.addEventListener('click',()=>close(d)));
  d?.addEventListener('click',e=>{if(e.target===d)close(d);});
}
const paused=()=>dialogOpen(ui['score-panel'])||dialogOpen(ui['controls-panel'])||dialogOpen(el('iron-account-dialog'));
const interactive=e=>e.target instanceof HTMLElement&&e.target.closest('button,input,select,textarea,a,[contenteditable],summary');
function setMode(newMode){if(mode===newMode)return;mode=newMode;shell.dataset.input=newMode;}
window.addEventListener('keydown',e=>{
  if(e.ctrlKey||e.metaKey||e.altKey||e.isComposing)return;
  if(e.code==='KeyM'&&!e.repeat&&!interactive(e)){toggleSound();return;}
  if(e.code==='KeyB'&&!e.repeat&&(dialogOpen(ui['score-panel'])||(!paused()&&!interactive(e)))){e.preventDefault();toggleScore();return;}
  if(e.code==='Escape'||paused()||interactive(e))return;
  if(!movementCodes.has(e.code)&&!shotKeys.has(e.code))return;
  e.preventDefault();setMode('desktop');sound.unlock();
  if(shotKeys.has(e.code)&&!kb.has(e.code)){fireTap=true;startingIntent=true;}
  kb.add(e.code);
},{passive:false});
window.addEventListener('keyup',e=>{kb.delete(e.code);});
function setAimPoint(x,y){if(!Number.isFinite(x)||!Number.isFinite(y))return;aimInput={x,y};}
canvas.addEventListener('pointerenter',e=>{if(e.pointerType!=='touch')setAimPoint(e.clientX,e.clientY);});
canvas.addEventListener('pointermove',e=>{
  if(e.pointerType==='touch'){if(pointerFire===e.pointerId){setAimPoint(e.clientX,e.clientY);lastTouchArea=performance.now();}return;}
  setMode('desktop');setAimPoint(e.clientX,e.clientY);
});
canvas.addEventListener('pointerleave',e=>{if(pointerFire===null&&e.pointerType!=='touch'){aimInput=null;aimPosition=null;}});
canvas.addEventListener('pointerdown',e=>{
  if(paused()||(e.pointerType!=='touch'&&e.button!==0))return;
  e.preventDefault();setMode(e.pointerType==='touch'?'touch':'desktop');sound.unlock();
  if(pointerFire!==null)return;
  if(e.pointerType!=='touch')canvas.focus({preventScroll:true});else {lastTouchArea=performance.now();touchAiming=true;}
  pointerFire=e.pointerId;setAimPoint(e.clientX,e.clientY);fireTap=true;startingIntent=true;
  try{canvas.setPointerCapture(e.pointerId);}catch{}
});
const releaseCanvas=e=>{if(pointerFire===e.pointerId){pointerFire=null;if(e.pointerType==='touch')touchAiming=false;}};
canvas.addEventListener('pointerup',releaseCanvas);canvas.addEventListener('pointercancel',releaseCanvas);canvas.addEventListener('lostpointercapture',releaseCanvas);
canvas.addEventListener('contextmenu',e=>e.preventDefault());

function installStick(id,onMove,fireOnMove=false){
  const node=el(id);if(!node)return;
  let pointer=null,centerX=0,centerY=0,range=29;
  const knob=node.querySelector('.stick-knob');
  function set(dx,dy){
    const n=norm(dx/range,dy/range),s=Math.hypot(n.x,n.y),mag=s>.13?(s-.13)/.87:0;
    const nx=mag?n.x*mag/s:0,ny=mag?n.y*mag/s:0;
    if(knob){knob.style.setProperty('--dx',`${n.x*range}px`);knob.style.setProperty('--dy',`${n.y*range}px`);knob.style.setProperty('translate',`${n.x*range}px ${n.y*range}px`);}
    onMove(nx,ny);if(fireOnMove&&mag>.15)startingIntent=true;
  }
  function reset(){pointer=null;set(0,0);delete node.dataset.engaged;}
  node.addEventListener('pointerdown',e=>{
    if(pointer!==null||paused()||(e.pointerType!=='touch'&&e.button!==0))return;
    const box=node.getBoundingClientRect();if(!box.width)return;
    e.preventDefault();setMode('touch');sound.unlock();pointer=e.pointerId;node.dataset.engaged='true';
    range=Math.max(21,Math.min(box.width,box.height)*.35);centerX=box.left+box.width*.5;centerY=box.top+box.height*.5;
    try{node.setPointerCapture(pointer);}catch{}
    set(e.clientX-centerX,e.clientY-centerY);
  });
  node.addEventListener('pointermove',e=>{if(e.pointerId===pointer){e.preventDefault();set(e.clientX-centerX,e.clientY-centerY);}});
  const end=e=>{if(e.pointerId===pointer)reset();};
  node.addEventListener('pointerup',end);node.addEventListener('pointercancel',end);node.addEventListener('lostpointercapture',end);
  sticks.push({reset});
}
installStick('drive-pad',(x,y)=>{left={x,y};});
installStick('aim-pad',(x,y)=>{right={x,y};if(Math.hypot(x,y)>.14){aimInput=null;aim=Math.atan2(y,x);lastTouchArea=performance.now();}},true);
const fireButton=el('fire-button');
fireButton?.addEventListener('pointerdown',e=>{
  if(firePad||paused()||(e.pointerType!=='touch'&&e.button!==0))return;
  e.preventDefault();setMode('touch');sound.unlock();firePad=true;fireTap=true;startingIntent=true;firePointer=e.pointerId;
  fireButton.dataset.active='true';try{fireButton.setPointerCapture(e.pointerId);}catch{}
});
function endFirePad(e){if(e.pointerId!==firePointer)return;firePointer=null;firePad=false;delete fireButton.dataset.active;}
fireButton?.addEventListener('pointerup',endFirePad);fireButton?.addEventListener('pointercancel',endFirePad);fireButton?.addEventListener('lostpointercapture',endFirePad);
fireButton?.addEventListener('click',e=>{if(e.detail===0&&!paused()){sound.unlock();fireTap=true;startingIntent=true;}});

function updateAim(p,now){
  if(!p||p.dead)return;
  if(aimInput&&(mode!=='touch'||touchAiming||now-lastTouchArea<500)){
    const pos=view.toWorld(aimInput.x,aimInput.y);
    if(pos&&Math.hypot(pos.x-p.x,pos.y-p.y)>7){aim=Math.atan2(pos.y-p.y,pos.x-p.x);aimPosition=pos;}
  }else if(mode==='touch'&&(right.x||right.y||now-lastTouchArea<1300||firePad)){
    const reach=(world?.tankRadius??19)*5.8;
    aimPosition={x:p.x+Math.cos(aim)*reach,y:p.y+Math.sin(aim)*reach};
  }else aimPosition=null;
}
function inputPacket(now){
  if(document.hidden||paused()||netState!=='live'||!link.ready)return;
  const self=live.last?.tanks.find(t=>t.id===ident);
  if(!self)return;
  const active=self.respawn<=0&&self.hp>0;
  const h=(keyMove('KeyD','ArrowRight')?1:0)-(keyMove('KeyA','ArrowLeft')?1:0),v=(keyMove('KeyS','ArrowDown')?1:0)-(keyMove('KeyW','ArrowUp')?1:0);
  const d=active?norm(h+left.x,v+left.y):{x:0,y:0};
  const wantsFire=active&&(fireTap||firePad||Math.hypot(right.x,right.y)>.145||pointerFire!==null||keyMove('KeyF','Space'));
  updateAim({...self,dead:!active},now);
  const ok=link.input({mx:d.x,my:d.y,aim,fire:wantsFire});
  if(ok){fireTap=false;
    // An isolated, locally triggered muzzle response softens network delay.
    // Projectiles, damage, and repeated shots still come from the server.
    if(wantsFire&&startingIntent&&(!lastFirePacket||now-lastFirePacket>1250)&&now-lastVisualFire>400){
      view.flash(self.x,self.y,aim);sound.play('fire',.76);haptic(11);lastVisualFire=now;visualFireImpulse=1;
    }
    startingIntent=false;
  }
  sound.speed(clamp(Math.hypot(self.vx||0,self.vy||0)/220,0,1),active);
}
setInterval(()=>inputPacket(performance.now()),1000/30);

function drawMinimap(s,now){
  if(!mapCtx||!mapCanvas?.clientWidth||!mapCanvas.clientHeight||now-lastMini<90)return;lastMini=now;
  const g=mapCtx,b=mapCanvas,ratio=Math.min(1.5,devicePixelRatio||1),w=b.clientWidth,h=b.clientHeight;
  if(b.width!==Math.round(w*ratio)||b.height!==Math.round(h*ratio)){b.width=Math.round(w*ratio);b.height=Math.round(h*ratio);}
  g.setTransform(ratio,0,0,ratio,0,0);g.clearRect(0,0,w,h);
  const m=view.map,pad=3,k=Math.min((w-pad*2)/m.width,(h-pad*2)/m.height),tw=m.width*k,th=m.height*k,ox=(w-tw)*.5,oy=(h-th)*.5;
  g.save();g.translate(ox,oy);g.fillStyle='#151819';g.fillRect(0,0,tw,th);
  g.strokeStyle='#d1a87619';g.lineWidth=1;
  for(let x=0;x<tw;x+=Math.max(10,tw/9)){g.beginPath();g.moveTo(x+.5,0);g.lineTo(x+.5,th);g.stroke();}
  for(let y=0;y<th;y+=Math.max(10,th/5)){g.beginPath();g.moveTo(0,y+.5);g.lineTo(tw,y+.5);g.stroke();}
  g.strokeStyle='#c692547a';g.setLineDash([3,3]);g.beginPath();g.moveTo(0,m.railY*k);g.lineTo(tw,m.railY*k);g.stroke();g.setLineDash([]);
  for(const o of m.obstacles){const x=(o.x-o.w*.5)*k,y=(o.z-o.d*.5)*k;g.fillStyle=o.kind==='relay'?'#ad8052':'#715a46';g.fillRect(x,y,o.w*k,o.d*k);}
  for(const p of s?.tanks??[]){
    if(p.respawn>0||p.hp<=0)continue;
    const me=p.id===ident,x=p.x*m.k*k,y=p.y*m.k*k;
    if(me){g.fillStyle='#72e6cd22';g.beginPath();g.arc(x,y,5.8,0,TAU);g.fill();}
    g.fillStyle=me?'#91f8d9':p.bot?'#d58f59':'#ffa284';
    if(me){g.beginPath();g.arc(x,y,2.6,0,TAU);g.fill();g.strokeStyle='#91f8d9';g.beginPath();g.moveTo(x,y);g.lineTo(x+Math.cos(aim)*5.8,y+Math.sin(aim)*5.8);g.stroke();}else g.fillRect(Math.round(x)-1,Math.round(y)-1,3,3);
  }
  g.strokeStyle='#ba916a5d';g.strokeRect(.5,.5,tw-1,th-1);g.restore();
}
function worldTags(tanks,now){
  if(!layers)return;
  const cw=canvas.clientWidth,ch=canvas.clientHeight,names=new Set(),self=tanks.find(p=>p.id===ident);
  for(const p of tanks){
    if(p.dead||(p.id===ident?now>showOwnTagUntil:mode==='touch'&&self&&Math.hypot(p.x-self.x,p.y-self.y)>260))continue;
    const pos=view.toScreen(p.x,p.y,3.35),x=pos.x,y=pos.y;
    if(x<42||x>cw-42||y<45||y>ch-28)continue;
    names.add(p.id);let tag=playerTags.get(p.id);
    if(!tag){tag=document.createElement('span');tag.className='world-tag';tag.dataset.mine=String(p.id===ident);if(p.bot)tag.dataset.bot='true';tag.setAttribute('aria-hidden','true');layers.append(tag);playerTags.set(p.id,tag);}
    setText(tag,p.id===ident?'YOU':p.name);tag.style.transform=`translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0) translate(-50%, -100%)`;
  }
  for(const [id,tag] of playerTags)if(!names.has(id)){tag.remove();playerTags.delete(id);}
}
function frame(now){
  requestAnimationFrame(frame);if(document.hidden)return;
  // The launch card covers negotiation; don't bake an entire temporary map
  // just before the authoritative terrain arrives on a slow browser.
  if(!live.last&&['linking','sync','relink'].includes(netState)&&now-launchAt<12000)return;
  if(now-lastRender<(view.info.software?29:14))return;
  lastRender=now;
  const sample=live.sample(now,ident,world),me=sample.tanks.find(p=>p.id===ident);
  updateAim(me,now);
  view.draw(sample.tanks,sample.shots,{me:ident,aim:aimPosition,localAim:aim,clock:now,reduced:prefersStill()});
  worldTags(sample.tanks,now);drawMinimap(live.last,now);
  if(now-lastUi>91){lastUi=now;dashboard(live.last,now);}
  if(visualFireImpulse>0){visualFireImpulse=Math.max(0,visualFireImpulse-.28);shell.style.setProperty('--fire-pulse',String(visualFireImpulse));}
}
setMode(touchMode.matches?'touch':'desktop');
if(!canvas.hasAttribute('tabindex'))canvas.tabIndex=0;
canvas.setAttribute('aria-label','Cinder Relay battle view. Move with WASD or arrow keys, aim with the pointer, fire with click, F or Space. Open the scoreboard with B.');
// Reserve at most 650ms to establish the same-origin guest cookie. An identity
// outage must never keep a guest out of the arena or make them sign in to play.
(async()=>{
  applyMotion(false);
  let timer;
  try{
    const account=await Promise.race([window.ironAccount?.ready,new Promise(resolve=>{timer=setTimeout(resolve,650);})]);
    if(account?.profile)applyMotion(account.profile.reduceMotion);
  }catch{}finally{clearTimeout(timer);booted=true;link.start();}
})();
requestAnimationFrame(frame);
