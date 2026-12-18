// Independent browser input mapping for the shipped Cinder Relay client.
// Only ordinary browser actions affect play. Geometry/position come from received snapshots.
import { setTimeout as sleep } from 'node:timers/promises';
import { actor, check, distance, need, turn, until } from './lib.mjs';
import wire from './wire.mjs';

const canvas = '#arena';
const cardinal = {
  KeyD: { x: 1, y: 0 }, KeyA: { x: -1, y: 0 }, KeyS: { x: 0, y: 1 }, KeyW: { x: 0, y: -1 },
};
const limit = (v, lo, hi) => Math.max(lo, Math.min(v, hi));
const rad = (a) => ({ x: Math.cos(a), y: Math.sin(a) });
const angle = (from, to) => Math.atan2(to.y - from.y, to.x - from.x);
const centerOf = (box) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });

function clearPoint(map, at, radius) {
  return at.x >= radius && at.y >= radius && at.x <= map.width - radius && at.y <= map.height - radius &&
    !map.obstacles.some((o) => Math.hypot(Math.max(0, Math.abs(at.x - o.x) - o.w / 2),
      Math.max(0, Math.abs(at.y - o.y) - o.h / 2)) < radius);
}

function clearLine(map, a, b, radius) {
  const n = Math.ceil(distance(a, b) / 12);
  for (let i = 1; i <= n; i++) {
    const f = i / n;
    if (!clearPoint(map, { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f }, radius)) return false;
  }
  return true;
}

const gameState = (page) => wire.read(page);
const selfActor = (page) => {
  const state = gameState(page);
  return state?.connected && actor(state, state.self);
};
const liveSelf = (page) => until(() => selfActor(page)?.alive && selfActor(page), 'controlled-actor-not-alive', { ms: 6_000 });
const boxOf = async (page, selector) => check(await page.evaluate((sel) => {
  const e = document.querySelector(sel);
  const r = e?.getBoundingClientRect();
  return r?.width > 0 && r?.height > 0 && getComputedStyle(e).visibility === 'visible' ? r.toJSON() : null;
}, selector), 'control-not-visible');

function safeDrive(page, at) {
  const map = wire.geometry(page);
  const radius = map.tankRadius ?? 19;
  const directions = Object.entries(cardinal).map(([key, d]) => {
    let clearance = 0;
    for (let t = 12; t <= 240; t += 12) {
      if (!clearPoint(map, { x: at.x + d.x * t, y: at.y + d.y * t }, radius + 3)) break;
      clearance = t;
    }
    return { key, ...d, clearance };
  });
  return check(directions.sort((a, b) => b.clearance - a.clearance).find((d) => d.clearance >= 36), 'no-clear-drive-vector');
}

async function pressFor(page, keys, ms, whileDriving = async () => {}) {
  const active = [];
  try {
    for (const key of keys) { await page.keyboard.down(key); active.push(key); }
    await whileDriving();
    await sleep(ms);
  } finally { for (const key of active) await page.keyboard.up(key); }
}

// Coarse world-to-screen conversion for aim gestures, based on visible canvas size
// and the camera documented by the product source; exact duel aim uses the visible target label.
async function projection(page, self) {
  const box = await boxOf(page, canvas), map = wire.geometry(page);
  const renderer = await page.evaluate((sel) => document.querySelector(sel)?.dataset.renderer, canvas);
  const aspect = box.width / box.height;
  if (renderer === 'canvas2d') {
    const k = Math.min(box.width / map.width, box.height / map.height) * 1.65;
    return { box, selfX: box.x + box.width / 2, selfY: box.y + box.height / 2, xScale: k, yScale: k, liftPx: 0 };
  }
  const width = map.width * (aspect < 1 ? .385 : .64), height = width / Math.max(.35, aspect);
  const tilt = Math.atan2(33, 60), cos = Math.cos(tilt), sin = Math.sin(tilt);
  const unitsPerModel = map.width / 133.333;
  const xBound = width / 2 - 5 * unitsPerModel, yBound = height / (2 * cos) - 5 * unitsPerModel;
  const centerX = xBound * 2 >= map.width ? map.width / 2 : limit(self.x, xBound, map.width - xBound);
  const centerY = yBound * 2 >= map.height ? map.height / 2 : limit(self.y, yBound, map.height - yBound);
  const xScale = box.width / width, yScale = box.height / height * cos;
  return { box, xScale, yScale, selfX: box.x + box.width / 2 + (self.x - centerX) * xScale,
    selfY: box.y + box.height / 2 + (self.y - centerY) * yScale, liftPx: 3.35 * unitsPerModel * (box.height / height) * sin };
}

