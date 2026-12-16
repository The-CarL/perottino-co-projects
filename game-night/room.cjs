'use strict';
const { randomBytes, createHash, timingSafeEqual } = require('node:crypto');
const token = () => randomBytes(24).toString('base64url');
const digest = v => createHash('sha256').update(v).digest('hex');
const valid = v => typeof v === 'string' && /^[A-Za-z0-9_-]{32}$/.test(v);
const matches = (hashed, value) => valid(value) && timingSafeEqual(Buffer.from(hashed), Buffer.from(digest(value)));
const failure = (status, error) => ({ status, data: { error } });
const closed = () => failure(404, 'Room unavailable or access not granted.');
const success = data => ({ status: 200, data });
function view(room, seat) {
  const { roundView } = require('./round.cjs');
  return { roomId: room.id, seatId: seat.id, host: seat.role === 'host',
    seats: room.seats.map(({ id, name, role }) => ({ id, name, role })), expires: room.expires,
    ...(seat.role === 'host' ? { invite: room.invite } : {}),
    ...(room.owner ? { round: roundView(room, seat) } : {}) };
}
const ownerKey = identity => identity && digest(JSON.stringify([identity.issuer, identity.subject]));
const historyId = owner => `host-history:${owner}`;
const directoryId = owner => `host-rooms:${owner}`;
async function registerRoom(store, owner, room, time) {
  const id = directoryId(owner);
  for (let attempt = 0; attempt < 5; attempt++) {
    const previous = await store.get(id);
    const rooms = (previous?.rooms ?? []).filter(entry => entry.expires > time);
    if (rooms.some(entry => entry.id === room.id)) return null;
    if (rooms.length >= 30) return failure(429, 'You have too many active rooms. Try again after a room expires.');
    rooms.push({ id: room.id, expires: room.expires });
    if (await store.put({ id, rev: (previous?.rev ?? 0) + 1, expires: Math.max(...rooms.map(entry => entry.expires)), rooms }, previous?.rev)) return null;
  }
  return failure(503, 'Could not save the room to your account. Please try again.');
}
function service(store, now = () => Math.floor(Date.now()/1000), { requireHost = false } = {}) {
  const { ops, changeRound } = require('./round.cjs');
  return async (op, input, readIdentity = async () => null) => {
    const time = now();
    const inMode = room => Boolean(room.owner) === requireHost;
    let identity;
    const getIdentity = () => identity ??= Promise.resolve().then(readIdentity);
    if (op === 'host-history') {
      if (!requireHost) return closed();
      const owner = ownerKey(await getIdentity());
      if (!owner) return failure(401, 'Sign in to see your history.');
      if (!await store.admit(op, time, 180)) return failure(429, 'Room service is busy. Try again in a minute.');
      const history = await store.get(historyId(owner));
      return success({ rounds: history?.rounds ?? [] });
    }
    const roundOp = ops.has(op);
    if (roundOp && !requireHost) return closed();
    if (op === 'host-rooms') {
      if (!requireHost) return closed();
      if (!await store.admit(op, time, 180)) return failure(429, 'Room service is busy. Try again in a minute.');
      const owner = ownerKey(await getIdentity());
      if (!owner) return failure(401, 'Sign in to see your rooms.');
      const directory = await store.get(directoryId(owner));
      const rooms = await Promise.all((directory?.rooms ?? []).filter(entry => entry.expires > time)
        .map(entry => store.get(entry.id)));
      return success({ rooms: rooms.filter(room => room?.owner === owner && room.expires > time).reverse()
        .map(room => ({ roomId: room.id, hostName: room.seats[0].name, expires: room.expires })) });
    }
    if (!roundOp && !['create', 'join', 'state'].includes(op)) return closed();
    if (op === 'create' || op === 'join') {
      if (!valid(input.secret)) return failure(400, 'Invalid seat request.');
      if (typeof input.name !== 'string' || !/^[\p{L}\p{N}][\p{L}\p{N} _'-]{0,23}$/u.test(input.name.trim())) {
        return failure(400, 'Enter a name of 1–24 letters, numbers, spaces, apostrophes, underscores or hyphens.');
      }
    }
    if (op === 'create') {
      const owner = requireHost ? ownerKey(await getIdentity()) : null;
      if (requireHost && !owner) return failure(401, 'Sign in to host a room.');
      if (!await store.admit('create', time, 30)) return failure(429, 'Room creation is busy. Try again in a minute.');
      const secret = input.secret;
      const seat = { id: token(), name: input.name.trim(), key: digest(secret), role: 'host' };
      const namespace = owner ? `host-room:${owner}:` : 'room:';
      const room = { id: createHash('sha256').update(namespace+secret).digest().subarray(0,24).toString('base64url'),
        invite: token(), rev: 1, expires: time + 86400, seats: [seat], ...(owner ? { owner } : {}) };
      if (owner) {
        const blocked = await registerRoom(store, owner, room, time);
        if (blocked) return blocked;
      }
      if (!await store.put(room)) {
        const existing = await store.get(room.id);
        const host = existing?.seats[0];
        return existing?.expires > time && inMode(existing) && (!owner || existing.owner === owner) &&
          host && matches(host.key,secret) ? success(view(existing,host)) : closed();
      }
      return success(view(room, seat));
    }
    if (!valid(input.roomId)) return closed();
    const accountRecovery = requireHost && (op === 'state' || roundOp) && input.asHost === true;
    if (op === 'join' && !valid(input.invite) || (op === 'state' || roundOp) && !accountRecovery && !valid(input.secret)) return closed();
    if (!await store.admit(op, time, op === 'join' ? 120 : 1200)) return failure(429, 'Room service is busy. Try again in a minute.');
    for (let attempt = 0; attempt < 5; attempt++) {
      const room = await store.get(input.roomId);
      if (!room || room.expires <= time || !inMode(room)) return closed();
      if (op === 'state' || roundOp) {
        const seat = accountRecovery ? room.seats[0] : room.seats.find(s => matches(s.key, input.secret));
        if (seat?.role === 'host' && requireHost) {
          const owner = ownerKey(await getIdentity());
          if (!owner) return failure(401, 'Sign in to recover your host seat.');
          if (owner !== room.owner) return closed();
        }
        if (!seat) return closed();
        if (!roundOp) return success(view(room, seat));
        const updated = structuredClone(room);
        const change = changeRound(updated, seat, op, input, time);
        if (change.error) return failure(change.status, change.error);
        updated.rev++;
        if (updated.round?.result && !room.round?.result) {
          const id = historyId(room.owner);
          const previous = await store.get(id);
          const history = { id, rev: (previous?.rev ?? 0) + 1,
            rounds: [updated.round.result, ...(previous?.rounds ?? [])].slice(0, 100) };
          if (await store.complete(updated, room.rev, history, previous?.rev)) return success(view(updated, seat));
        } else if (await store.put(updated, room.rev)) return success(view(updated, seat));
        continue;
      }
      if (!matches(digest(room.invite), input.invite)) return closed();
      const existing = room.seats.find(s => matches(s.key,input.secret));
      if (existing) return existing.role === 'guest' ? success(view(room,existing)) : closed();
      if (room.round) return success({ waiting: true });
      if (room.seats.length >= (room.owner ? 8 : 6)) return failure(409, 'This room is full.');
      const secret = input.secret;
      const seat = { id: token(), name: input.name.trim(), key: digest(secret), role: 'guest' };
      const updated = { ...room, rev: room.rev + 1, seats: [...room.seats, seat] };
      if (await store.put(updated, room.rev)) return success(view(updated, seat));
    }
    return failure(503, 'Room changed while saving. Refresh before retrying.');
  };
}
module.exports = { service };
