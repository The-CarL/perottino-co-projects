import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { LiveState, aimError, delta, distance, eventually, loopbackOrigin, observedShot, percentile, sharedShot } from './support.mjs';
import { decode } from './wire.mjs';

const [target = 'http://127.0.0.1:8080', expectedSha, ...extra] = process.argv.slice(2);
assert(extra.length === 0 && /^[0-9a-f]{40}$/.test(expectedSha ?? ''), 'Usage: node qa/smoke.mjs http://127.0.0.1:8080 EXPECTED_FULL_GIT_SHA');
const origin = loopbackOrigin(target);
const live = new URL('/live', origin.replace('http:', 'ws:')).href;
const artifacts = resolve(process.env.FLUX_QA_ARTIFACTS || '/tmp/flux-ridge-qa');
const { chromium } = await import(process.env.FLUX_QA_PLAYWRIGHT || '/app/node_modules/playwright-core/index.mjs');
const executablePath = process.env.FLUX_QA_CHROMIUM || '/usr/bin/chromium-headless-shell';
const force2D = process.env.FLUX_QA_FORCE_2D === '1';
const light = process.env.FLUX_QA_LIGHT === '1';
const capture = process.env.FLUX_QA_SKIP_SCREENSHOTS !== '1';
const report = {
  utc: new Date().toISOString(), expectedSha, origin, force2D, light, checks: [],
  frameTiming: {}, captures: [],
};
const views = [];
const browser = await chromium.launch({
  executablePath,
  headless: true,
  args: force2D ? ['--disable-webgl'] : ['--enable-unsafe-swiftshader'],
});
report.browser = browser.version();
const safeReason = error => ['AssertionError', 'TimeoutError'].includes(error.name)
  ? error.message.split('\n')[0].slice(0, 200) : error.name;

async function stage(label, run) {
  const started = performance.now();
  try {
    const details = await run();
    const ms = Math.round(performance.now() - started);
    report.checks.push({ label, outcome: 'pass', ms, ...details });
    console.log(`PASS ${label} (${ms} ms)`);
  } catch (error) {
    report.checks.push({ label, outcome: 'fail', reason: safeReason(error) });
    throw error;
  }
}

async function createView(label, options) {
  const context = await browser.newContext({ serviceWorkers: 'block', ...options });
  await context.route('**/*', route => new URL(route.request().url()).origin === origin
    ? route.continue()
    : route.abort());
  const page = await context.newPage();
  const state = new LiveState();
  const view = {
    label, page, context, state, cut: false, denied: 0, crash: false, failedAssets: [], pageErrors: [],
    inputs: 0, activeInputs: 0, neutral: true, moving: false, moveX: 0, moveY: 0, firing: false, navigations: 0,
  };
  views.push(view);
  page.setDefaultTimeout(20_000);
  page.on('framenavigated', frame => {
    if (frame === page.mainFrame()) view.navigations++;
  });
  page.on('crash', () => { view.crash = true; });
  page.on('pageerror', error => view.pageErrors.push(error.name));
  page.on('response', response => {
    if (response.status() >= 400 && ['stylesheet', 'script', 'font'].includes(response.request().resourceType())) {
      // App-local static filenames only; no response content or URLs with query values.
      view.failedAssets.push(basename(new URL(response.url()).pathname).replace(/[^a-zA-Z0-9_.-]/g, '_').slice(0, 100));
    }
  });
  const recordInput = data => {
    if (typeof data !== 'string') return;
    try {
      const { type, x, y, fire } = JSON.parse(data);
      if (type === 'input') {
        view.inputs++;
        view.neutral = x === 0 && y === 0 && fire === false;
        view.moving = x !== 0 || y !== 0;
        view.moveX = x;
        view.moveY = y;
        view.firing = fire === true;
        if (!view.neutral) view.activeInputs++;
      }
    } catch { /* the tested server receives the original message */ }
  };
  // The mobile peer is always native and only observed. Route the desktop
  // socket because we need to interrupt that one connection on loopback.
  if (label === 'mobile') {
    page.on('websocket', socket => {
      if (socket.url() !== live) return;
      const generation = state.open();
      socket.on('framereceived', ({ payload }) => state.ingest(generation, payload, decode));
      socket.on('framesent', ({ payload }) => recordInput(payload));
    });
  } else await page.routeWebSocket('**/*', socket => {
    if (socket.url() !== live || view.cut) {
      if (socket.url() === live) view.denied++;
      return socket.close({ code: 4101, reason: 'qa transport unavailable' });
    }
    const generation = state.open();
    const server = socket.connectToServer();
    view.transport = server;
    socket.onMessage(data => {
      recordInput(data);
      server.send(data);
    });
    server.onMessage(data => {
      state.ingest(generation, data, decode);
      socket.send(data);
    });
  });
  return view;
}

