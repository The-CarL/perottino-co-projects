import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { WebSocket } from 'ws';
import { createApp } from '../server/app.mjs';

const ORIGIN = 'https://game.apps.example.test';
const OLD = { botCount: 4, movementSpeed: 36 };
const fixtureAdmin = { kind: 'account', subject: 'fixture-admin', admin: true, profile: { name: 'Operator', skin: 'desert' } };
const fixtureUser = { kind: 'account', subject: 'fixture-user', admin: false, profile: { name: 'Scout', skin: 'desert' } };
const STUB_LOG = { info() {}, error() {} };

function fixtureArena() {
  let n = 0;
  const bodies = new Map(), inputs = new Map(), events = [];
  let config = { ...OLD };
  return {
    world: { width: 100, height: 100, obstacles: [] },
    get config() { return config; },
    configSchema: { botCount: { min: 0, max: 32, step: 1 }, movementSpeed: { min: 2, max: 100 } },
    addPlayer(id, p) { bodies.set(id, { ...p, id, x: 0, y: 0, aim: 0 }); },
    removePlayer(id) { inputs.delete(id); bodies.delete(id); },
    setProfile(id, p) { Object.assign(bodies.get(id), p); },
    input(id, p) { inputs.set(id, p); },
    step(dt) { n++; for (const [id, p] of inputs) { const b = bodies.get(id); b.x += p.mx * config.movementSpeed * dt; b.y += p.my * config.movementSpeed * dt; b.aim = p.aim; b.fire = p.fire; } },
    snapshot() { return { tick: n, tanks: [...bodies.values(), ...Array.from({ length: config.botCount }, (_, i) => ({ id: `ai-${i}`, bot: true }))], shots: [] }; },
    drainEvents() { return events.splice(0); },
    validateConfig(patch, prior) { if (patch.movementSpeed === 13) throw new RangeError('fixture constraint'); return { ...prior, ...patch }; },
    configure(patch) { config = this.validateConfig(patch, config); },
    events,
  };
}
function fixtureIdentity() {
  let stored = null;
  const writes = [];
  return {
    writes,
    async handle() { return false; },
    async getSession(req) { return req.headers.cookie === 'fixture=admin' ? fixtureAdmin : req.headers.cookie === 'fixture=user' ? fixtureUser : null; },
    async loadConfig() { return stored && structuredClone(stored); },
    async saveConfig(settings, expected, actor) { assert.equal(actor, fixtureAdmin); assert.equal(stored?.revision || 0, expected); stored = { settings, revision: expected + 1 }; return structuredClone(stored); },
    async addCareer(subject, delta) { writes.push({ subject, ...delta }); },
  };
}
async function launch(t, options = {}) {
  const identity = options.identity || fixtureIdentity();
  const arena = options.arena || fixtureArena();
  const app = await createApp({ arena, identity, origin: ORIGIN, production: true, log: STUB_LOG, revision: 'ab12ef6', ...options });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  t.after(() => app.close());
  return { ...app, base, identity, arena };
}
function connect(base, opt = {}) {
  const ws = new WebSocket(base.replace('http:', 'ws:') + '/ws', { origin: ORIGIN, ...opt });
  const received = [];
  ws.on('message', m => received.push(JSON.parse(m.toString('utf8'))));
  return { ws, received };
}
async function until(fn, timeout = 2800) {
  const stop = Date.now() + timeout;
  do { const out = fn(); if (out) return out; await sleep(12); } while (Date.now() < stop);
  assert.fail('Expected observation did not arrive');
}
const payload = (ca, settings, origin = ORIGIN, cookie = 'fixture=admin') => ({ method: 'PUT', headers: { 'content-type': 'application/json', origin, cookie }, body: JSON.stringify({ configRevision: ca, settings }) });

test('guest and registered player share a live snapshot; aim moves independently and stale controls stop', async t => {
  const { base } = await launch(t);
  const A = connect(base), B = connect(base, { headers: { cookie: 'fixture=user' } });
  const a = await until(() => A.received.find(m => m.t === 'welcome'));
  const b = await until(() => B.received.find(m => m.t === 'welcome'));
  assert.notEqual(a.id, b.id);
  assert.equal(b.profile.name, 'Scout');
  const snapshot = () => B.received.findLast(m => m.t === 'snapshot');
  await until(() => snapshot()?.tanks.some(p => p.id === a.id) && snapshot()?.tanks.some(p => p.id === b.id));
  A.ws.send(JSON.stringify({ t: 'input', seq: 1, mx: 1, my: 0, aim: Math.PI / 2, fire: true, x: 9999, kills: 999 }));
  const observed = await until(() => snapshot()?.tanks.find(p => p.id === a.id && p.x > 0 && p.fire));
  assert.equal(observed.y, 0); assert.equal(observed.aim, Math.PI / 2); assert.ok(observed.x < 20);
  A.ws.send(JSON.stringify({ t: 'input', seq: 1, mx: -1, my: 0, aim: 0, fire: true }));
  const idle = await until(() => snapshot()?.tanks.find(p => p.id === a.id && p.x >= observed.x && p.fire === false));
  assert.equal(idle.aim, Math.PI / 2);
  A.ws.send(JSON.stringify({ t: 'ping', ts: 42 }));
  assert.equal((await until(() => A.received.find(m => m.t === 'pong'))).ts, 42);
  A.ws.close();
  await until(() => snapshot()?.tanks.every(p => p.id !== a.id));
});

