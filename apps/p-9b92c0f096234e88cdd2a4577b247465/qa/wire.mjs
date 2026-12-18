// Read-only normalization of the public Iron Meridian wire contract at 3c847bb.
// Do not persist raw frames; even guest frames may have user-chosen names.
import { check } from './lib.mjs';

const mapKey = (w) => typeof w?.id === 'string' && w.id ? w.id :
  Number.isFinite(w?.width) && Number.isFinite(w?.height) ? `arena:${w.width}x${w.height}` : null;

export function wireSession() {
  let identity;
  let arena;
  let latest = null;
  let isClosed = false;
  const fired = new Map();
  const activeShots = new Map();
  const credited = new Map();
  return {
    snapshot: () => latest,
    killsBetween: (shooter, victim) => credited.get(shooter)?.get(victim) ?? 0,
    close() {
      isClosed = true;
      if (latest) latest = { ...latest, connected: false };
    },
    receive(payload) {
      if (isClosed || payload?.length > 262_144 || (typeof payload !== 'string' && !Buffer.isBuffer(payload))) return;
      let frame;
      try { frame = JSON.parse(payload.toString()); } catch { return; }
      if (frame?.t === 'welcome' && typeof frame.id === 'string' && frame.id && mapKey(frame.world)) {
        // A new welcome is authoritative, including each connection's own actor ID.
        identity = frame.id;
        arena = mapKey(frame.world);
        fired.clear(); activeShots.clear(); credited.clear(); latest = null;
      }
      if (frame?.t !== 'snapshot' || !identity || !Number.isSafeInteger(frame.tick) || (latest && frame.tick <= latest.tick) ||
          !Array.isArray(frame.tanks) || !Array.isArray(frame.shots)) return;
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
          alive: p?.hp > 0 && p?.respawn === 0, shots: fired.get(p?.id) ?? 0, life: p?.deaths, frags: p?.kills })),
      };
    },
  };
}

const views = new WeakMap();
const request = (page, path) => page.request.get(new URL(path, page.url()).href, { maxRedirects: 0, timeout: 5_000 });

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
  killsBetween: (page, shooter, victim) => views.get(page)?.killsBetween(shooter, victim) ?? 0,
  enterGuest: () => {}, // Contract: open the URL, no intervening menu or form.
  async health(page) { return (await request(page, '/healthz')).status(); },
  async unauthenticatedAdminStatus(page) {
    const response = await request(page, '/api/admin');
    try { return response.status(); } finally { await response.dispose(); }
  },
  async revision(page) {
    const response = await request(page, '/version');
    check(response.ok(), 'version-http-not-ok');
    const text = (await response.text()).trim();
    if (/^[0-9a-f]{40}$/.test(text)) return text;
    const body = JSON.parse(text);
    return body?.sha ?? body?.releaseSha ?? body?.revision;
  },
};
