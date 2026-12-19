import { parseArgs } from 'node:util';
import { performance } from 'node:perf_hooks';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { createRequire } from 'node:module';
import { devices } from 'playwright-core';
import { angleDistance, distance, elapsed, humanSafeError, launch, observePage, parseTarget, reportFor, requireCheck, summarizeTrace, until, verifyRevision } from './support.mjs';
import { inspectSpawnView, observeRenderedCamera } from './spawn-view.mjs';
import { connect } from './socket.mjs';

const { values } = parseArgs({ options: {
  origin: { type: 'string' }, revision: { type: 'string' }, local: { type: 'boolean' },
  evidence: { type: 'boolean' }, 'guest-screenshots': { type: 'boolean' },
  'zero-click': { type: 'boolean' }, 'compact-touch': { type: 'boolean' }, 'compact-desktop': { type: 'boolean' },
  'reduced-motion': { type: 'boolean' }, 'disconnect-fixture': { type: 'boolean' }, 'pause-fixture': { type: 'boolean' },
  'independent-browsers': { type: 'boolean' }, 'entry-only': { type: 'boolean' },
  'self-control': { type: 'boolean' },
  'staged-alb': { type: 'string' }, profile: { type: 'string', default: 'both' }, 'spawn-view': { type: 'boolean' },
} });
const require = createRequire(import.meta.url);

const neutral = ({ mx, my, fire }) => mx === 0 && my === 0 && fire === false;
const after = (entries, start) => entries.filter(({ at }) => at >= start).map(({ frame }) => frame);
const isSelf = (trace) => trace.self()?.alive;
const ownShot = (state, id) => state.shots.some((shot) => shot.owner === id)
  || state.events?.some((event) => event.kind === 'fire' && event.actor === id);

async function join(client) {
  const { page, observer, origin, milestones } = client;
  const start = performance.now();
  const response = await page.goto(origin, { waitUntil: 'commit', timeout: 25_000 });
  requireCheck(response?.ok() && new URL(page.url()).origin === origin, 'Guest navigation must succeed without leaving the game origin');
  milestones.documentCommitMs = elapsed(start);
  const connection = page.locator('#connection');
  const deploy = page.locator('#deploy-button');
  let domReady = false;
  page.once('domcontentloaded', () => { domReady = true; });
  if (!values['zero-click']) domReady = await page.evaluate(() => document.readyState !== 'loading');
  const initial = await until(values['zero-click'] ? 'automatic guest welcome without a click' : 'guest ready state or accessible single deploy action', async () => {
    if (observer.current?.welcome) return 'automatic';
    if (!values['zero-click'] && domReady && await deploy.isVisible() && await deploy.isEnabled()) {
      const state = await connection.getAttribute('data-state', { timeout: 750 }).catch(() => null);
      if (!state || state === 'standby') return 'deploy';
    }
  }, 100_000);
  milestones.joinActions = initial === 'automatic' ? 0 : 1;
  if (initial === 'automatic') milestones.sawWelcomeMs = elapsed(start);
  let actionAt;
  if (initial === 'deploy') {
    actionAt = performance.now();
    await deploy.click({ timeout: 6_000 });
  }
  const firstTrace = await until('welcome and own authoritative state', () => {
    const current = observer.current;
    return current?.welcome && current.self() && current;
  }, 25_000);
  const wireReadyMs = milestones.wireReadyMs = elapsed(start);
  client.onFirstState?.();
  const trace = await until('connection UI ready with a live authoritative socket', async () => {
    const status = await connection.getAttribute('data-state', { timeout: 2_000 }).catch(() => null);
    // Bound evidence to the app's fixed status tokens, not arbitrary page data.
    if (['standby', 'connecting', 'reconnecting', 'offline', 'ready'].includes(status)) milestones.lastUIStatus = status;
    const current = observer.current;
    return status === 'ready' && current?.welcome && current.self() && current;
  }, 40_000);
  const readyMs = milestones.readyMs = elapsed(start);
  milestones.retainedFirstSocketAtReady = trace === firstTrace && trace === observer.sockets[0];
  const canvas = page.locator('#world canvas');
  requireCheck(await canvas.isVisible(), 'No visible battlefield canvas after joining');
  const viewport = milestones.viewport = await page.evaluate(() => {
    const { clientWidth, scrollWidth } = document.documentElement;
    const { left, right } = document.querySelector('#account-button').getBoundingClientRect();
    return { innerWidth, innerHeight, clientWidth, scrollWidth, visualWidth: visualViewport?.width ?? null,
      accountButtonLeft: Math.round(left), accountButtonRight: Math.round(right) };
  });
  // When content overflows a mobile viewport, innerWidth can grow along with
  // scrollWidth. The document client width remains the available viewport.
  requireCheck(viewport.scrollWidth <= viewport.clientWidth + 1, 'Guest view overflows the available viewport horizontally');
  requireCheck(viewport.accountButtonLeft >= -1 && viewport.accountButtonRight <= viewport.clientWidth + 1,
    'Account button falls outside the visible page');
  const canvasSize = await canvas.evaluate((el) => ({ width: el.width, height: el.height }));
  requireCheck(canvasSize.width > 64 && canvasSize.height > 64, 'Canvas did not initialize a play-sized render surface');
  requireCheck(trace.welcome.map?.width > 0 && trace.welcome.map?.height > 0 && trace.welcome.tickRate > 0, 'Invalid welcome: no usable map or tick rate');
  requireCheck(observer.details.wrongSocketEndpoint === 0 && observer.details.otherOrigins === 0, 'Guest arena unexpectedly requested another origin or socket endpoint');
  requireCheck(observer.details.failedSameOriginAssets === 0, 'Guest arena assets failed to load');
  requireCheck(observer.details.pageErrors === 0, 'Guest arena raised an uncaught page error');
  client.trace = trace;
  requireCheck(!values['zero-click'] || initial === 'automatic', 'Guest entry required a deploy action despite the zero-click release gate');
  return { joinActions: milestones.joinActions, wireReadyMs, readyMs, actionToReadyMs: actionAt ? elapsed(actionAt) : null, viewport, canvasSize, tickRate: trace.welcome.tickRate };
}

