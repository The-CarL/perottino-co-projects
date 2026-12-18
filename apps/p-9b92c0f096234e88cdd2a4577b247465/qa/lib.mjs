import { setTimeout as sleep } from 'node:timers/promises';

// Never serialize server messages, exception text, actor identifiers, tokens or forms.
export class CheckError extends Error {
  constructor(code, status = 'fail') {
    super(code);
    this.code = code;
    this.status = status;
  }
}

export function check(value, code) {
  if (!value) throw new CheckError(code);
  return value;
}

export function need(value, code) {
  if (!value) throw new CheckError(code, 'blocked');
  return value;
}

export function safeError(error) {
  if (error instanceof CheckError && /^[a-z][a-z0-9-]{0,63}$/.test(error.code)) return error.code;
  const text = typeof error?.message === 'string' ? error.message : '';
  if (/ERR_(NAME_NOT_RESOLVED|DNS_)/.test(text)) return 'dns-resolution-failed';
  if (/ERR_CERT_|ERR_SSL_/.test(text)) return 'tls-validation-failed';
  if (/ERR_CONNECTION_/.test(text)) return 'connection-failed';
  if (error?.name === 'TimeoutError') return 'browser-timeout';
  return 'unexpected-test-error';
}

export function recorder(onStep = () => {}) {
  const steps = [];
  const add = (step) => { steps.push(step); onStep(step); };
  return {
    steps,
    blocked: (id, code) => add({ id, status: 'blocked', code }),
    async step(id, task) {
      const start = performance.now();
      try {
        const metrics = await task();
        // Callers construct metrics from explicit non-sensitive numbers/booleans only.
        add({ id, status: 'pass', elapsedMs: Math.round(performance.now() - start), ...(metrics ? { metrics } : {}) });
        return true;
      } catch (error) {
        add({ id, status: error instanceof CheckError ? error.status : 'fail', elapsedMs: Math.round(performance.now() - start), code: safeError(error) });
        return false;
      }
    },
  };
}

export async function until(probe, code, { ms = 5_000, every = 75 } = {}) {
  const end = performance.now() + ms;
  do {
    const found = await probe();
    if (found) return found;
    if (performance.now() >= end) break;
    await sleep(every);
  } while (true);
  throw new CheckError(code);
}

export const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
export const turn = (a, b) => Math.abs(Math.atan2(Math.sin(b.aim - a.aim), Math.cos(b.aim - a.aim)));
export const actor = (state, id) => state.actors.find((player) => player.id === id);

export function world(value) {
  if (value == null) return null;
  check(typeof value.world === 'string' && value.world.length && Number.isSafeInteger(value.tick) && value.tick >= 0 &&
    typeof value.connected === 'boolean' && (value.self === null || typeof value.self === 'string') && Array.isArray(value.actors),
  'invalid-observer-world');
  check(value.actors.every((p) => typeof p.id === 'string' && p.id.length &&
    [p.x, p.y, p.aim, p.hp].every(Number.isFinite) && p.hp >= 0 && typeof p.alive === 'boolean' &&
    [p.shots, p.life, p.frags].every((n) => Number.isSafeInteger(n) && n >= 0)) &&
    new Set(value.actors.map((p) => p.id)).size === value.actors.length, 'invalid-observer-actor');
  return value;
}

export function mutuallyPresent(a, b) {
  return Boolean(a?.connected && b?.connected && a.world === b.world && a.self && b.self && a.self !== b.self &&
    actor(a, a.self) && actor(b, b.self) && actor(a, b.self) && actor(b, a.self));
}

export function linked(a, b) {
  return mutuallyPresent(a, b) && actor(a, a.self).alive && actor(b, b.self).alive &&
    actor(a, b.self).alive && actor(b, a.self).alive;
}

export async function touch(page, exercise, { minContacts = 2 } = {}) {
  check(minContacts === 1 || minContacts === 2, 'invalid-touch-contact-minimum');
  const session = await page.context().newCDPSession(page);
  let maxConcurrentMovingContacts = 0;
  try {
    await exercise(async (type, points) => {
      const allowed = ['touchStart', 'touchMove', 'touchEnd', 'touchCancel'];
      check(allowed.includes(type) && Array.isArray(points) && points.length <= 5 &&
        points.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isInteger(p.id)) &&
        new Set(points.map((p) => p.id)).size === points.length, 'invalid-touch-input');
      await session.send('Input.dispatchTouchEvent', { type, touchPoints: points });
      if (type === 'touchMove') maxConcurrentMovingContacts = Math.max(maxConcurrentMovingContacts, points.length);
    });
    check(maxConcurrentMovingContacts >= minContacts,
      minContacts === 2 ? 'multi-touch-overlap-not-exercised' : 'touch-movement-not-exercised');
    return { maxConcurrentMovingContacts };
  } finally {
    await session.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] }).catch(() => {});
    await session.detach().catch(() => {});
  }
}

export function frameStats(stamps) {
  const intervals = stamps.slice(1).map((value, i) => value - stamps[i]);
  check(intervals.length >= 2 && intervals.every((v) => Number.isFinite(v) && v > 0), 'insufficient-frame-samples');
  intervals.sort((a, b) => a - b);
  const p = (n) => Math.round(intervals[Math.ceil(n * intervals.length) - 1] * 10) / 10;
  return { intervals: intervals.length, p50Ms: p(0.5), p95Ms: p(0.95), worstMs: p(1), over50Ms: intervals.filter((x) => x > 50).length };
}

export async function frameSample(page, { allowShort = false } = {}) {
  await page.bringToFront();
  const stamps = await page.evaluate(() => new Promise((resolve) => {
    const stamps = [];
    let raf;
    const done = () => { cancelAnimationFrame(raf); resolve(stamps); };
    const guard = setTimeout(done, 4_000);
    const tick = (t) => {
      stamps.push(t);
      if (t - stamps[0] >= 2_000) { clearTimeout(guard); done(); }
      else raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
  }));
  const span = stamps.at(-1) - stamps[0];
  if (allowShort && (!(span >= 2_000) || stamps.length < 3)) {
    return { intervals: Math.max(stamps.length - 1, 0), spanMs: Number.isFinite(span) ? Math.round(span) : 0,
      code: stamps.length < 3 ? 'insufficient-frame-samples' : 'frame-sample-window-short' };
  }
  check(span >= 2_000, 'frame-sample-window-short');
  return frameStats(stamps);
}
