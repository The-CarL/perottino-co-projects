'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createPlayHandler } = require('../api.cjs');
const { createMemoryStore } = require('../store.cjs');

const origin = 'https://test.example';
function harness(store = createMemoryStore()) {
  let now = 1_700_000_000_000;
  const play = createPlayHandler({ store, origin, clock: () => now, sleep: async () => {} });
  const advance = (ms) => { now += ms; };
  async function request(route, { data, cookie, headers = {}, rawQueryString, method, ...rest } = {}) {
    const result = await play({
      rawPath: `/api/play/${route}`, rawQueryString,
      requestContext: { http: { method: method ?? (route === 'state' ? 'GET' : 'POST') } },
      headers: { origin, 'content-type': 'application/json', ...headers },
      cookies: cookie ? [cookie] : undefined,
      body: data === undefined ? undefined : JSON.stringify(data), ...rest,
    });
    return { ...result, data: JSON.parse(result.body), cookie: result.cookies?.[0].split(';')[0] };
  }
  return { request, advance, store };
}

const code = (r) => [r.statusCode, r.data.error];

test('origin/shape validation happens without touching Dynamo; targeted cookie is never exposed in JSON', async () => {
  const { request } = harness({
    async read() { assert.fail('invalid request reached store'); },
    async compareAndSet() { assert.fail('invalid request reached store'); },
  });
  assert.deepEqual(code(await request('join', { headers: { origin: 'https://sibling.example' } })), [403, 'origin_forbidden']);
  assert.deepEqual(code(await request('join', { headers: { origin: undefined } })), [403, 'origin_forbidden']);
  assert.deepEqual(code(await request('state', { headers: { 'sec-fetch-site': 'cross-site' } })), [403, 'origin_forbidden']);
  assert.deepEqual(code(await request('state')), [401, 'session_required']);
  assert.deepEqual(code(await request('state', { cookie: '__Host-lantern-guest=not-issued' })), [401, 'session_ended']);
  assert.deepEqual(code(await request('state', { rawQueryString: 'since=1&since=2' })), [400, 'invalid_query']);
  assert.deepEqual(code(await request('state', { rawQueryString: 'since=9007199254740992' })), [400, 'invalid_query']);
  assert.deepEqual(code(await request('join', { data: { name: 'non-generated' } })), [400, 'invalid_body']);
  assert.deepEqual(code(await request('input', { data: { seq: 1, dx: 0, dy: 1, amount: 2 } })), [400, 'invalid_body']);
  assert.deepEqual(code(await request('input', { data: { seq: 1, dx: 0, dy: '1' } })), [400, 'invalid_body']);
  assert.deepEqual(code(await request('input', { data: { seq: 1, dx: 6, dy: 0 } })), [400, 'invalid_body']);
  assert.deepEqual(code(await request('input', { data: { seq: 1e20, dx: 0, dy: 0 } })), [400, 'invalid_body']);
  assert.deepEqual(code(await request('input', { body: '{"seq":1,"dx":1e5,"dy":0}' })), [400, 'invalid_body']);
  assert.deepEqual(code(await request('join', { body: ' '.repeat(255) + '{}', isBase64Encoded: false })), [400, 'invalid_body']);
  assert.deepEqual(code(await request('join', { body: 'e30=garbage!', isBase64Encoded: true })), [400, 'invalid_body']);
  assert.deepEqual(code(await request('join', { method: 'OPTIONS' })), [405, 'method_not_allowed']);
  assert.deepEqual(code(await request('unknown')), [404, 'not_found']);
  const valid = await harness().request('join', { data: {} });
  assert.equal(valid.statusCode, 200);
  assert.match(valid.cookies[0], /^__Host-lantern-guest=[\w-]{43}; Path=\/; Max-Age=3600; Secure; HttpOnly; SameSite=Strict$/);
  assert.equal(valid.body.includes(valid.cookie.split('=')[1]), false);
  assert.equal(valid.headers['access-control-allow-origin'], undefined);
  assert.match(valid.headers['cache-control'], /no-store/);
});

