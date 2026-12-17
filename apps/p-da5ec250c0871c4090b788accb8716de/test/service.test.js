import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {setTimeout as pause} from 'node:timers/promises';
import {inflateRawSync} from 'node:zlib';
import {WebSocket} from 'ws';
import {createService} from '../server/service.js';
import {safeInput,gate,allowedOrigin,validateConfig,PUBLIC} from '../server/guard.js';
import {CONFIG_SPEC,DEFAULT_CONFIG} from '../shared/game.js';
import {Timeline} from '../client/timeline.js';

test('the production origin and host must both match; throttle and reject malformed state',()=>{
  const headers={host:new URL(PUBLIC).host,origin:PUBLIC};
  assert(allowedOrigin({headers},true));
  for(const origin of ['',undefined,'null',PUBLIC+'.untrusted.test','http://localhost:8080']) assert(!allowedOrigin({headers:{...headers,origin}},true));
  assert(!allowedOrigin({headers:{...headers,host:'untrusted.test'}},true));
  const limit=gate(2,60);
  assert(limit('a',1)&&limit('a',1)&&!limit('a',2)&&limit('b',2)&&limit('a',1001));
  assert(validateConfig(DEFAULT_CONFIG,CONFIG_SPEC));
  assert(!validateConfig({...DEFAULT_CONFIG,foo:1},CONFIG_SPEC));
  for(const bad of [null,NaN,Infinity,'10',-1,9.1])assert(!validateConfig({...DEFAULT_CONFIG,speed:bad},CONFIG_SPEC));
  const p={x:1,y:1,fire:true,aim:0,damage:200}; const val=safeInput(p);
  assert(Math.abs(Math.hypot(val.x,val.y)-1)<1e-10);assert(!('damage' in val));
  for(const bad of [null,NaN,Infinity,'1',{}])assert.equal(safeInput({...p,x:bad}),null);
});

async function live(t){
  // In-process identity double, injected into a loopback listener only. Never bundled into service.
  const writes=[],deltas=[];
  const session=async req=>req.headers['x-test']?{sub:'unit-subject',admin:req.headers['x-test']==='admin',profile:{name:'Runner',color:'#27dffa',preferences:{sound:false}}}:null;
  const service=await createService({folder:'client/public',identity:{session,loadConfig:async()=>null,request:async()=>false,
    saveConfig:async v=>{writes.push(v);if(v.difficulty===5)throw new Error('storage unavailable');},record:async (sub,d)=>{deltas.push(d);},loadWorld:async()=>null,saveWorld:async()=>{}}});
  const {server}=service;
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>service.shutdown());
  const origin=`http://127.0.0.1:${server.address().port}`;
  const url=origin.replace('http:','ws:')+'/live';
  const get=(path,role='')=>fetch(origin+path,{headers:{'x-test':role}});
  const post=(body,role='admin',site=origin)=>fetch(origin+'/api/config',{method:'POST',headers:{'x-test':role,Origin:site,'Content-Type':'application/json'},body:JSON.stringify(body)});
  async function player(name,role='') {
    const ws=new WebSocket(url,{origin,headers:{'x-test':role}});const packets=[];
    ws.on('message',(data,binary)=>packets.push(JSON.parse((binary?inflateRawSync(data):data).toString())));
    await once(ws,'open');
    const send=p=>ws.send(JSON.stringify(p));send({type:'join',name,color:'#34faeb',admin:true});
    async function receive(check) {
      for(let i=0;i<125;i++) {const found=packets.find(check); if(found) return found;await pause(20);}
      throw Error('Timed out waiting for packet');
    }
    return {ws,send,packets,receive,welcome:await receive(p=>p.type==='welcome')};
  }
  return {writes,deltas,url,get,post,player,service};
}

