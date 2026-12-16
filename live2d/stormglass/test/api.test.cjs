'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createStormglassHandler } = require('../api.cjs');
const { createMemoryStore } = require('../../world/store.cjs');

const origin = 'https://test.example';
const spawn = { x: 300, y: 385 };
const masts = {
  west: { x: 146, y: 344 },
  north: { x: 300, y: 107 },
  east: { x: 458, y: 359 },
};
const sparks = [
  { x: 300, y: 239, radius: 31 },
  { x: 200, y: 195, radius: 31 },
  { x: 420, y: 224, radius: 31 },
];
const stepMs = 200;
const stepDistance = 245 * stepMs / 1_000;
const epsilon = 1e-6;
const playAgain = { action: 'play_again' };
const timeout = { timeout: 5_000 };

function player(snapshot, id = snapshot.self.id) {
  const found = snapshot.players.find((p) => p.id === id);
  assert.ok(found, `missing public player ${id}`);
  return found;
}

function position(snapshot) {
  const { x, y } = player(snapshot);
  return { x, y };
}

function harness(store = createMemoryStore()) {
  let now = 1_700_000_000_000;
  const handler = createStormglassHandler({
    store,
    origin,
    clock: () => now,
    sleep: async () => {},
  });
  const advance = (ms) => { now += ms; };

  async function request(route, { cookie, data, headers = {} } = {}) {
    const response = await handler({
      rawPath: `/api/play/${route}`,
      requestContext: { http: { method: route === 'state' ? 'GET' : 'POST' } },
      headers: { origin, 'content-type': 'application/json', ...headers },
      cookies: cookie ? [cookie] : undefined,
      body: data === undefined ? undefined : JSON.stringify(data),
    });
    return { ...response, data: JSON.parse(response.body) };
  }

  function snapshot(response, inputResult) {
    assert.equal(response.statusCode, 200, response.body);
    const { data } = response;
    assert.deepEqual(Object.keys(data).sort(), [
      'revision', 'serverTime', 'players', 'self', ...(inputResult ? ['inputResult'] : []),
    ].sort());
    assert.equal(data.inputResult, inputResult);
    assert.equal(data.serverTime, now);
    assert.ok(Number.isSafeInteger(data.revision) && data.revision >= 0);
    assert.deepEqual(Object.keys(data.self).sort(), [
      'bankedLight', 'carrying', 'id', 'lastAction', 'lastSeq', 'litMastIds', 'peerOpportunity', 'personalSpark',
    ]);
    for (const p of data.players) {
      assert.deepEqual(Object.keys(p).sort(), ['id', 'label', 'x', 'y']);
    }
    player(data);
    return data;
  }

  async function read(guest) {
    guest.snapshot = snapshot(await request('state', { cookie: guest.cookie }));
    return guest.snapshot;
  }

  async function join({ admit = true } = {}) {
    const response = await request('join', { data: {} });
    const initial = snapshot(response);
    assert.ok(response.cookies?.[0], 'join did not issue a guest cookie');
    const cookie = response.cookies[0].split(';')[0];
    assert.ok(!response.body.includes(cookie.slice(cookie.indexOf('=') + 1)), 'cookie exposed in JSON');
    const guest = { cookie, snapshot: initial };
    if (admit) await read(guest);
    return guest;
  }

  async function commit(guest, input, ms = stepMs) {
    advance(ms);
    const data = { seq: guest.snapshot.self.lastSeq + 1, ...input };
    const result = snapshot(await request('input', { cookie: guest.cookie, data }), 'committed');
    assert.equal(result.self.lastSeq, data.seq);
    assert.ok(result.revision > guest.snapshot.revision);
    assert.equal(result.self.id, guest.snapshot.self.id);
    guest.snapshot = result;
    guest.lastInput = data;
    return result;
  }

  async function replay(guest, data) {
    const before = await read(guest);
    const { inputResult, ...result } = snapshot(await request('input', { cookie: guest.cookie, data }), 'replay');
    assert.deepEqual(result, before, 'replay must return the current snapshot, not an old receipt');
    assert.deepEqual(await read(guest), before, 'replay must not change persisted state');
  }

  return { advance, request, read, join, commit, replay, now: () => now };
}

const error = (response) => [response.statusCode, response.data.error];
const distanceTo = (snapshot, target) => {
  const { x, y } = position(snapshot);
  return Math.hypot(target.x - x, target.y - y);
};