test('movement is server-time capped including a diagonal; replays and gaps do not advance sequence or move', async () => {
  const { request, advance } = harness();
  const { cookie } = await request('join');
  assert.deepEqual(code(await request('input', { cookie, data: { seq: 1, dx: 1, dy: 1 } })), [429, 'input_rate_limited']);
  advance(10_000);
  const gap = await request('input', { cookie, data: { seq: 2, dx: 1, dy: 1 } });
  assert.equal(gap.statusCode, 409);
  assert.deepEqual(gap.data, { error: 'sequence_gap', lastSeq: 0 });
  const move = await request('input', { cookie, data: { seq: 1, dx: 1, dy: 1 } });
  assert.equal(move.statusCode, 200);
  assert.equal(move.data.self.lastSeq, 1);
  const [{ x, y }] = move.data.players;
  assert.ok(Math.abs(Math.hypot(x - 400, y - 328) - 49) < 1e-9);
  advance(100);
  const replay = await request('input', { cookie, data: { seq: 1, dx: -1, dy: -1 } });
  assert.equal(replay.data.revision, move.data.revision);
  assert.deepEqual(replay.data.players, move.data.players);
  assert.equal(replay.data.self.lastSeq, 1);
});

test('join admission and retention are bounded, and unopened cookies never become public ghosts', async () => {
  const { request, advance, store } = harness();
  const lead = await request('join');
  const leadCookie = lead.cookie;
  await request('state', { cookie: leadCookie });
  const fresh = await request('join');
  assert.equal(fresh.statusCode, 200);
  assert.equal((await request('state', { cookie: leadCookie })).data.players.length, 1);
  assert.equal((await request('join')).statusCode, 200);
  assert.deepEqual(code(await request('join')), [429, 'join_rate_limited']);
  for (let i = 3; i < 16; i += 1) {
    if (i % 3 === 0) advance(1_000);
    assert.equal((await request('join')).statusCode, 200);
  }
  assert.equal((await store.read()).players.length, 16);
  assert.deepEqual(code(await request('join')), [503, 'room_full']);
  advance(15_000);
  assert.deepEqual(code(await request('state', { cookie: fresh.cookie })), [401, 'session_ended']);
  const leadAgain = await request('state', { cookie: leadCookie });
  assert.deepEqual(leadAgain.data.self, lead.data.self);
  assert.equal((await store.read()).players.length, 1);
  assert.equal(leadAgain.data.events.length, 0);
  assert.equal((await request('join')).statusCode, 200);
});

test('successful heartbeats do not extend 1h hard session expiry; a deliberate new join can replace an expired cookie', async () => {
  const { request, advance } = harness();
  const original = await request('join');
  const { cookie } = original;
  await request('state', { cookie });
  for (let i = 0; i < 14; i += 1) {
    advance(250_000);
    const resumed = await request('state', { cookie });
    assert.equal(resumed.statusCode, 200);
    assert.equal(resumed.data.self.id, original.data.self.id);
  }
  advance(100_000);
  assert.deepEqual(code(await request('state', { cookie })), [401, 'session_ended']);
  const replacement = await request('join', { cookie });
  assert.equal(replacement.statusCode, 200);
  assert.notEqual(replacement.data.self.id, original.data.self.id);
  assert.notEqual(replacement.cookie, cookie);
});

test('definitive CAS loss is bounded; a store timeout is not retried in the mutation handler', async () => {
  let reads = 0;
  let writes = 0;
  const store = {
    async read() { reads++; return null; },
    async compareAndSet() { writes++; return false; },
  };
  const { request } = harness(store);
  assert.deepEqual(code(await request('join')), [503, 'room_busy']);
  assert.equal(reads, 3);
  assert.equal(writes, 3);
  store.compareAndSet = async () => { writes++; throw new Error('internal detail'); };
  const timeout = await request('join');
  assert.deepEqual(code(timeout), [503, 'temporarily_unavailable']);
  assert.equal(reads, 4);
  assert.equal(writes, 4);
  assert.equal(timeout.body.includes('internal detail'), false);
  assert.equal(timeout.cookie, undefined);
});