function socketSummary(observer) {
  return {
    opened: observer.sockets.length,
    welcomed: observer.sockets.filter((trace) => trace.welcome).length,
    closed: observer.sockets.filter((trace) => trace.closed).length,
  };
}

function sameTick(left, right, filter, since = -Infinity) {
  const peers = new Map(right.states.filter(({ at }) => at >= since).map(({ frame }) => [frame.tick, frame]));
  for (const { frame, at } of left.states.toReversed()) {
    if (at < since) break;
    const counterpart = peers.get(frame.tick);
    if (counterpart && filter(frame, counterpart)) return { frame, counterpart };
  }
}
const player = (state, id) => state.players.find((entry) => entry.id === id);
const sharedPose = (a, b, ids) => ids.every((id) => {
  const left = player(a, id);
  const right = player(b, id);
  return left && right && distance(left, right) < 1e-6 && left.hp === right.hp && left.alive === right.alive;
});

async function sharedWorld(desktop, mobile) {
  const a = desktop.trace.welcome.id;
  const b = mobile.trace.welcome.id;
  requireCheck(a && b && a !== b, 'The two fresh contexts did not receive distinct participants');
  const matched = await until('same authoritative tick with both human players in both independent contexts', () => sameTick(desktop.trace, mobile.trace, (p, q) => sharedPose(p, q, [a, b])), 10_000);
  const { frame } = matched;
  const bots = frame.players.filter((entry) => entry.bot === true).length;
  requireCheck([player(frame, a), player(frame, b)].every((entry) => entry.bot === false), 'Own guest participants are not both marked human');
  return { distinctHumanParticipants: true, matchingTick: true, bots, configuredBots: frame.config?.botCount ?? desktop.trace.welcome.config?.botCount ?? null };
}

