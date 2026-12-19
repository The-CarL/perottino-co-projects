// Startup and input evidence against the exact app, optionally with a live peer.
// Renderer is observed, not substituted. All gameplay input is trusted CDP.
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {setTimeout as sleep} from 'node:timers/promises';
import {chromium} from 'playwright-core';
// Install app and qa dependencies. IRON_LOCAL selects the exact candidate.
// Leave the stock bot count for release checks. IRON_LIVE_PEER=1 waits for
// an ordinary guest and cross-checks the browser's input against its states.
const dir=process.env.IRON_LOCAL??fileURLToPath(new URL('..',import.meta.url));
const bundled='/usr/bin/chromium-headless-shell';
const executablePath=process.env.QA_CHROMIUM??(existsSync(bundled)?bundled:undefined);
const livePeer=process.env.IRON_LIVE_PEER==='1';
assert(dir);
const git=(...args)=>execFileSync('git',args,{cwd:dir,encoding:'utf8'}).trim();
const revision=git('rev-parse','HEAD');
assert(!git('status','--porcelain','--untracked-files=no'));
assert(!git('ls-files','--others','--exclude-standard','--','web/'),'use an exact web asset tree');
const [{createApplication},{defaults},{WebSocket:Guest}]=await Promise.all(['app.mjs','config.mjs','node_modules/ws/wrapper.mjs'].map(f=>import(pathToFileURL(`${dir}/${f}`))));
const port=Number(process.env.IRON_TEST_PORT??8208);
assert(Number.isInteger(port)&&port>=1024&&port<=65535);
const origin=`http://127.0.0.1:${port}`, url=`ws://127.0.0.1:${port}/play`;
const crop=process.env.IRON_PROFILE??'both';
assert(['desktop','touch','both'].includes(crop));
const botCount=process.env.IRON_TEST_BOTS===undefined?defaults.botCount:Number(process.env.IRON_TEST_BOTS);
assert(Number.isInteger(botCount)&&botCount>=0&&botCount<=defaults.botCount);
const report={revision,fixture:'real loopback game with guest identity fixture; sequential Chromium, client timing only',livePeer,botCount,profiles:{}};
const mobileOpts={viewport:{width:390,height:844},deviceScaleFactor:1,isMobile:true,hasTouch:true};
const desktopOpts={viewport:{width:1280,height:780},deviceScaleFactor:1};
const stay=(mark,fn)=>Math.round(fn()-mark);
const r=val=>Math.round(val);
function percentile(values,p){return values.length?r(values.toSorted((a,b)=>a-b)[Math.ceil(p*values.length)-1]):null;}
async function until(label,read,limit=18000){
 const start=performance.now();
 do {const found=read();if(found)return found;await sleep(50);}while(performance.now()-start<limit);
 throw Error(label);
}
function heading(pos,map){
 return [['KeyD',1,0],['KeyA',-1,0],['KeyW',0,-1],['KeyS',0,1]].find(([,dx,dy])=>[1,2,3,4].every(d=>{
  const x=pos.x+dx*d,y=pos.y+dy*d;
  return x>2&&x<map.width-2&&y>2&&y<map.height-2&&!map.obstacles.some(o=>Math.abs(x-o.x)<o.w*.5+1.7&&Math.abs(y-o.y)<o.h*.5+1.7);
 }));
}
for(const profile of ['desktop','touch'].filter(x=>crop==='both'||x===crop)){
 const opt=profile==='touch'?mobileOpts:desktopOpts, item=report.profiles[profile]={viewport:opt.viewport,jsErrors:0,sockets:0};
 const app=await createApplication({origin,revision,identityFactory:async()=>({config:()=>({...defaults,botCount}),sessionFor:()=>null,onStats:()=>{},handle(_req,res){res.writeHead(200,{'Content-Type':'application/json'});res.end('{"account":null}');return true;}})});
 await new Promise((resolve,reject)=>app.server.listen(port,'127.0.0.1',resolve).on('error',reject));
 let browser,page,hello,latest,peer,peerId,firstPair,actions=0;
 const peerFrames=new Map(),peerFire=new Set();
 item.peerErrors=0;
 const inputs=new Map(), serverFrames=new Map(), shots=new Set();
 const mine=()=>latest?.players.find(p=>p.id===hello?.id);
 try{
  assert.deepEqual(await (await fetch(`${origin}/healthz`)).json(),{ok:true,revision});
  browser=await chromium.launch({executablePath,args:['--enable-unsafe-swiftshader']});
  page=await browser.newPage(opt);
  const cdp=await page.context().newCDPSession(page);
  const start=performance.now(), ms=()=>stay(start,()=>performance.now());
  await page.addInitScript(()=>{
   const data=window.ironResponse={draws:[],frames:[],longTasks:[],timing:{},events:[]};
   const now=()=>Math.round(performance.now());
   const getContext=HTMLCanvasElement.prototype.getContext;
   HTMLCanvasElement.prototype.getContext=function(type,...args){
    if(type!=='webgl2')return Reflect.apply(getContext,this,[type,...args]);
    const start=now(),context=Reflect.apply(getContext,this,[type,...args]);
    data.timing.webglContextStart=start;data.timing.webglContextReturn=now();
    return context;
   };
   new PerformanceObserver(list=>{
    for(const e of list.getEntries())if(data.longTasks.length<220)data.longTasks.push([Math.round(e.startTime),Math.round(e.duration)]);
   }).observe({type:'longtask',buffered:true});
   new MutationObserver(()=>{
    if(data.timing.ready!==undefined||document.getElementById('connection')?.dataset.state!=='ready')return;
    data.timing.ready=now();
    requestAnimationFrame(()=>requestAnimationFrame(()=>{data.timing.paintOpportunity=now();}));
   }).observe(document,{subtree:true,attributes:true,attributeFilter:['data-state']});
   const observeFrame=t=>{if(data.timing.ready!==undefined&&data.frames.length<600)data.frames.push(Math.round(t));requestAnimationFrame(observeFrame);};
   requestAnimationFrame(observeFrame);
   for(const type of ['keydown','keyup','pointerdown','pointerup'])document.addEventListener(type,e=>{if(e.isTrusted&&data.events.length<20)data.events.push([type,now()]);},true);
   const probe=new EventTarget();window.__THREE_DEVTOOLS__=probe;
   probe.addEventListener('observe',({detail})=>{
    if(!detail?.isWebGLRenderer)return;
    data.timing.rendererConstructed=now();
    const draw=detail.render;
    detail.render=function(...args){
     const start=now(), result=Reflect.apply(draw,this,args), end=now();
     if(data.draws.length<600)data.draws.push([start,end]);
     if(data.draws.length===1){
      const gl=this.getContext(), p=gl.getExtension('WEBGL_debug_renderer_info');
      data.software=p?/swiftshader|llvmpipe|software rasterizer/i.test(gl.getParameter(p.UNMASKED_RENDERER_WEBGL)):null;
      data.firstDraw={pixels:this.domElement.width*this.domElement.height,calls:this.info.render.calls,triangles:this.info.render.triangles};
     }
     return result;
    };
   });
  });
  page.on('pageerror',()=>item.jsErrors++);
  page.on('websocket',ws=>{
   if(ws.url()!==url)return;
   item.sockets++;
   ws.on('framesent',raw=>{const f=JSON.parse(raw.payload);if(f.type==='input')inputs.set(f.seq,f);});
   ws.on('framereceived',raw=>{
    const f=JSON.parse(raw.payload);
    if(f.type==='welcome'){
     hello=f;item.welcomeArrivalMs??=ms();
     if(livePeer&&!peer){
      peer=new Guest(url,{origin});
      peer.on('error',()=>item.peerErrors++);
      peer.on('message',raw=>{
       const g=JSON.parse(raw);
       if(g.type==='welcome'){peerId=g.id;return;}
       if(g.type!=='state')return;
       const p=g.players.find(u=>u.id===hello.id),q=g.players.find(u=>u.id===peerId);
       if(!p||!q)return;
       if(!firstPair&&p.alive&&q.alive){firstPair=g.tick;item.firstPairMs=ms();item.firstPairDistance=+Math.hypot(p.x-q.x,p.y-q.y).toFixed(2);}
       const events=(g.events??[]).filter(e=>e.kind==='fire'&&e.actor===hello.id).map(e=>e.id);
       for(const id of events)peerFire.add(id);
       peerFrames.set(g.tick,{p,q,events});
      });
     }
    }
    if(f.type==='state'){
     latest=f;const p=mine();if(!p)return;
     item.firstOwnStateArrivalMs??=ms();
     for(const event of f.events??[])if(event.kind==='fire'&&event.actor===hello?.id)shots.add(event.id);
     serverFrames.set(f.tick,{tick:f.tick,ms:ms(),player:p,ack:f.ack,shots:shots.size});
    }
   });
  });
  const response=await page.goto(origin,{waitUntil:'commit',timeout:25000});
  assert(response?.ok());
  await page.waitForSelector('#connection[data-state=ready]',{timeout:65000});
  item.readyObservedMs=ms();
  assert(await page.locator('#deploy-button').isHidden());
  assert([...inputs.values()].every(i=>!i.fire&&!Math.hypot(i.mx,i.my)));
  assert(!livePeer||firstPair,'peer never observed an alive pair');
  const startPose=await until('no same-world alive pair for input',()=>mine()?.alive&&(!livePeer||(peerId&&peerFrames.get(latest.tick)?.q.alive))&&mine());
  item.preInputDeaths=startPose.deaths;
  const lane=heading(startPose,hello.map);assert(lane,'clear movement lane');
  const [key,mx,my]=lane; let touchPoints;
  if(profile==='touch'){
   const [move,aim]=await Promise.all([page.locator('#move-stick').boundingBox(),page.locator('#aim-stick').boundingBox()]);
   assert(move&&aim);
   const at=(box,id,dx,dy)=>({id,x:r(box.x+box.width*(.5+dx)),y:r(box.y+box.height*(.5+dy))});
   touchPoints=[at(move,1,mx*.28,my*.28),at(aim,2,.24,-.22)];
  }
  const before=latest.tick, actionStart=ms(), shotBaseline=shots.size, peerShotBaseline=peerFire.size;
  actions++;
  if(profile==='touch')await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints});
  else {await page.keyboard.down(key);await page.keyboard.down('Space');}
  item.pressDispatchReturnedMs=ms()-actionStart;
  const active=({player,ack})=>{const i=inputs.get(ack);return player.alive&&player.deaths===startPose.deaths&&i?.fire&&Math.hypot(i.mx,i.my)>.35;};
  const from=(tick,fn)=>[...serverFrames.entries()].find(([t,f])=>t>tick&&fn(f))?.[1];
  const observed=await until('no alive authoritative move+fire acknowledgement',()=>from(before,active),9000);
  item.firstActiveAckAfterDispatchRequestMs=observed.ms-actionStart;
  const distance=p=>Math.hypot(p.x-startPose.x,p.y-startPose.y);
  const shared=({tick,player})=>{
   const p=peerFrames.get(tick)?.p;
   return !livePeer||!!p&&p.alive===player.alive&&p.deaths===player.deaths&&Math.hypot(p.x-player.x,p.y-player.y)<.003;
  };
  const live=await until('no authoritative motion plus cannon fire while still alive',()=>from(before,f=>active(f)&&shared(f)&&distance(f.player)>.40&&f.shots>shotBaseline&&(!livePeer||peerFrames.get(f.tick).events.length>0)),9000);
  item.displacementAtFireProof=+distance(live.player).toFixed(2);
  item.authoritativeShots=live.shots-shotBaseline;
  if(livePeer)item.peerConfirmedShots=peerFire.size-peerShotBaseline;
  const releaseTick=latest.tick, releaseStart=ms();
  if(profile==='touch')await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  else {await page.keyboard.up('Space');await page.keyboard.up(key);}
  const neutral=await until('no same-life authoritative neutral release',()=>from(releaseTick,(f)=>{const {player,ack}=f;const i=inputs.get(ack);return shared(f)&&player.alive&&player.deaths===startPose.deaths&&i&&!i.fire&&i.mx===0&&i.my===0;}),9000);
  item.neutralAckAfterDispatchRequestMs=neutral.ms-releaseStart;
  assert.equal(latest.players.filter(p=>p.bot).length,botCount);
  assert.deepEqual(await (await fetch(`${origin}/healthz`)).json(),{ok:true,revision});
  item.result='pass';
 }catch(e){item.result='not verified';item.failure=String(e.message).split('\n')[0].slice(0,150);item.deathsAtFailure=mine()?.deaths;process.exitCode=1;}
 finally{
  try{
   await sleep(2500);
   const raw=page&&await Promise.race([
    page.evaluate(()=>window.ironResponse),
    sleep(10000,null,{ref:false}),
   ]);
   if(raw){
    const d=raw.draws, first=d[0], raf=raw.frames.slice(1).map((t,i)=>t-raw.frames[i]), draws=d.slice(2).map(([t],i)=>t-d[i+1][0]);
    const times=d.slice(1).map(([from,to])=>to-from);
    item.browser={...raw.timing,firstRenderEnterMs:first?.[0],firstRenderReturnMs:first?.[1],firstRenderCpuApiMs:first?first[1]-first[0]:null,
     firstDraw:raw.firstDraw,software:raw.software,trustedInputEvents:raw.events.length,animationIntervalP50Ms:percentile(raf,.5),animationIntervalP95Ms:percentile(raf,.95),
     subsequentDrawIntervalSamples:draws.length,subsequentDrawIntervalP50Ms:percentile(draws,.5),subsequentDrawIntervalP95Ms:percentile(draws,.95),
     subsequentRenderCpuApiP50Ms:percentile(times,.5),subsequentRenderCpuApiP95Ms:percentile(times,.95),
     maxLongTaskBeforeAndDuringFirstDrawMs:percentile(raw.longTasks.filter(([t])=>!first||t<=first[1]).map(([,d])=>d),1)};
   }
  }catch{item.browserMetricsUnavailable=true;}
  if(!item.browser?.firstDraw||!Number.isFinite(item.browser?.paintOpportunity)){
   item.browserMetricsUnavailable=true;item.result='not verified';process.exitCode=1;
  }
  item.inputAttempts=actions;
  if(item.jsErrors||item.peerErrors||item.sockets!==1){item.result='not verified';process.exitCode=1;}
  console.error(`${profile}: ${JSON.stringify(item)}`);
  peer?.terminate();await browser?.close();await app.close();
 }
}
console.log(JSON.stringify(report,null,2));
