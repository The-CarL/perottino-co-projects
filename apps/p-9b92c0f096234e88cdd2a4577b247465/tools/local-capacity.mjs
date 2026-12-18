// Loopback-only capacity check. Results isolate simulation and transport; they
// are not a production or geographic latency claim. No AWS access is used.
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';
import { strict as assert } from 'node:assert';
import { gunzipSync } from 'node:zlib';
import { WebSocket } from 'ws';
import { createArena } from '../game/arena.mjs';
import { createApp } from '../server/app.mjs';

const n = Number(process.argv[2] || 24), seconds = Number(process.argv[3] || 8);
assert.ok(Number.isInteger(n) && n >= 2 && n <= 48 && Number.isInteger(seconds) && seconds >= 4 && seconds <= 30);
const origin = 'http://127.0.0.1';
const useGzip = process.argv[4] !== 'text';
const arena = createArena({ seed: 7, config: { botCount: 16 } });
const identity = { loadConfig: async () => null, getSession: async () => null };
const app = await createApp({ arena, identity, origin, trustAlb: true, maxPlayers: n });
await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
const sockets = [];
const loop = monitorEventLoopDelay({ resolution: 10 });
const rates = [];
const rawStream = new Map();
let clock;
try {
  const uri = `ws://127.0.0.1:${app.server.address().port}/ws`;
  for (let offset = 0; offset < n; offset += 8) {
    await Promise.all(Array.from({ length: Math.min(8, n - offset) }, (_, j) => new Promise((resolve, reject) => {
      const i = offset + j;
      const ws = new WebSocket(uri, { origin, headers: { 'x-forwarded-for': `192.0.2.${i + 1}` }, handshakeTimeout: 6000 });
      ws.on('error', reject);
      const stat = { frames: 0, received: 0, idx: i, ws };
      sockets.push(stat);
      ws.once('open', () => {
        ws._socket.on('data', data => rawStream.set(ws, (rawStream.get(ws) || 0) + data.length));
        if (useGzip) ws.send(JSON.stringify({ t: 'features', gzipSnapshots: true }));
      });
      ws.on('message', (packet, binary) => {
        // No repeated inflate in the server's own benchmark process. Verify each
        // peer's compressed format once, then count directly by wire message.
        if (binary && stat.gzipSeen) { ++stat.frames; stat.received += stat.gzipSizeApprox; return; }
        const bytes = binary ? gunzipSync(packet) : packet;
        const m = JSON.parse(bytes.toString('utf8'));
        if (binary) { stat.gzipSeen = true; stat.gzipSizeApprox = bytes.length; }
        if (m.t === 'welcome') resolve();
        if (m.t === 'snapshot') { ++stat.frames; stat.received += bytes.length; }
      });
    })));
  }
  for (const s of sockets) { s.frames = 0; s.received = 0; }
  rawStream.clear();
  loop.enable();
  const started = performance.now(), cpu = process.cpuUsage();
  let seq = 0;
  clock = setInterval(() => {
    const t = ++seq;
    for (const { idx, ws } of sockets) {
      if (ws.readyState === WebSocket.OPEN) {
        const angle = idx * 0.7 + t * 0.075;
        ws.send(JSON.stringify({ t: 'input', seq: t, mx: Math.cos(angle), my: Math.sin(angle), aim: angle + idx, fire: t % 8 < 6 }));
      }
    }
  }, 50);
  await sleep(seconds * 1000);
  clearInterval(clock);
  const elapsed = (performance.now() - started) / 1000, status = app.status();
  const timing = process.cpuUsage(cpu);
  for (const s of sockets) rates.push(s.frames / elapsed);
  const report = { localOnly: true, sharedGzip: useGzip, humans: status.players, bots: status.bots, minimumSnapshotsPerSecond: +Math.min(...rates).toFixed(1), avgOutboundWireKiBPerPlayerSecond: +([...rawStream.values()].reduce((a, b) => a + b, 0) / elapsed / n / 1024).toFixed(1), eventLoopDelayP95Ms: +(loop.percentile(95) / 1e6).toFixed(1), cpuCoreEquivalent: +((timing.user + timing.system) / 1e6 / elapsed).toFixed(2) };
  assert.equal(status.players, n);
  assert.equal(status.bots, 16);
  console.log(JSON.stringify(report));
  assert.ok(report.minimumSnapshotsPerSecond >= 13, "Local snapshot pacing degraded");
} finally {
  clearInterval(clock);
  loop.disable();
  for (const { ws } of sockets) ws.terminate();
  await app.close();
}
