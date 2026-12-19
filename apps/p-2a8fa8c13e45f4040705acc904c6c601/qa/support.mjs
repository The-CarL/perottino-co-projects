import { mkdir, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { access } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';

export class CheckFailure extends Error {}
export function requireCheck(condition, label) {
  if (!condition) throw new CheckFailure(label);
  return condition;
}
export const elapsed = (start) => Math.round(performance.now() - start);
export const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
export const angleDistance = (a, b) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
export async function until(label, read, timeout = 12_000) {
  const start = performance.now();
  while (performance.now() - start < timeout) {
    const value = await read();
    if (value) return value;
    await delay(40);
  }
  throw new CheckFailure(`Timed out: ${label}`);
}

export function parseTarget(values) {
  requireCheck(typeof values.origin === 'string', 'Supply --origin with the exact application origin');
  let url;
  try { url = new URL(values.origin); } catch { throw new CheckFailure('Invalid application origin'); }
  requireCheck(values.origin === url.origin && !url.username && !url.password, 'Use a bare origin with no path, login, query or fragment');
  const local = ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname);
  if (values.local) {
    requireCheck(local && ['http:', 'https:'].includes(url.protocol), '--local only accepts a loopback HTTP(S) origin');
  } else {
    requireCheck(url.protocol === 'https:' && !local, 'Live runs require public HTTPS');
    requireCheck(/^[a-f0-9]{40}$/i.test(values.revision ?? ''), 'Live runs require --revision with the full handed-off release SHA');
  }
  if (values.revision) requireCheck(/^[a-f0-9]{7,40}$/i.test(values.revision), '--revision must be a Git SHA');
  return { origin: url.origin, revision: values.revision, mode: values.local ? 'loopback' : 'public HTTPS' };
}

export async function verifyRevision(target) {
  const start = performance.now();
  const response = await fetch(`${target.origin}/healthz`, { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(10_000) });
  requireCheck(response.ok, 'Health endpoint returned a non-success status');
  const health = await response.json();
  requireCheck(health?.ok === true && typeof health?.revision === 'string', 'Health response did not identify a healthy build');
  if (target.revision) requireCheck(target.revision === health.revision, 'Health revision differs from handoff');
  return { revision: /^[a-f0-9]{7,40}$/i.test(health.revision) ? health.revision : '(local revision not a SHA)', healthMs: elapsed(start) };
}