async function desktopMoveAndFire(desktop, mobile) {
  const { trace, page } = desktop;
  const witness = mobile?.trace ?? trace;
  const witnessName = mobile ? 'independent peer' : 'own authoritative connection';
  await page.bringToFront();
  const id = trace.welcome.id;
  for (const key of ['KeyD', 'KeyS', 'KeyA', 'KeyW']) {
    await until('desktop guest alive', () => isSelf(trace), 16_000);
    const before = trace.self();
    const start = performance.now();
    await page.keyboard.down(key);
    let lifted;
    try { await delay(460); } finally {
      lifted = performance.now();
      await page.keyboard.up(key);
    }
    const moved = await until(`${witnessName} observes moving desktop guest`, () => {
      const activeInputs = after(trace.inputs, start).filter(({ mx, my }) => Math.hypot(mx, my) > 0.5);
      if (activeInputs.length === 0) return;
      const ownMoved = (frame) => {
        const own = player(frame, id);
        return own?.alive && distance(own, before) > 0.7;
      };
      if (!mobile) {
        const accepted = new Set(activeInputs.map(({ seq }) => seq));
        const frame = after(trace.states, start).find((state) => ownMoved(state) && accepted.has(state.ack));
        return frame && { frame };
      }
      return sameTick(trace, witness, (left, right) => ownMoved(left) && sharedPose(left, right, [id]), start);
    }, 1_500).catch(() => null);
    if (!moved) continue;
    await until('desktop sends neutral after key release', () => after(trace.inputs, lifted).some(neutral), 1_500);
    const canvas = await page.locator('#world canvas').boundingBox();
    requireCheck(canvas, 'No mouse aim surface');
    await page.mouse.move(canvas.x + canvas.width * 0.29, canvas.y + canvas.height * 0.5);
    await delay(180);
    const firstAim = trace.inputs.at(-1)?.frame.aim;
    const aimedAt = performance.now();
    await page.mouse.move(canvas.x + canvas.width * 0.71, canvas.y + canvas.height * 0.52);
    const aim = await until('pointer movement changes desktop aim', () => after(trace.inputs, aimedAt)
      .find((i) => Number.isFinite(i.aim) && Number.isFinite(firstAim) && angleDistance(i.aim, firstAim) > 0.3), 3_000);
    await until(`${witnessName} observes authoritative desktop turret aim`, () => {
      const entry = player(witness.latest, id);
      return entry?.alive && angleDistance(entry.aim, aim.aim) < 0.25;
    }, 3_000);
    const firedAt = performance.now();
    await page.keyboard.down('Space');
    try {
      await until('desktop fire control requests a shot', () => after(trace.inputs, firedAt).some((i) => i.fire === true), 3_000);
      await until(`${witnessName} observes desktop-owned shot or fire event`, () => after(witness.states, firedAt).some((s) => ownShot(s, id)), 4_000);
    } finally { await page.keyboard.up('Space'); }
    return { movementUnits: Math.round(distance(player(moved.frame, id), before) * 10) / 10,
      ...(mobile ? { peerSawAim: true, peerSawShot: true } : { serverSawAim: true, serverSawShot: true, independentPeer: false }) };
  }
  requireCheck(false, 'Desktop keyboard did not move own tank in any tested direction in the authoritative world');
}

async function observeLocalCanvasDraws(context) {
  // Count native draw calls on the page's own battlefield canvas.
  // No screenshots, pixels, peer identities, page content, or outgoing changes.
  await context.addInitScript(() => {
    let draws = 0;
    Object.defineProperty(globalThis, '__ironQaArenaDrawCount', { get: () => draws });
    for (const api of [globalThis.WebGLRenderingContext, globalThis.WebGL2RenderingContext]) {
      if (!api) continue;
      for (const method of ['drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced']) {
        if (!Object.hasOwn(api.prototype, method)) continue;
        const fn = api.prototype[method];
        api.prototype[method] = function (...args) {
          const result = fn.apply(this, args);
          if (this.canvas?.parentElement?.closest('#world')) draws++;
          return result;
        };
      }
    }
  });
}

async function ongoingDraws(page) {
  const draws = () => page.evaluate(() => globalThis.__ironQaArenaDrawCount);
  const first = await until('native arena WebGL draws', () => draws(), 8_000);
  await until('the visible arena is still drawing', async () => (await draws()) > first, 8_000);
  return { visibleArenaCanvas: true, nativeDrawsContinued: true, pixelsCaptured: false };
}

