import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { WebSocket } from 'ws';
import { createApp } from '../server/app.mjs';
import { requestIp } from '../server/http.mjs';

const ORIGIN = 'https://arena.example.test';

test('direct requests use the socket address, not the forwarding header', () => {
  const req = { socket: { remoteAddress: '192.0.2.10' }, headers: { 'x-forwarded-for': '198.51.100.20' } };
  assert.equal(requestIp(req, false), '192.0.2.10');
});

test('the trusted ALB append contract uses the final hop for both IP families', () => {
  const req = { socket: { remoteAddress: '192.0.2.10' }, headers: {} };
  for (const address of ['198.51.100.20', '2001:db8::20']) {
    req.headers['x-forwarded-for'] = `203.0.113.30, ${address}`;
    assert.equal(requestIp(req, true), address);
  }
});

async function launch(t, { getSession, maxPlayers }) {
  const config = { botCount: 4 };
  const calls = { validate: 0, save: 0, configure: 0 };
  const arena = {
    config,
    world: {},
    addPlayer() {},
    removePlayer() {},
    input() {},
    step() {},
    drainEvents() { return []; },
    snapshot() { return { tanks: [] }; },
    validateConfig(patch) { calls.validate++; return { ...config, ...patch }; },
    configure(patch) { calls.configure++; Object.assign(config, patch); },
  };
  const identity = {
    getSession,
    async loadConfig() { return null; },
    async saveConfig(settings, revision) { calls.save++; return { settings, revision: revision + 1 }; },
    async addCareer() {},
  };
  const app = await createApp({ arena, identity, origin: ORIGIN, maxPlayers, log: { info() {}, error() {} } });
  const clients = new Set();
  t.after(async () => {
    for (const client of clients) client.terminate();
    await app.close();
  });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  const host = `127.0.0.1:${app.server.address().port}`;
  return {
    calls,
    adminUrl: `http://${host}/api/admin/config`,
    connect(headers) {
      const client = new WebSocket(`ws://${host}/ws`, { origin: ORIGIN, headers, handshakeTimeout: 4000 });
      clients.add(client);
      client.on('error', () => {});
      client.once('close', () => clients.delete(client));
      return client;
    },
  };
}

test('admin reads and writes fail closed during a verifier outage and reads recover', async t => {
  let available = false;
  const detail = 'fixture verifier unavailable';
  const { adminUrl, calls } = await launch(t, {
    async getSession() {
      if (!available) throw new Error(detail);
      return { subject: 'fixture-operator', admin: true };
    },
  });
  const headers = { cookie: 'fixture=operator', origin: ORIGIN };
  for (const options of [
    { headers },
    {
      method: 'PUT',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ configRevision: 0, settings: { botCount: 2 } }),
    },
  ]) {
    const res = await fetch(adminUrl, { ...options, redirect: 'error', signal: AbortSignal.timeout(3000) });
    assert.ok(res.status >= 500 && res.status < 600);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    const { error, ...data } = await res.json();
    assert.equal(typeof error, 'string');
    assert.ok(!error.includes(detail));
    assert.deepEqual(data, {});
  }
  assert.deepEqual(calls, { validate: 0, save: 0, configure: 0 });

  available = true;
  const res = await fetch(adminUrl, { headers, redirect: 'error', signal: AbortSignal.timeout(3000) });
  assert.equal(res.status, 200);
  const { settings, configRevision } = await res.json();
  assert.deepEqual(settings, { botCount: 4 });
  assert.equal(configRevision, 0);
});

test('an in-flight upgrade reserves arena capacity and closing the admitted client frees it', async t => {
  const started = Promise.withResolvers();
  const verification = Promise.withResolvers();
  const { connect } = await launch(t, {
    maxPlayers: 1,
    getSession() {
      started.resolve();
      return verification.promise;
    },
  });
  const signal = AbortSignal.timeout(4500);
  const admitted = connect({ cookie: 'fixture=player' });
  const opened = once(admitted, 'open', { signal });
  // Keep cleanup safe even if admission fails before the fixture is resolved.
  opened.catch(() => {});
  try {
    await Promise.race([started.promise, opened.then(() => assert.fail('Admission skipped session verification'))]);
    const extra = connect();
    const [, response] = await once(extra, 'unexpected-response', { signal });
    response.resume();
    extra.terminate();
    assert.equal(response.statusCode, 503);

    verification.resolve(null);
    await opened;
    const closed = once(admitted, 'close', { signal });
    admitted.close();
    await closed;

    await once(connect(), 'open', { signal });
  } finally {
    verification.resolve(null);
  }
});
