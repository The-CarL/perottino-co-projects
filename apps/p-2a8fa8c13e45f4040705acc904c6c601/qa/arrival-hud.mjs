import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {chromium} from 'playwright-core';

// After installing app/qa dependencies: node qa/arrival-hud.mjs
// Set IRON_LOCAL to the app directory of the exact candidate to inspect.
// IRON_VERIFY_HUD_FIX=1 enables the post-fix layout and far-cue assertions.
// Add IRON_ARRIVAL_FEED=1 to exercise a four-event feed on arrival.
// Loopback replay of seeded, actual first-pair spawn poses. Stock scene and
// visible HTML overlays; replay is only to keep the pose fixed between paints.
const dir=process.env.IRON_LOCAL??fileURLToPath(new URL('..',import.meta.url));
const packagedChromium='/usr/bin/chromium-headless-shell';
const executablePath=process.env.QA_CHROMIUM??(existsSync(packagedChromium)?packagedChromium:undefined);
const revision=execFileSync('git',['rev-parse','HEAD'],{cwd:dir,encoding:'utf8'}).trim();
const modified=!!execFileSync('git',['status','--porcelain','--untracked-files=no'],{cwd:dir,encoding:'utf8'}).trim();
const {createApplication}=await import(pathToFileURL(`${dir}/app.mjs`));
const {Battlefield}=await import(pathToFileURL(`${dir}/server/world.mjs`));
const {defaults}=await import(pathToFileURL(`${dir}/config.mjs`));
const port=+(process.env.IRON_TEST_PORT??8227), origin=`http://127.0.0.1:${port}`, play=`ws://127.0.0.1:${port}/play`;
const app=await createApplication({origin,revision,identityFactory:async()=>({
 config:()=>defaults,onStats:()=>{},sessionFor:()=>null,
 handle(_req,res){res.writeHead(200,{'Content-Type':'application/json'});res.end('{"account":null}');return true;}
})});
await new Promise((resolve,reject)=>app.server.listen(port,'127.0.0.1',resolve).on('error',reject));
const seed=+(process.env.IRON_ARRIVAL_SEED??6); assert(Number.isInteger(seed)&&seed>0);
let state=seed;
const random=()=>((state=Math.imul(state,1664525)+1013904223|0)>>>0)/2**32;
const world=new Battlefield({config:defaults,random});
for(let i=0;i<450;i++)world.step();
const a=world.add('guest-a');for(let i=0;i<240;i++)world.step();
const b=world.add('guest-b');
assert(a.alive&&b.alive&&a.arrivalPaired&&b.arrivalPaired);
const snapshot=world.snapshot();
const north=process.env.IRON_ARRIVAL_SIDE==='north';
const [local,rival]=[a,b].sort((p,q)=>north?q.y-p.y:p.y-q.y).map(p=>snapshot.players.find(r=>r.id===p.id));
const sizes=(process.env.IRON_ARRIVAL_SIZES||'320x920,390x844,320x568,1366x768').split(',').map(v=>v.split('x').map(Number));
assert(sizes.every(v=>v.length===2&&v.every(n=>Number.isInteger(n)&&n>0)));
const liveEvents=process.env.IRON_ARRIVAL_FEED==='1'?snapshot.players.filter(p=>p.bot).slice(0,4).map((p,i)=>({
 id:`replayed-feed-${i}`,kind:'explode',actor:p.id,target:rival.id,name:p.name,targetName:'Fixture rival',x:p.x,y:p.y
})):[];
const source={seed,dx:+(rival.x-local.x).toFixed(3),dy:+(rival.y-local.y).toFixed(3),botCount:defaults.botCount,warmupMs:15000,staggerMs:8000,fixtureFeedEvents:liveEvents.length};
const report={revision,modified,source,method:'Replay exact first spawn poses from seeded simulation through production 3D, measure hull pixels under live DOM',views:{}};
let browser;
try{
 browser=await chromium.launch({executablePath,args:['--enable-unsafe-swiftshader']});
 for(const [width,height] of sizes){
  const mobile=width<600,page=await browser.newPage({viewport:{width,height},deviceScaleFactor:1,reducedMotion:'reduce',...(mobile?{isMobile:true,hasTouch:true}:{})});
  let timer,errors=0,sendFeed=false,phase=0;
  let samplePlayers=snapshot.players.map(p=>({...p,shieldUntil:0}));
  page.on('pageerror',()=>errors++);
  await page.addInitScript(({x,y,requiresFeed})=>{
   const bus=new EventTarget(); globalThis.__THREE_DEVTOOLS__=bus;
   bus.addEventListener('observe',({detail:renderer})=>{
    if(!renderer?.isWebGLRenderer)return;
    const render=renderer.render;
    renderer.render=function(scene,camera){
     const result=render.call(this,scene,camera);
     if(window.__ironHudProbe||!camera.isOrthographicCamera||document.querySelector('#hud').hidden||document.querySelector('#connection').dataset.state!=='ready')return result;
     const feedItems=[...document.querySelectorAll('#kill-feed li')].filter(n=>n.getClientRects().length).length;
     if(requiresFeed&&!feedItems)return result;
     const models=scene.children.filter(o=>o.visible&&Math.hypot(o.position.x-x,o.position.z-y)<.8)
      .flatMap(o=>o.children.filter(child=>child.visible&&child.name.startsWith('iron-meridian/')));
     if(models.length!==1)return result;
     const [model]=models;
     const gl=this.getContext(),w=gl.drawingBufferWidth,h=gl.drawingBufferHeight,stage=this.domElement.getBoundingClientRect();
     const read=()=>{const out=new Uint8Array(w*h*4);gl.readPixels(0,0,w,h,gl.RGBA,gl.UNSIGNED_BYTE,out);return out;};
     const zones={hint:'#field-controls-hint',score:'.match-score',unit:'.unit',radar:'.radar',move:'#move-stick',aim:'#aim-stick',tag:'.arena-tag',badge:'.connection',feed:'#kill-feed',rivalCue:'#rival-cue'};
     const bounds=Object.fromEntries(Object.entries(zones).map(([k,s])=>[k,document.querySelector(s).getBoundingClientRect()]).filter(([,r])=>r.width>0&&r.height>0));
     const hit=(x,y,r)=>x>=r.left&&x<=r.right&&y>=r.top&&y<=r.bottom;
     const present=read();let absent;
     try{model.visible=false;render.call(this,scene,camera);absent=read();}
     finally{model.visible=true;render.call(this,scene,camera);}
     const restored=read();
     const differs=(a,b,i)=>Math.max(Math.abs(a[i]-b[i]),Math.abs(a[i+1]-b[i+1]),Math.abs(a[i+2]-b[i+2]))>=24;
     let hullPixels=0,restorationDiffPixels=0,uncoveredPixels=0,hintOnlyPixels=0;
     const covered=Object.fromEntries(Object.keys(bounds).map(k=>[k,0]));
     for(let i=0;i<present.length;i+=4){
      if(differs(present,restored,i))restorationDiffPixels++;
      if(!differs(present,absent,i))continue;
      hullPixels++;const j=i/4,x=stage.left+(j%w+.5)*stage.width/w,y=stage.top+(h-((j/w)|0)-.5)*stage.height/h;
      const blockers=Object.keys(bounds).filter(k=>hit(x,y,bounds[k]));
      for(const key of blockers)covered[key]++;
      if(!blockers.length)uncoveredPixels++;
      if(blockers.length===1&&blockers[0]==='hint')hintOnlyPixels++;
     }
     const strip=document.querySelector('.touch-legend').getBoundingClientRect();
     const overlap=(a,b)=>a&&b&&a.left<b.right&&b.left<a.right&&a.top<b.bottom&&b.top<a.bottom;
     const sticks=[...document.querySelectorAll('#move-stick,#aim-stick')].map(el=>el.getBoundingClientRect());
     window.__ironHudProbe={hullPixels,uncoveredPixels,hintOnlyPixels,covered,restorationDiffPixels,
      layout: {hintVisible:!!bounds.hint,touchLegendVisible:strip.width>0&&strip.height>0&&strip.bottom<=innerHeight,
       sticksVisible:sticks.every(r=>r.width>0&&r.height>0&&r.bottom<=innerHeight),cueShown:!!bounds.rivalCue,
       visibleFeedItems:feedItems,telemetryOverlaps:['score','unit','radar','badge','feed'].flatMap((a,i,keys)=>keys.slice(i+1).filter(b=>overlap(bounds[a],bounds[b])).map(b=>[a,b].join('/')))}};
     return result;
    };
   });
  },{...rival,requiresFeed:!!liveEvents.length});
  await page.routeWebSocket(play,socket=>{
   socket.onMessage(()=>{});socket.onClose(()=>clearInterval(timer));
   socket.send(JSON.stringify({type:'welcome',id:local.id,map:world.map,config:defaults,tickRate:30}));
   const send=()=>socket.send(JSON.stringify({...snapshot,players:samplePlayers,shots:[],events:sendFeed?liveEvents.map(e=>({...e,id:`${e.id}-${phase}`})):[]}));
   send();timer=setInterval(send,200).unref();
  });
  try{
   await page.goto(origin,{waitUntil:'commit',timeout:30000});
   if(liveEvents.length){await page.waitForSelector('#connection[data-state=ready]',{timeout:50000});sendFeed=true;}
   const sample=await (await page.waitForFunction(()=>window.__ironHudProbe,undefined,{timeout:50000})).jsonValue();
   report.views[`${width}x${height}`]={...sample,errors};
   assert(sample.hullPixels>=70&&sample.restorationDiffPixels===0&&errors===0);
   if(process.env.IRON_VERIFY_HUD_FIX==='1'){
    assert(sample.uncoveredPixels>=sample.hullPixels*.75,'most rival hull pixels must be clear');
    if(mobile)assert(sample.layout.touchLegendVisible&&sample.layout.sticksVisible,'touch controls must still be discoverable');
    assert.equal(sample.layout.telemetryOverlaps.length,0,'scoring, armor, radar, link and feed must have distinct space');
    if(!mobile)assert(sample.layout.hintVisible,'keep desktop first-use hint');
    if(liveEvents.length)assert.equal(sample.layout.visibleFeedItems,mobile&&height>width?1:4);
    // Model leaves the field; the real rival cue must not cover another control or HUD item.
    phase++;samplePlayers=samplePlayers.map(p=>p.id===rival.id?{...p,x:p.x+(p.x<world.map.width/2?56:-56)}:p);
    await page.waitForSelector('#rival-cue:not([hidden])',{timeout:25000});
    const cue=await page.evaluate(()=>{
     const node=document.querySelector('#rival-cue'),a=node.getBoundingClientRect(), arena=document.querySelector('#world').getBoundingClientRect();
     const keys=['.match-score','.unit','.radar','#move-stick','#aim-stick','.connection','#kill-feed'];
     const overlaps=keys.filter(k=>{const b=document.querySelector(k).getBoundingClientRect();return b.width>0&&b.height>0&&a.left<b.right&&b.left<a.right&&a.top<b.bottom&&b.top<a.bottom;});
     return {overlaps,insideArena:a.left>=arena.left&&a.right<=arena.right&&a.top>=arena.top&&a.bottom<=arena.bottom,
      inputTransparent:document.elementFromPoint((a.left+a.right)/2,(a.top+a.bottom)/2)?.tagName==='CANVAS'};
    });
    report.views[`${width}x${height}`].farCue=cue;
    assert(cue.insideArena&&cue.inputTransparent&&!cue.overlaps.length,'far cue must be visible and separated from HUD/sticks');
   }
  }finally{clearInterval(timer);await page.close();}
 }
}finally{
 await browser?.close();await app.close();console.log(JSON.stringify(report,null,2));
}
