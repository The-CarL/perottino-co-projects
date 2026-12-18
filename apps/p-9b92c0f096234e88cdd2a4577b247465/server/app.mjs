import { createServer } from 'node:http';
import { randomBytes, randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { gzipSync } from 'node:zlib';
import { resolve } from 'node:path';
import { WebSocket, WebSocketServer } from 'ws';
import { HttpError, headers, json, readJson, requestIp, safeOrigin, serveAsset, throttle } from './http.mjs';

const SIM_HZ = 30;
const FRAME_MS = 1000 / SIM_HZ;
const SNAP_EVERY = 2;
const INPUT_EXPIRE_MS = 260;
const MAX_BUFFER = 96 * 1024;
const NEVER_INPUT = Object.freeze({ mx: 0, my: 0, aim: 0, fire: false });
const cleanRevision = raw => /^(?:[a-f0-9]{7,64}|local)$/.test(raw || '') ? raw : 'local';
const playerName = (session, id) => ({ name: session?.profile?.name || session?.profile?.displayName || `Rookie-${id.slice(0, 4).toUpperCase()}`, skin: session?.profile?.paint || session?.profile?.skin || 'desert', decals: session?.profile?.decals || 'none', reduceMotion: session?.profile?.reduceMotion === true });
const emptyCareer = () => ({ kills: 0, deaths: 0, seconds: 0, damage: 0 });

function rejectSocket(socket, code, reason) {
  const body = `${reason}\n`;
  if (socket.writable) {
    socket.end(`HTTP/1.1 ${code} ${reason}\r\nConnection: close\r\nContent-Type: text/plain\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
    socket.setTimeout(500, () => socket.destroy());
  }
  else socket.destroy();
}

export async function createApp({ arena, identity, origin, production = false, trustAlb = false, revision = 'local', publicDir = 'public', maxPlayers = 24, metricNamespace = '', log = console, csp, heartbeatMs = 15_000 } = {}) {
  if (!arena || !identity || !origin) throw new Error('Arena, identity and public origin are required');
  if (!Number.isInteger(maxPlayers) || maxPlayers < 1 || maxPlayers > 48) throw new Error('Invalid player cap');
  if (new URL(origin).origin !== origin || (production && !origin.startsWith('https://'))) throw new Error('Invalid configured origin');
  revision = cleanRevision(revision);
  const wsOrigin = origin.replace(/^http/, 'ws');
  csp ??= `default-src 'self'; connect-src 'self' ${wsOrigin}; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; worker-src 'self' blob:`;
  publicDir = resolve(publicDir);
  let configRevision = 0;
  const initial = await identity.loadConfig();
  if (initial) { arena.configure(initial.settings); configRevision = initial.revision; }
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024, perMessageDeflate: { threshold: 1024, serverNoContextTakeover: false, clientNoContextTakeover: true, zlibDeflateOptions: { level: 1, memLevel: 5 }, concurrencyLimit: 8 }, skipUTF8Validation: false });
  const peers = new Map();
  const upgradeSockets = new Set();
  let checkingUpgrades = 0;
  const perIp = new Map();
  const careerQueue = new Map();
  let draining = false;
  let configQueue = Promise.resolve();
  const limiter = throttle({ burst: 12, perSecond: 0.5 });
  const apiLimit = throttle({ burst: 120, perSecond: 3 });
  const accountWrites = throttle({ burst: 30, perSecond: 0.5 });
  let last = performance.now(), acc = 0, steps = 0, snapshotBytes = 0;
  let lastHealth = { avgTickMs: 0, peakTickMs: 0, droppedTicks: 0 };
  const freshMetrics = () => ({ joins: 0, rejects: 0, kills: 0, tickCount: 0, tickSum: 0, tickPeak: 0, dropped: 0, persistenceErrors: 0 });
  let metrics = freshMetrics();

  function status() {
    const current = arena.snapshot();
    const latestHealth = metrics.tickCount ? { avgTickMs: Math.round(100 * metrics.tickSum / metrics.tickCount) / 100, peakTickMs: Math.round(100 * metrics.tickPeak) / 100, droppedTicks: metrics.dropped } : lastHealth;
    return { players: peers.size, maxPlayers, authenticated: [...peers.values()].filter(p => p.subject && p.kind !== 'guest').length, bots: current.tanks.filter(t => t.bot).length, tick: current.tick, ...latestHealth, snapshotBytes, uptimeSeconds: Math.floor(process.uptime()), revision };
  }
  function writeMetrics() {
    lastHealth = { avgTickMs: Math.round((metrics.tickCount ? metrics.tickSum / metrics.tickCount : 0) * 100) / 100, peakTickMs: Math.round(metrics.tickPeak * 100) / 100, droppedTicks: metrics.dropped };
    const view = status();
    const values = { Players: view.players, RegisteredPlayers: view.authenticated, Bots: view.bots, Joins: metrics.joins, RejectedUpgrades: metrics.rejects, Kills: metrics.kills, AverageTickMs: view.avgTickMs, PeakTickMs: view.peakTickMs, DroppedTicks: metrics.dropped, SnapshotBytes: snapshotBytes, PersistenceErrors: metrics.persistenceErrors, Healthy: draining ? 0 : 1 };
    const cloud = metricNamespace ? { _aws: { Timestamp: Date.now(), CloudWatchMetrics: [{ Namespace: metricNamespace, Dimensions: [[]], Metrics: Object.keys(values).map(Name => ({ Name, Unit: Name.endsWith('Ms') ? 'Milliseconds' : Name.endsWith('Bytes') ? 'Bytes' : 'Count' })) }] } } : {};
    log.info(JSON.stringify({ ...cloud, ...values, event: 'arena.metrics', revision }));
    metrics = freshMetrics();
  }
  async function admin(req, res) {
    if (req.method !== 'GET' && req.method !== 'PUT') throw new HttpError(405, 'Method not allowed.');
    if ((req.method === 'PUT' || req.headers.origin !== undefined) && !safeOrigin(req, origin)) throw new HttpError(403, 'Wrong origin.');
    const session = await identity.getSession(req);
    if (!session || session.kind === 'guest') throw new HttpError(401, 'Sign in from the arena first.');
    if (session.admin !== true) throw new HttpError(403, 'An administrator account is required.');
    if (req.method === 'GET') {
      json(res, 200, { settings: arena.config, configRevision, status: status(), schema: arena.configSchema ?? null });
      return;
    }
    const body = await readJson(req);
    assertSettings(body);
    const job = async () => {
      if (body.configRevision !== configRevision) throw new HttpError(409, 'Settings changed. Refresh, then apply your edits.');
      // Validate without making a live change if the engine exposes a pure validator.
      let normalized;
      try { normalized = arena.validateConfig(body.settings, arena.config); } catch (err) {
        if (err instanceof RangeError || err instanceof TypeError) throw new HttpError(400, "One or more gameplay settings are out of range.");
        throw err;
      }
      const current = await identity.getSession(req);
      if (!current || current.admin !== true || current.subject !== session.subject) throw new HttpError(403, 'A current administrator session is required.');
      const persisted = await identity.saveConfig(normalized, configRevision, current).catch(err => {
        if (err.name === 'ConditionalCheckFailedException' || err.status === 409) throw new HttpError(409, 'Settings changed. Refresh, then apply your edits.');
        if (err.status === 403 || err.status === 400) throw new HttpError(err.status, 'Settings were rejected.');
        throw err;
      });
      try { arena.configure(persisted.settings); } catch (err) {
        // The shipped engine always validates before persistence. Do not mask a
        // contract regression or leak the AWS response into the console/client.
        log.error('arena.config_apply_failed');
        throw err;
      }
      configRevision = persisted.revision;
      log.info(JSON.stringify({ event: 'arena.config_updated', configRevision }));
      return { settings: arena.config, configRevision, status: status(), schema: arena.configSchema ?? null };
    };
    const apply = configQueue.then(job);
    configQueue = apply.catch(() => {});
    json(res, 200, await apply);
  }
  function assertSettings(body) {
    const patch = body.settings;
    if (!Number.isSafeInteger(body.configRevision) || !patch || typeof patch !== 'object' || Array.isArray(patch)) throw new HttpError(400, 'Invalid settings request.');
    const keys = Object.keys(patch);
    if (!keys.length || keys.length > 24) throw new HttpError(400, 'Choose at least one setting.');
    for (const key of keys) {
      if (!Object.hasOwn(arena.config, key)) throw new HttpError(400, 'Unknown setting.');
      const value = patch[key];
      const before = arena.config[key];
      const schema = arena.configSchema?.[key];
      if (typeof before !== typeof value || (typeof value === 'number' && (!Number.isFinite(value) || (schema && (value < (schema.min ?? -Infinity) || value > (schema.max ?? Infinity) || (String(schema.step) === '1' && !Number.isInteger(value)))))) || (typeof value === 'string' && (value.length > 32 || (schema?.options && !schema.options.includes(value))))) throw new HttpError(400, `Invalid value for ${key}.`);
    }
  }

  async function route(req, res) {
    headers(res, { production, policy: csp });
    const raw = req.url || '/';
    if (!raw.startsWith('/') || raw.startsWith('//')) throw new HttpError(400, 'Invalid path.');
    const path = new URL(raw, origin).pathname;
    if (path === '/healthz' && req.method === 'GET') return json(res, draining ? 503 : 200, { ok: !draining });
    if (path === '/version' && req.method === 'GET') return json(res, 200, { revision });
    if (path === '/ws') throw new HttpError(426, 'WebSocket required.');
    if (path.startsWith('/api/')) {
      const ip = requestIp(req, trustAlb);
      if (!apiLimit(ip)) throw new HttpError(429, 'Slow down and try again.');
      if (req.method !== 'GET' && req.method !== 'HEAD' && !safeOrigin(req, origin)) throw new HttpError(403, 'Wrong origin.');
      if (path === '/api/admin' || path === '/api/admin/config') return admin(req, res);
      if (req.method !== 'GET' && req.method !== 'HEAD' && !accountWrites(ip)) throw new HttpError(429, 'Slow down and try again.');
      if (await identity.handle(req, res, path)) return;
      throw new HttpError(404, 'Not found.');
    }
    return serveAsset(req, res, path, publicDir, revision);
  }
  const server = createServer({ maxHeaderSize: 12288, keepAliveTimeout: 60_000, headersTimeout: 15_000, requestTimeout: 20_000 }, (req, res) => {
    route(req, res).catch(err => {
      const status = err instanceof HttpError ? err.status : 500;
      if (status >= 500) log.error(JSON.stringify({ event: 'http.error', method: req.method }));
      if (!res.headersSent && !res.destroyed) json(res, status, { error: status >= 500 ? 'The arena could not complete that request. Try again.' : err.message });
      else if (!res.writableEnded) res.destroy();
    });
  });
  server.maxRequestsPerSocket = 2000;
  server.maxConnections = Math.max(128, maxPlayers * 6);

  function releaseIp(ip) {
    const count = perIp.get(ip) || 0;
    if (count > 1) perIp.set(ip, count - 1); else perIp.delete(ip);
  }
  let pending = 0;
  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => {});
    upgradeSockets.add(socket);
    socket.once('close', () => upgradeSockets.delete(socket));
    const deny = (code, message) => { metrics.rejects++; rejectSocket(socket, code, message); };
    if (req.url !== '/ws') return deny(404, 'Not Found');
    if (req.method !== 'GET' || req.headers.upgrade?.toLowerCase() !== 'websocket' || !safeOrigin(req, origin)) return deny(403, 'Forbidden');
    if (draining || peers.size + pending >= maxPlayers) return deny(503, 'Arena Full');
    const hasCookie = Boolean(req.headers.cookie);
    if (hasCookie && checkingUpgrades >= 12) return deny(503, 'Try Again');
    const ip = requestIp(req, trustAlb);
    if (!limiter(ip) || (perIp.get(ip) || 0) >= 10) return deny(429, 'Too Many Connections');
    perIp.set(ip, (perIp.get(ip) || 0) + 1);
    ++pending;
    socket.pause();
    let finished = false;
    const deadline = setTimeout(() => { clean(); rejectSocket(socket, 503, 'Try Again'); }, 3500);
    const clean = (keepIp = false) => {
      if (finished) return;
      finished = true;
      clearTimeout(deadline);
      socket.off('close', onClose);
      --pending;
      if (!keepIp) releaseIp(ip);
    };
    const onClose = () => clean();
    socket.once('close', onClose);
    if (hasCookie) ++checkingUpgrades;
    Promise.resolve().then(() => hasCookie ? identity.getSession(req) : null).catch(() => null).finally(() => {
      if (hasCookie) --checkingUpgrades;
    }).then(session => {
      if (finished || socket.destroyed) return;
      if (draining) { clean(); return deny(503, 'Try Again'); }
      let accepted = false;
      try {
        wss.handleUpgrade(req, socket, head, ws => {
          accepted = true;
          clean(true);
          socket.resume();
          join(ws, req, ip, session);
        });
      } catch { socket.destroy(); }
      if (!accepted) clean();
    });
  });

  function send(ws, data, compress = false) {
    if (ws.readyState === WebSocket.OPEN && ws.bufferedAmount < MAX_BUFFER) ws.send(data, { compress }, () => {});
  }
  function join(ws, req, ip, session) {
    let id;
    do { id = randomBytes(9).toString('base64url'); } while (peers.has(id));
    const profile = playerName(session, id);
    const subject = session?.subject || null;
    const now = performance.now();
    const peer = { id, ws, subject, kind: session?.kind, profile, lastInput: 0, intent: NEVER_INPUT, seq: -1, alive: true, tokens: 55, tokenTime: now, pending: emptyCareer(), lastCareer: now, checkingSession: false, authReq: { headers: { cookie: req.headers.cookie } } };
    ws.on('error', () => {});
    ws.on('close', () => {
      releaseIp(ip);
      if (!peers.delete(id)) return;
      arena.removePlayer(id);
      flushCareer(peer);
      void writeCareer();
    });
    try { arena.addPlayer(id, profile); } catch { ws.close(1013, 'Arena full'); return; }
    peers.set(id, peer);
    ++metrics.joins;
    ws.on('pong', () => { peer.alive = true; });
    ws.on('message', (packet, binary) => {
      const now = performance.now();
      peer.tokens = Math.min(55, peer.tokens + 45 * Math.max(0, now - peer.tokenTime) / 1000);
      peer.tokenTime = now;
      if (--peer.tokens < 0) { ws.close(1008, 'Input rate exceeded'); return; }
      if (binary) { ws.close(1003, 'Text required'); return; }
      let m;
      try { m = JSON.parse(packet.toString()); } catch { return; }
      if (m?.t === 'features' && typeof m.gzipSnapshots === 'boolean') { peer.gzip = m.gzipSnapshots; return; }
      if (m?.t === 'ping' && Number.isFinite(m.ts)) { send(ws, JSON.stringify({ t: 'pong', ts: m.ts })); return; }
      if (m?.t !== 'input' || !Number.isSafeInteger(m.seq) || m.seq <= peer.seq || !Number.isFinite(m.mx) || !Number.isFinite(m.my) || !Number.isFinite(m.aim) || typeof m.fire !== 'boolean') return;
      if (Math.abs(m.mx) > 1.005 || Math.abs(m.my) > 1.005 || Math.abs(m.aim) > 10_000) return;
      const magnitude = Math.max(1, Math.hypot(m.mx, m.my));
      peer.seq = m.seq;
      peer.lastInput = now;
      peer.intent = { seq: m.seq, mx: m.mx / magnitude, my: m.my / magnitude, aim: Math.atan2(Math.sin(m.aim), Math.cos(m.aim)), fire: m.fire };
    });
    send(ws, JSON.stringify({ t: 'welcome', id, world: arena.world, profile, simHz: SIM_HZ }), true);
  }

  function flushCareer(peer) {
    if (!peer.subject) return;
    const now = performance.now();
    const seconds = Math.floor(Math.max(0, now - peer.lastCareer) / 1000);
    peer.pending.seconds += seconds;
    peer.lastCareer += seconds * 1000;
    const delta = peer.pending;
    peer.pending = emptyCareer();
    if (!Object.values(delta).some(Boolean)) return;
    // Match IDs here are idempotent checkpoint identifiers for a continuous arena.
    // Keeping immutable payloads on retries avoids duplicating uncertain writes.
    if (careerQueue.size >= 512) { metrics.persistenceErrors++; return; }
    const matchId = randomUUID();
    careerQueue.set(matchId, { subject: peer.subject, delta, after: 0, fails: 0 });
  }
  let writingCareer = null;
  function writeCareer() {
    if (writingCareer) return writingCareer;
    const now = Date.now();
    writingCareer = Promise.allSettled([...careerQueue.entries()].filter(([, entry]) => entry.after <= now).slice(0, 24).map(async ([matchId, entry]) => {
      try {
        await identity.addCareer(entry.subject, { matchId, ...entry.delta, score: entry.delta.kills * 100, winner: false });
        careerQueue.delete(matchId);
      } catch {
        ++metrics.persistenceErrors;
        entry.after = now + Math.min(60_000, 1000 * (2 ** ++entry.fails));
      }
    })).finally(() => { writingCareer = null; });
    return writingCareer;
  }
  function simulate() {
    const now = performance.now(), elapsed = now - last;
    if (elapsed > FRAME_MS * 5) metrics.dropped += Math.floor(elapsed / FRAME_MS) - 4;
    acc += Math.min(elapsed, FRAME_MS * 5);
    last = now;
    let broadcast = false;
    const events = [];
    while (acc >= FRAME_MS) {
      const started = performance.now();
      for (const peer of peers.values()) {
        const intent = now - peer.lastInput <= INPUT_EXPIRE_MS ? peer.intent : { mx: 0, my: 0, aim: peer.intent.aim, fire: false };
        arena.input(peer.id, intent);
      }
      arena.step(1 / SIM_HZ);
      for (const event of arena.drainEvents()) {
        events.push(event);
        if (event.type === 'damage' && Number.isFinite(event.amount) && event.amount > 0) {
          const attacker = peers.get(event.attacker);
          if (attacker?.subject) attacker.pending.damage += Math.round(event.amount);
        }
        if (event.type === 'kill') {
          ++metrics.kills;
          const killer = peers.get(event.killer), victim = peers.get(event.victim);
          if (killer?.subject && killer !== victim) ++killer.pending.kills;
          if (victim?.subject) ++victim.pending.deaths;
        }
      }
      const tickCost = performance.now() - started;
      metrics.tickSum += tickCost;
      metrics.tickPeak = Math.max(metrics.tickPeak, tickCost);
      ++metrics.tickCount;
      ++steps;
      broadcast ||= steps % SNAP_EVERY === 0;
      acc -= FRAME_MS;
    }
    pendingEvents.push(...events);
    if (pendingEvents.length > 120) pendingEvents.splice(0, pendingEvents.length - 120);
    if (broadcast) {
      const recent = pendingEvents.splice(0);
      if (peers.size) {
        const data = JSON.stringify({ ...arena.snapshot(), t: 'snapshot', ts: Date.now(), events: recent });
        snapshotBytes = Buffer.byteLength(data);
        let gzipped;
        for (const peer of peers.values()) {
          if (peer.gzip) {
            gzipped ??= gzipSync(data, { level: 1 });
            send(peer.ws, gzipped);
          } else send(peer.ws, data, true);
        }
      }
    }
  }
  const pendingEvents = [];

  function heartbeat() {
    for (const peer of peers.values()) {
      if (!peer.alive || peer.ws.bufferedAmount > MAX_BUFFER * 2) { peer.ws.terminate(); continue; }
      peer.alive = false;
      if (peer.ws.readyState === WebSocket.OPEN) peer.ws.ping(undefined, false, () => {});
      if (peer.subject && !peer.checkingSession) {
        peer.checkingSession = true;
        // An unverifiable account cannot keep using an authenticated socket
        // indefinitely. A reconnect can still enter the public arena as a guest.
        const requireFreshAccount = () => {
          if (peer.kind === 'account' && peers.has(peer.id)) peer.ws.close(1013, 'Account check unavailable');
        };
        const deadline = setTimeout(requireFreshAccount, 3500);
        deadline.unref();
        Promise.resolve().then(() => identity.getSession(peer.authReq)).then(current => {
          if (!peers.has(peer.id)) return;
          if (current?.subject !== peer.subject) { peer.ws.close(4001, 'Session changed'); return; }
          const next = playerName(current, peer.id);
          if (peer.profile.name !== next.name || peer.profile.skin !== next.skin || peer.profile.decals !== next.decals) {
            peer.profile = next;
            arena.setProfile(peer.id, next);
          }
        }).catch(requireFreshAccount).finally(() => {
          clearTimeout(deadline);
          peer.checkingSession = false;
        });
      }
    }
  }
  const timers = [setInterval(simulate, FRAME_MS / 2), setInterval(heartbeat, heartbeatMs), setInterval(() => {
    for (const peer of peers.values()) flushCareer(peer);
    void writeCareer();
  }, 45_000), setInterval(writeMetrics, 60_000)];
  for (const timer of timers) timer.unref();

  async function close() {
    if (draining) return;
    draining = true;
    for (const timer of timers) clearInterval(timer);
    for (const peer of peers.values()) { flushCareer(peer); peer.ws.close(1012, 'Arena restarting'); }
    const end = new Promise(resolve => server.close(resolve));
    const timeout = setTimeout(() => {
      for (const socket of upgradeSockets) socket.destroy();
      server.closeAllConnections();
    }, 900);
    timeout.unref();
    let writeDeadline;
    await Promise.race([
      (async () => { await writeCareer(); if (careerQueue.size) await writeCareer(); })(),
      new Promise(resolve => { writeDeadline = setTimeout(resolve, 7500); writeDeadline.unref(); }),
    ]);
    clearTimeout(writeDeadline);
    if (careerQueue.size) log.error(JSON.stringify({ event: 'arena.career_drain_incomplete', pending: careerQueue.size }));
    await end;
    if (!upgradeSockets.size) clearTimeout(timeout);
    wss.close();
  }
  return { server, close, status };
}