async function ready(view) {
  const start = performance.now();
  const response = await view.page.goto(origin, { waitUntil: 'domcontentloaded', timeout: 25_000 });
  assert(response?.ok() && new URL(view.page.url()).origin === origin, 'The guest page must load on the tested origin');
  await view.page.locator('canvas#arena').waitFor({ state: 'visible' });
  await eventually(`${view.label} guest joins with no click`, () => view.state.player(), 15_000);
  const meter = view.page.getByRole('meter', { name: 'Rig integrity', exact: true });
  await meter.waitFor({ state: 'visible', timeout: 20_000 });
  await eventually(`${view.label} integrity renders from a live game frame`, async () =>
    Number(await meter.getAttribute('aria-valuenow', { timeout: 20_000 })) > 0, 20_000);
  await fit(view);
  return { entryMs: Math.round(performance.now() - start), renderer: view.renderer };
}

async function fit(view) {
  const dimensions = await view.page.evaluate(() => ({
    width: window.innerWidth,
    viewportWidth: window.visualViewport?.width ?? window.innerWidth,
    height: window.innerHeight,
    bodyWidth: document.documentElement.scrollWidth,
    has3dLabels: Boolean(document.querySelector('.flux-labels')),
    canvases: [...document.querySelectorAll('canvas#arena')].map(el => {
      const { x, y, width, height } = el.getBoundingClientRect();
      return { x, y, width, height };
    }),
  }));
  const { width, viewportWidth, height, bodyWidth, canvases } = dimensions;
  const viewport = view.page.viewportSize();
  assert(Math.abs(width - viewport.width) < 3 && Math.abs(viewportWidth - viewport.width) < 3,
    `${view.label}: CSS layout and visual viewport must match device width`);
  assert(bodyWidth <= width + 2, `${view.label}: horizontal overflow`);
  assert(canvases.some(c => Math.abs(c.x) <= 2 && Math.abs(c.y) <= 2 && c.width >= width - 2 && c.height >= height - 2),
    `${view.label}: no full-viewport arena canvas`);
  view.renderer = dimensions.has3dLabels ? '3d' : '2d';
  if (force2D) assert(!dimensions.has3dLabels, `${view.label}: forced fallback did not switch to 2D`);
  return dimensions;
}

async function active(view) {
  return eventually(`${view.label} actionable player`, () => {
    const candidate = view.state.player();
    return candidate && candidate.respawn === 0 && candidate.hp > 0 && candidate;
  }, 12_000);
}

const directions = [
  { keys: ['KeyD', 'ArrowRight'], x: 1, y: 0 },
  { keys: ['KeyW', 'ArrowUp'], x: 0, y: -1 },
  { keys: ['KeyA', 'ArrowLeft'], x: -1, y: 0 },
  { keys: ['KeyS', 'ArrowDown'], x: 0, y: 1 },
];