export async function launch() {
  const packaged = '/usr/bin/chromium-headless-shell';
  let executablePath = process.env.QA_CHROMIUM || packaged;
  if (!process.env.QA_CHROMIUM) {
    try { await access(packaged, constants.X_OK); } catch { executablePath = undefined; }
  }
  return chromium.launch({ executablePath, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
}

export function humanSafeError(error) {
  if (error instanceof CheckFailure) return error.message;
  if (error?.name === 'TimeoutError') return 'Browser or request timed out; inspect locally without disclosing secrets';
  return 'Browser, network, or harness error; inspect locally without disclosing secrets';
}

export async function reportFor(target, suite, enabled) {
  const startedAt = new Date().toISOString();
  const evidence = { suite, target: target.origin, mode: target.mode, expectedRevision: target.revision ?? null, startedAt, checks: [] };
  const dir = `test-results/${suite}-${startedAt.replaceAll(/[:.]/g, '-')}-${process.pid}`;
  if (enabled) await mkdir(dir, { recursive: true, mode: 0o700 });
  return {
    evidence, dir,
    async check(name, run) {
      const start = performance.now();
      try {
        const details = await run();
        evidence.checks.push({ name, result: 'pass', ms: elapsed(start), details });
        process.stdout.write(`PASS ${name}\n`);
        return details;
      } catch (error) {
        evidence.checks.push({ name, result: 'fail', ms: elapsed(start), reason: humanSafeError(error) });
        process.stdout.write(`FAIL ${name}: ${humanSafeError(error)}\n`);
        throw error;
      }
    },
    skip(name, reason) {
      evidence.checks.push({ name, result: 'not run', reason });
      process.stdout.write(`NOT RUN ${name}: ${reason}\n`);
    },
    async finish() {
      evidence.finishedAt = new Date().toISOString();
      if (enabled) {
        await writeFile(`${dir}/result.json`, `${JSON.stringify(evidence, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
        process.stdout.write(`Evidence: ${dir}/result.json\n`);
      }
    },
  };
}

export function decode(payload) {
  if (typeof payload !== 'string' && !Buffer.isBuffer(payload)) return null;
  if (Buffer.byteLength(payload) > 2 ** 20) return null;
  try {
    const frame = JSON.parse(payload.toString());
    return frame && typeof frame === 'object' && !Array.isArray(frame) ? frame : null;
  } catch { return null; }
}

const appendBounded = (array, entry, max) => {
  array.push(entry);
  if (array.length > max) array.shift();
};

export function createArenaTrace() {
  return {
    welcome: null, latest: null, states: [], inputs: [], timing: [], badFrames: 0, closed: false,
    received(payload) {
      const frame = decode(payload);
      if (!frame) { this.badFrames++; return; }
      if (frame.type === 'welcome') this.welcome = frame;
      if (frame.type !== 'state') return;
      if (!Number.isFinite(frame.tick) || !Number.isFinite(frame.now) || !Array.isArray(frame.players) || !Array.isArray(frame.shots)) {
        this.badFrames++;
        return;
      }
      const at = performance.now();
      this.latest = frame;
      appendBounded(this.states, { frame, at }, 180);
      // Sample only an exact acknowledged sequence so skipped inputs do not inflate a duration.
      if (Number.isInteger(frame.ack) && this.lastAck !== frame.ack) {
        const sent = this.inputs.findLast(({ frame: input }) => input.seq === frame.ack);
        if (sent) appendBounded(this.timing, { ack: frame.ack, ms: at - sent.at }, 180);
        this.lastAck = frame.ack;
      }
    },
    sent(payload) {
      const frame = decode(payload);
      if (frame?.type === 'input') appendBounded(this.inputs, { frame, at: performance.now() }, 240);
    },
    self() { return this.latest?.players.find((player) => player.id === this.welcome?.id); },
  };
}

function stats(values) {
  if (!values.length) return { samples: 0, p50Ms: null, p95Ms: null, maxMs: null };
  const sorted = [...values].sort((a, b) => a - b);
  const at = (p) => Math.round(sorted[Math.ceil(sorted.length * p) - 1]);
  return { samples: sorted.length, p50Ms: at(0.50), p95Ms: at(0.95), maxMs: at(1) };
}

export function summarizeTrace(trace, since = -Infinity) {
  const states = trace.states.filter((state) => state.at >= since);
  const inputs = trace.inputs.filter((input) => input.at >= since);
  const firstSeq = inputs[0]?.frame.seq ?? Infinity;
  return {
    arrivals: stats(states.slice(1).map((s, i) => s.at - states[i].at)),
    inputToObservedAck: stats(trace.timing.filter((sample) => sample.ack >= firstSeq).map((sample) => sample.ms)),
    outboundInputs: inputs.length,
    invalidFrames: trace.badFrames,
  };
}

export function observePage(page, appOrigin) {
  const sockets = [];
  const details = { otherOrigins: 0, wrongSocketEndpoint: 0, pageErrors: 0, failedSameOriginAssets: 0 };
  let basicAssets = true;
  page.on('pageerror', () => { details.pageErrors++; });
  page.on('request', (request) => {
    if (basicAssets && /^https?:/.test(request.url()) && new URL(request.url()).origin !== appOrigin) details.otherOrigins++;
  });
  page.on('response', (response) => {
    if (basicAssets && response.status() >= 400 && new URL(response.url()).origin === appOrigin
      && ['document', 'stylesheet', 'script', 'image', 'font'].includes(response.request().resourceType())) details.failedSameOriginAssets++;
  });
  page.on('websocket', (ws) => {
    const url = new URL(ws.url());
    const expected = new URL('/play', appOrigin);
    expected.protocol = expected.protocol === 'https:' ? 'wss:' : 'ws:';
    if (url.href !== expected.href) { details.wrongSocketEndpoint++; return; }
    const trace = createArenaTrace();
    sockets.push(trace);
    ws.on('framereceived', ({ payload }) => trace.received(payload));
    ws.on('framesent', ({ payload }) => trace.sent(payload));
    ws.on('close', () => { trace.closed = true; });
  });
  return {
    sockets, details,
    get current() { return sockets.findLast((trace) => !trace.closed); },
    stopMeasuringGuestAssets() { basicAssets = false; },
  };
}
