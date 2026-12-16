const { test } = require('node:test');
const a = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { service } = require('./room.cjs');
const key = () => randomBytes(24).toString('base64url');
function fixture() {
  const rooms = new Map(); let now = 1000;
  return { rooms, advance: d => { now += d; }, run: service({
    admit: async () => true, get: async id => structuredClone(rooms.get(id)),
    put: async (room, rev) => { if (rooms.get(room.id)?.rev !== rev) return false; rooms.set(room.id,structuredClone(room)); return true; },
  }, () => now) };
}
test('private room, invite-only join, original seat recovery and redaction', async () => {
  const { run,rooms } = fixture();
  const hostKey = key(), guestKey = key();
  const { data: host } = await run('create',{name:'Host',secret:hostKey});
  const { roomId,invite } = host;
  a.equal((await run('create',{name:'Host',secret:hostKey})).data.seatId,host.seatId);
  a.equal((await run('join',{roomId,invite:key(),name:'Guest',secret:guestKey})).status,404);
  a.equal((await run('state',{roomId,secret:invite})).status,404);
  const { data: guest } = await run('join',{roomId,invite,name:'Guest',secret:guestKey});
  a.notEqual(guest.seatId,host.seatId);
  a.equal(guest.host,false); a.equal(guest.invite,undefined);
  a.equal((await run('join',{roomId,invite,name:'Guest',secret:guestKey})).data.seatId,guest.seatId);
  a.equal((await run('state',{roomId,secret:guestKey})).data.seatId,guest.seatId);
  a.equal((await run('state',{roomId,secret:hostKey})).data.seats.length,2);
  const persisted = JSON.stringify([...rooms.values()]);
  a.ok(!persisted.includes(guestKey) && !persisted.includes(hostKey));
  a.ok(guest.seats.every(s => s.key === undefined));
  const { data: other } = await run('create',{name:'Other',secret:key()});
  a.equal((await run('state',{roomId:other.roomId,secret:guestKey})).status,404);
  a.equal((await run('join',{roomId:other.roomId,invite,name:'Guest',secret:key()})).status,404);
});
test('concurrent guests cannot overwrite one another, exceed capacity or join after expiry', async () => {
  const { run,advance } = fixture();
  const secret = key();
  const { data:{ roomId,invite } } = await run('create',{name:'Host',secret});
  const batch = await Promise.all(Array.from({length:7},(_,i)=>run('join',{roomId,invite,name:'Guest '+i,secret:key()})));
  a.equal(batch.filter(x=>x.status===200).length,5);
  a.equal((await run('state',{roomId,secret})).data.seats.length,6);
  a.equal((await run('join',{roomId,invite,name:'Extra',secret:key()})).status,409);
  advance(86400);
  a.equal((await run('state',{roomId,secret})).status,404);
  a.equal((await run('join',{roomId,invite,name:'Extra',secret:key()})).status,404);
});
test('rejects malformed names and seat secrets',async () => {
  const { run } = fixture();
  a.equal((await run('create',{name:'<script>',secret:key()})).status,400);
  a.equal((await run('create',{name:'Host',secret:'short'})).status,400);
});
