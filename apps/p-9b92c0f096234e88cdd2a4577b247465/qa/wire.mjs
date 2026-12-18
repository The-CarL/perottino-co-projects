// Read-only normalization of the public Iron Meridian wire contract at 3c847bb.
// Do not persist raw frames; even guest frames may have user-chosen names.
import { check } from './lib.mjs';
import { gunzipSync } from 'node:zlib';

const MAX_FRAME = 262_144;
const mapKey = (w) => typeof w?.id === 'string' && w.id ? w.id :
  Number.isFinite(w?.width) && Number.isFinite(w?.height) ? `arena:${w.width}x${w.height}` : null;

export function wireSession() {
  let identity;
  let arena;
  let geometry;
  let latest = null;
  let isClosed = false;
  let binarySnapshots = 0;
  const fired = new Map();
  const activeShots = new Map();
  const credited = new Map();
  return {
    snapshot: () => latest,
    geometry: () => geometry,
    binarySnapshots: () => binarySnapshots,
    killsBetween: (shooter, victim) => credited.get(shooter)?.get(victim) ?? 0,
    close() {
      isClosed = true;
      if (latest) latest = { ...latest, connected: false };
    },
    receive(payload) {
      if (isClosed || payload?.length > MAX_FRAME || (typeof payload !== 'string' && !Buffer.isBuffer(payload))) return;
      const compressed = Buffer.isBuffer(payload) && payload[0] === 0x1f && payload[1] === 0x8b;
      let frame;
      try {
        const data = compressed ? gunzipSync(payload, { maxOutputLength: MAX_FRAME }) : payload;
        frame = JSON.parse(data.toString());
      } catch { return; }
      if (frame?.t === 'welcome' && typeof frame.id === 'string' && frame.id && mapKey(frame.world)) {
        // A new welcome is authoritative, including each connection's own actor ID.
        identity = frame.id;
        arena = mapKey(frame.world);
        const w = frame.world;
        geometry = {
          width: w.width, height: w.height, tankRadius: w.tankRadius,
          obstacles: (Array.isArray(w.obstacles) ? w.obstacles : []).filter((o) =>
            [o?.x, o?.y, o?.w, o?.h].every(Number.isFinite)).map(({ x, y, w, h }) => ({ x, y, w, h })),
        };
        fired.clear(); activeShots.clear(); credited.clear(); latest = null; binarySnapshots = 0;
      }
      if (frame?.t !== 'snapshot' || !identity || !Number.isSafeInteger(frame.tick) || (latest && frame.tick <= latest.tick) ||
          !Array.isArray(frame.tanks) || !Array.isArray(frame.shots)) return;
      if (compressed) binarySnapshots++;
      const seen = new Map();
      for (const shot of frame.shots) {
        if (typeof shot?.owner !== 'string' || !['string', 'number'].includes(typeof shot.id)) continue;
        if (!activeShots.has(shot.id) && !seen.has(shot.id)) fired.set(shot.owner, (fired.get(shot.owner) ?? 0) + 1);
        seen.set(shot.id, shot.owner);
      }
      activeShots.clear();
      for (const [id, owner] of seen) activeShots.set(id, owner);
      for (const event of Array.isArray(frame.events) ? frame.events : []) {
        if (event?.type !== 'kill' || typeof event.killer !== 'string' || typeof event.victim !== 'string') continue;
        if (!credited.has(event.killer)) credited.set(event.killer, new Map());
        const victims = credited.get(event.killer);
        victims.set(event.victim, (victims.get(event.victim) ?? 0) + 1);
      }
      latest = {
        world: arena, tick: frame.tick, connected: true, self: identity,
        actors: frame.tanks.map((p) => ({ id: p?.id, x: p?.x, y: p?.y, aim: p?.aim, hp: p?.hp,
          vx: p?.vx, vy: p?.vy, bot: p?.bot === true, shield: p?.shield ?? 0,
          alive: p?.hp > 0 && p?.respawn === 0, shots: fired.get(p?.id) ?? 0, life: p?.deaths, frags: p?.kills })),
      };
    },
  };
}

const views = new WeakMap();
const request = (page, path, readBody = false) => page.evaluate(async ({ path, readBody }) => {
  const response = await fetch(path, { mode: 'same-origin', credentials: 'same-origin', redirect: 'error',
    cache: 'no-store', signal: AbortSignal.timeout(5_000) });
  return { status: response.status, ok: response.ok, text: readBody && response.ok ? await response.text() : undefined };
}, { path, readBody });

export default {
  surface: 'canvas',
  socketPath: '/ws',
  observe(page, origin) {
    const base = new URL(origin);
    page.on('websocket', (socket) => {
      const url = new URL(socket.url());
      if (url.protocol !== (base.protocol === 'https:' ? 'wss:' : 'ws:') || url.host !== base.host || url.pathname !== this.socketPath) return;
      const session = wireSession();
      views.set(page, session);
      socket.on('framereceived', ({ payload }) => session.receive(payload));
      socket.on('close', () => session.close());
    });
  },
  read: (page) => views.get(page)?.snapshot(),
  geometry: (page) => views.get(page)?.geometry(),
  binarySnapshots: (page) => views.get(page)?.binarySnapshots() ?? 0,
  killsBetween: (page, shooter, victim) => views.get(page)?.killsBetween(shooter, victim) ?? 0,
  enterGuest: () => {}, // Contract: open the URL, no intervening menu or form.
  async health(page) { return (await request(page, '/healthz')).status; },
  async unauthenticatedAdminStatus(page) { return (await request(page, '/api/admin')).status; },
  async revision(page) {
    const response = await request(page, '/version', true);
    check(response.ok, 'version-http-not-ok');
    const text = response.text.trim();
    if (/^[0-9a-f]{40}$/.test(text)) return text;
    const body = JSON.parse(text);
    return body?.sha ?? body?.releaseSha ?? body?.revision;
  },
};
