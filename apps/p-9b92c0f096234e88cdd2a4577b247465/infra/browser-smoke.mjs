// Real two-browser guest journey. No cookies, messages, user IDs or secrets are persisted.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { lookup } from 'node:dns/promises';
import { readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { gunzipSync } from 'node:zlib';

const host = 'game.apps.co.carloperottino.com';
const origin = `https://${host}`;
const [sha, mode, inventory, restartFlag] = process.argv.slice(2);
assert(/^[0-9a-f]{40}$/.test(sha ?? ''), 'Supply the exact release SHA');
assert(['public', 'pre-dns'].includes(mode) && [undefined, 'restart', 'client-reconnect'].includes(restartFlag),
  'Usage: browser-smoke.mjs SHA public|pre-dns INVENTORY [restart|client-reconnect]');
const state = JSON.parse(await readFile(inventory, 'utf8'));
assert.equal(state.host, host);
assert.equal(state.candidate?.mode, 'production');
assert.equal(state.candidate?.sha, sha, 'Browser must check the selected production candidate');
if (mode === 'public') assert(state.dns, 'Requires owned public DNS');
const resolver = mode === 'pre-dns' ? (await lookup(state.alb_dns, { family: 4 })).address : null;
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.IRON_PLAYWRIGHT_MODULE || '/app/node_modules/playwright-core');

async function until(label, timeout, condition) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await condition()) return;
    await sleep(80);
  }
  throw new Error(`Timed out: ${label}`);
}
const browser = await chromium.launch({ executablePath: process.env.IRON_CHROMIUM || '/usr/bin/chromium-headless-shell',
  args: resolver ? [`--host-resolver-rules=MAP ${host} ${resolver}`] : [] });