async function touchMoveAndFire(mobile, desktop) {
  const { context, page, trace } = mobile;
  await page.bringToFront();
  const leftStick = page.locator('#move-stick');
  const rightStick = page.locator('#aim-stick');
  requireCheck(await leftStick.isVisible() && await rightStick.isVisible(), 'Touch movement and aim controls are not visible');
  const left = await leftStick.boundingBox();
  const right = await rightStick.boundingBox();
  requireCheck(left && right && left.width >= 44 && right.width >= 44, 'Missing usable touch targets');
  const point = (box, id, dx = 0, dy = 0) => ({ id, x: Math.round(box.x + box.width / 2 + dx), y: Math.round(box.y + box.height / 2 + dy), radiusX: 3, radiusY: 3 });
  const move = point(left, 1);
  const aim = point(right, 2);
  const id = trace.welcome.id;
  const cdp = await context.newCDPSession(page);
  const dispatch = (type, touchPoints) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints });
  try {
    for (const [dirX, dirY] of [[1, 0], [0, 1], [-1, 0], [0, -1]]) {
      await until('touch guest alive', () => isSelf(trace), 16_000);
      const before = trace.self();
      const start = performance.now();
      const movedPoint = point(left, 1, dirX * left.width * 0.34, dirY * left.height * 0.34);
      let lifted;
      try {
        await dispatch('touchStart', [move]);
        await dispatch('touchMove', [movedPoint]);
        await dispatch('touchStart', [movedPoint, aim]);
        await dispatch('touchMove', [movedPoint, point(right, 2, -right.width * 0.34, -right.height * 0.12)]);
        await delay(500);
        await dispatch('touchMove', [movedPoint, point(right, 2, right.width * 0.34, right.height * 0.12)]);
        await delay(680);
      } finally {
        lifted = performance.now();
        await dispatch('touchEnd', []);
      }
      await until('touch release clears movement and fire', () => after(trace.inputs, lifted).some(neutral), 2_000);
      const inputs = after(trace.inputs, start);
      requireCheck(inputs.some((i) => Math.hypot(i.mx, i.my) > 0.35 && i.fire === true), 'Two independent touch contacts failed to move and fire together');
      const first = inputs.find((i) => i.fire === true && Number.isFinite(i.aim));
      requireCheck(first && inputs.some((i) => i.fire === true && angleDistance(i.aim, first.aim) > 0.3), 'Dragging right touch did not change aim while firing');
      const shot = await until('desktop peer sees touch-owned fire', () => after(desktop.trace.states, start).some((s) => ownShot(s, id)), 1_800).catch(() => false);
      const moved = sameTick(trace, desktop.trace, (p, q) => {
        const own = player(p, id);
        return own?.alive && distance(own, before) > 0.7 && sharedPose(p, q, [id]);
      }, start);
      if (shot && moved) return { simultaneousContacts: 2, movementUnits: Math.round(distance(player(moved.frame, id), before) * 10) / 10, peerSawShot: true, clearedOnRelease: true };
    }
    requireCheck(false, 'Independent desktop never observed both effective touch movement and touch-owned fire');
  } finally { await cdp.detach(); }
}

async function keyboardHelp(client) {
  const { page, trace } = client;
  await page.bringToFront();
  const help = page.locator('#help-button');
  const dialog = page.locator('#controls-dialog');
  requireCheck(await help.isVisible(), 'No visible controls help');
  requireCheck(await help.evaluate((el) => el.tabIndex >= 0), 'Controls help is not keyboard focusable');
  const openFromKeyboard = async () => {
    await help.focus();
    await page.keyboard.press('Enter');
    await until('controls help opens from keyboard', () => dialog.evaluate((el) => el.open), 5_000);
  };
  await openFromKeyboard();
  const before = performance.now();
  await page.keyboard.down('Space');
  try { await delay(240); } finally { await page.keyboard.up('Space'); }
  requireCheck(!after(trace.inputs, before).some((i) => i.fire === true), 'Game fires behind open controls dialog');
  // Native dialog autofocus can select its close button. Space may therefore
  // dismiss the dialog legitimately; reopen before separately testing Escape.
  const spaceDismissed = !await dialog.evaluate((el) => el.open);
  if (spaceDismissed) await openFromKeyboard();
  await dialog.evaluate((el) => {
    el.dataset.qaDidClose = 'no';
    el.addEventListener('close', () => { el.dataset.qaDidClose = 'yes'; }, { once: true });
  });
  await page.keyboard.press('Escape');
  await until('controls close event runs after Escape', async () => !await dialog.isVisible()
    && await dialog.getAttribute('data-qa-did-close', { timeout: 750 }).catch(() => null) === 'yes', 8_000);
  const returned = await help.evaluate((el) => document.activeElement === el);
  requireCheck(returned, 'Keyboard focus did not return to controls opener after dismissal');
  return { openedByKeyboard: true, noFireBehindHelp: true, spaceDismissed, escapeCloses: true, focusRestored: true };
}

