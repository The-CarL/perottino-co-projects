import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';
import {chromium} from 'playwright-core';

// Run after installing app and qa dependencies: node qa/live-rival-pixels.mjs
// To pin a separate checkout, set IRON_LOCAL to its app directory.
// Optional: IRON_RIVAL_LIVE=desktop or touch uses an ordinary socket for the other guest.
// Local-only frame witness: real HTTP and unmodified WebSockets with stock bots.
// The browser test uses Three's renderer observe hook and passive socket reads.
// No HTTP response, input, WebSocket data, or camera/placement is changed.
// Measure the first real draw using a live two-human snapshot; immediately draw
// the same scene without only the rival hull/turret and restore the real frame.
const dir=process.env.IRON_LOCAL??fileURLToPath(new URL('..',import.meta.url));
assert(dir,'IRON_LOCAL must point to the composed application directory');
const branch=spawnSync('git',['rev-parse','HEAD'],{cwd:dir,encoding:'utf8'});
assert.equal(branch.status,0);
const revision=branch.stdout.trim();
assert.equal(spawnSync('git',['status','--porcelain','--untracked-files=no'],{cwd:dir,encoding:'utf8'}).stdout.trim(),'');
const profiles=process.env.IRON_RIVAL_LIVE||'dual';
assert(['dual','desktop','touch'].includes(profiles));
const warmupMs=15000, staggerMs=8000, port=8216;
const packagedChromium='/usr/bin/chromium-headless-shell';
const executablePath=process.env.QA_CHROMIUM??(existsSync(packagedChromium)?packagedChromium:undefined);
const origin=`http://127.0.0.1:${port}`,play=`ws://127.0.0.1:${port}/play`;
const {createApplication}=await import(pathToFileURL(`${dir}/app.mjs`));
const {defaults}=await import(pathToFileURL(`${dir}/config.mjs`));
const {WebSocket:ClientSocket}=await import(pathToFileURL(`${dir}/node_modules/ws/wrapper.mjs`));
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const stamp=()=>performance.now();
const viewports={desktop:{width:1366,height:768},touch:{width:390,height:844}};
function installFrameWitness(){
  const inspector=new EventTarget();
  globalThis.__THREE_DEVTOOLS__=inspector;
  const sockets=new Map();
  const Socket=WebSocket;
  globalThis.WebSocket=class extends Socket{
    constructor(...args){
      super(...args);
      const url=new URL(args[0],location.href);
      if(url.pathname!=='/play'||url.host!==location.host)return;
      const connection={};sockets.set(this,connection);
      this.addEventListener('close',()=>sockets.delete(this));
      this.addEventListener('message',event=>{
        const frame=JSON.parse(event.data);
        if(frame.type==='welcome')connection.id=frame.id;
        if(frame.type==='state')connection.latest=frame;
      });
    }
  };
  inspector.addEventListener('observe',({detail:renderer})=>{
    if(!renderer?.isWebGLRenderer)return;
    const render=renderer.render;
    renderer.render=function(scene,camera){
      const result=render.call(this,scene,camera);
      if(window.__ironLiveWitness||!camera.isOrthographicCamera||!scene.isScene||sockets.size!==1)return result;
      const {id,latest}=sockets.values().next().value;
      if(!id||!latest)return result;
      const local=latest.players.find(p=>p.id===id&&p.alive);
      const rivals=latest.players.filter(p=>!p.bot&&p.id!==id&&p.alive);
      if(!local||rivals.length!==1)return result;
      const rival=rivals[0];
      const models=scene.children.filter(o=>o.visible&&Math.hypot(o.position.x-rival.x,o.position.z-rival.y)<1.05)
        .flatMap(o=>o.children.filter(child=>child.visible&&child.name.startsWith('iron-meridian/')));
      if(models.length!==1)return result;
      const [model]=models;
      const gl=this.getContext(),w=gl.drawingBufferWidth,h=gl.drawingBufferHeight;
      const read=()=>{const b=new Uint8Array(w*h*4);gl.readPixels(0,0,w,h,gl.RGBA,gl.UNSIGNED_BYTE,b);return b;};
      const drawAt=performance.now(),box=this.domElement.getBoundingClientRect();
      const masks=[...document.querySelectorAll('.match-score,.unit,.radar,#move-stick,#aim-stick,.arena-tag,#connection,.field-controls-hint,.rival-cue')]
        .map(node=>node.getBoundingClientRect()).filter(b=>b.width>0&&b.height>0);
      const actual=read();
      let absent;
      try{model.visible=false;render.call(this,scene,camera);absent=read();}
      finally{model.visible=true;render.call(this,scene,camera);}
      const restored=read();
      let pixels=0,control=0,x0=w,y0=h,x1=-1,y1=-1;
      const differs=(a,b,i)=>Math.max(Math.abs(a[i]-b[i]),Math.abs(a[i+1]-b[i+1]),Math.abs(a[i+2]-b[i+2]))>=24;
      for(let i=0;i<actual.length;i+=4){
        if(differs(actual,restored,i))control++;
        if(!differs(actual,absent,i))continue;
        const j=i/4,x=j%w,y=h-1-((j/w)|0),sx=box.left+(x+.5)*box.width/w,sy=box.top+(y+.5)*box.height/h;
        if(masks.some(m=>sx>=m.left&&sx<=m.right&&sy>=m.top&&sy<=m.bottom))continue;
        pixels++;x0=Math.min(x0,x);x1=Math.max(x1,x);y0=Math.min(y0,y);y1=Math.max(y1,y);
      }
      const projected=model.getWorldPosition(camera.position.clone()).project(camera);
      const info=gl.getExtension('WEBGL_debug_renderer_info');
      const report={tick:latest.tick,deaths:[local.deaths,rival.deaths],distance:+Math.hypot(rival.x-local.x,rival.y-local.y).toFixed(2),
        buffer:[w,h],changedUncoveredPixels:pixels,restorationDiffPixels:control,region:pixels?[x0,y0,x1-x0+1,y1-y0+1]:null,
        centerNdc:[+projected.x.toFixed(3),+projected.y.toFixed(3)],drawMs:Math.round(drawAt),
        softwareRenderer:info?(/SwiftShader|llvmpipe|software/i).test(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)):null};
      window.__ironLiveWitness=report;
      requestAnimationFrame(()=>requestAnimationFrame(()=>{
        report.paintOpportunityMs=Math.round(performance.now());
        report.ready=document.querySelector('#connection')?.dataset.state==='ready';
      }));
      return result;
    };
  });
}
const app=await createApplication({origin,revision,identityFactory:async()=>({
 config:()=>defaults,onStats:()=>{},sessionFor:()=>null,
 handle(_req,res){res.writeHead(200,{'Content-Type':'application/json'});res.end('{"account":null}');return true;}
})});
await new Promise((resolve,reject)=>app.server.listen(port,'127.0.0.1',resolve).on('error',reject));
const health=await (await fetch(`${origin}/healthz`)).json();assert.equal(health.revision,revision);
const browsers=[], connections=[], peers=[];
const report={revision,profiles,botCount:defaults.botCount,warmupMs,staggerMs,route:'loopback /play, unchanged app responses and live game frames, stock bots, guest identity fixture, WebGL render-only witness',views:{}};
let firstShared=null;
function frameFor(v,raw){
 const frame=JSON.parse(raw);
 if(frame.type==='welcome'){v.id=frame.id;v.welcomes++;return;}
 if(frame.type!=='state')return;
 if(!v.firstState)v.firstState=stamp();
 const ids=peers.map(c=>c.id);
 if(firstShared||ids.length!==2||!ids.every(Boolean)||!ids.every(id=>frame.players.some(p=>p.id===id)))return;
 const [a,b]=ids.map(id=>frame.players.find(p=>p.id===id));
 firstShared={tick:frame.tick,bothAlive:a.alive&&b.alive,deaths:[a.deaths,b.deaths],distance:+Math.hypot(a.x-b.x,a.y-b.y).toFixed(2),bots:frame.players.filter(p=>p.bot).length};
}
async function tab(mode){
 const browser=await chromium.launch({executablePath,args:['--enable-unsafe-swiftshader']});browsers.push(browser);
 const mobile=mode==='touch';
 const page=await browser.newPage({viewport:viewports[mode],deviceScaleFactor:1,reducedMotion:'reduce',...(mobile?{isMobile:true,hasTouch:true}:{})});
 const v={mode,page,welcomes:0,sockets:0,errors:0};peers.push(v);
 page.on('pageerror',()=>v.errors++);
 page.on('websocket',socket=>{
  if(socket.url()!==play)return;
  v.sockets++;socket.on('framereceived',({payload})=>frameFor(v,payload));
 });
 await page.addInitScript(installFrameWitness);
 return v;
}
function guest(){
 const v={mode:'ordinary guest',welcomes:0,sockets:1,errors:0};peers.push(v);
 const socket=new ClientSocket(play,{origin});connections.push(socket);
 socket.on('message',payload=>frameFor(v,payload.toString()));socket.on('error',()=>v.errors++);
 return v;
}
async function waitState(v){
 const end=stamp()+20000;
 while(!v.firstState&&stamp()<end)await sleep(25);
 assert(v.firstState,'first guest did not get authoritative state');
}
async function navigation(v){
 v.navigation=stamp();await v.page.goto(origin,{waitUntil:'commit',timeout:30000});
}
try{
 const views=profiles==='dual'?[await tab('desktop'),await tab('touch')]:[await tab(profiles)];
 await sleep(warmupMs);
 // Desktop first and portrait second, even in single-renderer controls.
 if(profiles==='touch'){
  const first=guest();await waitState(first);await sleep(staggerMs);await navigation(views[0]);
 }else{
  const first=views[0];await navigation(first);await waitState(first);await sleep(staggerMs);
  if(profiles==='dual')await navigation(views[1]);else guest();
 }
 await Promise.all(views.map(async v=>{
  let witness=null, error=null;
  try{await v.page.waitForFunction(()=>window.__ironLiveWitness?.paintOpportunityMs,undefined,{timeout:65000});}
  catch(e){error=e.name;}
  witness=await v.page.evaluate(()=>window.__ironLiveWitness??null).catch(()=>null);
  report.views[v.mode]={viewport:viewports[v.mode],stateMs:v.firstState?Math.round(v.firstState-v.navigation):null,firstRivalDraw:witness,sockets:v.sockets,welcomes:v.welcomes,pageErrors:v.errors,measurementError:error};
 }));
 report.firstShared=firstShared;
}finally{
 for(const socket of connections)socket.terminate();
 await Promise.all(browsers.map(browser=>browser.close()));await app.close();
 console.log(JSON.stringify(report,null,2));
}
assert(report.firstShared?.bothAlive&&report.firstShared.bots===defaults.botCount&&report.firstShared.deaths.every(d=>d===0),'initial pair was not alive before any deaths');
for(const [mode,v] of Object.entries(report.views)){
 const draw=v.firstRivalDraw;
 assert(v.sockets===1&&v.welcomes===1&&v.pageErrors===0&&v.measurementError===null,`${mode}: reconnect, page error, or missing paint witness`);
 assert(draw?.ready&&draw.tick>=report.firstShared.tick&&draw.deaths.every(d=>d===0),`${mode}: no live first-encounter draw without deaths`);
 assert(draw.changedUncoveredPixels>=70&&draw.region?.[2]>=6&&draw.region?.[3]>=6,`${mode}: rival hull not visibly rendered outside overlay regions`);
 assert(draw.restorationDiffPixels<=12,`${mode}: negative control did not restore the same actual frame`);
}
