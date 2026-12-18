import test from 'node:test';
import assert from 'node:assert/strict';
import { wireSession } from '../wire.mjs';
import { gzipSync } from 'node:zlib';

const welcome = { t: 'welcome', id: 'test-a', world: { width: 1024, height: 768 }, profile: { name: 'not-needed' } };
const tanks = [{ id: 'test-a', name: 'not-needed', x: 10, y: 10, aim: 0, hp: 100, respawn: 0, kills: 0, deaths: 0 }];
const snap = (tick, shots = [], events = []) => ({ t: 'snapshot', tick, tanks, shots, events });
const receive = (s, obj) => s.receive(JSON.stringify(obj));

test('passive observer requires welcome, observes ordered snapshots, drops names, and detects closure', () => {
  const s = wireSession();
  receive(s, snap(17));
  assert.equal(s.snapshot(), null);
  receive(s, welcome);
  receive(s, snap(17));
  s.receive('{');
  receive(s, snap(15));
  assert.equal(s.snapshot().tick, 17);
  assert.ok(s.snapshot().connected);
  assert.ok(!JSON.stringify(s.snapshot()).includes('not-needed'));
  s.close();
  receive(s, snap(19));
  assert.equal(s.snapshot().connected, false);
  assert.equal(s.snapshot().tick, 17);
});

test('projectile is counted once while present; credit is keyed to exact killer/victim', () => {
  const s = wireSession();
  receive(s, welcome);
  const shots = [{ id: 'a', owner: 'test-a' }];
  receive(s, snap(17, shots));
  receive(s, snap(18, shots, [{ type: 'kill', killer: 'test-a', victim: 'test-b' }]));
  assert.equal(s.snapshot().actors[0].shots, 1);
  assert.equal(s.killsBetween('test-a', 'test-b'), 1);
  assert.equal(s.killsBetween('test-a', 'test-c'), 0);
  assert.equal(s.killsBetween('test-b', 'test-a'), 0);
});

test('negotiated gzip frames are parsed passively and corrupt or oversized output is discarded', () => {
  const s = wireSession();
  receive(s, welcome);
  s.receive(gzipSync(JSON.stringify(snap(17))));
  assert.equal(s.snapshot().tick, 17);
  assert.equal(s.binarySnapshots(), 1);
  s.receive(gzipSync(JSON.stringify({ ...snap(18), pad: 'x'.repeat(262_144) })));
  s.receive(Buffer.from([0x1f, 0x8b, 0x03]));
  assert.equal(s.snapshot().tick, 17);
  assert.equal(s.binarySnapshots(), 1);
  receive(s, snap(19));
  assert.equal(s.snapshot().tick, 19);
  assert.equal(s.binarySnapshots(), 1);
});