async function auditGuestDom(client) {
  const source = await readFile(require.resolve('axe-core/axe.min.js'), 'utf8');
  await client.page.evaluate(source);
  const result = await client.page.evaluate(async () => {
    const response = await globalThis.axe.run(document, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] },
      resultTypes: ['violations', 'incomplete'],
    });
    const rules = (list) => list.map(({ id, nodes }) => ({ rule: id, count: nodes.length }));
    return { violations: rules(response.violations), needsManualReview: rules(response.incomplete) };
  });
  requireCheck(result.violations.length === 0,
    `Guest DOM accessibility failures: ${result.violations.map(({ rule, count }) => `${rule}(${count})`).join(', ')}`);
  return { ...result, scope: 'DOM only; not canvas gameplay, assistive device or WCAG conformance' };
}

async function reconnectFixture(desktop, mobile) {
  const old = desktop.trace;
  const route = desktop.routedSockets.at(-1);
  requireCheck(route && !old.closed, 'No live loopback connection to interrupt');
  const startedAt = performance.now();
  await route.close({ code: 1012, reason: 'Loopback QA service interruption' });
  const recovered = await until('fresh authoritative guest rejoins without reloading', () => {
    const current = desktop.observer.current;
    if (!old.closed || !current?.welcome || current.welcome.id === old.welcome.id || !current.self()) return;
    if (mobile.trace.closed || !mobile.trace.latest?.players.some(({ id }) => id === current.welcome.id)) return;
    return current;
  }, 15_000);
  await until('reconnected UI ready', async () => await desktop.page.locator('#connection').getAttribute('data-state', { timeout: 750 }).catch(() => null) === 'ready', 5_000);
  await until('reconnected guest sends neutral input', () => recovered.inputs.some(({ frame }) => neutral(frame)), 3_000);
  return { reconnectMs: elapsed(startedAt), freshSocket: true, unchangedPeerSawRejoin: true, trigger: 'Playwright loopback disconnect, not infrastructure failure' };
}

async function rendererPauseFixture(desktop, peer, observations) {
  const { page, context, observer, trace } = desktop;
  const peerTrace = peer.trace;
  await until('independent ordinary socket stays in the same arena', () => (
    !peerTrace.closed && peer.self?.alive && !!player(peerTrace.latest, trace.welcome.id)
  ), 7_000);
  const start = performance.now();
  const priorServerTime = trace.latest.now;
  const originalSockets = observer.sockets.length;
  const peerTick = peerTrace.latest.tick;
  const cdp = await context.newCDPSession(page);
  try {
    // Loopback only: hold the browser thread, never the server or its transport.
    const output = await cdp.send('Runtime.evaluate', {
      expression: `(() => {
        const at = performance.now();
        while (performance.now() - at < 8400) {}
        return Math.round(performance.now() - at);
      })()`,
      timeout: 18_000, returnByValue: true,
    });
    observations.injectedPauseMs = output.result?.value ?? null;
  } finally { await cdp.detach(); }
  requireCheck(observations.injectedPauseMs >= 8_400, 'Controlled renderer pause did not reach its duration');
  observations.originalSocketCount = originalSockets;
  observations.independentPeerKeptReceiving = !peerTrace.closed
    && peerTrace.states.filter(({ at }) => at > start).length >= 8 && peerTrace.latest.tick > peerTick;
  requireCheck(observations.independentPeerKeptReceiving, 'Independent peer did not establish server continuity during the pause');
  await until('browser processes fresh post-pause authoritative state or reopens the socket', () => (
    trace.closed || observer.sockets.length !== originalSockets ||
    trace.latest?.now > priorServerTime + observations.injectedPauseMs
  ), 10_000);
  observations.sockets = socketSummary(observer);
  requireCheck(!trace.closed && observer.current === trace && observer.sockets.length === originalSockets,
    'Browser discarded a healthy WebSocket during the renderer pause');
  // Wait for browser polling after resumption; a newly received frame alone can
  // predate the watchdog's next opportunity to run.
  await delay(1_500);
  observations.sockets = socketSummary(observer);
  requireCheck(!trace.closed && observer.current === trace && observer.sockets.length === originalSockets,
    'Browser discarded a healthy WebSocket just after resuming');
  return { ...observations, retainedParticipant: true, retainedSocket: true };
}

