// Focused Cinder Relay smoke. Real browser gestures in a private default-bot arena.
// A DOM tag is a rendered cue, not proof that its tank is unobscured or readable.
import { createRequire } from 'node:module';
import { parseArgs } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';
import { actor, check, distance, safeError, touch } from './lib.mjs';
import client from './cinder-relay.mjs';

const { values } = parseArgs({ options: { origin: { type: 'string' }, 'expect-sha': { type: 'string' } } });
const directions = [
  ['KeyD', 1, 0], ['KeyS', 0, 1], ['KeyA', -1, 0], ['KeyW', 0, -1],
];
const self = (page) => {
  const state = client.read(page);
  return state?.connected ? actor(state, state.self) : null;
};

const ui = (page) => page.evaluate(() => {
  const rect = (id) => document.getElementById(id).getBoundingClientRect();
  const point = (id) => { const r = rect(id); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; };
  const band = document.getElementById('arena').getBoundingClientRect();
  const tags = [...document.querySelectorAll('#world-labels .world-tag[data-bot="true"]')]
    .map((tag) => tag.getBoundingClientRect())
    .filter((box) => box.width && box.height && box.top >= band.top && box.bottom < Math.min(innerHeight, band.bottom)
      && box.left >= band.left && box.right <= Math.min(innerWidth, band.right));
  const target = tags.map((r) => ({ x: r.left + r.width / 2, y: Math.min(band.bottom - 8, r.bottom + 12) }))[0];
  return { target, center: point('arena'), drive: point('drive-pad'), aim: point('aim-pad'),
    renderer: document.getElementById('arena').dataset.renderer,
    notice: document.getElementById('deploy-title')?.textContent === 'Rearm in progress' &&
      document.getElementById('deploy-title')?.getBoundingClientRect().height > 0 };
});

async function action(page, phone, send, dir, ui, started) {
  const [key, x, y] = dir;
  if (!phone) {
    if (ui.target) await page.mouse.move(ui.target.x, ui.target.y);
    await page.keyboard.down(key);
    try {
      started();
      if (ui.target) await page.keyboard.down('KeyF');
      await sleep(890);
    } finally {
      await page.keyboard.up(key);
      if (ui.target) await page.keyboard.up('KeyF');
    }
    return;
  }
  const drive = { ...ui.drive, id: 1 };
  const aim = { ...ui.aim, id: 2 };
  const a = ui.target ? Math.atan2(ui.target.y - ui.center.y, ui.target.x - ui.center.x) : 0;
  await send('touchStart', ui.target ? [drive, aim] : [drive]);
  try {
    await send('touchMove', [{ id: 1, x: drive.x + x * 33, y: drive.y + y * 33 },
      ...(ui.target ? [{ id: 2, x: aim.x + Math.cos(a) * 33, y: aim.y + Math.sin(a) * 33 }] : [])]);
    started();
    await sleep(890);
  } finally { await send('touchEnd', []); }
}

async function markFirstCue(page) {
  await page.addInitScript(() => document.addEventListener('DOMContentLoaded', () => {
    const canvas = document.getElementById('arena');
    const layer = document.getElementById('world-labels');
    if (!canvas || !layer) return;
    const cue = new MutationObserver(() => {
      const boundary = canvas.getBoundingClientRect();
      for (const tag of layer.querySelectorAll('.world-tag[data-bot="true"]')) {
        const r = tag.getBoundingClientRect();
        if (r.width && r.height && r.top >= boundary.top && r.bottom < Math.min(innerHeight, boundary.bottom) &&
            r.left >= boundary.left && r.right <= Math.min(innerWidth, boundary.right)) {
          performance.mark('qa-first-in-frame-bot-tag');
          cue.disconnect();
          break;
        }
      }
    });
    cue.observe(layer, { childList: true, subtree: true, attributes: true, attributeFilter: ['style'] });
  }, { once: true }));
}

