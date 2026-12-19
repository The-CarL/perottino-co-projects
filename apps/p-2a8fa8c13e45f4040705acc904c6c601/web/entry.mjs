// Join independently of Three.js, canvas creation, and scene assembly. Until
// graphics mounts, retain only the welcome and newest complete own snapshot.
import {createAudio} from '/audio.mjs';

const $=id=>document.getElementById(id);
const brief=$('brief'), note=$('brief-note'), retry=$('deploy-button');
const badge=$('connection'), badgeText=badge.querySelector('span');
const help=$('controls-dialog'), helpButton=$('help-button'), sound=$('sound-button');
const audio=createAudio();
const stored=()=>{try{return localStorage.getItem('iron-sound')!=='off';}catch{return true;}};
let wantsSound=stored(), audioUnlocked=false, accountReduced=false;
let socket=null, welcome=null, latest=null, view=null, loading=false, fatal=false, suspended=false;
let timer=0, attempts=0, hadState=false, recycle=false, phase='connecting';
let lastInbound=0, openDeadline=0, lastPulse=performance.now(), graceUntil=0, lastSent=-Infinity, seq=0;

function setSound(next){
  wantsSound=next;audio.setMuted(!next);sound.setAttribute('aria-pressed',String(next));
  sound.setAttribute('aria-label',next?'Mute sound':'Unmute sound');
  sound.title=!next?'Unmute sound':audioUnlocked?'Mute sound':'Audio starts with your first game input';
}
function unlock(e){
  if(!e.isTrusted||!wantsSound||audioUnlocked||e.target?.closest?.('#sound-button'))return;
  startAudio();
}
function startAudio(){
  void audio.unlock().then(ok=>{
    if(!ok||audioUnlocked)return;
    audioUnlocked=true;if(wantsSound)sound.title='Mute sound';
    document.removeEventListener('pointerdown',unlock,true);
    document.removeEventListener('keydown',unlock,true);
    if(badge.dataset.state==='ready')audio.cue('ready',.62);
  });
}
setSound(wantsSound);
document.addEventListener('pointerdown',unlock,true);
document.addEventListener('keydown',unlock,true);
sound.addEventListener('click',()=>{
  setSound(!wantsSound);
  try{localStorage.setItem('iron-sound',wantsSound?'on':'off');}catch{}
  if(wantsSound)startAudio();
});
document.addEventListener('iron:account',e=>{
  const prefs=e.detail?.account?.preferences;
  accountReduced=!!prefs?.reducedMotion;view?.motion(accountReduced);
  setSound(typeof prefs?.sound==='boolean'?prefs.sound:stored());
});
helpButton.addEventListener('click',()=>{view?.neutral();help.showModal();});
help.addEventListener('close',()=>helpButton.focus({preventScroll:true}));
$('account-button').addEventListener('click',()=>view?.neutral());

function status(name,text){
  if(badge.dataset.state!==name)badge.dataset.state=name;
  if(badgeText.textContent!==text)badgeText.textContent=text;
}
function report(next){
  phase=next;
  if(view){view.phase(next);if(brief.hidden)return;}
  const waiting=next==='linked', unavailable=next==='unavailable', lost=next==='lost';
  const retrying=next==='reconnecting';
  status(waiting?'connecting':unavailable?'offline':lost||retrying?'reconnecting':'connecting',
    waiting?'LOADING FIELD':unavailable?'ARENA UNAVAILABLE':lost?'LINK LOST':retrying?'RECONNECTING':'CONNECTING');
  note.textContent=waiting?'Arena linked. Loading the 3D field…':unavailable?'Check your connection or wait for an open seat, then retry.':
    lost?'Link interrupted. Retrying…':'Establishing arena link';
  retry.hidden=!unavailable;
}
function graphicsUnavailable(unavailable){
  fatal=true;clearTimeout(timer);socket?.close();
  status('offline','GRAPHICS OFFLINE');
  note.textContent=unavailable?'Enable hardware acceleration or try a WebGL 2 capable browser.':
    'The 3D field could not load. Reload to try again.';
  retry.hidden=true;$('field-reload').hidden=unavailable;
}
const link={
  send(input,now,neutral=false){
    if(!latest||socket?.readyState!==WebSocket.OPEN||socket.bufferedAmount>16384||(!neutral&&now-lastSent<34))return;
    socket.send(JSON.stringify({type:'input',seq:++seq,...input}));lastSent=now;
  },
  live:()=>!!latest,
  retry:()=>{if(!socket&&!fatal&&!suspended){attempts=0;connect();}},
  status,
  resumeAudio:()=>{if(wantsSound&&latest)void audio.unlock();},
};

