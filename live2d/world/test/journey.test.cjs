'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createPlayHandler } = require('../api.cjs');
const { createMemoryStore } = require('../store.cjs');
const { GEOMETRY } = require('../world.cjs');

const origin = 'https://garden.example';
const stepMs = 125;
const ownAvatar = (view) => view.players.find(({ id }) => id === view.self.id);
const patch = (view, id) => view.patches.find((p) => p.id === id);
const boostPatches = (view) => view.patches.filter(({ boostUntil }) => boostUntil !== null).map(({ id }) => id);

function harness() {
  let now = 1_700_000_000_000;
  let conflicts = 0;
  let loseBankResponseFor = null;
  const backing = createMemoryStore();
  const store = {
    read: backing.read,
    async compareAndSet(revision, next) {
      const won = await backing.compareAndSet(revision, next);
      if (!won) conflicts++;
      if (won && loseBankResponseFor && next.events.some((event) => event.playerId === loseBankResponseFor &&
          event.type === 'bank' && event.revision === next.revision)) {
        loseBankResponseFor = null;
        throw new Error('simulated lost Dynamo response after a committed bank');
      }
      return won;
    },
  };
  const createHandler = () => createPlayHandler({ origin, store, clock: () => now, sleep: async () => {} });
  let play = createHandler();
  const advance = (elapsed) => { now += elapsed; };

  async function send(path, guest, body) {
    const result = await play({
      rawPath: `/api/play/${path}`, rawQueryString: path === 'state' ? `since=${guest.view?.revision ?? 0}` : '',
      requestContext: { http: { method: path === 'state' ? 'GET' : 'POST' } },
      headers: { 'content-type': 'application/json', origin }, cookies: guest.cookie ? [guest.cookie] : [],
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = JSON.parse(result.body);
    if (result.cookies) guest.cookie = result.cookies[0].split(';')[0];
    if (result.statusCode === 200) guest.view = data;
    return { status: result.statusCode, data };
  }

  async function state(guest) {
    const result = await send('state', guest);
    assert.equal(result.status, 200, JSON.stringify(result.data));
    return result.data;
  }

  async function join() {
    const guest = {};
    const result = await send('join', guest, {});
    assert.equal(result.status, 200, JSON.stringify(result.data));
    await state(guest); // prove receipt and become visible to other keepers
    return guest;
  }

  function steering(guest, target) {
    const { x, y } = ownAvatar(guest.view);
    const len = Math.hypot(target.x - x, target.y - y);
    return { seq: guest.view.self.lastSeq + 1, dx: (target.x - x) / (len || 1), dy: (target.y - y) / (len || 1) };
  }

  async function travel(guest, target, isDone) {
    if (isDone(guest.view)) return guest.view;
    for (let i = 0; i < 24; i++) {
      advance(stepMs);
      const result = await send('input', guest, steering(guest, target));
      assert.equal(result.status, 200, JSON.stringify(result.data));
      if (isDone(guest.view)) return guest.view;
    }
    assert.fail('Keeper failed to reach the contact from the documented spawn/speed');
  }

  return {
    join, send, state, travel, steering, advance,
    contention: () => conflicts,
    changeHandler: () => { play = createHandler(); },
    clock: () => now,
    loseBankResponse: (publicId) => { loseBankResponseFor = publicId; },
  };
}

const carrying = (view) => ownAvatar(view).carryValue > 0;
const at = (landmark) => (view) => {
  const { x, y } = ownAvatar(view);
  return Math.hypot(landmark.x - x, landmark.y - y) <= landmark.radius;
};

test('three concurrent arrivals consume the two slots only once; an exact refill boundary restores each slot', async () => {
  const game = harness();
  const party = [await game.join(), await game.join(), await game.join()];
  assert.equal((await game.state(party[0])).players.length, 3);
  for (let i = 0; i < 16 && !party.every(({ view }) => at(GEOMETRY.west)(view)); i++) {
    game.advance(stepMs);
    const steps = await Promise.all(party.map((guest) => game.send('input', guest, game.steering(guest, GEOMETRY.west))));
    for (const step of steps) assert.equal(step.status, 200, JSON.stringify(step.data));
  }
  assert.ok(party.every(({ view }) => at(GEOMETRY.west)(view)));
  const settled = await game.state(party[0]);
  assert.equal(settled.players.filter((p) => p.carryValue === 1).length, 2);
  assert.equal(settled.players.filter((p) => p.carryValue === 0).length, 1);
  assert.equal(game.contention() > 0, true, 'simultaneous steps must exercise revision retry');
  assert.deepEqual(patch(settled, 'west').refillAt, [game.clock() + 1_000, game.clock() + 1_000]);
  assert.equal(patch(settled, 'west').readySlots, 0);
  game.advance(999);
  assert.equal(patch(await game.state(party[0]), 'west').readySlots, 0);
  game.advance(1);
  const refreshed = await game.state(party[0]);
  assert.equal(refreshed.revision, settled.revision);
  assert.equal(patch(refreshed, 'west').readySlots, 2);
  assert.deepEqual(patch(refreshed, 'west').refillAt, [null, null]);
});

test('opposite boost helps the other keeper in both directions; both pick up after a reading pause and only personal banks change scores', async () => {
  const game = harness();
  const a = await game.join();
  const b = await game.join();
  await game.travel(b, GEOMETRY.lantern, at(GEOMETRY.lantern));
  const soloPickup = await game.travel(a, GEOMETRY.west, carrying);
  assert.equal(ownAvatar(soloPickup).carryValue, 1);
  const aBank = await game.travel(a, GEOMETRY.lantern, (view) => view.self.bankedLight === 1);
  const eastUntil = patch(aBank, 'east').boostUntil;
  assert.equal(eastUntil, aBank.serverTime + 7_000);
  const bSeesEast = await game.state(b);
  assert.deepEqual(boostPatches(bSeesEast), ['east']);
  assert.equal(patch(bSeesEast, 'east').boostUntil, eastUntil);
  assert.equal(bSeesEast.self.bankedLight, 0);
  assert.deepEqual(Object.keys(bSeesEast.players.find((p) => p.id === aBank.self.id)).sort(),
    ['carryValue', 'id', 'label', 'x', 'y']);
  assert.deepEqual(bSeesEast.events.filter((event) => event.type === 'bank'), [{
    revision: aBank.revision, type: 'bank', playerId: aBank.self.id, label: ownAvatar(aBank).label,
    at: aBank.serverTime, patch: 'east',
  }]);

  game.advance(1_500);
  let started = game.clock();
  const boostedB = await game.travel(b, GEOMETRY.east, carrying);
  assert.ok(game.clock() - started <= 2_500);
  assert.ok(eastUntil - game.clock() >= 1_000);
  assert.equal(ownAvatar(boostedB).carryValue, 2);
  game.advance(eastUntil - game.clock());
  const afterExpiry = await game.state(b);
  assert.deepEqual(boostPatches(afterExpiry), []);
  assert.equal(ownAvatar(afterExpiry).carryValue, 2);
  const bBank = await game.travel(b, GEOMETRY.lantern, (view) => view.self.bankedLight === 2);
  const westUntil = patch(bBank, 'west').boostUntil;
  assert.equal(westUntil, bBank.serverTime + 7_000);
  const aSeesWest = await game.state(a);
  assert.deepEqual(boostPatches(aSeesWest), ['west']);
  assert.equal(patch(aSeesWest, 'west').boostUntil, westUntil);
  assert.equal(aSeesWest.self.bankedLight, 1);
  assert.equal(aSeesWest.events.find((event) => event.revision === bBank.revision).playerId, bBank.self.id);

  game.advance(1_500);
  started = game.clock();
  const boostedA = await game.travel(a, GEOMETRY.west, carrying);
  assert.ok(game.clock() - started <= 2_500);
  assert.ok(westUntil - game.clock() >= 1_000);
  assert.equal(ownAvatar(boostedA).carryValue, 2);
  const aAgain = await game.travel(a, GEOMETRY.lantern, (view) => view.self.bankedLight === 3);
  assert.ok(aAgain.serverTime < westUntil, 'bank flips the boost before the previous one expires');
  assert.deepEqual(boostPatches(aAgain), ['east']);
  const bAgain = await game.state(b);
  assert.deepEqual(boostPatches(bAgain), ['east']);
  assert.equal(bAgain.self.bankedLight, 2);
});

test('an offline keeper returns with the same cookie and 2-point cargo; a lost committed bank response cannot award twice', async () => {
  const game = harness();
  const observer = await game.join();
  const drop = await game.join();
  await game.travel(observer, GEOMETRY.west, carrying);
  await game.travel(observer, GEOMETRY.lantern, (view) => view.self.bankedLight === 1);
  const before = await game.travel(drop, GEOMETRY.east, carrying);
  assert.equal(before.self.bankedLight, 0);
  assert.equal(ownAvatar(before).carryValue, 2);
  const cookie = drop.cookie;
  game.advance(16_000);
  const invisible = await game.state(observer);
  assert.deepEqual(invisible.players.map((p) => p.id), [observer.view.self.id]);

  game.changeHandler();
  const replacement = { cookie };
  const resumed = await game.state(replacement);
  assert.deepEqual(resumed.self, before.self);
  assert.deepEqual(ownAvatar(resumed), ownAvatar(before));
  assert.equal(resumed.events.some((event) => event.type === 'join' && event.playerId === before.self.id), false);
  const visible = await game.state(observer);
  assert.equal(visible.players.filter((p) => p.id === before.self.id).length, 1);
  assert.equal(visible.players.length, 2);

  game.loseBankResponse(before.self.id);
  let lost;
  for (let i = 0; i < 24; i++) {
    const command = game.steering(replacement, GEOMETRY.lantern);
    game.advance(stepMs);
    const result = await game.send('input', replacement, command);
    if (result.status === 503) {
      assert.deepEqual(result.data, { error: 'temporarily_unavailable' });
      lost = command;
      break;
    }
    assert.equal(result.status, 200);
    assert.equal(result.data.self.bankedLight, 0);
  }
  assert.ok(lost, 'fixture lost the response to the authoritative bank');
  game.changeHandler();
  const reconciled = await game.state(replacement);
  assert.equal(reconciled.self.bankedLight, 2);
  assert.equal(reconciled.self.lastSeq, lost.seq);
  assert.equal(ownAvatar(reconciled).carryValue, 0);
  const repeated = await game.send('input', replacement, lost);
  assert.equal(repeated.status, 200);
  assert.equal(repeated.data.revision, reconciled.revision);
  assert.equal(repeated.data.self.bankedLight, 2);
  assert.equal(repeated.data.events.filter((event) => event.type === 'bank' && event.playerId === before.self.id).length, 1);
  assert.equal((await game.state(observer)).self.bankedLight, 1);
  game.advance(300_000);
  const ended = await game.send('state', replacement);
  assert.deepEqual(ended, { status: 401, data: { error: 'session_ended' } });
});