try {
  const clients = [];
  for (const mobile of [false, true]) {
    const context = await browser.newContext(mobile ? {
      viewport: { width: 430, height: 860 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2,
    } : { viewport: { width: 1200, height: 800 } });
    const page = await context.newPage();
    const stats = { page, context, id: null, welcomes: 0, closes: 0, snapshots: 0, own: null, recent: [], input: 0, errors: 0 };
    page.on('pageerror', () => stats.errors++);
    page.on('websocket', ws => {
      if (ws.url() !== `wss://${host}/ws`) return;
      ws.on('close', () => stats.closes++);
      ws.on('framesent', ({ payload }) => {
        try { if (JSON.parse(payload).t === 'input') stats.input++; } catch { /* non-JSON frames */ }
      });
      ws.on('framereceived', ({ payload }) => {
        try {
          const msg = JSON.parse(Buffer.isBuffer(payload) && payload[0] === 0x1f && payload[1] === 0x8b
            ? gunzipSync(payload, { maxOutputLength: 1024 * 1024 }).toString('utf8') : payload);
          if (msg.t === 'welcome') {
            stats.id = msg.id;
            stats.welcomes++;
          }
          if (msg.t === 'snapshot' && Array.isArray(msg.tanks)) {
            stats.snapshots++;
            stats.own = msg.tanks.find(t => t.id === stats.id);
            stats.recent = msg.tanks.map(t => t.id);
          }
        } catch { /* non-JSON frames */ }
      });
    });
    const [session, response] = await Promise.all([
      page.waitForResponse(r => r.url() === `${origin}/api/identity/session` && r.request().method() === 'GET',
        { timeout: 25_000 }),
      page.goto(origin, { waitUntil: 'domcontentloaded', timeout: 25_000 }),
    ]);
    assert.equal(response.status(), 200, 'Fresh browser game document');
    assert.equal(session.status(), 200, 'Automatic same-origin session bootstrap');
    const guest = await session.json();
    assert(guest?.kind === 'guest' && guest?.isAdmin === false, 'Fresh context bootstraps a non-admin guest');
    assert((await context.cookies(origin)).some(c => c.name === '__Host-iron_session' && c.domain === host &&
      c.path === '/' && c.secure && c.httpOnly), 'Browser stored a host-only Secure HttpOnly guest session');
    // The page's fetch uses the Chromium resolver override in pre-DNS mode;
    // Playwright's Node APIRequestContext would resolve against public DNS instead.
    const v = await page.evaluate(async () => {
      const r = await fetch('/version', { cache: 'no-store' });
      return { status: r.status, body: await r.json() };
    });
    assert.equal(v.status, 200);
    assert.equal(v.body.revision ?? v.body.releaseSha ?? v.body.sha, sha, 'Exact deployed SHA');
    clients.push(stats);
  }
  const [a, b] = clients;
  await until('both guest contexts share one authoritative arena', 20_000, () =>
    a.own && b.own && a.id !== b.id && a.recent.includes(b.id) && b.recent.includes(a.id));
  for (const c of clients) {
    assert.equal(c.errors, 0, 'No uncaught client exceptions');
    assert(await c.page.locator('canvas').first().isVisible(), 'Battlefield canvas is visible');
  }
  const before = { x: a.own.x, y: a.own.y };
  await a.page.bringToFront();
  await a.page.mouse.move(720, 330);
  await a.page.keyboard.down('w');
  await a.page.keyboard.down('d');
  try {
    await until('desktop WASD sent input and changed authoritative position', 3500, () =>
      a.input > 0 && a.own && Math.hypot(a.own.x - before.x, a.own.y - before.y) > 0.5);
  } finally {
    await a.page.keyboard.up('d');
    await a.page.keyboard.up('w');
  }
  let recovered = false;
  let clientReconnect = false;
  if (restartFlag === 'client-reconnect') {
    const before = { aId: a.id, aCloses: a.closes, aWelcome: a.welcomes, bId: b.id, bCloses: b.closes };
    const nav = await a.page.evaluate(() => performance.timeOrigin);
    await a.context.setOffline(true);
    try {
      await until('desktop client observes its own network interruption', 10_000, () => a.closes > before.aCloses);
    } finally {
      await a.context.setOffline(false);
    }
    await until('desktop client automatically rejoins the still-live arena', 30_000, () =>
      a.welcomes > before.aWelcome && a.id !== before.aId && b.id === before.bId && b.closes === before.bCloses &&
      a.own && a.recent.includes(b.id) && b.recent.includes(a.id));
    assert.equal(await a.page.evaluate(() => performance.timeOrigin), nav, 'Rejoin without page navigation');
    clientReconnect = true;
  }
  if (restartFlag === 'restart') {
    const baseline = clients.map(({ id, closes, welcomes }) => ({ id, closes, welcomes }));
    const fn = fileURLToPath(new URL('./ironops.py', import.meta.url));
    const restart = spawn('python3', [fn, '--inventory', inventory, 'restart'], { stdio: ['ignore', process.stderr, 'inherit'] });
    const exited = new Promise((resolve, reject) => {
      restart.once('error', reject);
      restart.once('exit', code => code === 0 ? resolve() : reject(new Error(`ECS restart exited ${code}`)));
    });
    await Promise.all([exited, until('both already-open guest clients rejoined a replacement task', 420_000, () =>
      clients.every((c, i) => c.closes > baseline[i].closes && c.welcomes > baseline[i].welcomes &&
        c.id !== baseline[i].id && c.own) &&
      a.recent.includes(b.id) && b.recent.includes(a.id))]);
    recovered = true;
  }
  assert(clients.every(c => c.errors === 0), 'No uncaught exceptions during play and recovery');
  console.log(JSON.stringify({ origin, sha, revision: state.candidate.arn, at: new Date().toISOString(), publicDns: mode === 'public',
    automaticNonAdminGuestBootstrap: true, desktopAndMobileTwoGuestsInSameArena: true,
    renderedCanvas: true, desktopInputMovedAuthoritativeTank: true,
    rejoinedAfterTaskReplacement: recovered, rejoinedAfterClientNetworkInterruption: clientReconnect,
    uncaughtClientExceptions: clients.reduce((n, c) => n + c.errors, 0) }));
} finally {
  await browser.close();
}
