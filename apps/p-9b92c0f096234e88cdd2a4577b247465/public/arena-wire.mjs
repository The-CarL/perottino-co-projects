import { gunzipSync } from './vendor/fflate-gunzip.mjs';

const mix=(a,b,t)=>a+(b-a)*t;
const clamp=(v,min,max)=>Math.max(min,Math.min(max,v));
const maxSnapshotBytes=262144;
const utf8=typeof TextDecoder==='function'?new TextDecoder('utf-8',{fatal:true}):null;
function mixAngle(a,b,f){const d=b-a;return a+Math.atan2(Math.sin(d),Math.cos(d))*f;}

function decodeSnapshot(buffer){
  if(buffer.byteLength<18||buffer.byteLength>maxSnapshotBytes)return null;
  const size=new DataView(buffer,buffer.byteLength-4,4).getUint32(0,true);
  if(size===0||size>maxSnapshotBytes)return null;
  const bytes=gunzipSync(new Uint8Array(buffer),{out:new Uint8Array(size)});
  if(bytes.length!==size)return null;
  const message=JSON.parse(utf8.decode(bytes));
  return message?.t==='snapshot'?message:null;
}

/** The browser only sends intent. A fresh welcome is a new authoritative entity. */
export class ArenaLink {
  constructor({status,welcome,snapshot,ping,now=()=>performance.now(),Socket=WebSocket,endpoint=`${location.protocol==='https:'?'wss:':'ws:'}//${location.host}/ws`}){
    Object.assign(this,{status,welcome,snapshot,ping,now,Socket,endpoint});
    this.failures=0;this.suspended=false;this.ready=false;this.seq=0;this.ever=false;
    this.recheck=setInterval(()=>this.watch(),2000);
  }
  start(){
    if(this.suspended||this.socket)return;
    clearTimeout(this.retry);this.retry=null;
    if(navigator.onLine===false){this.status('offline');this.schedule(4000);return;}
    this.ready=false;this.seq=0;this.status(this.ever||this.failures?'relink':'linking');
    this.last=this.now();this.lastPing=0;
    let ws;try{ws=new this.Socket(this.endpoint);}catch{this.failed();return;}
    this.socket=ws;
    const supportsGzip=Boolean(utf8);
    if(supportsGzip){
      ws.binaryType='arraybuffer';
      ws.addEventListener('open',()=>{if(this.socket===ws)try{ws.send(JSON.stringify({t:'features',gzipSnapshots:true}));}catch{}});
    }
    const receive = m => {
      if(this.socket!==ws)return;
      if(m?.t==='welcome'&&typeof m.id==='string'&&Number.isFinite(m.world?.width)&&Number.isFinite(m.world?.height)&&m.world.width>0&&m.world.height>0){
        this.last=this.now();this.ready=true;this.ever=true;this.failures=0;this.welcome(m);this.status('sync');
      }else if(m?.t==='snapshot'&&this.ready&&Array.isArray(m.tanks)&&Array.isArray(m.shots)&&Number.isFinite(m.tick)){
        this.last=this.now();this.snapshot(m,this.last);this.status('live');
      }else if(m?.t==='pong'&&Number.isFinite(m.ts)&&m.ts===this.lastPing){this.ping?.(Math.round(clamp(this.now()-m.ts,0,9999)));}
    };
    ws.addEventListener('message',e=>{
      if(this.socket!==ws)return;
      let message;
      // These are independent, bounded gzip members. Decode within the
      // ordered socket callback so slow browser scheduling cannot accumulate
      // a queue of promises presenting seconds-old authoritative positions.
      try{
        if(typeof e.data==='string'&&e.data.length<=maxSnapshotBytes)message=JSON.parse(e.data);
        else if(supportsGzip&&e.data instanceof ArrayBuffer)message=decodeSnapshot(e.data);
      }catch{return;}
      if(message)receive(message);
    });
    ws.addEventListener('close',e=>{if(this.socket===ws){this.socket=null;this.ready=false;this.failed(e.code);}});
  }
  schedule(ms){clearTimeout(this.retry);this.retry=setTimeout(()=>{this.retry=null;this.start();},ms);}
  failed(code){
    if(this.suspended)return;
    const delay=Math.max(code===1013?2200:400,Math.min(16000,400*2**Math.min(6,this.failures++)))+Math.random()*250;
    this.status(navigator.onLine===false?'offline':'lost');this.schedule(delay);
  }
  reset({immediate=true}={}){
    this.ready=false;const ws=this.socket;this.socket=null;
    clearTimeout(this.retry);this.retry=null;
    if(ws&&ws.readyState<2)try{ws.close(1000,'Reconnecting');}catch{}
    if(immediate&&!this.suspended)this.start();
  }
  suspend(){this.suspended=true;this.reset({immediate:false});}
  resume(){if(!this.suspended)return;this.suspended=false;this.start();}
  watch(){
    if(this.suspended||document.hidden)return;
    if(!this.socket){if(!this.retry)this.start();return;}
    const now=this.now(),wakeGap=now-(this.prevWatch||now);this.prevWatch=now;
    if(wakeGap<4800&&now-this.last>(this.ready?8200:12000)){this.reset({immediate:false});this.failed();return;}
    if(this.ready&&now-this.lastPing>4800){this.lastPing=now;this.send({t:'ping',ts:now});}
  }
  send(m){const ws=this.socket;if(!this.ready||!ws||ws.readyState!==1||ws.bufferedAmount>8192)return false;try{ws.send(JSON.stringify(m));return true;}catch{return false;}}
  input(m){return this.send({t:'input',seq:++this.seq,...m});}
}

