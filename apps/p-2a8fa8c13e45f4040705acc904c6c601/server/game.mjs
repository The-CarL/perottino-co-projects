import { randomBytes } from 'node:crypto';
import { STATUS_CODES } from 'node:http';
import { isIP } from 'node:net';
import { performance } from 'node:perf_hooks';
import { WebSocket, WebSocketServer } from 'ws';
import { map } from './arena.mjs';
import { Battlefield, gameConfig, parseInput, TICK_MS, TICK_RATE } from './world.mjs';

const MAX_CONNECTIONS = 24;
const MAX_UPGRADES = 16;
const MAX_PER_SOURCE = 4;
const MAX_AUTH_IN_FLIGHT = 48;
const MAX_STATS_WRITES = 48;
const VERIFY_DEADLINE_MS = 1800;
const VERIFY_EVERY_MS = 12000;
const LOGOUT_FENCE_MS = 8000;
const MAX_LOGOUT_FENCES = 128;
const HEARTBEAT_MS = 15000;
const MAX_BACKLOG = 128 * 1024;
const MAX_PAYLOAD = 768;
const INPUT_RATE = 34; // Official clients send 20 Hz (at most 30), plus loss-of-focus neutral.
const INPUT_BURST = 12;
const WS_KEY = /^[+/0-9A-Za-z]{22}==$/;

function canonicalAddress(value) {
  if (typeof value !== 'string' || !value || value.length > 80 || value.includes('%')) return null;
  // The optional ALB client-port mode uses 1.2.3.4:port or [IPv6]:port.
  const address = value.match(/^\[([0-9a-f:.]+)\]:\d{1,5}$/i)?.[1]
    ?? value.match(/^([\d.]+):\d{1,5}$/)?.[1] ?? value;
  const version = isIP(address);
  if (version === 4) return address;
  if (version !== 6) return null;
  const canonical = new URL(`http://[${address}]/`).hostname.slice(1, -1);
  // Native and mapped IPv4 from dual-stack sockets share one source bucket.
  const mapped = canonical.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (!mapped) return canonical;
  const hi = parseInt(mapped[1], 16);
  const lo = parseInt(mapped[2], 16);
  return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
}

function connectionSource(req, socket, trustAlb) {
  const forwarded = req.headers['x-forwarded-for'];
  // Opt in only with ALB append mode and a target that *only* accepts ingress
  // from that owned ALB. All earlier entries may be supplied by the visitor.
  const appended = trustAlb && typeof forwarded === 'string' && req.headersDistinct?.['x-forwarded-for']?.length === 1
    ? canonicalAddress(forwarded.slice(forwarded.lastIndexOf(',') + 1).trim()) : null;
  return appended || canonicalAddress(socket.remoteAddress) || '(unknown)';
}

function reject(socket, code) {
  if (socket.destroyed || !socket.writable) return;
  socket.end(`HTTP/1.1 ${code} ${STATUS_CODES[code]}\r\nConnection: close\r\nCache-Control: no-store\r\nContent-Length: 0\r\n\r\n`);
  socket.setTimeout(750, () => socket.destroy());
}

function bucket(now, rate, burst) {
  return { at: now, tokens: burst, rate, burst };
}

function consume(b, now) {
  b.tokens = Math.min(b.burst, b.tokens + (now - b.at) * b.rate / 1000);
  b.at = now;
  if (b.tokens < 1) return false;
  b.tokens--;
  return true;
}

function withDeadline(promise, ms) {
  let timer;
  const deadline = new Promise((resolve) => { timer = setTimeout(() => resolve(null), ms); timer.unref(); });
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}

