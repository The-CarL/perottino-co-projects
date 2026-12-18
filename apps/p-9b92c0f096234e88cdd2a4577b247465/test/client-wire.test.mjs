import test from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { ArenaLink, SnapshotBuffer } from '../public/arena-wire.mjs';

class SocketFixture extends EventTarget {
  constructor() { super(); this.sent = []; this.bufferedAmount = 0; this.readyState = 1; }
  send(line) { this.sent.push(JSON.parse(line)); }
  message(data) { this.dispatchEvent(new MessageEvent('message', { data })); }
  close() { this.readyState = 3; this.dispatchEvent(Object.assign(new Event('close'), { code: 1000 })); }
}
const snapshot = tick => ({ t: 'snapshot', tick, tanks: [], shots: [], events: [{ id: tick }] });
const welcome = id => JSON.stringify({ t: 'welcome', id, world: { width: 1, height: 1 } });
function binary(data) {
  const buf = gzipSync(typeof data === 'string' || Buffer.isBuffer(data) ? data : JSON.stringify(data));
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
}
function setup(t) {
  const applied = [], actors = [], buffer = new SnapshotBuffer();
  const link = new ArenaLink({ status() {}, welcome: s => { actors.push(s.id); buffer.clear(); },
    snapshot: (s, at) => { if (buffer.push(s, at)) applied.push(s.tick); }, now: () => 0,
    Socket: SocketFixture, endpoint: 'ws://127.0.0.1/ws' });
  t.after(() => { clearInterval(link.recheck); link.suspend(); });
  link.start();
  link.socket.dispatchEvent(new Event('open'));
  assert.equal(link.socket.binaryType, 'arraybuffer');
  assert.deepEqual(link.socket.sent, [{ t: 'features', gzipSnapshots: true }]);
  return { link, applied, actors };
}

test('applies independent ordered gzip snapshots in the socket callback alongside JSON fallback', t => {
  const { link, applied } = setup(t);
  link.socket.message(welcome('a'));
  link.socket.message(binary(snapshot(1)));
  link.socket.message(binary(snapshot(2)));
  link.socket.message(JSON.stringify(snapshot(3)));
  link.socket.message(binary(snapshot(2))); // older tick is not re-applied
  assert.deepEqual(applied, [1, 2, 3]); // intentionally no async drain
});

test('ignores invalid and oversized snapshots without blocking the next real update', t => {
  const { link, applied } = setup(t);
  link.socket.message(welcome('a'));
  link.socket.message(new ArrayBuffer(10));
  link.socket.message(new ArrayBuffer(262145));
  link.socket.message(binary({ ...snapshot(1), padding: 'x'.repeat(262145) }));
  link.socket.message(binary(Buffer.from([0xff, 0xfe, 0xff])));
  link.socket.message(binary('not-json'));
  link.socket.message(binary(snapshot(7)));
  assert.deepEqual(applied, [7]);
});

test('reconnecting clears the tick reset and cannot show the replaced socket’s snapshots', t => {
  const { link, applied, actors } = setup(t);
  const old = link.socket;
  old.message(welcome('old'));
  old.message(binary(snapshot(100)));
  link.reset();
  const fresh = link.socket;
  fresh.message(welcome('fresh'));
  old.message(binary(snapshot(101)));
  fresh.message(binary(snapshot(1)));
  assert.deepEqual(actors, ['old', 'fresh']);
  assert.deepEqual(applied, [100, 1]);
});