async function distinctAim(page, self, projectionOverride) {
  const { box, selfX, selfY, xScale, yScale } = projectionOverride ?? await projection(page, self);
  const candidates = [.14, .5, .86].flatMap((x) => [.16, .5, .84].map((y) => {
    const p = { x: box.x + x * box.width, y: box.y + y * box.height };
    const v = { x: (p.x - selfX) / xScale, y: (p.y - selfY) / yScale };
    return { ...p, turn: turn(self, { aim: Math.atan2(v.y, v.x) }), length: Math.hypot(v.x, v.y) };
  })).filter((p) => p.length > 175);
  const target = check(candidates.sort((a, b) => b.turn - a.turn)[0], 'no-usable-desktop-aim-target');
  await page.mouse.move(target.x, target.y, { steps: 3 });
}

async function desktopMovement(page, rotate = false) {
  await page.bringToFront();
  await page.evaluate((sel) => document.querySelector(sel)?.focus({ preventScroll: true }), canvas);
  const pose = await liveSelf(page);
  const { key, clearance } = safeDrive(page, pose);
  // Bring DOM queries outside the overlapping input interval.
  const screen = rotate && await projection(page, pose);
  await pressFor(page, [key], limit(clearance * 3.5, 425, 820), rotate ? () => distinctAim(page, pose, screen) : undefined);
}

async function touchMovement(page, send, { orthogonalAim = false } = {}) {
  await page.bringToFront();
  const pose = await liveSelf(page);
  const drive = centerOf(await boxOf(page, '#drive-pad'));
  const aim = centerOf(await boxOf(page, '#aim-pad'));
  const vector = safeDrive(page, pose);
  // In the controls retest, deliberately aim across the path instead of
  // accepting an aim change that could just be the hull following movement.
  const perpendicular = Math.atan2(vector.y, vector.x) + Math.PI / 2;
  const heading = orthogonalAim ? [perpendicular, perpendicular + Math.PI]
    .sort((a, b) => turn(pose, { aim: b }) - turn(pose, { aim: a }))[0] : pose.aim + Math.PI * .68;
  const opponent = rad(heading);
  await send('touchStart', [{ id: 1, ...drive }, { id: 2, ...aim }]);
  await sleep(80);
  await send('touchMove', [
    { id: 1, x: drive.x + vector.x * 33, y: drive.y + vector.y * 33 },
    { id: 2, x: aim.x + opponent.x * 33, y: aim.y + opponent.y * 33 },
  ]);
  await sleep(670);
  await send('touchEnd', []);
}

async function touchDrive(page, send) {
  await page.bringToFront();
  const pose = await liveSelf(page);
  const drive = centerOf(await boxOf(page, '#drive-pad'));
  const vector = safeDrive(page, pose);
  await send('touchStart', [{ id: 1, ...drive }]);
  await sleep(65);
  await send('touchMove', [{ id: 1, x: drive.x + vector.x * 33, y: drive.y + vector.y * 33 }]);
  await sleep(670);
  await send('touchEnd', []);
}

function clearDuelLane(map, start, target) {
  const d = distance(start, target);
  return d >= 100 && d <= 245 && clearLine(map, start, target, 12);
}

