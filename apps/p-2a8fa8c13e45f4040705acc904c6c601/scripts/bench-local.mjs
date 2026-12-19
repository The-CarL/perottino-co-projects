// Read-only benchmark of an Iron Meridian development instance, using normal input frames.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { WebSocket } from 'ws';

const base = new URL(process.argv[2] || 'http://127.0.0.1:8080');
const clients = Number(process.argv[3] || 4);
const seconds = Number(process.argv[4] || 8);
assert(['localhost','127.0.0.1','[::1]'].includes(base.hostname) && base.origin === base.href.slice(0,-1), 'Use a loopback origin only');
assert(Number.isInteger(clients) && clients >= 2 && clients <= 32, 'Use 2–32 clients');
assert(Number.isInteger(seconds) && seconds >= 3 && seconds <= 30, 'Use 3–30 seconds');
const wsUrl = new URL('/play', base);
wsUrl.protocol = base.protocol === 'https:' ? 'wss:' : 'ws:';
const linuxMultiSource = process.platform === 'linux' && base.hostname === '127.0.0.1';
assert(clients <= 4 || linuxMultiSource, 'Use numeric IPv4 loopback on Linux for more than 4 clients');
const health = await fetch(new URL('/healthz', base), {signal:AbortSignal.timeout(3000)}).then((r) => r.json());
assert(health.ok, 'Game must be healthy');
const lags = [], intervals = [], fleet = [];
let bytes = 0, frames = 0, allPeersEncountered = false, go = false, failed = false;
try {
  const wsReady = Array.from({length:clients}, (_, index) => new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl, {origin:base.origin, handshakeTimeout:3000,
      ...(linuxMultiSource && {localAddress:`127.0.0.${2 + Math.floor(index/4)}`}),
    });
    const item = {ws, index, id:null, seq:0, lastAck:0, sent:new Map(), lastFrame:0};
    fleet.push(item);
    ws.on('error', (error) => { failed = true; reject(error); });
    ws.on('close', () => { if (go) failed = true; });
    ws.on('message', (data) => {
      const time = performance.now();
      const message = JSON.parse(data);
      if (message.type === 'welcome') item.id = message.id;
      if (message.type !== 'state' || !item.id) return;
      resolve(item);
      if (!go) return;
      bytes += data.byteLength;
      frames++;
      if (item.lastFrame) intervals.push(time - item.lastFrame);
      item.lastFrame = time;
      if (message.ack > item.lastAck) {
        const sentAt = item.sent.get(message.ack);
        if (sentAt !== undefined) lags.push(time - sentAt);
        item.lastAck = message.ack;
        for (const seq of item.sent.keys()) if (seq <= item.lastAck) item.sent.delete(seq);
      }
      if (!allPeersEncountered) {
        const playerIds = new Set(message.players.map((player) => player.id));
        allPeersEncountered = fleet.every((peer) => peer.id && playerIds.has(peer.id));
      }
    });
  }));
  await Promise.race([Promise.all(wsReady), delay(5000, null, {ref:false}).then(() => { throw new Error('Timed out joining battlefield'); })]);
  go = true;
  const begin = performance.now();
  const input = setInterval(() => {
    const elapsed = (performance.now() - begin) / 1000;
    for (const item of fleet) {
      if (item.ws.readyState !== WebSocket.OPEN || item.ws.bufferedAmount > 8192) { failed = true; continue; }
      const angle = item.index * 2 + elapsed * .5;
      item.sent.set(++item.seq, performance.now());
      while (item.sent.size > 100) item.sent.delete(item.sent.keys().next().value);
      item.ws.send(JSON.stringify({type:'input', seq:item.seq, mx:Math.cos(angle), my:Math.sin(angle), aim:(angle % (2 * Math.PI)), fire:true}));
    }
  }, 50);
  try { await delay(seconds * 1000); } finally { clearInterval(input); go = false; }
  assert(!failed, 'One or more normal connections dropped');
  assert(allPeersEncountered, 'Not every client was present in one shared world');
  assert(frames > clients * 5 * seconds && lags.length > frames * 0.35, 'Snapshots or acks were absent or too infrequent');
  const percentile = (values, p) => Math.round(values.toSorted((a,b) => a-b)[Math.min(values.length-1,Math.floor(values.length*p))] * 10)/10;
  console.log(JSON.stringify({ revision:health.revision, clients, seconds, frames, allPeersEncountered,
    ackP50Ms:percentile(lags,.5), ackP95Ms:percentile(lags,.95), ackP99Ms:percentile(lags,.99),
    snapshotIntervalP95Ms:percentile(intervals,.95), avgDecodedSnapshotBytes:Math.round(bytes/frames),
  }, null, 2));
} finally {
  await Promise.all(fleet.map(async ({ws}) => {
    if (ws.readyState <= WebSocket.OPEN) {
      const ended = once(ws,'close').catch(() => {});
      ws.terminate();
      await ended;
    }
  }));
}