async function review(browser, origin, sha, phone) {
  const page = await browser.newPage(phone ? { viewport: { width: 390, height: 844 }, hasTouch: true,
    isMobile: true, deviceScaleFactor: 3 } : { viewport: { width: 1440, height: 900 } });
  client.observe(page, origin.origin);
  await markFirstCue(page);
  const nav = performance.now();
  const number = (at, after = nav) => at == null || after == null ? null : Math.round(at - after);
  let previous, began, commandAt, passedAt, firstShot, firstDamage, firstFrag, input;
  let notice = false, renderer = 'unknown', pendingStall = false, alternateEscapes = 0;
  let attempts = 0, stalls = 0;
  const lives = new Map();
  const record = (p, now) => {
    if (!p || began && now - began > 60_000) return;
    const life = lives.get(p.life) ?? {};
    lives.set(p.life, life);
    if (p.alive) {
      life.seenAlive ??= now;
      if (p.shots > (previous?.shots ?? 0)) { firstShot ??= now; life.shot ??= now; }
      if (previous?.alive && previous.life === p.life && p.hp < previous.hp) firstDamage ??= now;
      if (p.frags > (previous?.frags ?? 0)) firstFrag ??= now;
      if (input?.p.life === p.life &&
          (p.x - input.p.x) * input.x + (p.y - input.p.y) * input.y >= 14) {
        passedAt ??= now;
        life.move ??= now;
      }
    } else {
      const downed = lives.get(p.life - 1);
      if (downed?.seenAlive) downed.died ??= now;
      else life.diedBeforeAnyLiveSnapshot ??= now;
    }
    previous = p;
  };
  const sampleUntil = setInterval(() => record(self(page), performance.now()), 40);
  try {
    check((await page.goto(origin.href, { waitUntil: 'domcontentloaded' }))?.ok() &&
      new URL(page.url()).origin === origin.origin, 'review-navigation-failed');
    check(await client.revision(page) === sha, 'review-sha-mismatch');
    await client.readySurface(page);
    await client.enterGuest(page);
    if (!phone) await page.locator('#arena').focus();
    began = performance.now();
    const play = async (send) => {
      while (performance.now() - began < 60_000) {
        const display = await ui(page);
        const now = performance.now();
        if (now - began > 60_000) break;
        notice ||= display.notice;
        renderer = ['webgl2', 'canvas3d', 'canvas2d'].includes(display.renderer) ? display.renderer : 'unknown';
        const p = self(page);
        if (!p?.alive) { await sleep(100); continue; }
        const direction = directions[Math.floor(attempts / 2) % directions.length];
        attempts++;
        try {
          await action(page, phone, send, direction, display, () => {
            const at = performance.now();
            commandAt ??= at;
            const current = self(page);
            record(current, at);
            if (!current?.alive || !lives.has(current.life)) return;
            lives.get(current.life).command ??= at;
            input = { p: current, x: direction[1], y: direction[2] };
          });
        } finally { input = null; }
        const q = self(page);
        if (!q?.alive || q.life !== p.life || performance.now() - began > 60_000) { pendingStall = false; continue; }
        if (distance(p, q) < 14) {
          stalls++;
          pendingStall = direction[0];
        } else {
          if (pendingStall && pendingStall !== direction[0]) alternateEscapes++;
          pendingStall = false;
        }
      }
    };
    if (phone) await touch(page, play); else await play();
    const browserTagEpoch = await page.evaluate(() => {
      const cue = performance.getEntriesByName('qa-first-in-frame-bot-tag', 'mark')[0];
      return cue ? performance.timeOrigin + cue.startTime : null;
    });
    const firstTag = browserTagEpoch == null ? null : browserTagEpoch - performance.timeOrigin;
    return { layout: phone ? '390x844-touch' : '1440x900-desktop', renderer,
      liveHudReadyMs: number(began), firstDriveAttemptMs: number(commandAt, began),
      firstDriveConfirmedMs: number(passedAt, began),
      firstInFrameBotTagMs: firstTag != null && firstTag - began <= 60_000 ? number(firstTag, began) : null,
      firstShotMs: number(firstShot, began), firstHpLossMs: number(firstDamage, began), firstFragMs: number(firstFrag, began),
      attempts, stalls, alternateEscapes, notice,
      compressedSnapshots: client.binarySnapshots(page) > 0,
      lives: [...lives.values()].map(({ seenAlive, command, move, shot, died, diedBeforeAnyLiveSnapshot }) => ({
        firstSnapshotMs: number(seenAlive), aliveForMs: number(died, seenAlive),
        attemptedInputMs: number(command, seenAlive), movedMs: number(move, seenAlive),
        firedMs: number(shot, seenAlive), downedBeforeLiveSnapshotMs: number(diedBeforeAnyLiveSnapshot),
      })) };
  } finally { clearInterval(sampleUntil); await page.context().close(); }
}

async function main() {
  check(values.origin && /^http:\/\/127\.0\.0\.1:[1-9]\d*(?:\/)?$/.test(values.origin), 'review-requires-private-loopback');
  check(/^[a-f0-9]{40}$/.test(values['expect-sha']), 'full-expected-sha-required');
  const origin = new URL(values.origin);
  const require = createRequire(import.meta.url);
  const { chromium } = require(process.env.QA_PLAYWRIGHT_MODULE ?? 'playwright-core');
  const browser = await chromium.launch({ executablePath: process.env.QA_CHROMIUM });
  try {
    const start = new Date().toISOString();
    const contexts = [];
    for (const phone of [false, true]) contexts.push(await review(browser, origin, values['expect-sha'], phone));
    console.log(JSON.stringify({ start, evidence: 'guest-only-loopback', durationMsPerContext: 60_000,
      revision: values['expect-sha'], browser: browser.version(), contexts }, null, 2));
  } finally { await browser.close(); }
}

main().catch((error) => { console.error(safeError(error)); process.exitCode = 1; });
