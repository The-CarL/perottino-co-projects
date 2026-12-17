import './base.css';
import {inflateSync,strFromU8} from 'fflate';
import {createUI} from './ui/index.js';
import {controls} from './input.js';
import {effects} from './fx.js';
import {Timeline} from './timeline.js';

const getGuest=()=>{try{return JSON.parse(localStorage.getItem('ridge.guest'))||{};}catch{return {};}};
const saveGuest=p=>{try{localStorage.setItem('ridge.guest',JSON.stringify(p));}catch{}};
async function api(path,body) {
  if(!path.startsWith('/api/')) throw Error('Invalid game endpoint');
  const response=await fetch(path,{...(body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}),signal:AbortSignal.timeout(12000)});
  const result=await response.json().catch(()=>({}));
  if(!response.ok) throw Object.assign(Error(result.error||'Request failed. Please retry.'),{status:response.status});
  return result;
}
let canvas=document.querySelector('#arena');
const sound=effects();
let version,profile,session,id,config,timeline,ws,retry,art,input;
let failures=0,ping=0,connected=false,lastPacket=0,lastInput=0,uiEvents=[],lastUI=0,mode='3d';
let asleep=false,rendering=false, metricsAt=performance.now(),frames=0;
const ui=createUI(document.querySelector('#ui'),{
  api,signedIn:connect,signedOut:connect,
  profileChanged(next){if(!session)saveGuest(next);connect();},
  preferencesChanged(next){
    if(!profile) return;
    profile={...profile,preferences:{...profile.preferences,...next}};
    if(!session)saveGuest(profile);else session.profile=profile;
    if(profile.preferences.sound)sound.unlock();
  }
});
// Software WebGL can block the first usable frame for tens of seconds. Keep the
// same simulation, controls, HUD and event stream with an accelerated 2D view.
function preferFlat(){
  const choice=new URLSearchParams(location.search).get('graphics');
  if(choice==='2d'||choice==='3d')return choice==='2d';
  try{
    const probe=document.createElement('canvas');
    const gl=probe.getContext('webgl2',{failIfMajorPerformanceCaveat:true});
    if(!gl)return true;
    const debug=gl.getExtension('WEBGL_debug_renderer_info');
    const renderer=debug?gl.getParameter(debug.UNMASKED_RENDERER_WEBGL):'';
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /swiftshader|llvmpipe|software rasterizer|softpipe|microsoft basic render/i.test(renderer);
  }catch{return true;}
}
async function renderer(flat=false) {
  rendering=true;
  if(!flat) {
    try {
      const {createArt}=await import('./art/index.js');
      art=createArt(canvas);
      canvas.addEventListener('webglcontextlost',e=>{e.preventDefault();fallback();});
    } catch {flat=true;}
  }
  if(flat) {
    mode='2d';
    const next=canvas.cloneNode(false);canvas.replaceWith(next);canvas=next;
    const {createFlat}=await import('./flat.js');art=createFlat(canvas);
  }
  input=controls(canvas,()=>ui.blocked()||!connected,()=>{if(profile?.preferences?.sound!==false)sound.unlock();},intentChanged);
  input.setProjection(art.yScale);
  rendering=false;
}
function fallback() {
  if(rendering||mode==='2d')return;
  input?.dispose();
  try{art?.dispose();}catch{}
  art=null;renderer(true);
}
function transmit(value){if(ws?.readyState===WebSocket.OPEN && ws.bufferedAmount<8192)ws.send(JSON.stringify(value));}
function connect() {
  clearTimeout(retry);asleep=false;document.querySelector('#resume').hidden=true;input?.clear();connected=false;
  if(ws) {ws.onclose=ws.onmessage=ws.onopen=null;ws.close();}
  ui.status(failures?'reconnecting':'connecting');
  ws=new WebSocket(`${location.protocol==='https:'?'wss':'ws'}://${location.host}/live`);
  ws.binaryType='arraybuffer';lastPacket=performance.now();
  ws.onopen=()=>{
    const {name,color}=getGuest();
    transmit({type:'join',name:typeof name==='string'?name.slice(0,16):undefined,color:typeof color==='string'?color.slice(0,7):undefined});
  };
  ws.onmessage=({data})=>{
    const now=performance.now();
    if(typeof data==='string') {
      const packet=JSON.parse(data);
      if(packet.type==='welcome') {
        if(version && packet.version && version!==packet.version){location.reload();return;}
        ({id,config,session,profile,version}=packet);
        if(!session){profile.preferences={...profile.preferences,...getGuest().preferences};saveGuest(profile);}
        timeline=new Timeline(id);uiEvents=[];failures=0;connected=true;
        ui.status('online'); transmit({type:'ping',at:now});
      }
      if(packet.type==='pong') ping=Math.max(0,Math.round(now-packet.at));
      if(packet.type==='config')config=packet.config;
    } else if(connected) {
      const snapshot=JSON.parse(strFromU8(inflateSync(new Uint8Array(data))));
      const first=!timeline.me;
      timeline.accept(snapshot,now);
      if(timeline.me)lastPacket=now;
      if(first&&timeline.me)input?.setAim(timeline.me.aim);
    }
  };
  ws.onclose=disconnected;
}
function disconnected(e={}){
    ws.onclose=ws.onmessage=ws.onopen=null;
    connected=false;failures++;input?.clear();lastPacket=Infinity;
    if(e.code===4008||e.code===4009){
      asleep=true;
      ui.status('offline');
      const resume=document.querySelector('#resume');
      resume.textContent=e.code===4009?'Playing elsewhere · Take control':'Idle · Tap to rejoin';
      resume.hidden=false;
      return;
    }
    ui.status(e.code===4013?'full':navigator.onLine?'reconnecting':'offline');
    retry=setTimeout(connect,Math.min(7000,450*2**Math.min(4,failures-1))+Math.random()*400);
}
document.querySelector('#resume').onclick=connect;
// Do not tie action edges to GPU scheduling. Coalesce bursts into a bounded
// 50 Hz stream and send the final state even when the next frame is delayed.
let edgeTimer;
function intentChanged(){
  const delay=20-(performance.now()-lastInput);
  if(delay<=0)pushInput();
  else if(!edgeTimer)edgeTimer=setTimeout(()=>pushInput(),Math.ceil(delay));
}
function pushInput(now=performance.now()) {
  clearTimeout(edgeTimer);edgeTimer=undefined;
  if(!connected || !input || !timeline.me) return;
  const intent=input.read();
  if(intent.x||intent.y||intent.fire)ui.dismissHints?.();
  lastInput=now;transmit({type:'input',...intent});
}
function animate(now) {
  requestAnimationFrame(animate);
  const dt=Math.min(.1,Math.max(.001,(now-previous)/1000));previous=now;
  if(!art||!input||!connected||!timeline.me||rendering)return;
  const intent=input.read();
  if(performance.now()-lastInput>30)pushInput();
  const frame=timeline.frame(now,dt,intent,config,ping);
  frame.profile=profile;frame.session=session;
  try{art.render(frame,dt);}catch{fallback();return;}
  frames++;sound.play(frame);uiEvents.push(...frame.events);
  if(now-lastUI>75) {
    ui.update({...frame,events:uiEvents});uiEvents=[];lastUI=now;
  }
}
window.addEventListener('online',()=>{if(!connected&&!asleep)connect();});
window.addEventListener('pagehide',()=>{clearTimeout(retry);ws.onclose=null;ws.close();});
window.addEventListener('pageshow',e=>{if(e.persisted)connect();});
document.addEventListener('visibilitychange',()=>{pushInput();metricsAt=performance.now();frames=0;});
setInterval(()=>{
  const now=performance.now();
  if(now-lastPacket>9000){disconnected();ws.close();}
  if(!connected) return;
  if(now-lastInput>120)pushInput(now);
  if(now-metricsAt>=5000 && !document.hidden) {
    const fps=Math.round(frames*1000/(now-metricsAt));frames=0;metricsAt=now;
    transmit({type:'ping',at:now,fps,mode});
  }
},150);
let previous=performance.now();
connect();renderer(preferFlat());requestAnimationFrame(animate);