async function mount(){
  if(loading||view||fatal)return;
  loading=true;
  try{
    const {startClient}=await import('/client.mjs');
    view=startClient(link,audio,accountReduced);
    if(!view){graphicsUnavailable(true);return;}
    if(latest)view.state(welcome,latest,performance.now());
    else view.phase(phase);
  }catch{
    graphicsUnavailable(false);
  }
}
function retryLater(){
  if(suspended||fatal)return;
  if(++attempts>=3&&!hadState){report('unavailable');return;}
  const delay=Math.min(10000,500*2**Math.min(attempts-1,5))+Math.random()*150;
  report('lost');
  timer=setTimeout(()=>{timer=0;connect();},delay);
}
function connect(){
  if(socket||fatal||suspended)return;
  clearTimeout(timer);timer=0;
  const address=new URL('/play',location.href);address.protocol=location.protocol==='https:'?'wss:':'ws:';
  let ws;
  try{ws=new WebSocket(address);}catch{retryLater();return;}
  socket=ws;recycle=false;seq=0;lastSent=-Infinity;openDeadline=performance.now()+6600;
  report(attempts||hadState?'reconnecting':'connecting');
  ws.addEventListener('message',e=>{
    if(socket!==ws||suspended||fatal||ws.readyState!==WebSocket.OPEN)return;
    let f;try{f=JSON.parse(e.data);}catch{return;}
    if(f.type==='welcome'&&!welcome&&typeof f.id==='string'&&f.map?.width>0&&f.map?.height>0&&Array.isArray(f.map.obstacles)){
      welcome=f;
    }else if(f.type==='state'&&welcome&&Number.isFinite(f.now)&&Array.isArray(f.players)&&Array.isArray(f.shots)&&f.players.some(p=>p?.id===welcome.id)){
      const first=!latest, now=performance.now();
      latest=f;lastInbound=now;openDeadline=0;hadState=true;attempts=0;
      if(first)report('linked');
      if(view)view.state(welcome,latest,now);
      else void mount();
    }
  });
  ws.addEventListener('close',()=>{
    if(socket!==ws)return;
    socket=null;welcome=null;latest=null;openDeadline=0;view?.dropped();
    if(suspended||fatal)return;
    if(recycle){connect();return;}
    retryLater();
  });
}
retry.addEventListener('click',link.retry);
$('field-reload').addEventListener('click',()=>location.reload());
$('field-action').addEventListener('click',link.retry);
window.addEventListener('identitychange',()=>{
  if(fatal||suspended)return;
  if(!socket){link.retry();return;}
  recycle=true;view?.dropped();
  if(socket.readyState<WebSocket.CLOSING)socket.close();
});
window.addEventListener('pagehide',()=>{
  suspended=true;clearTimeout(timer);timer=0;view?.neutral();socket?.close();
});
window.addEventListener('pageshow',e=>{
  if(e.persisted){suspended=false;recycle=true;link.retry();}
});
window.addEventListener('online',()=>{if(timer&&!socket)link.retry();});
setInterval(()=>{
  const now=performance.now();
  // Timer callbacks can run before queued frames after a long scheduler stall.
  if(now-lastPulse>1000)graceUntil=now+2000;
  lastPulse=now;
  if(suspended||fatal||!socket||socket.readyState>=WebSocket.CLOSING)return;
  if(now>=graceUntil&&((openDeadline&&now>=openDeadline)||(latest&&now-lastInbound>7900))){
    socket.close();return;
  }
  if(latest)view?.pulse(now);
},50);
connect();