async function keyMovement(view, peer, keyset) {
  const failures = [];
  for (const direction of directions) {
    const before = await active(view);
    const cursor = view.state.serial, inputsBefore = view.inputs;
    const peerSince = peer.state.serial;
    const key = direction.keys[keyset];
    await view.page.keyboard.down(key);
    let after;
    try {
      await eventually(`${key}: outbound movement intent`, () =>
        view.inputs > inputsBefore && view.moveX * direction.x + view.moveY * direction.y > .8, 2_000);
      after = await eventually(`${key}: live authoritative movement`, () =>
        view.state.after(cursor).flatMap(frame => frame.players).find(player =>
          player.id === view.state.id && player.deaths === before.deaths && !player.respawn &&
          delta(before, player, direction) >= 1.5), 1_500);
    } catch (error) {
      if (error.name !== 'AssertionError') throw error;
      failures.push(error.message.split(' did not become true')[0]);
    } finally { await view.page.keyboard.up(key); }
    if (!after) continue;
    const peerAfter = await eventually('second browser receives the first player displacement', () => {
      return peer.state.after(peerSince).flatMap(frame => frame.players).find(player =>
        player.id === view.state.id && player.deaths === before.deaths && !player.respawn && delta(before, player, direction) >= 1.5);
    });
    return { key, selfUnits: Number(delta(before, after, direction).toFixed(2)), peerUnits: Number(delta(before, peerAfter, direction).toFixed(2)) };
  }
  assert.fail(`${view.label}: no live movement via ${keyset ? 'arrows' : 'WASD'}; ${failures.join('; ')}`);
}

function link(view) {
  return view.page.getByRole('region', { name: 'Arena connection', exact: true }).getByRole('status');
}

async function aimWithMouse(view) {
  const { width, height } = view.page.viewportSize();
  for (const [x, y, expected] of [[.5, .27, -Math.PI / 2], [.75, .5, 0]]) {
    await view.page.mouse.move(Math.round(width * x), Math.round(height * y));
    await eventually('mouse changes turret heading', () => {
      const player = view.state.player();
      return player && !player.respawn && aimError(player.aim, expected) < .4;
    });
  }
}

async function fireDesktop(view, peer, method) {
  for (const point of [[.75, .5], [.5, .72], [.25, .5], [.5, .28]]) {
    await active(view);
    const { width, height } = view.page.viewportSize();
    await view.page.mouse.move(Math.round(width * point[0]), Math.round(height * point[1]));
    const aSince = view.state.serial, bSince = peer.state.serial;
    const preexisting = new Set(view.state.newest.shots.map(shot => shot.id));
    if (method === 'mouse') await view.page.mouse.down();
    else await view.page.keyboard.down('Space');
    try { await delay(780); }
    finally {
      if (method === 'mouse') await view.page.mouse.up();
      else await view.page.keyboard.up('Space');
    }
    if (!observedShot(view.state, aSince, view.state.id, preexisting)) continue;
    await eventually('both browsers receive the same new player orb', () =>
      sharedShot(view.state, aSince, peer.state, bSince, view.state.id, preexisting));
    return;
  }
  assert.fail(`The ${method} control did not produce an authoritative orb in any cardinal direction`);
}

