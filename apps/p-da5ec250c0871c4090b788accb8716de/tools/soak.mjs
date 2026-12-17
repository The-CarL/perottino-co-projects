// Always loopback. No target URL accepted. Run: node tools/soak.mjs [players] [seconds]
import {once} from 'node:events';
import {setTimeout as sleep} from 'node:timers/promises';
import {WebSocket} from 'ws';
import {inflateRawSync} from 'node:zlib';
import {createService} from '../server/service.js';
const count=Number(process.argv[2]||10), seconds=Number(process.argv[3]||10);
if(!Number.isInteger(count)||count<1||count>48||!Number.isInteger(seconds)||seconds<3||seconds>120) throw Error('Use 1–48 clients for 3–120 seconds.');
const session=async()=>null;
const run=await createService({folder:'client/public',identity:{session,loadConfig:session,loadWorld:session,saveWorld:session,request:async()=>false}});
run.server.listen(0,'127.0.0.1');await once(run.server,'listening');
const port=run.server.address().port,intervals=[];
let shots=0,eliminations=0,previous;
try {
  const clients=[];
  for(let i=0;i<count;i++) {
    const ws=new WebSocket(`ws://127.0.0.1:${port}/live`,{origin:`http://127.0.0.1:${port}`,localAddress:`127.0.0.${1+Math.floor(i/12)}`});
    const member={frames:0,bytes:0,ws};clients.push(member);
    ws.on('message',(bytes,binary)=>{
      if(!binary)return;
      member.frames++;member.bytes+=bytes.length;
      if(i!==0) return;
      const now=performance.now();if(previous)intervals.push(now-previous);previous=now;
      const {events}=JSON.parse(inflateRawSync(bytes));
      shots+=events.filter(e=>e.type==='shot').length;
      eliminations+=events.filter(e=>e.type==='kill').length;
    });
    await once(ws,'open');
    ws.send(JSON.stringify({type:'join',name:`Probe ${i}`}));
  }
  const before=process.cpuUsage();
  const send=setInterval(()=>{
    const n=performance.now()/1000;
    clients.forEach(({ws},i)=>{
      const a=n*.6+i;
      ws.send(JSON.stringify({type:'input',x:Math.cos(a),y:Math.sin(a),fire:true,aim:a*1.45}));
    });
  },40);
  await sleep(seconds*1000);clearInterval(send);
  const cpu=process.cpuUsage(before);
  intervals.sort((a,b)=>a-b);
  const summary={clients:count,seconds,shots,eliminations,minHz:Math.min(...clients.map(c=>c.frames))/seconds,p95Interval:Math.round(intervals[Math.floor(intervals.length*.95)]),
    kBpsPerClient:clients.reduce((n,c)=>n+c.bytes,0)/(1000*count*seconds),cpuCoresIncludingDrivers:(cpu.user+cpu.system)/1e6/seconds,health:run.health()};
  console.log(JSON.stringify(summary,null,2));
  if(summary.minHz<12||summary.health.humans!==count||!shots||summary.health.errors)process.exitCode=1;
} finally {await run.shutdown();}
