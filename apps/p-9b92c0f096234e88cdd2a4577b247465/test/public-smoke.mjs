// Passive, two-guest release verification. Run only against this app's exact
// public origin (or a loopback development instance). No account or secrets.
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';
import { WebSocket } from 'ws';

const expected = process.argv[2];
const origin = process.argv[3] || 'https://game.apps.co.carloperottino.com';
const address = new URL(origin);
assert.ok(origin === 'https://game.apps.co.carloperottino.com' || (address.origin === origin && ['localhost', '127.0.0.1', '[::1]'].includes(address.hostname)), 'This verification is scoped to Iron Meridian and loopback.');
assert.match(expected || '', /^(?:[a-f0-9]{40}|local)$/);
const get = async (path, init = {}) => fetch(`${origin}${path}`, { signal: AbortSignal.timeout(10_000), ...init });
const checks = await Promise.all(['/version', '/healthz', '/', '/api/admin'].map(path => get(path)));
assert.deepEqual(checks.map(r => r.status), [200, 200, 200, 401]);
assert.deepEqual(await checks[0].json(), { revision: expected });
assert.deepEqual(await checks[1].json(), { ok: true });
assert.match(await checks[2].text(), /IRON MERIDIAN/i);
if (address.protocol === 'https:') assert.match(checks[2].headers.get('strict-transport-security') || '', /max-age=/);

function open() {
  const start = performance.now();
  const ws = new WebSocket(origin.replace(/^http/, 'ws') + '/ws', { origin, handshakeTimeout: 6000 });
  const result = { ws, snapshots: 0, bytes: 0, latest: null, pongs: new Map() };
  ws.on('error', error => { result.error = error.message; });
  ws.on('message', data => {
    const m = JSON.parse(data.toString());
    if (m.t === 'welcome') { result.id = m.id; result.world = m.world; result.joinMs = Math.round(performance.now() - start); }
    if (m.t === 'snapshot') { ++result.snapshots; result.bytes += data.length; result.latest = m; }
    if (m.t === 'pong') result.pongs.set(m.ts, Math.round(performance.now() - m.ts));
  });
  return result;
}
async function until(fn, ms = 6000) {
  const end = performance.now() + ms;
  while (performance.now() < end) {
    const v = fn(); if (v) return v;
    await sleep(20);
  }
  throw new Error('Expected observation timed out');
}
const sockets = [open(), open()];
const [a, b] = sockets;
try {
  await until(() => a.id && b.id);
  assert.notEqual(a.id, b.id);
  assert.deepEqual(a.world, b.world);
  const saw = await until(() => a.latest?.tanks.some(t => t.id === b.id) && b.latest?.tanks.some(t => t.id === a.id));
  assert.ok(saw);
  const mean = peers => Math.round(peers.reduce((sum, n) => sum + n, 0) / peers.length);
  for (const peer of [a, b]) {
    for (let i = 0; i < 3; ++i) {
      const ts = performance.now(); peer.ws.send(JSON.stringify({ t: 'ping', ts }));
      await until(() => peer.pongs.has(ts));
    }
  }
  const base = a.snapshots, bytes = a.bytes;
  const sampleStart = performance.now();
  await until(() => a.snapshots >= base + 20);
  const sampleSeconds = (performance.now() - sampleStart) / 1000;
  const sampleBytes = a.bytes - bytes;
  a.ws.close(1000);
  await until(() => b.latest?.tanks.every(t => t.id !== a.id));
  const c = open(); sockets.push(c);
  await until(() => c.id && b.latest?.tanks.some(t => t.id === c.id));
  assert.notEqual(c.id, a.id);
  console.log(JSON.stringify({ revision: expected, https: address.protocol === 'https:', sameArena: true, botsObserved: b.latest.tanks.filter(t => t.bot).length, joinMs: [a.joinMs, b.joinMs], averagePingMs: [mean([...a.pongs.values()]), mean([...b.pongs.values()])], snapshotsPerSecond: +(20 / sampleSeconds).toFixed(1), snapshotSampleKiB: +(sampleBytes / 1024).toFixed(1), guestAdminRejected: true, reconnect: true }));
} finally {
  for (const { ws } of sockets) ws.terminate();
}
