'use strict';

const schema = 2;
const GEOMETRY = Object.freeze({
  width: 600, height: 540,
  spawn: Object.freeze({ x: 300, y: 385 }),
  bounds: Object.freeze({ minX: 32, maxX: 568, minY: 36, maxY: 504 }),
  masts: Object.freeze([
    Object.freeze({ id: 'west', x: 146, y: 344, radius: 33 }),
    Object.freeze({ id: 'north', x: 300, y: 107, radius: 33 }),
    Object.freeze({ id: 'east', x: 458, y: 359, radius: 33 }),
  ]),
  sparks: Object.freeze([
    Object.freeze({ x: 300, y: 239, radius: 31 }),
    Object.freeze({ x: 200, y: 195, radius: 31 }),
    Object.freeze({ x: 420, y: 224, radius: 31 }),
  ]),
});
const LIMITS = Object.freeze({
  maxGuests: 16, minInputMs: 80, maxInputMs: 200, speed: 245,
  heartbeatMs: 5_000, presenceMs: 15_000, idleMs: 300_000, lifetimeMs: 3_600_000,
  joinWindowMs: 1_000, joinsPerWindow: 3, offerMs: 25_000,
});
const ALL_MASTS = (1 << GEOMETRY.masts.length) - 1;
const hasMast = (player, index) => (player.litMask & (1 << index)) !== 0;

function emptyRoom() {
  return { schema, revision: 0, updatedAt: 0, players: [], joins: [] };
}

function sessionAlive(player, now) {
  return now - player.joinedAt < LIMITS.lifetimeMs &&
    now - player.seenAt < (player.admitted ? LIMITS.idleMs : LIMITS.presenceMs);
}

function visible(player, now) {
  return player.admitted && sessionAlive(player, now) && now - player.seenAt < LIMITS.presenceMs;
}

function prune(room, now) {
  room.players = room.players.filter((player) => sessionAlive(player, now));
  room.joins = room.joins.filter((time) => now - time < LIMITS.joinWindowMs);
  for (const player of room.players) {
    if (player.peerOpportunity?.expiresAt <= now) player.peerOpportunity = null;
  }
}

function touch(_room, player, now) {
  player.admitted = true;
  player.seenAt = now;
}

function makePlayer(room, { tokenHash, id }, now) {
  const player = {
    tokenHash, id, label: `Keeper ${id.slice(-6).toUpperCase()}`,
    ...GEOMETRY.spawn, carrying: false, litMask: 0, sparkIndex: 0, bankedLight: 0,
    peerOpportunity: null, lastAction: null, lastSeq: 0,
    joinedAt: now, seenAt: now, inputAt: now, admitted: false,
  };
  room.players.push(player);
  room.joins.push(now);
  return player;
}

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

// Test the traversed segment so a permitted clock step cannot tunnel through
// a target. Geometry and movement duration are decided on the server.
function contacts(x0, y0, x1, y1, { x, y, radius }) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const length = dx * dx + dy * dy;
  const t = length ? clamp(((x - x0) * dx + (y - y0) * dy) / length, 0, 1) : 0;
  return (x - (x0 + dx * t)) ** 2 + (y - (y0 + dy * t)) ** 2 <= radius ** 2;
}

function freshOffer(player, now) {
  return player.peerOpportunity?.expiresAt > now ? player.peerOpportunity : null;
}

function offerPeer(room, banker, bankedIndex, now) {
  let recipient = null;
  for (const candidate of room.players) {
    if (candidate === banker || candidate.litMask === ALL_MASTS || !visible(candidate, now)) continue;
    if (!recipient || candidate.seenAt > recipient.seenAt ||
        (candidate.seenAt === recipient.seenAt && candidate.id < recipient.id)) recipient = candidate;
  }
  if (!recipient) return;
  for (let offset = 1; offset <= GEOMETRY.masts.length; offset++) {
    const index = (bankedIndex + offset) % GEOMETRY.masts.length;
    if (hasMast(recipient, index)) continue;
    recipient.peerOpportunity = { mastId: GEOMETRY.masts[index].id, expiresAt: now + LIMITS.offerMs };
    break;
  }
}

function acceptInput(room, player, seq, now) {
  player.inputAt = now;
  player.lastSeq = seq;
  touch(room, player, now);
}

function move(room, player, { seq, dx, dy }, now) {
  const startX = player.x;
  const startY = player.y;
  const { minX, maxX, minY, maxY } = GEOMETRY.bounds;
  const step = LIMITS.speed * Math.min(now - player.inputAt, LIMITS.maxInputMs) /
    (1_000 * Math.max(1, Math.hypot(dx, dy)));
  player.x = clamp(startX + dx * step, minX, maxX);
  player.y = clamp(startY + dy * step, minY, maxY);
  acceptInput(room, player, seq, now);
  const hit = target => contacts(startX, startY, player.x, player.y, target);

  if (player.carrying) {
    const index = GEOMETRY.masts.findIndex((mast, i) => !hasMast(player, i) && hit(mast));
    if (index < 0) return;
    const { id: mastId } = GEOMETRY.masts[index];
    const boosted = freshOffer(player, now)?.mastId === mastId;
    const points = boosted ? 2 : 1;
    player.carrying = false;
    player.litMask |= 1 << index;
    player.sparkIndex += 1;
    player.bankedLight += points;
    if (boosted) player.peerOpportunity = null;
    player.lastAction = { seq, type: 'bank', mastId, points };
    offerPeer(room, player, index, now);
  } else if (GEOMETRY.sparks[player.sparkIndex] && hit(GEOMETRY.sparks[player.sparkIndex])) {
    player.carrying = true;
    player.lastAction = { seq, type: 'pickup' };
  }
}

function reset(room, player, { seq }, now) {
  if (player.litMask !== ALL_MASTS) return false;
  Object.assign(player, GEOMETRY.spawn, {
    carrying: false, litMask: 0, sparkIndex: 0, peerOpportunity: null,
    lastAction: { seq, type: 'play_again' },
  });
  acceptInput(room, player, seq, now);
  return true;
}

function snapshot(room, viewer, now) {
  const players = room.players.filter(p => p === viewer || visible(p, now)).map(({ id, label, x, y }) => ({ id, label, x, y }));
  return {
    revision: room.revision,
    serverTime: now,
    players,
    self: {
      id: viewer.id, carrying: viewer.carrying,
      personalSpark: viewer.carrying ? null : GEOMETRY.sparks[viewer.sparkIndex] ?? null,
      litMastIds: GEOMETRY.masts.filter((_, i) => hasMast(viewer, i)).map(({ id }) => id),
      bankedLight: viewer.bankedLight, lastSeq: viewer.lastSeq,
      peerOpportunity: freshOffer(viewer, now), lastAction: viewer.lastAction,
    },
  };
}

module.exports = { schema, GEOMETRY, LIMITS, emptyRoom, sessionAlive, prune, touch, makePlayer, move, reset, snapshot };
