import { mkdir, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { access } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { request as httpsRequest } from 'node:https';
import { checkServerIdentity } from 'node:tls';
import { chromium } from 'playwright-core';

const stagedOrigin = 'https://game.apps.co.carloperottino.com';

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
  const stagedAlb = values['staged-alb'];
  if (stagedAlb !== undefined) {
    requireCheck(!values.local && url.origin === stagedOrigin, 'ALB override applies only to the approved Iron Meridian HTTPS origin');
    requireCheck(/^[a-z0-9-]{1,180}\.us-east-1\.elb\.amazonaws\.com$/.test(stagedAlb), 'Supply the ownership-verified us-east-1 ALB DNS hostname');
  }
  return { origin: url.origin, revision: values.revision, mode: values.local ? 'loopback' : stagedAlb ? 'staged HTTPS; exact Host/SNI via ALB override, not public DNS' : 'public HTTPS', stagedAlb };
}

export function requestTarget(target, path, { method = 'GET', headers = {}, redirect = 'manual', cache = 'no-store', signal = AbortSignal.timeout(8_000) } = {}) {
  if (!target.stagedAlb) return fetch(`${target.origin}${path}`, { method, headers, redirect, cache, signal });
  requireCheck(['GET', 'HEAD'].includes(method) && path.startsWith('/') && !path.startsWith('//'), 'Staging probe only supports same-origin read requests');
  const exactHost = new URL(target.origin).hostname;
  return new Promise((resolve, reject) => {
    const req = httpsRequest({
      hostname: target.stagedAlb, port: 443, servername: exactHost, path, method,
      headers: { ...headers, 'Cache-Control': 'no-cache', Host: exactHost },
      checkServerIdentity: (_resolvedHost, certificate) => checkServerIdentity(exactHost, certificate),
      rejectUnauthorized: true, signal,
    }, (res) => {
      let bytes = 0;
      const chunks = [];
      res.on('data', (chunk) => {
        bytes += chunk.length;
        if (bytes > 128 * 1024) req.destroy(new CheckFailure('Staging probe response is too large'));
        else chunks.push(chunk);
      });
      res.on('error', reject);
      res.on('end', () => {
        const status = res.statusCode;
        if (redirect === 'error' && status >= 300 && status < 400) return reject(new CheckFailure('Unexpected staging redirect'));
        try {
          const body = method === 'HEAD' || [204, 205, 304].includes(status) ? null : Buffer.concat(chunks);
          resolve(new Response(body, { status, headers: res.headers }));
        } catch (error) { reject(error); }
      });
    });
    req.on('error', reject);
    req.end();
  });
}

export async function verifyRevision(target) {
  const start = performance.now();
  const response = await requestTarget(target, '/healthz', { redirect: 'error', signal: AbortSignal.timeout(10_000) });
  requireCheck(response.ok, 'Health endpoint returned a non-success status');
  const health = await response.json();
  requireCheck(health?.ok === true && typeof health?.revision === 'string', 'Health response did not identify a healthy build');
  if (target.revision) requireCheck(target.revision === health.revision, 'Health revision differs from handoff');
  return { revision: /^[a-f0-9]{7,40}$/i.test(health.revision) ? health.revision : '(local revision not a SHA)', healthMs: elapsed(start) };
}

export async function launch(target, { automaticAngle = false } = {}) {
  const packaged = '/usr/bin/chromium-headless-shell';
  let executablePath = process.env.QA_CHROMIUM || packaged;
  if (!process.env.QA_CHROMIUM) {
    try { await access(packaged, constants.X_OK); } catch { executablePath = undefined; }
  }
  const args = ['--enable-unsafe-swiftshader'];
  if (!automaticAngle) args.push('--use-angle=swiftshader');
  if (target?.stagedAlb) {
    const exactHost = new URL(target.origin).hostname;
    args.push('--no-proxy-server', `--host-resolver-rules=MAP ${exactHost} ${target.stagedAlb}`);
  }
  return chromium.launch({ executablePath, args });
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
    welcome: null, latest: null, firstOwnStateServerMs: null, firstOwnState: null, states: [], inputs: [], timing: [], badFrames: 0, closed: false,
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
      if (this.firstOwnStateServerMs === null && this.welcome && frame.players.some((p) => p?.id === this.welcome.id)) {
        this.firstOwnStateServerMs = frame.now;
        this.firstOwnState = frame;
      }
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