async function touchDuel(view, peer) {
  const cdp = await view.context.newCDPSession(view.page);
  const dispatch = (type, touchPoints) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints });
  const { width, height } = view.page.viewportSize();
  try {
    for (let i = 0; i < directions.length; i++) {
      const move = directions[i], aim = directions[(i + 1) % directions.length];
      const expectedAim = Math.atan2(aim.y, aim.x);
      const before = await active(view);
      const aSince = view.state.serial, bSince = peer.state.serial;
      const preexisting = new Set(view.state.newest.shots.map(shot => shot.id));
      const p1 = { id: 1, x: Math.round(width * .25), y: Math.round(height * .74) };
      const p2 = { id: 2, x: Math.round(width * .75), y: Math.round(height * .74) };
      await dispatch('touchStart', [p1, p2]);
      try {
        await dispatch('touchMove', [
          { ...p1, x: p1.x + 56 * move.x, y: p1.y + 56 * move.y },
          { ...p2, x: p2.x + 56 * aim.x, y: p2.y + 56 * aim.y },
        ]);
        await delay(880);
      } finally { await dispatch('touchEnd', []); }
      const aimedAndMoved = view.state.after(aSince).flatMap(frame => frame.players).some(player =>
        player.id === view.state.id && player.deaths === before.deaths && !player.respawn &&
        aimError(player.aim, expectedAim) < .4 && delta(before, player, move) >= 1.5);
      if (!aimedAndMoved || !observedShot(view.state, aSince, view.state.id, preexisting)) continue;
      const sharedMove = await eventually('desktop browser receives the touch player displacement', () =>
        peer.state.after(bSince).flatMap(frame => frame.players).find(player => player.id === view.state.id &&
          player.deaths === before.deaths && !player.respawn && delta(before, player, move) >= 1.5));
      await eventually('desktop browser receives a matching new touch-fired orb', () =>
        sharedShot(view.state, aSince, peer.state, bSince, view.state.id, preexisting));
      await settled(view);
      return { peerUnits: Number(delta(before, sharedMove, move).toFixed(2)) };
    }
    assert.fail('Two touch contacts did not move, aim and fire together in any cardinal direction');
  } finally { await cdp.detach(); }
}

async function settled(view) {
  const released = view.inputs;
  await eventually(`${view.label} sends a fresh neutral control update`, () => view.inputs > released && view.neutral, 2_500);
  // Ignore the frames queued before releasing the keys/sticks. Require a
  // combat-alive, same-life observation, not a respawn/absence or stale frame.
  await delay(300);
  for (let attempt = 0; attempt < 3; attempt++) {
    const before = await active(view);
    const since = view.state.serial;
    const preexisting = new Set(view.state.newest.shots.map(shot => shot.id));
    await delay(680);
    const after = view.state.player();
    assert(view.state.serial - since >= 3, `${view.label}: insufficient live samples after control release`);
    assert(!observedShot(view.state, since, view.state.id, preexisting), `${view.label}: new orb after input should have stopped`);
    if (after?.deaths !== before.deaths || after.respawn) continue;
    assert(distance(before, after) < .85, `${view.label}: character kept moving after input should have stopped`);
    return;
  }
  assert.fail(`${view.label}: repeatedly interrupted by combat during release observation`);
}

async function standings(view) {
  const { page, state } = view;
  const opener = page.getByRole('button', { name: 'Standings', exact: true });
  const dialog = page.getByRole('dialog', { name: 'Live standings', exact: true });
  await opener.focus();
  await page.keyboard.press('Enter');
  await dialog.waitFor({ state: 'visible' });
  assert(await dialog.getByRole('row').count() >= 3, 'Live standings did not show a shared roster');
  const before = await active(view);
  const since = state.serial;
  const activeBefore = view.activeInputs;
  for (const key of ['KeyD', 'KeyW']) {
    await page.keyboard.down(key);
    try { await delay(320); } finally { await page.keyboard.up(key); }
  }
  const sameLife = state.after(since).flatMap(frame => frame.players.filter(player =>
    player.id === state.id && player.deaths === before.deaths && !player.respawn));
  assert(view.activeInputs === activeBefore, 'Standings modal allowed non-neutral gameplay inputs');
  assert(sameLife.length >= 2, 'Combat interrupted standings input check');
  assert(sameLife.every(player => distance(player, before) < .85), 'Standings modal allowed driving in the arena');
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  assert(await opener.evaluate(button => button === document.activeElement), 'Closing standings did not restore focus to its opener');
}