export function installGame({ server, origin, config, onStats, sessionFor, trustAlb = false }) {
  const boot = performance.now();
  const wss = new WebSocketServer({
    noServer: true, perMessageDeflate: false, autoPong: false, maxPayload: MAX_PAYLOAD,
    maxFragments: 16, maxBufferedChunks: 64, closeTimeout: 1200,
  });
  const peers = new Map();
  const accounts = new Map();
  const upgrades = new Set();
  const finishing = new Set();
  const finishingSessions = new Map();
  const logoutFences = new Map();
  const sourceCounts = new Map();
  const tickSamples = new Float64Array(256);
  let nextGuest = 0;
  let statsErrors = 0;
  let authInFlight = 0;
  let statsInFlight = 0;
  let closed = false;
  let shutdown;
  let liveConfig;
  let tickMs = 0;
  let sampleCount = 0;
  let droppedTicks = 0;
  let joins = 0;
  let messages = 0;

  function readConfig() {
    try { liveConfig = gameConfig(config?.(), liveConfig); }
    catch { liveConfig = gameConfig(null, liveConfig); }
    return liveConfig;
  }

  const world = new Battlefield({ config: readConfig(), onDelta(id, key) {
    const peer = peers.get(id);
    if (peer?.accountId) peer.delta[key] = (peer.delta[key] || 0) + 1;
  } });

  function verify(req) {
    if (!sessionFor || authInFlight >= MAX_AUTH_IN_FLIGHT) return Promise.resolve(null);
    authInFlight++;
    const lookup = Promise.resolve().then(() => sessionFor(req)).then((account) => {
      if (!account || typeof account.id !== 'string' || !account.id || account.id.length > 200) return null;
      const sessionKey = typeof account.sessionKey === 'string' && account.sessionKey.length <= 200 ? account.sessionKey : null;
      return { id: account.id, name: account.name, skin: account.skin, sessionKey };
    }).catch(() => null).finally(() => { authInFlight--; });
    return withDeadline(lookup, VERIFY_DEADLINE_MS);
  }

  function flush(peer) {
    if (!onStats || peer.writing || !Object.keys(peer.delta).length) return Promise.resolve();
    if (statsInFlight >= MAX_STATS_WRITES) {
      if (peer.ended) statsErrors++;
      return Promise.resolve();
    }
    const delta = peer.delta;
    peer.delta = {};
    statsInFlight++;
    // An ambiguous backend failure is not retried as a blind additive write.
    peer.writing = Promise.resolve().then(() => onStats(peer.accountId, delta)).catch(() => {
      statsErrors++;
    }).finally(() => {
      statsInFlight--;
      peer.writing = null;
    });
    return peer.writing;
  }

  function checkAccount(peer) {
    if (!peer.accountId || peer.revoked) return Promise.resolve();
    if (peer.checking) return peer.checking;
    peer.authDue = performance.now() + VERIFY_EVERY_MS;
    peer.checking = verify(peer.req).then((account) => {
      if (peer.logoutAuthorized) return; // The identity logout already verified this exact session.
      if (account?.id !== peer.accountId || account.sessionKey !== peer.sessionKey) {
        peer.revoked = true;
        peer.delta = {};
        kick(peer, 1008, 'Session ended');
        return;
      }
      // Expiry and sign-out are checked before writing any batch.
      // A stalled write must not delay later session validation.
      void flush(peer);
    }).finally(() => { peer.checking = null; });
    return peer.checking;
  }

  function finish(peer) {
    if (peer.ended) return peer.finalizing;
    peer.ended = true;
    peers.delete(peer.player.id);
    if (accounts.get(peer.accountId) === peer) accounts.delete(peer.accountId);
    world.remove(peer.player.id);
    if (peer.accountId && !peer.revoked && (peer.checking || peer.writing || Object.keys(peer.delta).length)) {
      const { promise: signedOut, resolve: release } = Promise.withResolvers();
      peer.releaseFinalizer = release;
      const key = peer.sessionKey;
      const pending = key ? (finishingSessions.get(key) ?? new Set()) : null;
      if (pending) {
        pending.add(peer);
        finishingSessions.set(key, pending);
      }
      const task = (async () => {
        // Logout was just authorized by the HTTP handler for this exact
        // session; it can take over even after the socket already closed.
        if (!peer.logoutAuthorized && peer.checking) await Promise.race([peer.checking, signedOut]);
        if (!peer.logoutAuthorized && peer.writing) await Promise.race([withDeadline(peer.writing, 2400), signedOut]);
        if (peer.logoutAuthorized && peer.writing) await withDeadline(peer.writing, 1000);
        if (Object.keys(peer.delta).length && !peer.writing) {
          if (!peer.logoutAuthorized) await Promise.race([checkAccount(peer), signedOut]);
          if (peer.logoutAuthorized) void flush(peer);
          if (peer.writing) await withDeadline(peer.writing, peer.logoutAuthorized ? 1000 : 2400);
        } else if (Object.keys(peer.delta).length) {
          statsErrors++;
        }
      })().finally(() => {
        finishing.delete(task);
        if (pending) {
          pending.delete(peer);
          if (!pending.size) finishingSessions.delete(key);
        }
      });
      finishing.add(task);
      peer.finalizing = task;
    }
    return peer.finalizing;
  }

  function kick(peer, code, reason) {
    const finalizing = finish(peer);
    if (peer.ws.readyState === WebSocket.OPEN) peer.ws.close(code, reason);
    return finalizing;
  }

  function pruneFences(now) {
    for (const [key, fence] of logoutFences) if (fence.until <= now) logoutFences.delete(key);
  }

  // Called internally only by the HTTP identity handler, after it verifies the
  // current session and before it revokes that session. Stop accepting input
  // and save already-earned progress; another login for this ID is independent.
  function drainSession({ id, sessionKey } = {}) {
    if (!id || !sessionKey) return Promise.resolve();
    const now = performance.now();
    pruneFences(now);
    const existing = logoutFences.get(sessionKey);
    if (existing?.id === id) return existing.task;
    const fence = { id, until: now + LOGOUT_FENCE_MS, task: null };
    // An upgrade already awaiting verification may not have a seat yet.
    if (logoutFences.size < MAX_LOGOUT_FENCES) logoutFences.set(sessionKey, fence);
    const pending = [...(finishingSessions.get(sessionKey) ?? [])];
    const active = accounts.get(id);
    if (active?.sessionKey === sessionKey) pending.push(active);
    const tasks = [];
    for (const peer of pending) {
      if (peer.accountId !== id || peer.revoked) continue;
      peer.logoutAuthorized = true;
      peer.releaseFinalizer?.();
      tasks.push(kick(peer, 1000, 'Signed out'));
    }
    fence.task = tasks.length
      ? withDeadline(Promise.allSettled(tasks), 2200).then(() => undefined)
      : Promise.resolve();
    return fence.task;
  }

  function send(ws, text) {
    if (ws.readyState !== WebSocket.OPEN) return;
    ws.send(text, (err) => { if (err) ws.terminate(); });
  }

  function attach(ws, req, account) {
    joins++;
    const id = `h${randomBytes(8).toString('hex')}`;
    const player = world.add(id, { name: account?.name || `Guest ${++nextGuest}`, skin: account?.skin });
    const now = performance.now();
    const peer = {
      ws, req: account ? req : null, player, accountId: account?.id, sessionKey: account?.sessionKey ?? null, ended: false,
      inputBudget: bucket(now, INPUT_RATE, INPUT_BURST), controlBudget: bucket(now, 2, 6),
      bad: 0, over: 0, checking: null, writing: null, revoked: false, delta: {},
      authDue: now + VERIFY_EVERY_MS, pingToken: null, slowSince: 0,
    };
    peers.set(id, peer);
    if (peer.accountId) accounts.set(peer.accountId, peer);
    ws.on('error', () => { finish(peer); });
    ws.once('close', () => finish(peer));
    ws.on('pong', (data) => {
      if (!consume(peer.controlBudget, performance.now())) { kick(peer, 1008, 'Control frame limit'); return; }
      if (peer.pingToken?.equals(data)) peer.pingToken = null;
    });
    ws.on('ping', (data) => {
      if (!peer.ended && consume(peer.controlBudget, performance.now())) ws.pong(data);
      else kick(peer, 1008, 'Control frame limit');
    });
    ws.on('message', (data, binary) => {
      if (peer.ended) return;
      messages++;
      if (!consume(peer.inputBudget, performance.now())) {
        if (++peer.over >= 16) kick(peer, 1008, 'Input rate limit');
        return;
      }
      if (binary) { kick(peer, 1003, 'Text input only'); return; }
      let input;
      try { input = parseInput(JSON.parse(data.toString())); }
      catch { /* malformed frame */ }
      if (!input || !world.input(id, input)) {
        if (++peer.bad >= 8) kick(peer, 1008, 'Invalid or stale input');
        return;
      }
      peer.bad = Math.max(0, peer.bad - 1);
      peer.over = Math.max(0, peer.over - 0.2);
    });
    send(ws, JSON.stringify({ type: 'welcome', id, map, config: world.config, tickRate: TICK_RATE }));
  }

  function upgrade(req, socket, head) {
    if (req.url?.split('?', 1)[0] !== '/play') return; // Other upgrade paths belong to their own handlers.
    socket.on('error', () => socket.destroy());
    if (req.url !== '/play' || req.method !== 'GET' || req.headers.upgrade?.toLowerCase() !== 'websocket'
      || req.headers['sec-websocket-version'] !== '13' || !WS_KEY.test(req.headers['sec-websocket-key'] || '')
      || req.headers['sec-websocket-protocol'] || head.length > 4096) { reject(socket, 400); return; }
    if (!origin || req.headers.origin !== origin) { reject(socket, 403); return; }
    if (closed || wss.clients.size + upgrades.size >= MAX_CONNECTIONS || upgrades.size >= MAX_UPGRADES) {
      reject(socket, 503); return;
    }
    const source = connectionSource(req, socket, trustAlb === true);
    if ((sourceCounts.get(source) ?? 0) >= MAX_PER_SOURCE) { reject(socket, 429); return; }
    sourceCounts.set(source, (sourceCounts.get(source) ?? 0) + 1);
    socket.pause();
    upgrades.add(socket);
    const forget = () => {
      upgrades.delete(socket);
      const count = sourceCounts.get(source);
      if (count === 1) sourceCounts.delete(source);
      else if (count) sourceCounts.set(source, count - 1);
    };
    socket.once('close', forget);
    // Verified membership is established only by the identity module. No
    // session (or a temporary lookup failure) still permits unscored play.
    verify(req).then((account) => {
      const pending = upgrades.delete(socket);
      if (!pending || closed || socket.destroyed || !socket.readable || !socket.writable) { socket.destroy(); return; }
      const fence = account?.sessionKey && logoutFences.get(account.sessionKey);
      if (account && (accounts.has(account.id) || (fence?.id === account.id && fence.until > performance.now()))) {
        reject(socket, 409); return;
      }
      try {
        wss.handleUpgrade(req, socket, head, (ws) => {
          attach(ws, req, account);
          socket.resume();
        });
      } catch { socket.destroy(); }
    }).catch(() => { socket.destroy(); });
  }

  server.on('upgrade', upgrade);

  function publish() {
    // One shared serialized world per frame; ack is the only per-socket field.
    const snapshot = world.snapshot();
    if (!peers.size) return;
    const shared = JSON.stringify(snapshot).slice(0, -1);
    const now = performance.now();
    for (const peer of peers.values()) {
      if (peer.ws.bufferedAmount > MAX_BACKLOG) {
        peer.slowSince ||= now;
        if (peer.ws.bufferedAmount > MAX_BACKLOG * 4 || now - peer.slowSince > 5000) peer.ws.terminate();
        continue;
      }
      peer.slowSince = 0;
      send(peer.ws, `${shared},"ack":${peer.player.ack}}`);
    }
  }

  let scheduled = performance.now() + TICK_MS;
  let timer;
  function run() {
    if (closed) return;
    const start = performance.now();
    const elapsed = Math.max(0, start - scheduled);
    const due = 1 + Math.floor(elapsed / TICK_MS);
    const steps = Math.min(due, 4);
    droppedTicks += due - steps;
    scheduled += due * TICK_MS;
    for (let i = 0; i < steps; i++) {
      if (world.tick % 8 === 0) world.configure(readConfig());
      world.step();
    }
    if ((world.tick - steps) % 2 + steps >= 2) publish();
    // Smooth active CPU time rather than cadence, which is always fixed 30 Hz.
    const activeMs = performance.now() - start;
    tickMs += (activeMs - tickMs) * 0.05;
    tickSamples[sampleCount++ % tickSamples.length] = activeMs;
    timer = setTimeout(run, Math.max(1, Math.ceil(scheduled - performance.now())));
    timer.unref();
  }
  timer = setTimeout(run, Math.ceil(TICK_MS));
  timer.unref();

  const heartbeat = setInterval(() => {
    for (const peer of peers.values()) {
      if (peer.ws.readyState !== WebSocket.OPEN || peer.pingToken) { peer.ws.terminate(); continue; }
      peer.pingToken = randomBytes(8);
      peer.ws.ping(peer.pingToken, (err) => { if (err) peer.ws.terminate(); });
    }
  }, HEARTBEAT_MS);
  heartbeat.unref();

  const authSweep = setInterval(() => {
    const now = performance.now();
    pruneFences(now);
    for (const peer of peers.values()) if (peer.accountId && now >= peer.authDue) void checkAccount(peer);
  }, 500);
  authSweep.unref();

  function status() {
    const recent = tickSamples.slice(0, Math.min(sampleCount, tickSamples.length)).sort();
    const p95 = recent[Math.ceil(recent.length * 0.95) - 1] ?? 0;
    return {
      humans: peers.size, bots: world.botCount, players: world.players.size, connections: peers.size, capacity: MAX_CONNECTIONS,
      tick: world.tick, tickRate: TICK_RATE, tickMs: Math.round(tickMs * 1000) / 1000,
      tickP95Ms: Math.round(p95 * 1000) / 1000, droppedTicks, uptime: Math.floor((performance.now() - boot) / 1000),
      joins, messages, combatKills: world.combatKills, statsErrors,
    };
  }

  function close() {
    if (shutdown) return shutdown;
    closed = true;
    server.removeListener('upgrade', upgrade);
    clearTimeout(timer);
    clearInterval(heartbeat);
    clearInterval(authSweep);
    logoutFences.clear();
    for (const socket of upgrades) socket.destroy();
    upgrades.clear();
    for (const peer of peers.values()) kick(peer, 1001, 'Server restarting');
    shutdown = withDeadline(Promise.allSettled([
      new Promise((resolve) => wss.close(resolve)), ...finishing,
    ]), 3200).then(() => undefined);
    return shutdown;
  }

  return { status, close, drainSession };
}
