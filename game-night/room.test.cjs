const { test } = require('node:test');
const a = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { service } = require('./room.cjs');
const key = () => randomBytes(24).toString('base64url');
function fixture() {
  const rooms = new Map(); let now = 1000, failCommit = false;
  const store = {
    admit: async () => true, get: async id => structuredClone(rooms.get(id)),
    complete: async (room, rev, history, historyRev) => {
      if (rooms.get(room.id)?.rev !== rev || rooms.get(history.id)?.rev !== historyRev) return false;
      rooms.set(room.id, structuredClone(room)); rooms.set(history.id, structuredClone(history));
      if (failCommit) { failCommit = false; throw new Error('Response lost after commit'); }
      return true;
    },
    put: async (room, rev) => { if (rooms.get(room.id)?.rev !== rev) return false; rooms.set(room.id,structuredClone(room)); return true; },
  };
  return { rooms, loseCommitResponse: () => { failCommit = true; }, advance: d => { now += d; }, run: service(store, () => now),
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

const hostA = async () => ({ issuer: 'fixture:pool', subject: 'host-a' });
const hostB = async () => ({ issuer: 'fixture:pool', subject: 'host-b' });
async function game(candidate, guests = 2) {
  const { data: host } = await candidate('create', { name: 'Host', secret: key() }, hostA);
  const { roomId, invite } = host;
  const join = (secret = key(), name = 'Guest') => candidate('join', { roomId, invite, name, secret });
  const hostAction = (op, more, identity = hostA) => candidate(op, { roomId, asHost: true, ...more }, identity);
  const players = [hostAction];
  for (let i = 0; i < guests; i++) {
    const secret = key();
    a.equal((await join(secret, `Guest ${i}`)).status, 200);
    players.push((op, more) => candidate(op, { roomId, secret, ...more }));
  }
  return { host, join, hostAction, players };
}
const lobby = { phase: 'LOBBY', roundId: null };
async function submitClues(players, roundId) {
  const positions = await Promise.all(players.map(async p => (await p('state')).data.round.position));
  const clues = await Promise.all(players.map((p, i) => p('clue', { phase: 'CLUE', roundId, text: `Clue ${positions[i]}` })));
  a.ok(clues.every(r => r.status === 200));
  const round = (await players[0]('state')).data.round;
  a.equal(round.phase, 'ORDER');
  a.equal(round.position, undefined);
  a.ok(round.clues.every(clue => Object.keys(clue).every(k => ['text','id'].includes(k))));
  return round.clues.slice().sort((x, y) => x.text.localeCompare(y.text)).map(clue => clue.id);
}
test('server locks seats, keeps ranks private, scores 5/9, and atomically saves owner-only durable history', async () => {
  const { candidate, loseCommitResponse, advance } = fixture();
  const { host, join, hostAction, players } = await game(candidate);
  a.equal((await players[1]('start', lobby)).status, 403);
  a.equal((await hostAction('start', lobby, hostB)).status, 404);
  const { round } = (await hostAction('start', lobby)).data;
  a.equal(round.phase, 'CLUE');
  a.equal(round.clues, undefined);
  a.deepEqual((await join()).data, { waiting: true });
  const phase = { phase: 'ORDER', roundId: round.id };
  const [x, y, z] = await submitClues(players, round.id);
  a.equal((await players[0]('ballot', { ...phase, order: [x, x, z] })).status, 400);
  a.equal((await players[0]('ballot', { ...phase, order: [x, y, z] })).status, 200);
  a.equal((await hostAction('reveal', phase)).status, 409);
  a.equal((await players[0]('ballot', { ...phase, order: [z,y,x] })).status, 409);
  a.equal((await players[1]('ballot', { ...phase, order: [x,z,y] })).status, 200);
  loseCommitResponse();
  await a.rejects(players[2]('ballot', { ...phase, order: [z,y,x] }), /Response lost/);
  a.equal((await players[2]('ballot', { ...phase, order: [z,y,x] })).status, 409);
  const { round: revealed } = (await players[2]('state')).data;
  a.equal(revealed.phase, 'REVEAL');
  a.deepEqual([revealed.result.correct, revealed.result.total, revealed.result.percent], [5, 9, 56]);
  a.deepEqual(revealed.answer.map(clue => clue.id), [x,y,z]);
  a.equal((await candidate('host-history', { roomId: host.roomId })).status, 401);
  a.deepEqual((await candidate('host-history', { roomId: host.roomId, owner: await hostA() }, hostB)).data, { rounds: [] });
  advance(86400);
  a.equal((await hostAction('state')).status, 404);
  a.deepEqual((await candidate('host-history', {}, hostA)).data, { rounds: [revealed.result] });
});
test('strict-majority early reveal excludes missing ballots, replay resets, and explicit no-score is neutral', async () => {
  const { candidate } = fixture();
  const { join, hostAction, players } = await game(candidate, 3);
  const { round: first } = (await hostAction('start', lobby)).data;
  const order = await submitClues(players, first.id);
  const phase = { phase: 'ORDER', roundId: first.id };
  await Promise.all(players.slice(0, 2).map(p => p('ballot', { ...phase, order })));
  a.equal((await hostAction('reveal', phase)).status, 409);
  a.equal((await players[2]('ballot', { ...phase, order })).status, 200);
  const { round: reveal } = (await hostAction('reveal', phase)).data;
  a.deepEqual([reveal.result.ballots, reveal.result.total, reveal.result.percent], [3,18,100]);
  a.equal((await players[3]('ballot', { ...phase, order })).status, 409);
  const { data: replay } = await hostAction('replay', { phase: 'REVEAL', roundId: first.id });
  a.equal(replay.seats.length, 4);
  a.equal((await hostAction('start', lobby)).status, 409);
  a.equal((await join()).status, 200);
  const { round: next } = (await hostAction('start', { ...lobby, roundId: first.id })).data;
  a.notEqual(next.id, first.id);
  a.notEqual(next.prompt, first.prompt);
  a.equal(next.clueCount, 0);
  a.equal((await players[1]('clue', { phase: 'CLUE', roundId: first.id, text: 'Old' })).status, 409);
  const { round: ended } = (await hostAction('end', { phase: 'CLUE', roundId: next.id })).data;
  a.equal(ended.result.percent, null);
  a.equal(ended.phase, 'ENDED_WITHOUT_SCORE');
  a.equal(ended.answer, undefined);
  a.equal((await candidate('host-history', {}, hostA)).data.rounds.length, 2);
});
test('simultaneous completions for the same account do not erase each other', async () => {
  const { candidate } = fixture();
  const games = await Promise.all([game(candidate), game(candidate)]);
  const rounds = await Promise.all(games.map(async g => (await g.hostAction('start', lobby)).data.round));
  const ended = await Promise.all(games.map((g, i) => g.hostAction('end', { phase: 'CLUE', roundId: rounds[i].id })));
  a.ok(ended.every(r => r.status === 200));
  const history = (await candidate('host-history', {}, hostA)).data.rounds;
  a.deepEqual(new Set(history.map(r => r.roundId)), new Set(rounds.map(r => r.id)));
});
