'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {makeRooms} = require('./rooms');

function setup() {
  const pilot = 'a'.repeat(64);
  const stored = new Map();
  let clock = 100;
  const handler = makeRooms({createKey: pilot, now: () => clock, store: {
    async read(id) { return structuredClone(stored.get(id)); },
    async replace(room, rev) {
      if ((stored.get(room.id)?.revision ?? null) !== rev) return false;
      stored.set(room.id, structuredClone(room));
      return true;
    },
  }});
  const call = async (seat, path, {method = 'POST', body = '{}', key} = {}) => {
    const response = await handler({rawPath: '/api/rooms' + path, body, headers: {
      'content-type': 'application/json', ...(seat ? {authorization: 'Bearer ' + seat.repeat(64)} : {}),
      ...(key ? {'x-game-night-pilot-key': key} : {}),
    }, requestContext: {http: {method}}});
    assert.equal(response.headers['cache-control'], 'no-store');
    return {status: response.statusCode, body: JSON.parse(response.body)};
  };
  const create = async () => {
    const response = await call('1', '', {key: pilot});
    assert.equal(response.status, 201);
    assert.equal(response.body.isHost, true);
    return '/' + response.body.id;
  };
  return {call, create, advance: seconds => { clock += seconds; }};
}

test('four isolated credentials join, recover, lock concurrent picks, and reveal one shared turn', async () => {
  const {call, create} = setup();
  const path = await create();
  assert.equal((await call('1', path + '/start')).status, 409);
  const joined = await Promise.all(['2', '3', '4'].map(seat => call(seat, path + '/join')));
  assert.deepEqual(joined.map(r => r.status), [200, 200, 200]);
  assert.equal(new Set(joined.map(r => r.body.you)).size, 3);
  assert.equal((await call('5', path + '/join')).status, 409);
  assert.equal((await call('2', path + '/join')).body.you, joined[0].body.you);
  assert.equal((await call('2', path + '/start')).status, 403);
  assert.equal((await call('1', path + '/start')).body.stage, 'picking');
  assert.equal((await call('1', path + '/reveal')).status, 409);
  const picked = await Promise.all(['1', '2', '3', '4'].map((seat, i) =>
    call(seat, path + '/pick', {body: JSON.stringify({pick: i % 3 + 1})})));
  assert.deepEqual(picked.map(r => r.status), [200, 200, 200, 200]);
  for (const seat of ['1', '2', '3', '4']) {
    const state = await call(seat, path, {method: 'GET'});
    assert.equal(state.body.picked, true);
    assert.equal(state.body.players.length, 4);
    assert.ok(state.body.players.every(p => p.picked && !Object.hasOwn(p, 'pick')));
    assert.ok(!JSON.stringify(state.body).includes('player":'));
  }
  assert.equal((await call('2', path + '/pick', {body: '{"pick":2}'})).status, 200);
  assert.equal((await call('2', path + '/pick', {body: '{"pick":1}'})).status, 409);
  assert.equal((await call('2', path + '/reveal')).status, 403);
  const reveal = await call('1', path + '/reveal');
  assert.equal(reveal.body.stage, 'revealed');
  assert.deepEqual(reveal.body.players.map(p => p.pick).sort(), [1, 1, 2, 3]);
  for (const seat of ['2', '3', '4']) {
    const state = await call(seat, path, {method: 'GET'});
    assert.equal(state.body.revision, reveal.body.revision);
    assert.deepEqual(state.body.players, reveal.body.players);
  }
});

test('creation gate, input limits, membership checks, and immediate expiry', async () => {
  const {call, create, advance} = setup();
  assert.equal((await call('1', '')).status, 403);
  assert.equal((await call('1', '', {key: 'b'.repeat(64)})).status, 403);
  const path = await create();
  assert.equal((await call(null, path, {method: 'GET'})).status, 401);
  assert.equal((await call('2', path, {method: 'GET'})).status, 403);
  assert.equal((await call('2', path + '/join', {body: '{"host":true}'})).status, 400);
  assert.equal((await call('2', path + '/pick', {body: '{"pick":4}'})).status, 400);
  assert.equal((await call('2', path + '/join', {body: ' '.repeat(257)})).status, 400);
  assert.equal((await call('2', path + '/join', {body: 'null'})).status, 400);
  advance(7200);
  assert.equal((await call('1', path, {method: 'GET'})).status, 404);
  assert.equal((await call('2', path + '/join')).status, 404);
});