async function checkInitialRenderedView(report, viewer, peer) {
  const wireJoinGapMs = Math.abs(viewer.trace.firstOwnStateServerMs - peer.trace.firstOwnStateServerMs);
  const firstPairFrame = viewer.trace.firstOwnStateServerMs > peer.trace.firstOwnStateServerMs
    ? viewer.trace.firstOwnState : peer.trace.firstOwnState;
  const pose = (frame) => {
    if (!frame) return null;
    const own = player(frame, viewer.trace.welcome.id);
    const other = player(frame, peer.trace.welcome.id);
    if (!own || !other) return null;
    return { gapUnits: Math.round(distance(own, other) * 10) / 10, viewerAlive: own.alive, peerAlive: other.alive,
      viewerDeaths: own.deaths, peerDeaths: other.deaths };
  };
  report.evidence.spawnPeerJoinGapMs = wireJoinGapMs;
  report.evidence.preInputPairs ??= {};
  report.evidence.preInputPairs[viewer.kind] = {
    firstState: pose(firstPairFrame),
    beforeViewSample: pose(viewer.trace.latest),
    serverMsSincePair: firstPairFrame ? viewer.trace.latest.now - firstPairFrame.now : null,
  };
  report.evidence.initialRenderedViews ??= {};
  const result = await report.check(`${viewer.kind} initial rendered view contains unobstructed peer hull`, async () => {
    requireCheck(wireJoinGapMs < 60_000, 'Both clients did not arrive within the initial pairing window; inconclusive view sample');
    const seen = await inspectSpawnView(viewer, peer);
    report.evidence.initialRenderedViews[viewer.kind] = seen;
    requireCheck(seen.renderObserved && seen.modelMatch && seen.renderAgeMs < 3_000,
      'No fresh rendered camera and unique peer model sample');
    requireCheck(seen.unobstructedRays > 0,
      'The peer hull was outside the visible field, occluded, or under a foreground HUD');
    return seen;
  }).catch(() => null);
  if (values['guest-screenshots']) {
    await report.check(`${viewer.kind} pre-input loopback view capture`, async () => {
      const filename = `${viewer.kind}-first-view.png`;
      await viewer.page.screenshot({ path: `${report.dir}/${filename}`, timeout: 35_000 });
      return { filename, mode: 'loopback only' };
    }).catch(() => {});
  }
  return Boolean(result);
}

