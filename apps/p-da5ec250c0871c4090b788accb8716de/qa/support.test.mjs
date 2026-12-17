import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';
import { LiveState, aimError, delta, distance, loopbackOrigin, sharedShot, observedShot, percentile } from './support.mjs';
import { decode } from './wire.mjs';


test('fault-injection target is literal loopback HTTP, not a public, redirected or credentialed target', () => {
  assert.equal(loopbackOrigin('http://127.0.0.1:8080/'), 'http://127.0.0.1:8080');
  assert.equal(loopbackOrigin('http://[::1]:8080'), 'http://[::1]:8080');
  for (const value of ['https://game.apps.co.carloperottino.com', 'http://127.0.0.1.example', 'http://x@127.0.0.1/', 'http://127.0.0.1/path', 'http://127.0.0.1?x=1', 'http://127.0.0.1#fragment']) {
    assert.throws(() => loopbackOrigin(value));
  }
});

test('live state bounds observations and rejects stale connection packets', () => {
  const state = new LiveState();
  const copy = data => data;
  const old = state.open();
  state.ingest(old, { id: 'first' }, copy);
  const current = state.open();
  state.ingest(old, { id: 'stale', snapshot: {} }, copy);
  state.ingest(current, { id: 'second' }, copy);
  assert.equal(state.id, 'second');
  assert.equal(state.newest, undefined);
  for (let n = 0; n < 250; n++) state.ingest(current, { snapshot: { players: [{ id: 'second', x: n }] } }, copy);
  assert.equal(state.snapshots.length, 200);
  assert.equal(state.player().x, 249);
  assert.deepEqual(state.after(248).map(frame => frame.seq), [249, 250]);
});

test('shared orb must be new, have the tested owner and match on both clients', () => {
  const a = new LiveState(), b = new LiveState();
  const shot = (view, id, owner = 'A') => view.ingest(0, { snapshot: { shots: [{ id, owner }] } }, data => data);
  shot(a, 1); shot(b, 1); shot(a, 2); shot(b, 2, 'B');
  assert.equal(sharedShot(a, 1, b, 1, 'A'), undefined);
  assert.equal(observedShot(a, 1, 'A').id, 2);
  assert.equal(observedShot(b, 1, 'A'), undefined);
  shot(b, 2);
  assert.equal(sharedShot(a, 1, b, 1, 'A').id, 2);
  assert.equal(sharedShot(a, 1, b, 1, 'A', new Set([2])), undefined);
  assert.equal(observedShot(a, 1, 'A', new Set([2])), undefined);
});

test('positional comparison, wrapped aim error and percentiles', () => {
  assert.equal(delta({ x: 4, y: 5 }, { x: 2, y: 8 }, { x: 0, y: 1 }), 3);
  assert.equal(distance({ x: 3, y: 4 }, { x: 0, y: 0 }), 5);
  assert(aimError(-Math.PI + .01, Math.PI - .01) < .021);
  assert.equal(percentile([20, 7, 11, 10, 8], .5), 10);
});

test('protocol v1 decoder observes guest welcome and raw-deflate snapshots without retaining profile data', () => {
  assert.deepEqual(decode(JSON.stringify({ type: 'welcome', id: 'A', session: null, profile: { name: 'Synthetic' } })), { id: 'A' });
  assert.equal(decode(JSON.stringify({ type: 'pong', at: 99 })), undefined);
  assert.throws(() => decode(JSON.stringify({ type: 'welcome', id: 'A', session: { profile: { name: 'Not a guest' } } })));
  const snapshot = { players: [{ id: 'A', bot: false, x: 7, y: 8, aim: 0, hp: 100, deaths: 0, respawn: 0 }], shots: [{ id: 42, owner: 'A' }] };
  const compressed = deflateRawSync(Buffer.from(JSON.stringify({ ...snapshot, players: [{ ...snapshot.players[0], name: 'Synthetic' }], privateUnused: 'x' })));
  assert.deepEqual(decode(compressed), { snapshot });
  assert.throws(() => decode(Buffer.from('not raw deflate')));
});
