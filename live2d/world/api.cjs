'use strict';

const { createHash, randomBytes, randomInt } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const legacyWorld = { ...require('./world.cjs'), schema: 1 };

const COOKIE = '__Host-lantern-guest';
const BODY_BYTES = 256;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const ATTEMPTS = 3;
const ROUTES = new Map([
  ['/api/play/join', 'POST'], ['/api/play/state', 'GET'], ['/api/play/input', 'POST'],
]);
const READ_ONLY = Symbol('read only');
const INVALID = Symbol('invalid');

function response(statusCode, payload, { cookie, allow, retryAfter } = {}) {
  const headers = {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'private, no-store, max-age=0',
    'x-content-type-options': 'nosniff',
    ...(allow ? { allow } : {}),
    ...(retryAfter ? { 'retry-after': String(retryAfter) } : {}),
  };
  return { statusCode, headers, body: JSON.stringify(payload), ...(cookie ? { cookies: [cookie] } : {}) };
}

function error(status, name, details, options) {
  return response(status, { error: name, ...details }, options);
}

function parseBody(event, headers, optional) {
  const body = event.body ?? '';
  if (optional && body === '') return {};
  if (typeof body !== 'string' || body.length > Math.ceil(BODY_BYTES / 3) * 4) return INVALID;
  if (!/^application\/json(?:\s*;\s*charset\s*=\s*utf-8)?$/i.test(headers['content-type'] ?? '')) return INVALID;
  try {
    const bytes = event.isBase64Encoded ? Buffer.from(body, 'base64') : Buffer.from(body, 'utf8');
    if (bytes.length > BODY_BYTES || (event.isBase64Encoded && body !== bytes.toString('base64'))) return INVALID;
    const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    return data && typeof data === 'object' && !Array.isArray(data) ? data : INVALID;
  } catch {
    return INVALID;
  }
}

function validInput(data, canReset) {
  if (data === INVALID || !Number.isSafeInteger(data.seq) || data.seq <= 0) return false;
  const size = Object.keys(data).length;
  if (canReset && size === 2 && data.action === 'play_again') return true;
  return size === 3 && Number.isFinite(data.dx) && Math.abs(data.dx) <= 1 &&
    Number.isFinite(data.dy) && Math.abs(data.dy) <= 1;
}

function validQuery(raw, isState) {
  if (!raw) return true;
  if (!isState || typeof raw !== 'string' || raw.length > 96) return false;
  const entries = [...new URLSearchParams(raw)];
  return entries.length === 1 && entries[0][0] === 'since' &&
    /^(0|[1-9]\d{0,15})$/.test(entries[0][1]) && Number.isSafeInteger(Number(entries[0][1]));
}

function guestCookie(event, headers) {
  const lines = event.cookies ?? (headers.cookie === undefined ? [] : [headers.cookie]);
  if (!Array.isArray(lines) || lines.length > 64) return INVALID;
  let bytes = 0;
  let token;
  for (const line of lines) {
    if (typeof line !== 'string' || (bytes += line.length) > 8_192) return INVALID;
    for (const part of line.split(';')) {
      const [name, value, extra] = part.trim().split('=');
      if (name !== COOKIE) continue;
      if (token || extra !== undefined || !TOKEN.test(value ?? '')) return INVALID;
      token = value;
    }
  }
  return token ?? null;
}