test('cross-origin WebSocket is refused and public revision has the expected restrictive headers', async t => {
  const { base } = await launch(t);
  const { ws } = connect(base, { origin: 'https://different.example.test' });
  await new Promise((resolve, reject) => {
    ws.on('open', () => reject(new Error('Cross-origin upgrade accepted')));
    ws.on('error', err => { if (/403/.test(err.message)) resolve(); else reject(err); });
  });
  const res = await fetch(`${base}/version`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { revision: 'ab12ef6' });
  assert.equal(res.headers.get('strict-transport-security'), 'max-age=31536000');
  assert.match(res.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.equal((await fetch(`${base}/admin`)).status, 200);
});

test('only a same-origin verified admin fixture changes server settings; validated changes survive service restart', async t => {
  const { base, identity } = await launch(t);
  const path = `${base}/api/admin`;
  assert.equal((await fetch(path)).status, 401);
  assert.equal((await fetch(path, { headers: { cookie: 'fixture=user' } })).status, 403);
  assert.equal((await fetch(path, payload(0, { botCount: 2 }, ORIGIN, 'fixture=user'))).status, 403);
  assert.equal((await fetch(path, payload(0, { botCount: 2 }, 'https://different.example.test'))).status, 403);
  assert.equal((await fetch(path, payload(0, { botCount: 5000 }))).status, 400);
  assert.equal((await fetch(path, payload(0, { movementSpeed: 13 }))).status, 400);
  const client = connect(base);
  await until(() => client.received.find(m => m.t === 'snapshot' && m.tanks.filter(p => p.bot).length === 4));
  const result = await fetch(path, payload(0, { botCount: 2 }));
  assert.equal(result.status, 200);
  assert.equal((await result.json()).configRevision, 1);
  assert.equal((await fetch(path, payload(0, { botCount: 3 }))).status, 409);
  await until(() => client.received.find(m => m.t === 'snapshot' && m.tanks.filter(p => p.bot).length === 2));
  const restarted = await launch(t, { identity });
  const view = await (await fetch(`${restarted.base}/api/admin`, { headers: { cookie: 'fixture=admin' } })).json();
  assert.equal(view.status.bots, 2);
  assert.equal(view.configRevision, 1);
});

test('career receives authoritative idempotency key and server-owned event deltas', async t => {
  const { base, arena, identity } = await launch(t);
  const { ws, received } = connect(base, { headers: { cookie: 'fixture=user' } });
  const self = await until(() => received.find(m => m.t === 'welcome'));
  arena.events.push({ type: 'kill', killer: self.id, victim: 'ai-0' });
  await until(() => received.find(m => m.t === 'snapshot' && m.events.some(e => e.type === 'kill')));
  ws.close();
  const row = await until(() => identity.writes[0]);
  assert.equal(row.subject, 'fixture-user'); assert.equal(row.kills, 1); assert.equal(row.deaths, 0);
  assert.match(row.matchId, /^[a-f0-9-]{36}$/);
});

test('an unverifiable account websocket closes without interrupting the guest arena', async t => {
  const identity = fixtureIdentity(), original = identity.getSession;
  let unavailable = false;
  identity.getSession = async req => {
    if (unavailable) throw new Error('fixture recovery fence/backend unavailable');
    return original(req);
  };
  const { base } = await launch(t, { identity, heartbeatMs: 125 });
  const guest = connect(base), account = connect(base, { headers: { cookie: 'fixture=user' } });
  let closeCode;
  account.ws.on('close', code => { closeCode = code; });
  const welcome = await until(() => account.received.find(m => m.t === 'welcome'));
  await until(() => guest.received.find(m => m.t === 'snapshot' && m.tanks.some(p => p.id === welcome.id)));
  unavailable = true;
  assert.equal(await until(() => closeCode), 1013);
  await until(() => guest.received.findLast(m => m.t === 'snapshot')?.tanks.every(p => p.id !== welcome.id));
  guest.ws.send(JSON.stringify({ t: 'ping', ts: 90 }));
  await until(() => guest.received.find(m => m.t === 'pong' && m.ts === 90));
  guest.ws.close();
});

test('snapshot compression is negotiated and preserves the same public wire state', async t => {
  const { base } = await launch(t);
  const encoded = new WebSocket(base.replace('http:', 'ws:') + '/ws', { origin: ORIGIN });
  const { gunzipSync } = await import('node:zlib');
  let jsonWelcome, compressed;
  encoded.on('message', (frame, binary) => {
    if (binary) compressed = JSON.parse(gunzipSync(frame).toString());
    else {
      const m = JSON.parse(frame.toString());
      if (m.t === 'welcome') jsonWelcome = m;
    }
  });
  await until(() => jsonWelcome);
  encoded.send(JSON.stringify({ t: 'features', gzipSnapshots: true }));
  await until(() => compressed);
  assert.equal(compressed.t, 'snapshot');
  assert.ok(compressed.tanks.some(p => p.id === jsonWelcome.id));
  encoded.close();
});
