import test from 'node:test';
import assert from 'node:assert/strict';
import { check, distance, frameStats, linked, need, recorder, safeError, touch, turn, until, world } from '../lib.mjs';

const tank = (id) => ({ id, x: 0, y: 0, aim: 0, hp: 100, alive: true, shots: 0, life: 0, frags: 0 });
const state = (self, actors = [tank('d'), tank('p')]) => ({ world: 'arena', tick: 3, connected: true, self, actors });

test('two independent guests need common arena, distinct actors, bilateral visibility and live connection', () => {
  assert.equal(linked(world(state('d')), world(state('p'))), true);
  assert.ok(!linked(state('d'), state('d')));
  assert.ok(!linked(state('d'), state('p', [tank('p')])));
  assert.ok(!linked(state('d'), { ...state('p'), world: 'isolated' }));
  assert.ok(!linked(state('d'), { ...state('p'), connected: false }));
  assert.ok(!linked(state(null), state('p')));
});

test('observer shape rejects duplicated actors, non-finite coordinates, and invented negative counts', () => {
  assert.equal(world(null), null);
  assert.throws(() => world(state('d', [tank('d'), tank('d')])), /invalid-observer-actor/);
  assert.throws(() => world(state('p', [{ ...tank('p'), x: NaN }])), /invalid-observer-actor/);
  assert.throws(() => world(state('p', [{ ...tank('p'), life: -1 }])), /invalid-observer-actor/);
});

test('angle wraps at ±π and movement uses Euclidean distance', () => {
  assert.ok(turn({ aim: Math.PI - 0.02 }, { aim: -Math.PI + 0.02 }) < 0.05);
  assert.ok(turn({ aim: 0 }, { aim: -1 }) > 0.99);
  assert.equal(distance({ x: 0, y: 0 }, { x: 3, y: 4 }), 5);
});

test('eventually observes progress and fails closed for missing evidence', async () => {
  let calls = 0;
  assert.equal(await until(() => ++calls >= 3 && 'found', 'timeout', { ms: 500, every: 1 }), 'found');
  await assert.rejects(until(() => false, 'world-stalled', { ms: 5, every: 1 }), /world-stalled/);
});

test('evidence is fail/blocked distinct and cannot contain browser exception payloads', async () => {
  const r = recorder();
  await r.step('pass', () => ({ status: 200 }));
  await r.step('blocked', () => need(false, 'fixture-only'));
  await r.step('fail', () => check(false, 'sample-failed'));
  await r.step('unexpected', () => { throw new Error('sentinel-string-not-for-evidence'); });
  assert.deepEqual(r.steps.map((v) => v.status), ['pass', 'blocked', 'fail', 'fail']);
  assert.ok(!JSON.stringify(r.steps).includes('sentinel-string'));
  assert.equal(safeError(new Error('net::ERR_NAME_NOT_RESOLVED')), 'dns-resolution-failed');
});

test('frame stats expose tail/hitches and reject insufficient samples', () => {
  assert.deepEqual(frameStats([0, 16.7, 33.4, 50.1, 125.1]), { intervals: 4, p50Ms: 16.7, p95Ms: 75, worstMs: 75, over50Ms: 1 });
  assert.throws(() => frameStats([0, 16]), /insufficient-frame-samples/);
});

test('touch requires overlapping movement; finally releases even on failure', async () => {
  const seen = [];
  const page = { context: () => ({ newCDPSession: async () => ({
    send: async (_, args) => seen.push(args.type), detach: async () => seen.push('detach'),
  }) }) };
  const a = { x: 20, y: 30, id: 0 }, b = { x: 30, y: 40, id: 1 };
  await assert.rejects(touch(page, (send) => send('touchMove', [a])), /multi-touch-overlap-not-exercised/);
  assert.deepEqual(seen.slice(-2), ['touchCancel', 'detach']);
  await touch(page, async (send) => {
    await send('touchStart', [a, b]);
    await send('touchMove', [a, b]);
    await send('touchEnd', []);
  });
  assert.deepEqual(seen.slice(-5), ['touchStart', 'touchMove', 'touchEnd', 'touchCancel', 'detach']);
});