async function recovery(view, peer) {
  await active(view);
  const oldGeneration = view.state.connections;
  const oldNavigations = view.navigations;
  const peerGeneration = peer.state.connections, peerId = peer.state.id;
  const peerSince = peer.state.serial;
  const beforeHold = view.inputs;
  const { width, height } = view.page.viewportSize();
  await view.page.mouse.move(Math.round(width * .75), Math.round(height * .5));
  await view.page.mouse.down();
  await view.page.keyboard.down('KeyD');
  try {
    await eventually('movement and fire are both held before failure', () => view.inputs > beforeHold && view.moving && view.firing);
    view.cut = true;
    // Browser WebSocket.close accepts 1000 or an application-defined code.
    await view.transport.close({ code: 4100, reason: 'qa interruption' });
    await link(view).getByText('Reconnecting', { exact: true }).waitFor({ state: 'visible' });
    await eventually('client retries interrupted transport', () => view.denied > 0, 10_000);
  } finally {
    await view.page.keyboard.up('KeyD');
    await view.page.mouse.up();
    view.cut = false;
  }
  assert(peer.state.serial >= peerSince + 3 && peer.state.connections === peerGeneration && peer.state.id === peerId,
    'Uninterrupted guest lost its live session when the first guest disconnected');
  const restoredAt = performance.now();
  const activeBefore = view.activeInputs;
  await eventually('interrupted guest auto-rejoins without reload or click', () =>
    view.state.connections > oldGeneration && view.state.player() && peer.state.player(view.state.id), 18_000);
  await eventually('visible arena status returns to Live', async () => (await link(view).textContent())?.trim() === 'Live');
  const milliseconds = Math.round(performance.now() - restoredAt);
  await settled(view);
  assert(view.activeInputs === activeBefore, 'Rejoining sent held controls released during the interruption');
  assert(view.navigations === oldNavigations, 'Same-revision reconnect unexpectedly navigated away or reloaded');
  await keyMovement(view, peer, 0);
  return { retryDenied: view.denied, restoreMs: milliseconds };
}

