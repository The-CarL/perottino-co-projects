import test from 'node:test';
import assert from 'node:assert/strict';
import { clearSegment, contactPath } from './arena-geometry.mjs';
import { createArenaTrace, decode, parseTarget, summarizeTrace } from './support.mjs';

const map = { width: 55, height: 55, obstacles: [{ x: 27.5, y: 27.5, w: 4, h: 35 }] };

test('clear segments respect cover', () => {
  assert.equal(clearSegment({ x: 10, y: 27.5 }, { x: 45, y: 27.5 }, map.obstacles), false);
  assert.equal(clearSegment({ x: 10, y: 5 }, { x: 45, y: 5 }, map.obstacles), true);
  assert.deepEqual(contactPath({ x: 37, y: 27.5 }, { x: 45, y: 27.5 }, map), []);
});

test('path reaches an open test contact position around cover', () => {
  const from = { x: 10, y: 27.5 }, to = { x: 45, y: 27.5 };
  const route = contactPath(from, to, map);
  assert.ok(route.length > 2);
  assert.ok(route.every((point, i) => clearSegment(i ? route[i - 1] : from, point, map.obstacles, 2)));
  assert.ok(clearSegment(route.at(-1), to, map.obstacles, 0.3));
});

test('parses exact local/HTTPS origins and requires a handed-off public revision', () => {
  const revision = '0'.repeat(40);
  assert.equal(parseTarget({ origin: 'http://127.0.0.1:8181', local: true }).mode, 'loopback');
  assert.equal(parseTarget({ origin: 'https://example.test', revision }).mode, 'public HTTPS');
  assert.throws(() => parseTarget({ origin: 'https://example.test' }), /require --revision/);
  assert.throws(() => parseTarget({ origin: 'https://example.test/path', revision }), /bare origin/);
  assert.throws(() => parseTarget({ origin: 'https://example.test', local: true }), /loopback/);
  assert.throws(() => parseTarget({ origin: 'http://example.test', revision }), /public HTTPS/);
  const game = 'https://game.apps.co.carloperottino.com';
  assert.match(parseTarget({ origin: game, revision, 'staged-alb': 'owned-alb-example.us-east-1.elb.amazonaws.com' }).mode, /not public DNS/);
  assert.throws(() => parseTarget({ origin: 'https://example.test', revision, 'staged-alb': 'owned-alb-example.us-east-1.elb.amazonaws.com' }), /approved Iron Meridian/);
  assert.throws(() => parseTarget({ origin: game, revision, 'staged-alb': 'wrong.example.test' }), /verified us-east-1 ALB/);
});

test('trace records only exact input acks and never needs frame disclosure for timing', () => {
  const trace = createArenaTrace();
  trace.sent(JSON.stringify({ type: 'input', seq: 300 }));
  const frame = { type: 'state', tick: 99, now: Date.now(), players: [], shots: [] };
  trace.received(Buffer.from(JSON.stringify({ ...frame, ack: 299 })));
  trace.received(Buffer.from(JSON.stringify({ ...frame, tick: 100, ack: 300 })));
  trace.received(Buffer.from(JSON.stringify({ ...frame, tick: 101, ack: 300 })));
  const summary = summarizeTrace(trace);
  assert.equal(summary.arrivals.samples, 2);
  assert.equal(summary.inputToObservedAck.samples, 1);
  assert.equal(summary.invalidFrames, 0);
  assert.equal(decode('[]'), null);
});

test('trace pins the first own state for the initial pairing window', () => {
  const trace = createArenaTrace();
  trace.received('{"type":"welcome","id":"synthetic"}');
  const state = (now, players) => JSON.stringify({ type: 'state', tick: now, now, players, shots: [] });
  trace.received(state(10, [{ id: 'other' }]));
  assert.equal(trace.firstOwnStateServerMs, null);
  assert.equal(trace.firstOwnState, null);
  const paired = [{ id: 'synthetic', deaths: 0 }, { id: 'other', deaths: 0 }];
  trace.received(state(20, paired));
  for (let now = 30; now < 220; now++) trace.received(state(now, [{ id: 'synthetic', deaths: 1 }]));
  assert.equal(trace.firstOwnStateServerMs, 20);
  assert.equal(trace.firstOwnState.now, 20);
  assert.deepEqual(trace.firstOwnState.players, paired);
  assert.equal(trace.states.some(({ frame }) => frame === trace.firstOwnState), false);
});