function renderTank(p){return {...p,heading:p.body??0,dead:p.respawn>0||p.hp<=0};}
function blendTank(a,b,ratio){
  if(!a||a.respawn>0||b.respawn>0||a.hp<=0||b.hp<=0||Math.hypot(a.x-b.x,a.y-b.y)>170)return renderTank(b);
  return {...b,x:mix(a.x,b.x,ratio),y:mix(a.y,b.y,ratio),heading:mixAngle(a.body??0,b.body??0,ratio),aim:mixAngle(a.aim??0,b.aim??0,ratio),dead:false};
}
export class SnapshotBuffer {
  constructor(){this.clear();}
  clear(){this.frames=[];this.tick=-1;this.last=null;}
  push(s,at){
    if(s.tick<=this.tick)return false;
    this.tick=s.tick;this.last=s;this.frames.push({at,s,tanks:new Map(s.tanks.map(a=>[a.id,a])),shots:new Map(s.shots.map(a=>[a.id,a]))});
    if(this.frames.length>8)this.frames.shift();return true;
  }
  sample(now,me,world){
    const q=this.frames;if(!q.length)return {tanks:[],shots:[]};
    const last=q.at(-1),target=now-88;
    let i=1;while(i<q.length&&q[i].at<target)i++;
    const a=q[Math.max(0,Math.min(i-1,q.length-1))],b=q[Math.min(i,q.length-1)];
    const r=a===b?1:clamp((target-a.at)/Math.max(1,b.at-a.at),0,1);
    const lastMe=last.tanks.get(me),oldMe=q.at(-2)?.tanks.get(me);
    const tanks=b.s.tanks.filter(p=>p.id!==me).map(p=>blendTank(a.tanks.get(p.id),p,r));
    if(lastMe){
      const p=renderTank(lastMe),age=clamp((now-last.at)*.001,0,.067);
      if(!p.dead&&oldMe&&oldMe.respawn<=0){
        const px=p.x+clamp((p.vx||0)*age,-18,18),py=p.y+clamp((p.vy||0)*age,-18,18);
        const rr=world?.tankRadius||19,edge=world?.edge||0;
        const inside=px>=edge+rr&&py>=edge+rr&&px<=world.width-rr-edge&&py<=world.height-rr-edge;
        const safe=inside&&!(world.obstacles||[]).some(o=>Math.hypot(Math.max(0,Math.abs(px-o.x)-o.w*.5),Math.max(0,Math.abs(py-o.y)-o.h*.5))<rr);
        if(safe){p.x=px;p.y=py;}
      }
      tanks.push(p);
    }
    const shots=b.s.shots.map(p=>{const prev=a.shots.get(p.id);return prev?{...p,x:mix(prev.x,p.x,r),y:mix(prev.y,p.y,r)}:p;});
    return {tanks,shots};
  }
}