async function run() {
  const target = parseTarget(values);
  requireCheck(['both', 'desktop', 'touch'].includes(values.profile), 'Use --profile both, desktop or touch');
  const independentBrowsers = !!values['independent-browsers'];
  const entryOnly = !!values['entry-only'];
  const selfControl = !!values['self-control'];
  requireCheck(!independentBrowsers || values.profile === 'both', '--independent-browsers requires both profiles');
  requireCheck(!entryOnly || (!values['disconnect-fixture'] && !values['pause-fixture']),
    '--entry-only cannot be combined with disruption fixtures');
  requireCheck(!selfControl || (values.profile === 'desktop' && !entryOnly && !values['spawn-view']
    && !values['pause-fixture'] && !values['guest-screenshots']),
  '--self-control is a single desktop control check without rendering fixtures or image capture');
  requireCheck(!values['spawn-view'] || values.local, 'The instrumented render witness requires a dedicated loopback arena');
  requireCheck(!values['guest-screenshots'] || (values.evidence && values.local), 'Guest screenshots require --local --evidence to prevent capturing public participants');
  requireCheck(!values['disconnect-fixture'] || (values.local && values.profile === 'both'), 'Injected disconnect requires both profiles on loopback');
  requireCheck(!values['pause-fixture'] || (values.local && values.profile === 'desktop' && !values['spawn-view']),
    'Renderer pause fixture requires a dedicated loopback desktop with no render instrumentation');
  const report = await reportFor(target, 'browser', values.evidence);
  report.evidence.profile = values.profile;
  report.evidence.scope = entryOnly ? 'entry only; controls, cadence and accessibility not run'
    : selfControl ? 'one rendered desktop guest; authoritative own-state and controls, not paired or hardware' : 'guest browser journey';
  report.evidence.browserTopology = independentBrowsers ? 'separate Chromium processes; automatic ANGLE'
    : 'one Chromium process; forced SwiftShader';
  report.evidence.concurrentNavigation = independentBrowsers || !!values['spawn-view'];
  report.evidence.navigation = {};
  const browsers = [];
  const openBrowser = async () => {
    const browser = await launch(target, { automaticAngle: independentBrowsers });
    browsers.push(browser);
    return browser;
  };
  let protocolPeer;
  try {
    report.evidence.release = await report.check('target revision', () => verifyRevision(target));
    const { defaultBrowserType, ...phone } = devices['iPhone 13'];
    const compactPhone = { width: 320, height: 568 };
    const profiles = [['desktop', { viewport: values['compact-desktop'] ? { width: 900, height: 620 } : { width: 1366, height: 768 } }],
      ['touch', { ...phone, ...(values['compact-touch'] ? { viewport: compactPhone, screen: compactPhone } : {}) }]];
    const clients = {};
    let failed = false;
    for (const [kind, profile] of profiles) {
      if (values.profile !== 'both' && values.profile !== kind) continue;
      const browser = independentBrowsers ? await openBrowser() : browsers[0] ?? await openBrowser();
      report.evidence.chromium ??= browser.version();
      const context = await browser.newContext({
        ...profile, ...(values['reduced-motion'] ? { reducedMotion: 'reduce' } : {}),
      });
      if (values['spawn-view']) await observeRenderedCamera(context);
      if (selfControl) await observeLocalCanvasDraws(context);
      const page = await context.newPage();
      const milestones = report.evidence.navigation[kind] = {};
      const client = { page, context, observer: observePage(page, target.origin), origin: target.origin, kind, routedSockets: [], milestones };
      if ((values['spawn-view'] && values.profile !== 'both') || values['pause-fixture']) client.onFirstState = () => {
        protocolPeer = connect(target.origin);
      };
      if (values['disconnect-fixture'] && kind === 'desktop') await page.routeWebSocket('**/play', (route) => {
        client.routedSockets.push(route);
        route.connectToServer();
      });
      clients[kind] = client;
    }
    const checkJoin = async (client) => {
      await report.check(`${client.kind} guest entry and visible play canvas`, () => join(client)).catch(() => { failed = true; });
      const { milestones } = client;
      milestones.assetAndScriptErrors = { ...client.observer.details };
      milestones.socketsAtEndOfJoin = socketSummary(client.observer);
    };
    if (report.evidence.concurrentNavigation) await Promise.all(Object.values(clients).map(checkJoin));
    else for (const client of Object.values(clients)) await checkJoin(client);
    const { desktop, touch } = clients;
    if (desktop?.trace && touch?.trace) {
      const since = performance.now();
      await report.check('independent desktop and touch share authoritative world', () => sharedWorld(desktop, touch)).catch(() => { failed = true; });
      if (values['spawn-view']) {
        for (const [viewer, peer] of [[desktop, touch], [touch, desktop]]) {
          if (!await checkInitialRenderedView(report, viewer, peer)) failed = true;
        }
      }
      if (!entryOnly) {
        await report.check('desktop movement, pointer aim and fire observed by touch peer', () => desktopMoveAndFire(desktop, touch)).catch(() => { failed = true; });
        await report.check('simulated dual touch movement, aim and fire observed by desktop peer', () => touchMoveAndFire(touch, desktop)).catch(() => { failed = true; });
        await report.check('observed WS snapshot cadence and input acknowledgement', async () => {
          await delay(2_500);
          const a = summarizeTrace(desktop.trace, since);
          const b = summarizeTrace(touch.trace, since);
          requireCheck(a.arrivals.samples >= 10 && b.arrivals.samples >= 10 && a.invalidFrames === 0 && b.invalidFrames === 0, 'Too few valid snapshots or malformed snapshots observed');
          requireCheck(a.inputToObservedAck.samples >= 3 && b.inputToObservedAck.samples >= 3, 'Too few exact input acknowledgements observed');
          return { desktop: a, touch: b };
        }).catch(() => { failed = true; });
      } else report.skip('browser controls and acknowledgement cadence', 'Entry-only diagnostic');
    } else {
      report.skip('mutual visibility and paired control/cadence', values.profile === 'both' ? 'Requires both browser clients to join' : 'Single-profile diagnostic only');
      const viewer = desktop ?? touch;
      if (selfControl && desktop?.trace) {
        await report.check('visible browser arena is actively drawing', () => ongoingDraws(desktop.page)).catch(() => { failed = true; });
        await report.check('desktop real browser inputs move, aim and fire in authoritative state', () =>
          desktopMoveAndFire(desktop)).catch(() => { failed = true; });
      }
      if (values['spawn-view'] && protocolPeer && viewer?.trace) {
        report.evidence.spawnPeerKind = 'independent ordinary loopback WebSocket, not a second browser';
        const paired = await report.check('browser and ordinary WebSocket peer share authoritative world', async () => {
          await until('ordinary socket peer is live', () => protocolPeer.self?.alive, 7_000);
          return sharedWorld(viewer, protocolPeer);
        }).catch(() => null);
        if (!paired) failed = true;
        else {
          if (!await checkInitialRenderedView(report, viewer, protocolPeer)) failed = true;
          if (!entryOnly) await report.check(`${viewer.kind} browser input confirmed by ordinary WebSocket peer`, () =>
            viewer === desktop ? desktopMoveAndFire(viewer, protocolPeer) : touchMoveAndFire(viewer, protocolPeer))
            .catch(() => { failed = true; });
        }
      }
    }
    if (values['pause-fixture']) {
      if (desktop?.trace && protocolPeer) {
        report.evidence.rendererPause = {};
        await report.check('browser keeps healthy socket after controlled renderer pause', () =>
          rendererPauseFixture(desktop, protocolPeer, report.evidence.rendererPause)).catch(() => { failed = true; });
      } else report.skip('browser keeps healthy socket after controlled renderer pause', 'Requires healthy loopback desktop join');
    }
    if (desktop?.trace && !entryOnly) {
      await report.check('keyboard help and safe modal focus', () => keyboardHelp(desktop)).catch(() => { failed = true; });
      await report.check('guest DOM accessibility baseline', () => auditGuestDom(desktop)).catch(() => { failed = true; });
    } else report.skip('keyboard help and guest DOM checks', entryOnly ? 'Entry-only diagnostic' : 'Requires a desktop guest');
    if (values['disconnect-fixture'] && desktop?.trace && touch?.trace) {
      await report.check('client recovers from injected loopback WebSocket disconnect', () => reconnectFixture(desktop, touch)).catch(() => { failed = true; });
    }
    if (values['guest-screenshots']) {
      for (const client of [desktop, touch].filter((candidate) => candidate?.trace)) {
        await report.check(`${client.kind} local guest screenshot capture`, async () => {
          await client.page.screenshot({ path: `${report.dir}/${client.kind}-guest.png`, timeout: 35_000 });
          return { filename: `${client.kind}-guest.png`, mode: 'loopback only' };
        }).catch(() => {});
      }
    }
    report.evidence.releaseAfter = await report.check('unchanged target revision after checks', () => verifyRevision(target)).catch(() => { failed = true; });
    if (failed) process.exitCode = 1;
  } catch (error) {
    process.stderr.write(`${humanSafeError(error)}\n`);
    process.exitCode = 1;
  } finally {
    protocolPeer?.close();
    try { await report.finish(); } finally {
      await Promise.allSettled(browsers.map((browser) => browser.close()));
    }
  }
}

run().catch((error) => { process.stderr.write(`${humanSafeError(error)}\n`); process.exitCode = 1; });
