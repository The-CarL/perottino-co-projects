// Browser-side observer for the exact original runtime code. Only appends an
// observational wrapper to the published module; the arena/game input path is
// unchanged. Captures only aggregate evidence, never actor IDs or raw payloads.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { setTimeout as sleep } from 'node:timers/promises';
const publicOrigin='https://game.apps.co.carloperottino.com';
const [sha, origin=publicOrigin, dur='28']=process.argv.slice(2);
assert.match(sha??'',/^[a-f0-9]{40}$/);
assert.ok(origin===publicOrigin||/^http:\/\/127\.0\.0\.1:\d{4,5}$/.test(origin));
const seconds=Number(dur); assert(Number.isInteger(seconds)&&seconds>=20&&seconds<=45);
const { chromium }=createRequire(import.meta.url)(process.env.QA_PLAYWRIGHT_MODULE ?? 'playwright-core');
const browser=await chromium.launch({executablePath:process.env.QA_CHROMIUM});
const ctx=await browser.newContext({viewport:{width:1360,height:820}});
const page=await ctx.newPage();
const collector=`
;(()=>{
 const samples=[], welcomes=[];let actor, start;
 Object.defineProperty(globalThis,'__iron_observer',{value:{samples,welcomes,begin(){
   start=performance.now();let last=start;const raf=at=>{samples.push([at-start,0,0,0,0,at-last]);last=at;requestAnimationFrame(raf);};requestAnimationFrame(raf);
 }}});
 const orig=SnapshotBuffer.prototype.push;
 SnapshotBuffer.prototype.push=function(s,at){
  const result=orig.call(this,s,at);
  if(!result||start===undefined||!actor||!Number.isFinite(s.ts))return result;
  const own=s.tanks.find(t=>t.id===actor), fire=(s.events||[]).some(e=>e.type==='fire'&&e.owner===actor);
  samples.push([at-start,Date.now()-s.ts,own&&Math.hypot(own.vx||0,own.vy||0)>18?1:0,fire?1:0,s.tick,-1]);
  return result;
 };
 const open=ArenaLink.prototype.start;
 ArenaLink.prototype.start=function(){
  if(!this.__ironWrapped){this.__ironWrapped=true;const seen=this.welcome;this.welcome=(m)=>{actor=m.id;welcomes.push(performance.now());return seen(m);};}
  return open.call(this);
 };
})();\n`;
let faults=0; page.on('pageerror',()=>faults++);
await page.route('**/arena-wire.mjs',async route=>{
 const response=await route.fetch();
 assert.equal(response.status(),200);
 const headers={...response.headers()}; delete headers['content-encoding'];delete headers['content-length'];delete headers.etag;
 await route.fulfill({status:200,headers,body:(await response.text())+collector});
});
const pct=(a,q)=>a.length?Math.round([...a].sort((x,y)=>x-y)[Math.ceil(q*a.length)-1]):null;
async function activity(windowSec){
 const canvas=page.locator('#arena'),r=await canvas.boundingBox(); assert(r?.width>200);
 await canvas.focus(); await page.mouse.move(r.x+r.width*.73,r.y+r.height*.35);
 const at=performance.now();
 const keys=['d','s','a','w'];
 await page.keyboard.down('f');
 try{
  for(let i=0; performance.now()-at<windowSec*1000;i++){
   const k=keys[i%keys.length];
   await page.keyboard.down(k);
   try{await sleep(1120);}finally{await page.keyboard.up(k);}
  }
 }finally{await page.keyboard.up('f');}
}
try{
 const response=await page.goto(origin,{waitUntil:'domcontentloaded',timeout:30000}); assert.equal(response.status(),200);
 const version=await page.evaluate(()=>fetch('/version',{cache:'no-store'}).then(r=>r.json()));assert.equal(version.revision,sha);
 await page.locator('#shell[data-connection="live"]').waitFor({timeout:30000});
 await sleep(2000);
 await page.evaluate(()=>window.__iron_observer.begin());
 await activity(seconds);
 const observed=await page.evaluate(()=>({samples:window.__iron_observer.samples,welcomes:window.__iron_observer.welcomes.length,renderer:document.querySelector('#arena').dataset.renderer}));
 const ss=observed.samples.filter(s=>s[5]<0), raf=observed.samples.filter(s=>s[5]>=0), actual=ss.at(-1)?.[0] ?? 0;
 assert(ss.length>=18&&actual>=seconds*800&&observed.welcomes===1,'Samples lost or unstaged reconnect');
 const summarize=(set)=>{
  const age=set.map(s=>s[1]), motion=set.filter(s=>s[2]), fire=set.filter(s=>s[3]);
  return {samples:set.length,ageP50Ms:pct(age,.5),ageP95Ms:pct(age,.95),ageMaxMs:pct(age,1),movementSnapshots:motion.length,fireSnapshots:fire.length,fireAgeP95Ms:pct(fire.map(s=>s[1]),.95)};
 };
 const first=ss[0][0],middle=first+(actual-first)/2,late=ss.filter(s=>s[0]>=middle);
 console.log(JSON.stringify({sha,actualPublic:origin===publicOrigin,tls:(await response.securityDetails())?.protocol,renderer:observed.renderer,viewport:[1360,820],input:'normal keyboard direction changes + held F',clockModel:'browser wall clock minus server snapshot send wall clock; includes transit / scheduling',durationSec:+(actual/1000).toFixed(1),full:summarize(ss),early:summarize(ss.filter(s=>s[0]<middle)),late:summarize(late),frameP95Ms:pct(raf.map(s=>s[5]),.95),frameCount:raf.length,pageErrors:faults,at:new Date().toISOString()}));
}finally{await browser.close();}