// Drive with ordinary inputs, never seeding a position or touching the room store.
async function walk(h, guest, target, done = (s) => distanceTo(s, target) < epsilon) {
  for (let i = 0; i < 16 && !done(guest.snapshot); i++) {
    const { x, y } = position(guest.snapshot);
    const distance = distanceTo(guest.snapshot, target);
    assert.ok(distance >= epsilon, `reached (${target.x}, ${target.y}) without expected transition`);
    const divisor = Math.max(distance, stepDistance);
    await h.commit(guest, { dx: (target.x - x) / divisor, dy: (target.y - y) / divisor });
  }
  assert.ok(done(guest.snapshot), `did not reach (${target.x}, ${target.y}) within 16 inputs`);
  return guest.snapshot;
}

async function pickup(h, guest, index, target = sparks[index]) {
  assert.equal(guest.snapshot.self.carrying, false);
  assert.deepEqual(guest.snapshot.self.personalSpark, sparks[index]);
  const { self } = await walk(h, guest, target, (s) => s.self.carrying);
  assert.equal(self.personalSpark, null);
  assert.deepEqual(self.lastAction, { seq: self.lastSeq, type: 'pickup' });
}

function assertBank(self, before, mastId, points) {
  assert.equal(self.carrying, false);
  assert.equal(self.bankedLight, before.bankedLight + points);
  assert.deepEqual([...self.litMastIds].sort(), [...before.litMastIds, mastId].sort());
  assert.deepEqual(self.lastAction, { seq: self.lastSeq, type: 'bank', mastId, points });
}

async function bank(h, guest, mastId, points, target = masts[mastId]) {
  const before = guest.snapshot.self;
  assert.equal(before.carrying, true);
  const result = await walk(h, guest, target, (s) => !s.self.carrying);
  assertBank(result.self, before, mastId, points);
  return result.serverTime;
}

const opportunity = (mastId, bankTime) => ({ mastId, expiresAt: bankTime + 25_000 });

async function readNewOpportunity(h, guest, expected) {
  const snapshot = await h.read(guest);
  const { peerOpportunity } = snapshot.self;
  assert.deepEqual(peerOpportunity, expected);
  assert.ok(peerOpportunity.expiresAt - snapshot.serverTime >= 10_000, 'new offer must leave at least 10 seconds');
  return snapshot;
}

test('same-origin inputs use the 80 ms minimum, normalized speed, 200 ms cap and arena bounds', timeout, async () => {
  const h = harness();
  assert.deepEqual(error(await h.request('join', {
    data: {}, headers: { origin: 'https://other.example' },
  })), [403, 'origin_forbidden']);
  const guest = await h.join();
  assert.deepEqual(position(guest.snapshot), spawn);

  const move = { dx: 1, dy: 1 };
  h.advance(79);
  assert.deepEqual(error(await h.request('input', {
    cookie: guest.cookie, data: { seq: 1, ...move },
  })), [429, 'input_rate_limited']);
  await h.commit(guest, move, 1);
  const first = position(guest.snapshot);
  const diagonal = 245 * 0.08 / Math.SQRT2;
  assert.ok(Math.abs(first.x - spawn.x - diagonal) < epsilon);
  assert.ok(Math.abs(first.y - spawn.y - diagonal) < epsilon);
  await h.commit(guest, { dx: 1, dy: 0 }, 2_000);
  const second = position(guest.snapshot);
  assert.ok(Math.abs(second.x - first.x - 49) < epsilon);
  assert.equal(second.y, first.y);

  for (const [corner, direction] of [
    [{ x: 32, y: 36 }, { dx: -1, dy: -1 }],
    [{ x: 568, y: 504 }, { dx: 1, dy: 1 }],
  ]) {
    await walk(h, guest, corner);
    await h.commit(guest, direction);
    assert.deepEqual(position(guest.snapshot), corner);
  }
});

