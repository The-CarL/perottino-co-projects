import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';

// Never run fault injection or this scripted test against non-loopback hosts.
export function loopbackOrigin(text) {
  const url = new URL(text);
  assert(url.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(url.hostname),
    'The automated QA suite requires a literal loopback HTTP origin');
  assert(!url.username && !url.password && url.pathname === '/' && !url.search && !url.hash,
    'Pass only an origin, without credentials, path, query, or fragment');
  return url.origin;
}

export async function eventually(label, check, timeout = 9_000, interval = 35) {
  const deadline = performance.now() + timeout;
  do {
    const success = await check();
    if (success) return success;
    await delay(interval);
  } while (performance.now() < deadline);
  assert.fail(`${label} did not become true in ${timeout} ms`);
}

// Short bounded history, with a monotonic cursor so an old orb cannot make the
// next attempt pass. Do not copy display names, cookies or raw packets to disk.
export class LiveState {
  serial = 0;
  id = undefined;
  snapshots = [];
  connections = 0;
  decodeErrors = 0;

  open() {
    this.connections++;
    this.id = undefined;
    this.snapshots.length = 0;
    return this.connections;
  }

  ingest(generation, data, decode) {
    if (generation !== this.connections) return;
    try {
      const decoded = decode(data);
      if (!decoded) return;
      if (decoded.id !== undefined) this.id = decoded.id;
      if (decoded.snapshot) {
        this.snapshots.push({ seq: ++this.serial, ...decoded.snapshot });
        if (this.snapshots.length > 200) this.snapshots.shift();
      }
    } catch {
      this.decodeErrors++;
    }
  }

  get newest() { return this.snapshots.at(-1); }
  player(id = this.id) { return this.newest?.players.find(player => player.id === id); }
  after(seq) { return this.snapshots.filter(snapshot => snapshot.seq > seq); }
}

export const delta = (from, to, vector) => (to.x - from.x) * vector.x + (to.y - from.y) * vector.y;
export const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
export const aimError = (value, expected) => Math.abs(Math.atan2(Math.sin(value - expected), Math.cos(value - expected)));

export function observedShot(state, since, owner, excluded = new Set()) {
  for (const frame of state.after(since)) {
    const orb = frame.shots.find(shot => shot.owner === owner && !excluded.has(shot.id));
    if (orb) return orb;
  }
  return undefined;
}

export function sharedShot(a, aSince, b, bSince, owner, excluded = new Set()) {
  const ids = new Set(a.after(aSince).flatMap(frame => frame.shots.filter(shot => shot.owner === owner && !excluded.has(shot.id)).map(shot => shot.id)));
  return b.after(bSince).flatMap(frame => frame.shots).find(shot => shot.owner === owner && ids.has(shot.id));
}

export function percentile(values, fraction) {
  assert(values.length > 0, 'percentile needs samples');
  return [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor((values.length - 1) * fraction))];
}
