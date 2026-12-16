'use strict';

const GEOMETRY = Object.freeze({
  width: 800, height: 460,
  spawn: Object.freeze({ x: 400, y: 328 }),
  lantern: Object.freeze({ x: 400, y: 230, radius: 39 }),
  west: Object.freeze({ id: 'west', x: 179, y: 230, radius: 32 }),
  east: Object.freeze({ id: 'east', x: 621, y: 230, radius: 32 }),
});
const LIMITS = Object.freeze({
  maxGuests: 16, minInputMs: 80, maxInputMs: 200, speed: 245,
  heartbeatMs: 5_000, presenceMs: 15_000, idleMs: 300_000, lifetimeMs: 3_600_000,
  maxEvents: 12, eventMs: 15_000, joinWindowMs: 1_000, joinsPerWindow: 3,
  refillMs: 1_000, boostMs: 7_000,
});
const PATCHES = [GEOMETRY.west, GEOMETRY.east];

function emptyRoom() {
  return {
    schema: 1, revision: 0, updatedAt: 0,
    players: [], slots: { west: [0, 0], east: [0, 0] },
    boost: null, events: [], joins: [],
  };
}

function sessionAlive(player, now) {
  return now - player.joinedAt < LIMITS.lifetimeMs && now - player.seenAt <
    (player.admitted ? LIMITS.idleMs : LIMITS.presenceMs);
}

function isVisible(player, now) {
  return player.admitted && sessionAlive(player, now) && now - player.seenAt < LIMITS.presenceMs;
}

function prune(room, now) {
  room.players = room.players.filter((player) => sessionAlive(player, now));
  room.events = room.events.filter((event) => now - event.at < LIMITS.eventMs);
  room.joins = room.joins.filter((time) => now - time < LIMITS.joinWindowMs);
}

function addEvent(room, player, type, now, patch) {
  room.events.push({
    revision: room.revision + 1, type, playerId: player.id, label: player.label, at: now,
    ...(patch ? { patch } : {}),
  });
  if (room.events.length > LIMITS.maxEvents) room.events.shift();
}

// Don't make a newcomer visible or emit a join notice until a client proves receipt
// of the newly issued cookie. A lost initial response cannot leave a visible ghost.
function touch(room, player, now) {
  if (!player.admitted) {
    player.admitted = true;
    addEvent(room, player, 'join', now);
  }
  player.seenAt = now;
}

function makePlayer(room, { tokenHash, id }, now) {
  const player = {
    tokenHash, id, label: `Keeper ${id.slice(-6).toUpperCase()}`,
    ...GEOMETRY.spawn, cargo: null, bankedLight: 0, lastSeq: 0,
    joinedAt: now, seenAt: now, inputAt: now, admitted: false,
  };
  room.players.push(player);
  room.joins.push(now);
  return player;
}

const clamp = (value, lo, hi) => Math.min(hi, Math.max(lo, value));

function meetsCircle(x0, y0, x1, y1, { x, y, radius }) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const lengthSquared = dx * dx + dy * dy;
  const t = lengthSquared === 0 ? 0 : clamp(((x - x0) * dx + (y - y0) * dy) / lengthSquared, 0, 1);
  return (x - (x0 + dx * t)) ** 2 + (y - (y0 + dy * t)) ** 2 <= radius ** 2;
}

// Only this transition awards light. Caller supplies axes, never a position, duration,
// patch or reward. All side effects live in the room candidate until the CAS wins.
function move(room, player, { seq, dx, dy }, now) {
  const priorX = player.x;
  const priorY = player.y;
  const scale = LIMITS.speed * Math.min(now - player.inputAt, LIMITS.maxInputMs) /
    (1_000 * Math.max(1, Math.hypot(dx, dy)));
  player.x = clamp(priorX + dx * scale, 18, GEOMETRY.width - 18);
  player.y = clamp(priorY + dy * scale, 24, GEOMETRY.height - 16);
  player.inputAt = now;
  player.lastSeq = seq;
  touch(room, player, now);
  const contacts = (target) => meetsCircle(priorX, priorY, player.x, player.y, target);

  if (player.cargo) {
    if (!contacts(GEOMETRY.lantern)) return null;
    const { source, value } = player.cargo;
    const patch = source === 'west' ? 'east' : 'west';
    player.cargo = null;
    player.bankedLight += value;
    room.boost = { patch, until: now + LIMITS.boostMs };
    addEvent(room, player, 'bank', now, patch);
    return value;
  }

  const patch = PATCHES.find(contacts);
  if (!patch) return null;
  const slot = room.slots[patch.id].findIndex((until) => until <= now);
  if (slot === -1) return null;
  const boosted = room.boost?.patch === patch.id && room.boost.until > now;
  player.cargo = { source: patch.id, value: boosted ? 2 : 1 };
  room.slots[patch.id][slot] = now + LIMITS.refillMs;
  return null;
}

function snapshot(room, viewer, now) {
  const players = room.players.filter((p) => p === viewer || isVisible(p, now)).map((p) => ({
    id: p.id, label: p.label, x: p.x, y: p.y, carryValue: p.cargo?.value ?? 0,
  }));
  return {
    revision: room.revision, serverTime: now, players,
    patches: PATCHES.map((patch) => {
      const refillAt = room.slots[patch.id].map((until) => until > now ? until : null);
      return {
        ...patch, readySlots: refillAt.filter((time) => time === null).length, refillAt,
        boostUntil: room.boost?.patch === patch.id && room.boost.until > now ? room.boost.until : null,
      };
    }),
    self: { id: viewer.id, bankedLight: viewer.bankedLight, lastSeq: viewer.lastSeq },
    events: room.events.filter((event) => now - event.at < LIMITS.eventMs),
  };
}

module.exports = { GEOMETRY, LIMITS, emptyRoom, sessionAlive, prune, touch, makePlayer, move, snapshot };