test('a solo guest refuses an early reset, completes all three masts, and starts a fresh chart', timeout, async () => {
  const h = harness();
  const guest = await h.join();
  const identity = player(guest.snapshot);
  assert.deepEqual(guest.snapshot.players, [identity]);
  assert.deepEqual(guest.snapshot.self, {
    id: identity.id, carrying: false, personalSpark: sparks[0], litMastIds: [],
    bankedLight: 0, lastSeq: 0, peerOpportunity: null, lastAction: null,
  });
  h.advance(stepMs);
  const initial = await h.read(guest);
  assert.deepEqual(error(await h.request('input', {
    cookie: guest.cookie, data: { seq: 1, ...playAgain },
  })), [409, 'chart_incomplete']);
  assert.deepEqual(await h.read(guest), initial);

  await walk(h, guest, { x: 300, y: 271 }); // 32 px from the spark.
  assert.equal(guest.snapshot.self.carrying, false);
  await pickup(h, guest, 0, { x: 300, y: 269 }); // 30 px away.
  await walk(h, guest, { x: 180, y: 344 }); // 34 px from west.
  assert.equal(guest.snapshot.self.carrying, true);
  await bank(h, guest, 'west', 1, { x: 178, y: 344 }); // 32 px away.

  await pickup(h, guest, 1);
  const receipt = guest.snapshot.self.lastAction;
  await walk(h, guest, masts.west);
  assert.equal(guest.snapshot.self.carrying, true, 'an already-lit mast must not take cargo');
  assert.equal(guest.snapshot.self.bankedLight, 1);
  assert.deepEqual(guest.snapshot.self.lastAction, receipt);
  await bank(h, guest, 'north', 1);
  await pickup(h, guest, 2);
  await bank(h, guest, 'east', 1);
  assert.equal(guest.snapshot.self.personalSpark, null);
  assert.equal(guest.snapshot.self.peerOpportunity, null);

  const reset = await h.commit(guest, playAgain);
  const resetInput = guest.lastInput;
  assert.deepEqual(reset.players, [identity]);
  assert.deepEqual(reset.self, {
    id: identity.id, carrying: false, personalSpark: sparks[0], litMastIds: [],
    bankedLight: 3, lastSeq: resetInput.seq, peerOpportunity: null,
    lastAction: { seq: resetInput.seq, type: 'play_again' },
  });
  await pickup(h, guest, 0);
  await bank(h, guest, 'west', 1);
  assert.equal(guest.snapshot.self.bankedLight, 4);
  await h.replay(guest, resetInput);
});

test('peers bank reciprocally; offers match dark masts, replace, expire, and stay private', timeout, async () => {
  const h = harness();
  const alice = await h.join();
  const bob = await h.join();
  const aliceId = alice.snapshot.self.id;
  const bobId = bob.snapshot.self.id;
  assert.notEqual(aliceId, bobId);

  await pickup(h, alice, 0);
  const west = await bank(h, alice, 'west', 1);
  const firstBankInput = alice.lastInput;
  const aliceAfterWest = alice.snapshot.self;
  const firstOffer = opportunity('north', west);
  const b = await readNewOpportunity(h, bob, firstOffer);
  assert.deepEqual(player(b, aliceId), player(alice.snapshot));
  assert.deepEqual(b.self, {
    id: bobId, carrying: false, personalSpark: sparks[0], litMastIds: [],
    bankedLight: 0, lastSeq: 0, peerOpportunity: firstOffer, lastAction: null,
  });
  assert.equal(aliceAfterWest.peerOpportunity, null);

  await pickup(h, bob, 0);
  await walk(h, bob, { x: 300, y: 141 }); // Just outside north.
  const beforeNorth = bob.snapshot.self;
  assert.equal(beforeNorth.carrying, true);
  assert.deepEqual(beforeNorth.peerOpportunity, firstOffer);
  h.advance(firstOffer.expiresAt - h.now() - 1);
  await h.read(alice); // Keep her visible so Bob can offer back to her.
  const north = await h.commit(bob, { dx: 0, dy: -1 }, 0);
  assert.equal(north.serverTime, firstOffer.expiresAt - 1);
  assertBank(north.self, beforeNorth, 'north', 2);
  assert.equal(north.self.peerOpportunity, null);
  const eastOffer = opportunity('east', north.serverTime);
  const a = await readNewOpportunity(h, alice, eastOffer);
  assert.deepEqual(a.self, { ...aliceAfterWest, peerOpportunity: eastOffer });
  assert.deepEqual(player(alice.snapshot, bobId), player(bob.snapshot));

  await pickup(h, alice, 1);
  const east = await bank(h, alice, 'east', 2);
  assert.equal(alice.snapshot.self.peerOpportunity, null);
  const original = opportunity('west', east);
  await readNewOpportunity(h, bob, original);
  await h.replay(alice, firstBankInput);
  assert.deepEqual((await h.read(bob)).self.peerOpportunity, original);

  await pickup(h, bob, 1);
  const unmatched = await bank(h, bob, 'east', 1);
  assert.deepEqual(bob.snapshot.self.peerOpportunity, original, 'nonmatching bank must not consume the offer');
  await readNewOpportunity(h, alice, opportunity('north', unmatched));
  await pickup(h, alice, 2);
  // Bob's east mast is already lit, so the replacement skips it.
  const replacement = opportunity('west', await bank(h, alice, 'north', 2));
  assert.ok(replacement.expiresAt > original.expiresAt);
  await readNewOpportunity(h, bob, replacement);

  await pickup(h, bob, 2);
  await walk(h, bob, { x: 180, y: 344 });
  assert.deepEqual(bob.snapshot.self.peerOpportunity, replacement);
  const before = bob.snapshot.self;
  assert.equal(before.carrying, true);
  // No GET at expiry: the scoring transition itself must enforce the deadline.
  const atExpiry = await h.commit(bob, { dx: -1, dy: 0 }, replacement.expiresAt - h.now());
  assert.equal(atExpiry.serverTime, replacement.expiresAt);
  assertBank(atExpiry.self, before, 'west', 1);
  assert.equal(atExpiry.self.peerOpportunity, null);
});

