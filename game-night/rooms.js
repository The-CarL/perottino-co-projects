'use strict';

const {createHash, randomBytes, timingSafeEqual} = require('node:crypto');
const ttlSeconds = 2 * 60 * 60;
const credential = /^[a-f0-9]{64}$/;
const digest = value => createHash('sha256').update(value).digest('hex');
const result = (statusCode, body) => ({statusCode, headers: {
  'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store',
  'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
}, body: JSON.stringify(body)});
const fail = (statusCode, error) => result(statusCode, {error});

// The store returns independent snapshots and atomically compares the stored revision
// before replacing a room. An expired item may still exist until DynamoDB's TTL sweep.
exports.makeRooms = ({store, createKey, now = () => Math.floor(Date.now() / 1000)}) => async event => {
  const {rawPath, headers = {}, body = '', isBase64Encoded, requestContext} = event;
  const method = requestContext.http.method;
  const create = rawPath === '/api/rooms';
  const match = /^\/api\/rooms\/([a-f0-9]{24})(?:\/(join|start|pick|reveal))?$/.exec(rawPath);
  if (!create && !match) return fail(404, 'Not found');
  const action = create ? 'create' : match[2] || 'state';
  if (method !== (action === 'state' ? 'GET' : 'POST')) return fail(405, 'Method not allowed');
  const token = /^Bearer ([a-f0-9]{64})$/.exec(headers.authorization || '')?.[1];
  if (!token) return fail(401, 'A player credential is required');
  let payload = {};
  if (method === 'POST') {
    if (isBase64Encoded || typeof body !== 'string' || Buffer.byteLength(body) > 256 ||
        !/^application\/json(?:\s*;.*)?$/i.test(headers['content-type'] || '')) return fail(400, 'Expected a small JSON request');
    try { payload = JSON.parse(body); } catch { return fail(400, 'Invalid JSON'); }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return fail(400, 'Expected a JSON object');
    if (action === 'pick' ? Object.keys(payload).length !== 1 || ![1, 2, 3].includes(payload.pick) : Object.keys(payload).length !== 0) {
      return fail(400, 'Unexpected request data');
    }
  }
  const player = digest(token);
  const clock = now();
  function view(room, seat) {
    return {id: room.id, revision: room.revision, stage: room.stage, expiresAt: room.expiresAt, you: seat + 1,
      isHost: seat === 0, picked: room.members[seat].pick !== null,
      players: room.members.map((member, i) => ({seat: i + 1, picked: member.pick !== null,
        ...(room.stage === 'revealed' ? {pick: member.pick} : {})}))};
  }
  try {
    if (create) {
      const supplied = headers['x-game-night-pilot-key'] || '';
      if (typeof createKey !== 'string' || createKey.length !== 64 || !credential.test(createKey) ||
          typeof supplied !== 'string' || supplied.length !== 64 || !credential.test(supplied) ||
          !timingSafeEqual(Buffer.from(createKey), Buffer.from(supplied))) return fail(403, 'Room creation is restricted to pilot hosts');
      const room = {id: randomBytes(12).toString('hex'), revision: 1, stage: 'lobby', expiresAt: clock + ttlSeconds,
        members: [{player, pick: null}]};
      if (await store.replace(room, null)) return result(201, view(room, 0));
      return fail(409, 'Could not allocate room; try again');
    }
    const id = match[1];
    for (let retries = 0; retries < 4; retries++) {
      const room = await store.read(id);
      if (!room || room.expiresAt <= now()) return fail(404, 'Room not found or expired');
      let seat = room.members.findIndex(member => member.player === player);
      if (action === 'join') {
        if (seat >= 0) return result(200, view(room, seat));
        if (room.stage !== 'lobby' || room.members.length >= 4) return fail(409, 'Room is closed to new players');
        seat = room.members.push({player, pick: null}) - 1;
      } else {
        if (seat < 0) return fail(403, 'Room membership required');
        if (action === 'state') return result(200, view(room, seat));
        if (['start', 'reveal'].includes(action) && seat !== 0) return fail(403, 'Only the host can do that');
        if (action === 'start') {
          if (room.stage === 'picking') return result(200, view(room, seat));
          if (room.stage !== 'lobby' || room.members.length !== 4) return fail(409, 'Four players are required to start');
          room.stage = 'picking';
        } else if (action === 'pick') {
          if (room.members[seat].pick === payload.pick) return result(200, view(room, seat));
          if (room.stage !== 'picking' || room.members[seat].pick !== null) return fail(409, 'Pick is locked or the turn is not open');
          room.members[seat].pick = payload.pick;
        } else if (action === 'reveal') {
          if (room.stage === 'revealed') return result(200, view(room, seat));
          if (room.stage !== 'picking' || room.members.some(member => member.pick === null)) return fail(409, 'Wait for all four picks');
          room.stage = 'revealed';
        }
      }
      const previous = room.revision++;
      if (await store.replace(room, previous)) return result(200, view(room, seat));
    }
    return fail(409, 'Room changed; try again');
  } catch {
    // Do not send or log request contents, credentials, picks or storage errors.
    return fail(503, 'Room service temporarily unavailable');
  }
};
