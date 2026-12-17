import {createServer} from 'node:http';
import {randomBytes, randomInt, randomUUID} from 'node:crypto';
import {deflateRawSync} from 'node:zlib';
import {WebSocketServer,WebSocket} from 'ws';
import {World} from './world.js';
import {DEFAULT_CONFIG,CONFIG_SPEC} from '../shared/game.js';
import {assets} from './assets.js';
import {PUBLIC,allowedOrigin,remote,gate,object,safeInput,validateConfig,guest} from './guard.js';

const MAX_PLAYERS = 48, HZ = 30;
const report = (event,data={}) => console.log(JSON.stringify({event,...data}));
function json(res,status,value) {
  if(res.writableEnded) return;
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});
  res.end(JSON.stringify(value));
}
function error(res,status,message) { json(res,status,{error:message}); }
function headers(res,production) {
  res.setHeader('Cache-Control','no-store');
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('X-Frame-Options','DENY');
  res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('Permissions-Policy','camera=(), microphone=(), geolocation=(), payment=()');
  res.setHeader('Cross-Origin-Opener-Policy','same-origin');
  res.setHeader('Content-Security-Policy',`default-src 'self'; connect-src 'self' ${production?'wss://game.apps.co.carloperottino.com':'ws://127.0.0.1:* ws://localhost:*'}; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; script-src 'self'; font-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'`);
  if(production) res.setHeader('Strict-Transport-Security','max-age=31536000');
}
export async function createService({identity,production=false,version='dev',folder}) {
  const serve = assets(folder);
  const saved = await identity.loadConfig();
  let config = validateConfig(saved, CONFIG_SPEC) ? saved : {...DEFAULT_CONFIG};
  const world = new World(config);
  const state=await identity.loadWorld();
  if(state) report('restore',{applied:world.restore(state),version});
  const sockets = new WebSocketServer({noServer:true,maxPayload:768,perMessageDeflate:false});
  const clients = new Map(), pending = new Set(), peers=new Map();
  const allowJoin = gate(30,60), allowApi = gate(90,180), allowWrite = gate(16,30);
  const metrics = {joins:0,accounts:0,disconnects:0,errors:0,throttled:0,bytes:0,drops:0,shots:0,eliminations:0};
  let last = {players:[]}, draining=false, changing=false, tickMs=0, peak=0;
  const health = () => ({uptime:Math.floor(process.uptime()),humans:clients.size,bots:last.players.filter(p=>p.bot).length,
    tickMs:+tickMs.toFixed(2),connections:sockets.clients.size,version,capacity:MAX_PLAYERS, ...metrics,renderers2d:[...clients.values()].filter(c=>c.mode==='2d').length, meanFps:Math.round([...clients.values()].reduce((n,c)=>n+(c.fps||0),0)/Math.max(1,[...clients.values()].filter(c=>c.fps).length))});
  const fail = (kind,err) => {
    metrics.errors++;
    if(metrics.errors<10 || metrics.errors%100===0) report('error',{kind,name:err?.name || 'unknown'});
  };
  function send(ws,value) { if(ws.readyState===WebSocket.OPEN) ws.send(JSON.stringify(value)); }
  async function route(req,res) {
    headers(res,production);
    const path = req.url.split('?')[0];
    if(path==='/healthz' && req.method==='GET') return json(res,draining?503:200,{ok:!draining,version});
    if(production && req.headers.host !== new URL(PUBLIC).host) return error(res,421,'Unknown host');
    if(serve(req,res,path)) return;
    if(!path.startsWith('/api/') && !path.startsWith('/auth/')) return error(res,404,'Not found');
    if(!['GET','POST'].includes(req.method)) return error(res,405,'Method not supported');
    const ip = remote(req,production);
    if(!allowApi(ip) || (req.method==='POST' && !allowWrite(ip))) {
      metrics.throttled++; return error(res,429,'Too many requests. Please wait a moment.');
    }
    let body={};
    if(req.method==='POST') {
      if(!allowedOrigin(req,production)) return error(res,403,'Invalid origin');
      if(!/^application\/json(\s*;|$)/i.test(req.headers['content-type']||'')) return error(res,415,'Expected JSON');
      const chunks=[]; let size=0;
      for await (const part of req) {
        size+=part.length; if(size>8192) return error(res,413,'Too large'); chunks.push(part);
      }
      try { body=JSON.parse(Buffer.concat(chunks).toString()); } catch {return error(res,400,'Invalid JSON');}
      if(!object(body)) return error(res,400,'Expected an object');
    }
    if(path==='/api/admin' || path==='/api/config') {
      const session=await identity.session(req);
      if(!session?.admin) return error(res,403,'Administrator required');
      if(path==='/api/admin' && req.method==='GET') {
        const players=last.players.map(({id,name,kills,deaths,bot})=>({id,name,kills,deaths,bot,ping:clients.get(id)?.ping||0}));
        return json(res,200,{config,health:health(),players});
      }
      if(path!=='/api/config'||req.method!=='POST') return error(res,405,'Method not supported');
      if(!validateConfig(body,CONFIG_SPEC)) return error(res,400,'Check the arena settings and try again.');
      if(changing) return error(res,409,'Another update is in progress.');
      changing=true;
      try {
        await identity.saveConfig(body);
        config=body; world.configure(config);
        for(const {ws} of clients.values()) send(ws,{type:'config',config});
        report('config_saved',{config,version});
        return json(res,200,{config});
      } finally {changing=false;}
    }
    if(!await identity.request(req,res,body)) error(res,404,'Not found');
  }
  const server = createServer({requestTimeout:15000,headersTimeout:10000,maxHeaderSize:12288},(req,res)=>{
    route(req,res).catch(err=>{
      fail('request',err);
      if(!res.headersSent) error(res,503,'Service temporarily unavailable. Please retry.'); else res.end();
    });
  });
  server.on('upgrade',(req,socket,head)=>{
    socket.on('error',()=>socket.destroy());
    if(draining || req.url!=='/live' || !allowedOrigin(req,production)) return socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    const ip=remote(req,production);
    if((peers.get(ip)||0)>=12 || !allowJoin(ip) || sockets.clients.size>=MAX_PLAYERS+12) {
      metrics.throttled++; return socket.end('HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n');
    }
    sockets.handleUpgrade(req,socket,head,ws=>{
      peers.set(ip,(peers.get(ip)||0)+1);
      ws.once('close',()=>{const n=peers.get(ip)-1;if(n)peers.set(ip,n);else peers.delete(ip);});
      join(req,ws);
    });
  });
  function remove(c){
    if(!clients.delete(c.id)) return;
    flush(c);world.remove(c.id);metrics.disconnects++;
  }
  // Keep snapshots anonymous. Only the server knows the mapping from random arena IDs to accounts.
  function join(req,ws) {
    const id='h'+randomBytes(5).toString('hex');
    const client={id,ws,req,ping:0,pong:true,lastPing:0,started:0,kills:0,deaths:0,best:0};
    let joining=false;
    const limit=gate(120,3600);
    const timeout=setTimeout(()=>ws.terminate(),6000);
    ws.on('error',()=>ws.terminate());
    ws.on('close',()=>{
      clearTimeout(timeout);
      remove(client);
    });
    ws.on('pong',()=>{client.pong=true; client.ping=Math.max(0,Date.now()-client.lastPing);});
    ws.on('message',(data,binary)=>{
      if(binary || !limit(id)) {metrics.throttled++;return ws.close(1008);}
      let packet;
      try {packet=JSON.parse(data.toString());} catch {return ws.close(1007);}
      if(!object(packet)) return ws.close(1008);
      if(packet.type==='join'&&!joining) {
        joining=true;
        identity.session(req).then(session=>{
          if(ws.readyState!==WebSocket.OPEN || draining) return;
          if(session?.sub) for(const other of clients.values()) if(other.sub===session.sub){
            remove(other);other.ws.close(4009,'Another tab took control');
          }
          if(clients.size>=MAX_PLAYERS) return ws.close(4013,'Full');
          const profile=session?.profile||guest(packet,randomInt(1000,10000));
          world.add(id,{name:profile.name,color:profile.color});
          client.active=client.started=Date.now(); client.sub=session?.sub;
          clients.set(id,client); clearTimeout(timeout);
          metrics.joins++; if(session) metrics.accounts++;
          send(ws,{type:'welcome',id,config,profile,version,session:session?{profile,admin:!!session.admin}:null});
        }).catch(err=>{fail('join',err);ws.close(1011);});
        return;
      }
      if(!clients.has(id)) return ws.close(1008);
      if(packet.type==='ping' && Number.isFinite(packet.at)) {
        if(Number.isInteger(packet.fps)&&packet.fps>=0&&packet.fps<=360) {
          client.fps=packet.fps;client.mode=packet.mode==='2d'?'2d':'3d';
        }
        return send(ws,{type:'pong',at:packet.at});
      }
      const input=packet.type==='input' && safeInput(packet);
      if(!input) return ws.close(1008);
      if(input.x || input.y || input.fire) client.active=Date.now();
      world.input(id,input);
    });
  }
  function flush(c) {
    if(!c.sub) return;
    const seconds=Math.max(0,Math.floor((Math.min(c.active+60000,Date.now())-c.started)/1000));
    const player=world.players.get(c.id);
    if(player){c.kills=player.kills-(c.sentKills||0);c.deaths=player.deaths-(c.sentDeaths||0);c.best=player.bestStreak;}
    const delta={kills:c.kills,deaths:c.deaths,bestStreak:c.best,seconds};
    if(!seconds&&!c.kills&&!c.deaths) return;
    c.started=Date.now()-Math.min(999,Date.now()-c.started-seconds*1000);
    c.sentKills=player?.kills||0;c.sentDeaths=player?.deaths||0;
    c.kills=c.deaths=c.best=0;
    // Retries reuse an idempotency key. Read scores from the world before removal,
    // never from the less frequent broadcasts (which may not have gone out yet).
    const opId=randomUUID();
    const task=(c.pending||Promise.resolve()).then(async()=>{
      for(let attempt=0;;attempt++){
        try{return await identity.record(c.sub,delta,opId);}
        catch(err){
          if(attempt>=2)throw err;
          await new Promise(done=>setTimeout(done,100*4**attempt));
        }
      }
    })
      .catch(err=>fail('record',err)).finally(()=>pending.delete(task));
    c.pending=task; pending.add(task);
  }
  function broadcast() {
    last=world.snapshot();
    if(!clients.size) return;
    for(const e of last.events) {
      if(e.type==='shot') metrics.shots++;
      if(e.type!=='kill') continue;
      metrics.eliminations++;
    }
    // One serialization and deflate per world update, not per recipient. No private fields.
    const bytes=deflateRawSync(JSON.stringify(last,(_,v)=>typeof v==='number'?Math.round(v*1000)/1000:v),{level:3});
    for(const {ws} of clients.values()) {
      if(ws.readyState!==WebSocket.OPEN) continue;
      if(ws.bufferedAmount>65536){metrics.drops++;continue;}
      ws.send(bytes); metrics.bytes+=bytes.length;
    }
  }
  let prev=performance.now(),acc=0,steps=0;
  const ticker=setInterval(()=>{
    const start=performance.now();
    acc+=Math.min(150,start-prev);prev=start;
    if(acc<1000/HZ) return;
    while(acc>=1000/HZ){
      acc-=1000/HZ;world.step(1/HZ);
      if(++steps%2===0) broadcast();
    }
    const took=performance.now()-start;
    tickMs=tickMs*.94+took*.06;peak=Math.max(peak,took);
  },10);
  const heartbeat=setInterval(()=>{
    for(const c of clients.values()) {
      if(Date.now()-c.active>180000){remove(c);c.ws.close(4008,'Idle');continue;}
      if(!c.pong) {c.ws.terminate();continue;}
      c.pong=false; c.lastPing=Date.now(); c.ws.ping();
      if(c.sub) {
        flush(c);
        identity.session(c.req).then(current=>{
          if(current?.sub!==c.sub) c.ws.close(4001,'Session ended');
        }).catch(err=>{fail('revalidate',err); c.ws.close(1011);});
      }
    }
  },15000);
  let snapshotWrite=Promise.resolve();
  function persist() {
    const checkpoint=world.checkpoint();
    snapshotWrite=snapshotWrite.then(()=>identity.saveWorld(checkpoint)).catch(err=>fail('checkpoint',err));
    return snapshotWrite;
  }
  const checkpointTimer=setInterval(persist,30000);
  const monitor=setInterval(()=>{
    report('minute',{...health(),peakTickMs:+peak.toFixed(2),rssMB:Math.round(process.memoryUsage().rss/1048576)});peak=0;
  },60000);
  async function shutdown() {
    draining=true;
    [ticker,heartbeat,monitor,checkpointTimer].forEach(clearInterval);
    for(const c of clients.values()) remove(c);
    for(const ws of sockets.clients) ws.terminate();
    sockets.close();
    persist();
    await new Promise(done=>server.close(done));
    await Promise.allSettled([snapshotWrite,...pending]);
  }
  return {server,shutdown,health};
}