test('one visible admitted guest receives the offer; an unopened or no-longer-visible guest does not', timeout, async () => {
  const h = harness();
  const banker = await h.join();
  const stale = await h.join();
  h.advance(16_000);
  await h.read(banker);
  const unopened = await h.join({ admit: false });

  await pickup(h, banker, 0);
  await bank(h, banker, 'west', 1);
  assert.deepEqual(banker.snapshot.players, [player(banker.snapshot)]);
  assert.equal((await h.read(stale)).self.peerOpportunity, null);
  assert.equal((await h.read(unopened)).self.peerOpportunity, null);

  const visible = [stale, unopened];
  await pickup(h, banker, 1);
  const north = await bank(h, banker, 'north', 1);
  assert.deepEqual(
    banker.snapshot.players.map(({ id }) => id).sort(),
    [banker, ...visible].map((guest) => guest.snapshot.self.id).sort(),
  );
  const offers = [];
  for (const guest of visible) offers.push((await h.read(guest)).self.peerOpportunity);
  assert.equal(offers.filter((offer) => offer === null).length, 1);
  assert.deepEqual(offers.filter(Boolean), [opportunity('east', north)]);
});

test('the same cookie recovers a lost bank response late, and replay cannot reapply the bank', timeout, async () => {
  const h = harness();
  const guest = await h.join();
  await pickup(h, guest, 0);
  await walk(h, guest, { x: 180, y: 344 });
  const before = guest.snapshot.self;
  const lostInput = { seq: before.lastSeq + 1, dx: -1, dy: 0 };
  h.advance(stepMs);
  // The server answers, but the client never adopts this snapshot.
  assert.equal((await h.request('input', { cookie: guest.cookie, data: lostInput })).statusCode, 200);
  h.advance(26_000);
  const recovered = await h.read(guest);
  assert.equal(recovered.self.id, before.id);
  assert.equal(recovered.self.lastSeq, lostInput.seq);
  assertBank(recovered.self, before, 'west', 1);
  await h.replay(guest, { ...lostInput, dx: 1 });

  await pickup(h, guest, 1);
  await h.replay(guest, lostInput);
  assert.equal(guest.snapshot.self.carrying, true);
  assert.equal(guest.snapshot.self.bankedLight, 1);
});

test('an unchanged read can precede a late bank, and fresh same-sequence intent cannot add a second effect', timeout, async () => {
  const memory = createMemoryStore();
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  let holdNextWrite = false;
  const h = harness({
    read: () => memory.read(),
    async compareAndSet(expected, next) {
      if (holdNextWrite) {
        holdNextWrite = false;
        entered.resolve();
        await release.promise;
      }
      return memory.compareAndSet(expected, next);
    },
  });
  const guest = await h.join();
  await pickup(h, guest, 0);
  await walk(h, guest, { x: 180, y: 344 });
  const before = guest.snapshot.self;
  h.advance(stepMs);
  holdNextWrite = true;
  const seq = before.lastSeq + 1;
  const original = h.request('input', { cookie: guest.cookie, data: { seq, dx: -1, dy: 0 } });
  try {
    await entered.promise;
    assert.deepEqual((await h.read(guest)).self, before);
  } finally {
    release.resolve();
  }
  assert.equal((await original).data.inputResult, 'committed');
  const fresh = await h.request('input', { cookie: guest.cookie, data: { seq, dx: 1, dy: 0 } });
  assert.equal(fresh.data.inputResult, 'replay');
  assertBank(fresh.data.self, before, 'west', 1);
  assert.deepEqual((await h.read(guest)).self, fresh.data.self);
});