async function frameTiming(view) {
  // Lab observation, not a hardware FPS guarantee. This is page scheduling,
  // not time spent on the GPU. Record it for regression comparisons only.
  await view.page.bringToFront();
  return view.page.evaluate(() => new Promise(resolve => {
    const intervals = [];
    const maxWait = setTimeout(() => resolve(intervals), 3500);
    let last;
    const step = ts => {
      if (last !== undefined) intervals.push(ts - last);
      last = ts;
      if (intervals.length >= 50) { clearTimeout(maxWait); resolve(intervals); }
      else requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  })).then(samples => {
    assert(samples.length > 4, `${view.label}: page did not deliver animation frames`);
    return { count: samples.length, medianMs: Number(percentile(samples, .50).toFixed(1)), p95Ms: Number(percentile(samples, .95).toFixed(1)) };
  });
}

async function saveShot(view, part) {
  if (!capture) return;
  const file = `${view.label}-${part}.jpg`;
  try {
    await view.page.screenshot({ path: join(artifacts, file), quality: 82, scale: 'css', timeout: 12_000 });
    report.captures.push({ file, outcome: 'saved' });
  } catch (error) {
    report.captures.push({ file, outcome: 'unavailable', reason: safeReason(error) });
  }
}

try {
  await mkdir(artifacts, { recursive: true, mode: 0o700 });
  await stage('expected built revision /healthz', async () => {
    const response = await fetch(`${origin}/healthz`, { signal: AbortSignal.timeout(4_000), redirect: 'error' });
    assert(response.ok, 'Expected healthy loopback release');
    const { version } = await response.json();
    assert(version === expectedSha, 'Server did not report the requested release SHA');
    report.verifiedSha = version;
  });
  const desktop = await createView('desktop', {
    viewport: light ? { width: 1024, height: 680 } : { width: 1440, height: 900 },
    deviceScaleFactor: 1,
  });
  await stage('desktop enters arena as guest without click', () => ready(desktop));
  await saveShot(desktop, 'entry');
  report.frameTiming.desktop = await frameTiming(desktop);
  const mobile = await createView('mobile', {
    viewport: { width: 390, height: 844 }, deviceScaleFactor: light ? 1 : 2, isMobile: true, hasTouch: true,
  });
  await stage('mobile enters arena as independent guest without click', () => ready(mobile));
  await stage('both guests coexist in an active shared arena with bots', async () => {
    assert(desktop.state.id !== mobile.state.id, 'Guest browser contexts are not independent players');
    await eventually('both guests and bots visible to both browser contexts', () =>
      desktop.state.player(mobile.state.id) && mobile.state.player(desktop.state.id) &&
      desktop.state.newest.players.some(player => player.bot) && mobile.state.newest.players.some(player => player.bot));
    for (const view of [desktop, mobile]) {
      await eventually(`${view.label} arena connection is presented`, async () => (await link(view).textContent())?.trim() === 'Live');
      await view.page.getByRole('meter', { name: 'Rig integrity', exact: true }).waitFor({ state: 'visible' });
    }
  });
  await saveShot(mobile, 'entry');
  report.frameTiming.mobile = await frameTiming(mobile);
  await desktop.page.bringToFront();
  await stage('desktop WASD changes position for the mobile peer', () => keyMovement(desktop, mobile, 0));
  await stage('desktop arrows change position for the mobile peer', () => keyMovement(desktop, mobile, 1));
  await stage('desktop aims with mouse and fires with Space', async () => {
    await aimWithMouse(desktop);
    await fireDesktop(desktop, mobile, 'space');
  });
  await stage('desktop fires with primary pointer and stops when released', async () => {
    await fireDesktop(desktop, mobile, 'mouse');
    await settled(desktop);
  });
  await stage('keyboard opens live standings, pauses driving, and Escape returns focus', () => standings(desktop));
  await mobile.page.bringToFront();
  await stage('real two-contact portrait touch moves, aims, fires and releases across peers', () => touchDuel(mobile, desktop));
  await stage('compact 320px portrait fits the arena without horizontal overflow', async () => {
    await mobile.page.setViewportSize({ width: 320, height: 568 });
    await fit(mobile);
    await saveShot(mobile, 'compact');
  });
  await stage('rotation keeps the arena fitted and both touch controls playable', async () => {
    await mobile.page.setViewportSize({ width: 844, height: 390 });
    await fit(mobile);
    const movement = await touchDuel(mobile, desktop);
    await saveShot(mobile, 'landscape');
    return movement;
  });
  await desktop.page.bringToFront();
  await stage('transport interruption recovers without reload or held input leaking', () => recovery(desktop, mobile));
  await stage('no uncaught exceptions, crashed views, missing required assets or unparseable wire frames', () => {
    for (const view of views) {
      assert(!view.crash && !view.pageErrors.length, `${view.label}: browser crash/uncaught exception (${view.pageErrors.join(', ')})`);
      assert(!view.failedAssets.length, `${view.label}: failed assets (${view.failedAssets.join(', ')})`);
      assert(!view.state.decodeErrors, `${view.label}: cannot decode ${view.state.decodeErrors} live message(s)`);
    }
  });
  report.outcome = 'pass';
} catch (error) {
  report.outcome = 'fail';
  report.failure = safeReason(error);
  report.views = views.map(view => ({
    name: view.label, socketAttempts: view.state.connections, sawGuest: view.state.id !== undefined,
    snapshotCount: view.state.serial, decodeErrors: view.state.decodeErrors, crashed: view.crash,
    pageErrors: view.pageErrors, failedAssets: view.failedAssets,
  }));
  console.error(`FAIL ${report.checks.at(-1)?.outcome === 'fail' ? report.checks.at(-1).label : 'QA diagnostics'}: ${report.failure}`);
  await Promise.all(views.map(view => saveShot(view, 'failure')));
  process.exitCode = 1;
} finally {
  await browser.close();
  await writeFile(join(artifacts, 'report.json'), JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
  console.log(`Artifacts: ${artifacts}`);
}