// A small grid makes the rehearsal repeatable even when spawn pads differ. It
// selects only the next keyboard direction; the actual tank still accelerates,
// collides, and reaches the position through the game UI.
function course(map, start, target) {
  const stride = 37, radius = map.tankRadius ?? 19, margin = radius + 5;
  const nodes = [];
  const seen = new Set();
  for (let y = margin + 3; y < map.height - margin; y += stride) {
    for (let x = margin + 3; x < map.width - margin; x += stride) {
      const p = { x, y };
      if (distance(start, p) < stride * 2.3 && clearPoint(map, p, margin) && clearLine(map, start, p, radius)) {
        seen.add(`${x},${y}`);
        nodes.push({ x, y, previous: -1 });
      }
    }
  }
  const steps = [-1, 0, 1].flatMap((x) => [-1, 0, 1].filter((y) => x || y).map((y) => ({ x, y })));
  for (let i = 0; i < nodes.length; ++i) {
    const p = nodes[i];
    if (clearDuelLane(map, p, target)) {
      const trace = [p];
      for (let n = p.previous; n >= 0; n = nodes[n].previous) trace.push(nodes[n]);
      const next = trace.find((q) => distance(q, start) > 19 && clearLine(map, start, q, radius));
      if (next) return next;
    }
    for (const d of steps) {
      const x = p.x + stride * d.x, y = p.y + stride * d.y, key = `${x},${y}`;
      if (seen.has(key) || !clearPoint(map, { x, y }, margin) || !clearLine(map, p, { x, y }, margin)) continue;
      seen.add(key);
      nodes.push({ x, y, previous: i });
    }
  }
  return null;
}

function quietPair(desktop, phone) {
  const a = gameState(desktop), b = gameState(phone);
  need(a?.connected && b?.connected && a.actors.filter((p) => !p.bot).every((p) => p.id === a.self || p.id === b.self),
    'controlled-duel-needs-private-arena');
  return { shooter: actor(a, a.self), target: actor(a, b.self) };
}

async function duel(desktop, phone, { mode, controlledDuel }) {
  need(mode !== 'live' || controlledDuel, 'controlled-live-duel-window-not-confirmed');
  await desktop.bringToFront();
  const map = wire.geometry(desktop);
  const started = performance.now();
  const base = quietPair(desktop, phone);
  let current;
  while (performance.now() - started < 40_000) {
    current = quietPair(desktop, phone);
    const { shooter, target } = current;
    need(shooter?.alive && target?.alive && shooter.life === base.shooter.life && target.life === base.target.life, 'controlled-duel-interrupted');
    if (clearDuelLane(map, shooter, target)) break;
    const next = need(course(map, shooter, target), 'controlled-duel-no-safe-route');
    const dx = next.x - shooter.x, dy = next.y - shooter.y;
    const keys = [];
    if (Math.abs(dx) > Math.abs(dy) * .32) keys.push(dx > 0 ? 'KeyD' : 'KeyA');
    if (Math.abs(dy) > Math.abs(dx) * .32) keys.push(dy > 0 ? 'KeyS' : 'KeyW');
    await pressFor(desktop, keys, limit(distance(shooter, next) / 240 * 900, 105, 335));
    await sleep(95);
  }
  await sleep(450);
  current = quietPair(desktop, phone);
  need(current.shooter.alive && current.target.alive && clearDuelLane(map, current.shooter, current.target), 'controlled-duel-no-clear-lane');
  const victimCallsign = await phone.evaluate(() => document.querySelector('#callsign')?.textContent);
  const dims = await desktop.evaluate((call) => {
    const tag = [...document.querySelectorAll('#world-labels .world-tag')].find((e) => e.textContent === call);
    return tag?.getBoundingClientRect().toJSON();
  }, victimCallsign);
  const screen = await projection(desktop, current.shooter);
  // A target tag is optional and can be inset-clipped. In that case, only use
  // estimated projected coordinates if the tank's ground position is on the canvas.
  const x = dims ? dims.x + dims.width / 2 : screen.selfX + (current.target.x - current.shooter.x) * screen.xScale;
  const y = dims ? dims.y + dims.height + screen.liftPx : screen.selfY + (current.target.y - current.shooter.y) * screen.yScale;
  need(x > screen.box.x + 8 && x < screen.box.x + screen.box.width - 8 &&
    y > screen.box.y + 8 && y < screen.box.y + screen.box.height - 8, 'controlled-duel-victim-not-visible');
  await desktop.mouse.move(x, y);
  const aim = await until(() => {
    const { shooter, target } = quietPair(desktop, phone);
    return shooter?.alive && target?.alive && !target.shield &&
      turn(shooter, { aim: angle(shooter, target) }) < .065 && shooter;
  }, 'duel-visible-aim-not-aligned', { ms: 3_000 }).catch(() => need(false, 'duel-visible-aim-not-aligned'));
  check(aim, 'duel-visible-aim-not-aligned');
  await desktop.mouse.down();
  try {
    await until(() => {
      const { shooter, target } = quietPair(desktop, phone);
      need(shooter.alive, 'controlled-duel-interrupted');
      return target && !target.alive;
    }, 'test-guest-damage-not-lethal', { ms: 5_500, every: 75 });
  } finally { await desktop.mouse.up(); }
  return { usedVisibleTargetTag: Boolean(dims) };
}

