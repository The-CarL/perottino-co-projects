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
  return { roomId: room.id, seatId: seat.id, host: seat.role === 'host',
    seats: room.seats.map(({ id, name, role }) => ({ id, name, role })), expires: room.expires,
    ...(seat.role === 'host' ? { invite: room.invite } : {}) };
}
const ownerKey = identity => identity && digest(JSON.stringify([identity.issuer, identity.subject]));
function service(store, now = () => Math.floor(Date.now()/1000), { requireHost = false } = {}) {
  return async (op, input, getIdentity = async () => null) => {
    const time = now();
    const inMode = room => Boolean(room.owner) === requireHost;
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
      if (!await store.put(room)) {
        const existing = await store.get(room.id);
        const host = existing?.seats[0];
        return existing?.expires > time && inMode(existing) && (!owner || existing.owner === owner) &&
          host && matches(host.key,secret) ? success(view(existing,host)) : closed();
      }
      return success(view(room, seat));
    }
    if (!valid(input.roomId)) return closed();
    if (op === 'join' && !valid(input.invite) || op === 'state' && !valid(input.secret)) return closed();
    if (!await store.admit(op, time, op === 'join' ? 120 : 1200)) return failure(429, 'Room service is busy. Try again in a minute.');
    for (let attempt = 0; attempt < 5; attempt++) {
      const room = await store.get(input.roomId);
      if (!room || room.expires <= time || !inMode(room)) return closed();
      if (op === 'state') {
        const seat = room.seats.find(s => matches(s.key, input.secret));
        if (seat?.role === 'host' && requireHost) {
          const owner = ownerKey(await getIdentity());
          if (!owner) return failure(401, 'Sign in to recover your host seat.');
          if (owner !== room.owner) return closed();
        }
        return seat ? success(view(room, seat)) : closed();
      }
      if (!matches(digest(room.invite), input.invite)) return closed();
      const existing = room.seats.find(s => matches(s.key,input.secret));
      if (existing) return existing.role === 'guest' ? success(view(room,existing)) : closed();
      if (room.seats.length >= 6) return failure(409, 'This room is full.');
      const secret = input.secret;
      const seat = { id: token(), name: input.name.trim(), key: digest(secret), role: 'guest' };
      const updated = { ...room, rev: room.rev + 1, seats: [...room.seats, seat] };
      if (await store.put(updated, room.rev)) return success(view(updated, seat));
    }
    return failure(503, 'Room changed while joining. Please try again.');
  };
}
module.exports = { service };
