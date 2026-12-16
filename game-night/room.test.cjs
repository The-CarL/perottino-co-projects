const { test } = require('node:test');
const a = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { service } = require('./room.cjs');
const key = () => randomBytes(24).toString('base64url');
function fixture() {
  const rooms = new Map(); let now = 1000;
  const store = {
    admit: async () => true, get: async id => structuredClone(rooms.get(id)),
    put: async (room, rev) => { if (rooms.get(room.id)?.rev !== rev) return false; rooms.set(room.id,structuredClone(room)); return true; },
  };
  return { rooms, advance: d => { now += d; }, run: service(store, () => now),
    candidate: service(store, () => now, { requireHost: true }) };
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
test('candidate rooms bind host operations to the verified account and keep guest recovery independent', async () => {
  const { rooms, run, candidate } = fixture();
  const secret = key(), guestSecret = key();
  const input = { name: 'Host', secret };
  const owner = async () => ({ issuer: 'fixture:pool', subject: 'fixture-owner' });
  const other = async () => ({ issuer: 'fixture:pool', subject: 'fixture-other' });
  const wrongPool = async () => ({ issuer: 'fixture:other-pool', subject: 'fixture-owner' });
  a.equal((await candidate('create', { ...input, owner: await owner() })).status, 401);
  const { data: host } = await candidate('create', input, owner);
  const { roomId, invite } = host;
  a.equal((await candidate('create', input, owner)).data.seatId, host.seatId);
  a.notEqual((await candidate('create', input, other)).data.roomId, roomId);
  a.equal((await candidate('state', { roomId, secret })).status, 401);
  a.equal((await candidate('state', { roomId, secret }, other)).status, 404);
  a.equal((await candidate('state', { roomId, secret }, wrongPool)).status, 404);
  a.equal((await candidate('state', { roomId, secret }, owner)).data.invite, invite);
  const { data: guest } = await candidate('join', { roomId, invite, secret: guestSecret, name: 'Guest' });
  a.equal((await candidate('state', { roomId, secret: guestSecret }, async () => {
    throw new Error('guest recovery does not read an account session');
  })).data.seatId, guest.seatId);
  a.equal(guest.invite, undefined);
  a.equal(guest.owner, undefined);
  a.equal(host.owner, undefined);
  a.ok(!JSON.stringify(rooms.get(roomId)).includes('fixture-owner'));

  const { data: preview } = await run('create', input);
  a.equal((await candidate('state', { roomId: preview.roomId, secret }, owner)).status, 404);
  a.equal((await run('state', { roomId, secret })).status, 404);
  a.equal((await run('state', { roomId, secret: guestSecret })).status, 404);
});
test('only the owning account can discover and resume active rooms without a seat secret', async () => {
  const { candidate, run, advance } = fixture();
  const hostA = async () => ({ issuer: 'fixture:pool', subject: 'host-a' });
  const hostB = async () => ({ issuer: 'fixture:pool', subject: 'host-b' });
  const created = await Promise.all(['Host A', 'Second room'].map(name =>
    candidate('create', { name, secret: key() }, hostA)));
  a.ok(created.every(result => result.status === 200));
  const [{ data: host }] = created;
  const { roomId, seatId, invite } = host;
  const other = await candidate('create', { name: 'Host B', secret: key() }, hostB);
  const query = { owner: await hostA(), roomId };
  a.equal((await candidate('host-rooms', query)).status, 401);
  a.equal((await run('host-rooms', {}, hostA)).status, 404);
  a.deepEqual((await candidate('host-rooms', query, hostB)).data.rooms.map(room => room.roomId), [other.data.roomId]);
  const { data } = await candidate('host-rooms', {}, hostA);
  a.deepEqual(new Set(data.rooms.map(room => room.roomId)), new Set(created.map(result => result.data.roomId)));
  a.ok(data.rooms.every(room => room.invite === undefined && room.seats === undefined));
  a.equal((await candidate('state', { roomId, asHost: true, secret: invite })).status, 401);
  a.equal((await candidate('state', { roomId, asHost: true }, hostB)).status, 404);
  const recovered = await candidate('state', { roomId, asHost: true }, hostA);
  a.equal(recovered.data.seatId, seatId);
  a.equal(recovered.data.invite, invite);
  advance(86400);
  a.deepEqual((await candidate('host-rooms', {}, hostA)).data, { rooms: [] });
  a.equal((await candidate('state', { roomId, asHost: true }, hostA)).status, 404);
});
