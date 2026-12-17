// After an owner-pinned handoff and managed-browser entry check only. Two normal
// anonymous guests; no account changes, fault injection, synthetic protocol sends,
// load test, screenshots, or logging of another pilot's identifiers/profile.
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { LiveState, delta, eventually, sharedShot } from './support.mjs';
import { decode } from './wire.mjs';

const ORIGIN = 'https://game.apps.co.carloperottino.com';
const LIVE = 'wss://game.apps.co.carloperottino.com/live';
const PRODUCT = 'p-da5ec250c0871c4090b788accb8716de';
const [expected, ...extra] = process.argv.slice(2);
assert(/^[a-f0-9]{40}$/.test(expected ?? '') && extra.length === 0,
  'Usage after verified handoff: node qa/public-smoke.mjs EXPECTED_DEPLOYED_SHA');
const health = async () => {
  const response = await fetch(`${ORIGIN}/healthz`, { redirect: 'error', signal: AbortSignal.timeout(10_000) });
  assert(response.ok && new URL(response.url).origin === ORIGIN, 'Pinned public origin is not healthy');
  assert((await response.json()).version === expected, 'Running public version does not equal the handoff SHA');
};
await health();
const { chromium } = await import(process.env.FLUX_QA_PLAYWRIGHT || '/app/node_modules/playwright-core/index.mjs');
const browser = await chromium.launch({
  executablePath: process.env.FLUX_QA_CHROMIUM || '/usr/bin/chromium-headless-shell',
  args: ['--enable-unsafe-swiftshader'],
});
const qaPlayers = new Set();
function decodeOnlyTestGuests(data) {
  const frame = decode(data);
  if (frame?.id !== undefined) qaPlayers.add(frame.id);
  if (frame?.snapshot) {
    frame.snapshot.players = frame.snapshot.players.filter(p => qaPlayers.has(p.id));
    frame.snapshot.shots = frame.snapshot.shots.filter(orb => qaPlayers.has(orb.owner));
  }
  return frame;
}

async function open(options) {
  const start = performance.now();
  const page = await browser.newPage(options);
  const live = new LiveState();
  let errors = 0;
  page.on('pageerror', () => { errors++; });
  page.on('websocket', ws => {
    if (ws.url() !== LIVE) return;
    const generation = live.open();
    ws.on('framereceived', ({ payload }) => live.ingest(generation, payload, decodeOnlyTestGuests));
  });
  const response = await page.goto(ORIGIN, { waitUntil: 'domcontentloaded', timeout: 25_000 });
  assert(response.ok() && page.url() === `${ORIGIN}/`, 'Expected the public landing page with no redirect');
  await page.locator('#arena').waitFor({ state: 'visible', timeout: 20_000 });
  await eventually('self is present in authoritative guest world', () => live.player(), 20_000);
  const meter = page.getByRole('meter', { name: 'Rig integrity', exact: true });
  await eventually('guest sees actionable integrity without input', async () =>
    Number(await meter.getAttribute('aria-valuenow', { timeout: 15_000 })) > 0, 18_000);
  const link = page.getByRole('region', { name: 'Arena connection', exact: true }).getByRole('status');
  assert.equal((await link.textContent()).trim(), 'Live');
  const renderer = await page.evaluate(() => document.querySelector('.flux-labels') ? '3d' : '2d');
  return { page, live, renderer, entryMs: Math.round(performance.now() - start), errors: () => errors };
}

const directions = [
  { x: 1, y: 0, key: 'KeyD' }, { x: 0, y: -1, key: 'KeyW' },
  { x: -1, y: 0, key: 'KeyA' }, { x: 0, y: 1, key: 'KeyS' },
];
async function seenAcross(a, b, act) {
  await a.page.bringToFront();
  for (const [i, move] of directions.entries()) {
    const ready = await eventually('actor is able to play', () => {
      const self = a.live.player();
      return self && !self.respawn && self.hp > 0 && self;
    }, 12_000);
    const aBefore = a.live.serial, bBefore = b.live.serial;
    const olderOrbs = new Set(a.live.newest.shots.map(shot => shot.id));
    await act(move, directions[(i + 1) % directions.length]);
    await delay(400);
    const moved = b.live.after(bBefore).flatMap(frame => frame.players).find(p =>
      p.id === a.live.id && p.deaths === ready.deaths && !p.respawn && delta(ready, p, move) >= 1.5);
    if (moved && sharedShot(a.live, aBefore, b.live, bBefore, a.live.id, olderOrbs)) {
      return Number(delta(ready, moved, move).toFixed(2));
    }
  }
  assert.fail('Peer did not observe both movement and a new matching orb in normal play');
}

try {
  const desk = await open({ viewport: { width: 1024, height: 680 } });
  const phone = await open({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
  assert(desk.live.id !== phone.live.id, 'Two contexts did not get separate guest players');
  await eventually('each guest sees the other in the same arena', () =>
    desk.live.player(phone.live.id) && phone.live.player(desk.live.id));
  const desktopToMobile = await seenAcross(desk, phone, async (move, aim) => {
    await desk.page.mouse.move(512 + 135 * aim.x, 340 + 135 * aim.y);
    await desk.page.keyboard.down(move.key);
    await desk.page.mouse.down();
    try { await delay(950); } finally { await desk.page.mouse.up(); await desk.page.keyboard.up(move.key); }
  });
  const cdp = await phone.page.context().newCDPSession(phone.page);
  const touch = (type, touchPoints) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints });
  let mobileToDesktop;
  try {
    mobileToDesktop = await seenAcross(phone, desk, async (move, aim) => {
      const l = { id: 1, x: 96, y: 624 }, r = { id: 2, x: 293, y: 624 };
      await touch('touchStart', [l, r]);
      try {
        await touch('touchMove', [
          { ...l, x: l.x + 55 * move.x, y: l.y + 55 * move.y },
          { ...r, x: r.x + 55 * aim.x, y: r.y + 55 * aim.y },
        ]);
        await delay(950);
      } finally { await touch('touchEnd', []); }
    });
  } finally { await cdp.detach(); }
  assert(!desk.errors() && !phone.errors() && !desk.live.decodeErrors && !phone.live.decodeErrors,
    'Uncaught page or server wire decoder error');
  await health();
  console.log(JSON.stringify({
    outcome: 'pass', utc: new Date().toISOString(), product: PRODUCT, origin: ORIGIN, version: expected,
    browser: browser.version(), profiles: 'fresh guest desktop + Chromium touch emulation',
    desktop: { viewport: [1024, 680], renderer: desk.renderer, entryMs: desk.entryMs },
    mobile: { viewport: [390, 844], renderer: phone.renderer, entryMs: phone.entryMs },
    desktopToMobileUnits: desktopToMobile, mobileToDesktopUnits: mobileToDesktop, matchingOrbsInBothDirections: true,
  }, null, 2));
} finally { await browser.close(); }