test('admin requests enforce authentication, validation, commit-before-broadcast, no stale writes',async t=>{
  const {writes,get,post,player}=await live(t);
  assert.equal((await get('/healthz')).status,200);
  assert.equal((await get('/server/index.js')).status,404);
  const viewer=await player('Glacier');
  for(const role of ['','member']) {
    assert.equal((await get('/api/admin',role)).status,403);
    assert.equal((await post(DEFAULT_CONFIG,role)).status,403);
  }
  assert.equal((await post(DEFAULT_CONFIG,'admin',PUBLIC)).status,403);
  assert.equal((await post({...DEFAULT_CONFIG,speed:-10})).status,400);
  assert.equal(writes.length,0);
  const config={...DEFAULT_CONFIG,difficulty:3,botCount:0,speed:10};
  assert.equal((await post(config)).status,200);
  assert.deepEqual((await viewer.receive(p=>p.type==='config')).config,config);
  assert.deepEqual(writes,[config]);
  assert.equal((await post({...config,difficulty:5})).status,503);
  const admin=await (await get('/api/admin','admin')).json();
  assert.deepEqual(admin.config,config);assert.equal(admin.health.humans,1);
  await viewer.receive(p=>p.players?.length===1);
  assert(!JSON.stringify(admin).includes('unit-subject'));
});

test('guest and account share movement and orbs, without leaked identities; reconnect and reject invalid peers',async t=>{
  const {url,player,deltas,service}=await live(t);
  const wrong=new WebSocket(url,{origin:'https://example.invalid'});
  await assert.rejects(once(wrong,'open'),/403/);
  const [a,b]=await Promise.all([player('A <guest>'),player('Spoof','member')]);
  assert.equal(a.welcome.session,null); assert.equal(a.welcome.profile.name,'A guest');
  assert.equal(b.welcome.session.admin,false);assert.equal(b.welcome.profile.name,'Runner');
  assert(!JSON.stringify(b.welcome).includes('unit-subject'));
  const both=p=>p.players?.filter(v=>!v.bot).length===2;
  const first=await a.receive(both),mirror=await b.receive(p=>p.time===first.time);
  assert.deepEqual(first,mirror);assert(!JSON.stringify(mirror).includes('unit-subject'));
  const id=a.welcome.id;const old=first.players.find(p=>p.id===id);
  const line=new Timeline(id);line.accept(first,100);
  const intent={type:'input',x:1,y:0,aim:.9,fire:true,hp:3000,admin:true};
  a.send(intent);
  const frame=line.frame(105,.016,intent,a.welcome.config,30);assert.equal(frame.me.aim,.9);
  const fired=await b.receive(p=>p.events?.some(e=>e.type==='shot'&&e.id===id));
  const after=await b.receive(p=>p.time>fired.time+250);
  const next=after.players.find(p=>p.id===id);
  assert(next.hp<=100); assert(Math.hypot(next.x-old.x,next.y-old.y)>1);
  a.send({type:'input',x:0,y:0,aim:{},fire:true});
  const [code]=await once(a.ws,'close');assert.equal(code,1008);
  const c=await player('Rejoin');assert.notEqual(c.welcome.id,id);
  const state=await c.receive(both);assert(!state.players.some(p=>p.id===id));
  assert.equal(service.health().accounts,1);
  await pause(1050);b.ws.close();await once(b.ws,'close');await pause(80);
  assert(deltas.some(d=>d.seconds>=1));
});

test('heartbeat, idle and resume cannot re-credit a silent interval; carry fractional seconds',async()=>{
  const {Playtime}=await import('../server/playtime.js');
  for(const heartbeat of [false,true]){
    const clock=new Playtime(0);let total=0;
    if(heartbeat) for(let t=15000;t<=120000;t+=15000) total+=clock.take(t);
    clock.touch(120000);
    total+=clock.take(121600);
    assert.equal(total,61);
    assert.equal(clock.take(122050),1);
    assert.equal(clock.take(122050),0);
  }
});

test('another tab takes over one account instead of farming multiple parallel runs',async t=>{
  const {player,service}=await live(t);
  const a=await player('One','member');
  const closed=once(a.ws,'close');
  const b=await player('Two','member');
  assert.equal((await closed)[0],4009);
  const state=await b.receive(p=>p.players?.some(x=>x.id===b.welcome.id));
  assert(!state.players.some(x=>x.id===a.welcome.id));
  assert.equal(service.health().humans,1);
});