async function botEncounter(page, down) {
  await page.bringToFront();
  await page.evaluate((sel) => document.querySelector(sel)?.focus({ preventScroll: true }), canvas);
  const map = wire.geometry(page);
  const start = performance.now();
  while (performance.now() - start < 40_000) {
    if (await down()) return true;
    const me = selfActor(page);
    if (!me?.alive) { await sleep(75); continue; }
    const bot = gameState(page).actors.filter((a) => a.bot && a.alive).sort((a, b) => distance(me, a) - distance(me, b))[0];
    if (!bot || (distance(me, bot) < 300 && clearLine(map, me, bot, 10))) { await sleep(100); continue; }
    const next = course(map, me, bot);
    const dx = next && next.x - me.x, dy = next && next.y - me.y;
    const keys = [];
    if (Math.abs(dx) > Math.abs(dy) * .32) keys.push(dx > 0 ? 'KeyD' : 'KeyA');
    if (Math.abs(dy) > Math.abs(dx) * .32) keys.push(dy > 0 ? 'KeyS' : 'KeyW');
    if (!keys.length) keys.push(safeDrive(page, me).key);
    await pressFor(page, keys, 360);
  }
  return false;
}

export default {
  ...wire,
  surface: canvas,
  moveMin: 15,
  stillMax: 4,
  aimMin: .42,
  async readySurface(page) {
    const accepted = await until(() => page.evaluate((sel) => {
      const renderer = document.querySelector(sel)?.dataset.renderer;
      const visible = (selector) => {
        const e = document.querySelector(selector);
        return e?.getBoundingClientRect().height > 0 && getComputedStyle(e).visibility === 'visible';
      };
      return ['webgl2', 'canvas3d', 'canvas2d'].includes(renderer) && visible(sel) && visible('#connection[data-state="live"]') && renderer;
    }, canvas), 'visible-live-renderer-did-not-mount', { ms: 12_000 });
    const box = await boxOf(page, canvas);
    return { renderedWebGL2: accepted === 'webgl2', renderedProjected3D: accepted === 'canvas3d',
      canvasWidth: Math.round(box.width), canvasHeight: Math.round(box.height),
      compressedSnapshotsSeen: wire.binarySnapshots(page) > 0 };
  },
  async enterGuest(page) {
    await until(() => page.evaluate(() => {
      const e = document.querySelector('#status-label');
      return e?.getBoundingClientRect().height > 0 && /^(?:ACTIVE|SPAWN SHIELD|CRITICAL)$/.test(e.textContent);
    }), 'active-hud-did-not-appear', { ms: 10_000 });
  },
  driveDesktop: desktopMovement,
  async aimDesktop(page) {
    await page.bringToFront();
    await distinctAim(page, await liveSelf(page));
  },
  driveAimDesktop: (page) => desktopMovement(page, true),
  async fireDesktop(page) {
    const self = await liveSelf(page);
    const { box, selfX, selfY } = await projection(page, self);
    await page.mouse.move(limit(selfX + (self.x > wire.geometry(page).width / 2 ? -120 : 120), box.x + 12, box.x + box.width - 12),
      limit(selfY, box.y + 12, box.y + box.height - 12));
    await sleep(170);
    await page.mouse.down();
    try { await sleep(760); } finally { await page.mouse.up(); }
  },
  driveTouch: touchDrive,
  driveAimFireTouch: touchMovement,
  duel,
  botEncounter,
  downedNotice: (page) => page.evaluate(() => {
    const e = document.querySelector('#deploy-title');
    return e?.textContent === 'Rearm in progress' && e.getBoundingClientRect().height > 0;
  }),
  reconnecting: (page) => page.locator('#connection[data-state="lost"], #connection[data-state="relink"]').isVisible(),
};