const digest = (token) => createHash('sha256').update(token, 'ascii').digest('base64url');
function createPlayHandler({ store, origin, clock = Date.now, sleep = delay, world = legacyWorld } = {}) {
  const parsed = new URL(origin);
  if (parsed.protocol !== 'https:' || parsed.origin !== origin) throw new TypeError('Expected exact canonical HTTPS origin');
  if (typeof store?.read !== 'function' || typeof store?.compareAndSet !== 'function') throw new TypeError('Expected room store');
  const { LIMITS, schema, emptyRoom, sessionAlive, prune, touch, makePlayer, move, snapshot, reset } = world;
  const generatedCookie = (token) =>
    `${COOKIE}=${token}; Path=/; Max-Age=${LIMITS.lifetimeMs / 1_000}; Secure; HttpOnly; SameSite=Strict`;
  const sendSnapshot = (room, player, now, cookie, inputResult) => {
    const body = snapshot(room, player, now);
    if (reset && inputResult) body.inputResult = inputResult;
    return response(200, body, { cookie });
  };

  // Lambda Function URL / API Gateway HTTP payload v2. No host/forwarded-host trust.
  return async function play(event) {
    const path = event?.rawPath;
    const method = event?.requestContext?.http?.method;
    const requiredMethod = ROUTES.get(path);
    if (!requiredMethod) return error(404, 'not_found');
    if (method !== requiredMethod) return error(405, 'method_not_allowed', null, { allow: requiredMethod });
    const headers = Object.fromEntries(Object.entries(event.headers ?? {}).map(([key, value]) => [key.toLowerCase(), value]));
    const fetchSite = headers['sec-fetch-site'];
    if ((fetchSite !== undefined && fetchSite !== 'same-origin' && fetchSite !== 'none') ||
        ((method === 'POST' || headers.origin !== undefined) && headers.origin !== origin)) {
      return error(403, 'origin_forbidden');
    }

    const join = path === '/api/play/join';
    const state = path === '/api/play/state';
    if (!validQuery(event.rawQueryString, state)) return error(400, 'invalid_query');
    const data = state ? null : parseBody(event, headers, join);
    if ((join && (data === INVALID || Object.keys(data).length !== 0)) || (!join && !state && !validInput(data, !!reset))) {
      return error(400, 'invalid_body');
    }
    const token = guestCookie(event, headers);
    if (token === INVALID) return error(401, 'session_ended');
    if (!join && token === null) return error(401, 'session_required');
    const tokenHash = token ? digest(token) : null;

    // Never silently retry an ambiguous write. Only a definitive conditional miss is
    // retried; callers can reconcile a lost input response by reading their lastSeq.
    try {
      for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
        const prior = await store.read();
        if (prior && prior.schema !== schema) throw new Error('Unsupported room schema');
        const room = prior ?? emptyRoom();
        const now = Math.max(clock(), room.updatedAt);
        let player = tokenHash === null ? null : room.players.find((p) => p.tokenHash === tokenHash && sessionAlive(p, now));
        let cookie;
        let change = READ_ONLY;
        if (!player) {
          if (!join) return error(401, 'session_ended');
          prune(room, now);
          if (room.players.length >= LIMITS.maxGuests) return error(503, 'room_full', null, { retryAfter: 5 });
          if (room.joins.length >= LIMITS.joinsPerWindow) return error(429, 'join_rate_limited', null, { retryAfter: 1 });
          const nextToken = randomBytes(32).toString('base64url');
          const id = `keeper_${randomBytes(9).toString('hex')}`;
          player = makePlayer(room, { tokenHash: digest(nextToken), id }, now);
          cookie = generatedCookie(nextToken);
          change = true;
        } else if (join || state) {
          // Repeated join with a cookie behaves like state; never create another player
          // or change the hard expiry. State heartbeats at most once per five seconds.
          if (!player.admitted || now - player.seenAt >= LIMITS.heartbeatMs) {
            touch(room, player, now);
            change = true;
          }
        } else if (data.seq > player.lastSeq) {
          if (data.seq !== player.lastSeq + 1) return error(409, 'sequence_gap', { lastSeq: player.lastSeq });
          const retryInMs = LIMITS.minInputMs - (now - player.inputAt);
          if (retryInMs > 0) return error(429, 'input_rate_limited', { retryInMs });
          if (data.action === 'play_again') {
            if (!reset(room, player, data, now)) return error(409, 'chart_incomplete');
          } else {
            move(room, player, data, now);
          }
          change = true;
        }
        if (change === READ_ONLY) return sendSnapshot(room, player, now, cookie, !join && !state ? 'replay' : null);

        const previousRevision = prior?.revision ?? null;
        prune(room, now);
        room.revision += 1;
        room.updatedAt = now;
        if (await store.compareAndSet(previousRevision, room)) {
          return sendSnapshot(room, player, now, cookie, !join && !state ? 'committed' : null);
        }
        if (attempt + 1 < ATTEMPTS) await sleep(randomInt(8, 25) * (attempt + 1));
      }
      return error(503, 'room_busy', null, { retryAfter: 1 });
    } catch {
      // Do not echo infrastructure errors or log requests, cookies or room contents.
      return error(503, 'temporarily_unavailable', null, { retryAfter: 1 });
    }
  };
}

module.exports = { createPlayHandler };
