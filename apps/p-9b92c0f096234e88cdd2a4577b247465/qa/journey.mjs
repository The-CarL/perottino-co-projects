import { parseArgs } from 'node:util';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { writeFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { actor, check, distance, frameSample, linked, need, recorder, safeError, touch, turn, until, world } from './lib.mjs';

const LIVE = 'https://game.apps.co.carloperottino.com';
const worldSteps = ['initial-shared-world', 'two-guests', 'desktop-movement', 'desktop-independent-aim', 'desktop-fire', 'phone-touch-combination', 'duel-death-respawn', 'desktop-reconnect', 'desktop-frame-pacing', 'phone-frame-pacing'];
const manualSteps = ['visual-fun-accessibility', 'account-journey', 'progress-persistence', 'account-recovery', 'admin-authorization'];
const variant = {
  desktop: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 },
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true,
    userAgent: 'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36' },
};

function config(argv) {
  const { values } = parseArgs({ args: argv, options: { mode: { type: 'string', default: 'live' }, origin: { type: 'string', default: LIVE },
    'expect-sha': { type: 'string' }, adapter: { type: 'string' }, out: { type: 'string' } } });
  const origin = new URL(values.origin);
  const loopback = origin.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname);
  check(['live', 'integration', 'fixture'].includes(values.mode), 'invalid-run-mode');
  check(!origin.username && !origin.password && !origin.search && !origin.hash && origin.pathname === '/', 'origin-only-required');
  check(values.mode === 'live' ? origin.origin === LIVE : values.mode === 'fixture' ? loopback : loopback || origin.protocol === 'https:', 'run-target-not-allowed');
  check(!values['expect-sha'] || /^[0-9a-f]{40}$/.test(values['expect-sha']), 'full-expected-sha-required');
  return { mode: values.mode, origin: origin.origin, sha: values['expect-sha'], adapterFile: values.adapter, out: values.out };
}

async function wsGate(context, origin, path) {
  const clients = new Set();
  const temporaryClose = 4150; // Valid browser close code; reserved here for this QA interruption.
  let enabled = true;
  let attempts = 0;
  await context.routeWebSocket((url) => url.protocol === (origin.startsWith('https:') ? 'wss:' : 'ws:') &&
    url.host === new URL(origin).host && url.pathname === path, (client) => {
    if (!enabled) return client.close({ code: temporaryClose });
    attempts++;
    const server = client.connectToServer(); // Transparent forwarding; never inspect or emit payloads.
    const close = () => clients.delete(pair);
    const pair = { client, server };
    clients.add(pair);
    client.onClose((code, reason) => { close(); server.close({ code, reason }).catch(() => {}); });
    server.onClose((code, reason) => { close(); client.close({ code, reason }).catch(() => {}); });
  });
  return {
    get active() { return clients.size; },
    get attempts() { return attempts; },
    async drop() {
      enabled = false;
      await Promise.allSettled([...clients].flatMap(({ client, server }) => [client.close({ code: temporaryClose }), server.close({ code: temporaryClose })]));
      clients.clear();
    },
    restore() { enabled = true; },
  };
}

async function open(browser, device, cfg, r, adapter) {
  // Do not proxy the initial, playable session. Only the later reconnect case instruments its own tab.
  const context = await browser.newContext(variant[device]);
  const page = await context.newPage();
  page.setDefaultTimeout(5_000);
  await adapter?.observe?.(page, cfg.origin);
  let pageErrors = 0;
  page.on('pageerror', () => { pageErrors++; });
  const began = performance.now();
  const loaded = await r.step(`${device}-navigate`, async () => {
    const response = await page.goto(`${cfg.origin}/`, { waitUntil: 'domcontentloaded', timeout: 12_000 });
    const status = response?.status() ?? 0;
    check(status >= 200 && status < 300, status ? `navigation-http-${status}` : 'navigation-no-response');
    check(new URL(page.url()).origin === cfg.origin, 'unexpected-navigation-origin');
    const box = await page.evaluate(() => ({ innerWidth, innerHeight, dpr: devicePixelRatio, touch: navigator.maxTouchPoints }));
    if (device === 'phone') {
      check(box.touch > 0, 'touch-emulation-not-active');
      check(box.innerWidth <= variant.phone.viewport.width + 4, 'phone-layout-viewport-too-wide');
    }
    return { status, viewportWidth: box.innerWidth, viewportHeight: box.innerHeight, dpr: box.dpr, touchPoints: box.touch };
  });
  return { page, context, loaded, began, get pageErrors() { return pageErrors; } };
}

async function exercise(browser, r, cfg, adapter, desktop, phone) {
  const d = desktop.page, p = phone.page;
  const read = async (page) => world(await adapter.read(page));
  const pair = async () => Promise.all([read(d), read(p)]);
  const surface = (page) => page.locator(adapter.surface);
  const steps = new Set();
  const run = async (id, fn) => { steps.add(id); return r.step(id, fn); };
  const moveMin = adapter.moveMin ?? 5;
  const stillMax = adapter.stillMax ?? (moveMin / 3);
  const aimMin = adapter.aimMin ?? 0.35;
  const fromPeer = async (peer, id) => {
    const state = await read(peer);
    return state?.connected && actor(state, id);
  };
  try {
    if (!await run('initial-shared-world', async () => {
      check(typeof adapter.surface === 'string' && adapter.surface.length, 'missing-arena-surface');
      await Promise.all([surface(d).waitFor({ state: 'visible' }), surface(p).waitFor({ state: 'visible' })]);
      const first = await until(async () => {
        const [a, b] = await pair();
        return a?.connected && b?.connected && a.world === b.world && [a, b];
      }, 'no-shared-world-before-form');
      await until(async () => {
        const [a, b] = await pair();
        return a?.connected && b?.connected && a.world === first[0].world && b.world === first[1].world && a.tick > first[0].tick && b.tick > first[1].tick;
      }, 'world-tick-not-advancing');
      return { desktopMsSinceNavigationStart: Math.round(performance.now() - desktop.began), phoneMsSinceNavigationStart: Math.round(performance.now() - phone.began) };
    })) return;

    const ids = {};
    if (!await run('two-guests', async () => {
      need(adapter.enterGuest, 'guest-ui-mapping-missing');
      await adapter.enterGuest(d, 'desktop');
      await adapter.enterGuest(p, 'phone');
      const [a, b] = await until(async () => {
        const [a, b] = await pair();
        return linked(a, b) && [a, b];
      }, 'guests-not-mutually-visible');
      ids.d = a.self; ids.p = b.self;
    })) return;

    await run('desktop-movement', async () => {
      need(adapter.driveDesktop, 'desktop-drive-mapping-missing');
      const before = check(await fromPeer(p, ids.d), 'desktop-actor-missing-on-phone');
      await adapter.driveDesktop(d);
      await until(async () => {
        const after = await fromPeer(p, ids.d);
        return after && after.alive && after.life === before.life && distance(before, after) >= moveMin;
      }, 'desktop-move-not-seen-by-phone');
    });

    await run('desktop-independent-aim', async () => {
      need(adapter.aimDesktop && adapter.driveAimDesktop, 'desktop-aim-mapping-missing');
      await sleep(350); // coast from the prior, released keys
      const before = check(await fromPeer(p, ids.d), 'desktop-actor-missing-on-phone');
      await adapter.aimDesktop(d);
      const aimed = await until(async () => {
        const now = await fromPeer(p, ids.d);
        return now && now.alive && now.life === before.life && turn(before, now) >= aimMin && now;
      }, 'desktop-aim-not-seen-by-phone');
      check(distance(before, aimed) <= stillMax, 'aim-moves-idle-tank');
      await adapter.driveAimDesktop(d);
      await until(async () => {
        const now = await fromPeer(p, ids.d);
        return now && now.alive && now.life === aimed.life && turn(aimed, now) >= aimMin && distance(aimed, now) >= moveMin;
      }, 'simultaneous-drive-aim-not-seen');
    });

    await run('desktop-fire', async () => {
      need(adapter.fireDesktop, 'desktop-fire-mapping-missing');
      const before = check(await fromPeer(p, ids.d), 'desktop-actor-missing-on-phone');
      await adapter.fireDesktop(d);
      await until(async () => {
        const now = await fromPeer(p, ids.d);
        return now && now.shots > before.shots;
      }, 'desktop-fire-not-seen-by-phone');
    });

    await run('phone-touch-combination', async () => {
      need(adapter.driveAimFireTouch, 'touch-controls-mapping-missing');
      const before = check(await fromPeer(d, ids.p), 'phone-actor-missing-on-desktop');
      await touch(p, (send) => adapter.driveAimFireTouch(p, send));
      await until(async () => {
        const now = await fromPeer(d, ids.p);
        return now && now.alive && now.life === before.life && distance(before, now) >= moveMin && turn(before, now) >= aimMin && now.shots > before.shots;
      }, 'touch-drive-aim-fire-not-seen');
    });

    await run('duel-death-respawn', async () => {
      need(adapter.duel, 'duel-mapping-missing');
      need(adapter.killsBetween, 'duel-credit-observer-missing');
      const a = check(await read(d), 'duel-world-unavailable');
      const before = check(actor(a, ids.p), 'phone-actor-missing-on-desktop');
      const shooter = check(actor(a, ids.d), 'duel-shooter-missing');
      const creditedBefore = adapter.killsBetween(d, ids.d, ids.p);
      check(before.alive && shooter.alive, 'duel-actor-not-in-live-state');
      // The adapter must only use normal inputs against these two synthetic guests.
      // Install the observer before firing to catch a short death window.
      const observation = until(async () => {
        const now = await fromPeer(d, ids.p);
        return now && !now.alive && now.life >= before.life &&
          adapter.killsBetween(d, ids.d, ids.p) > creditedBefore;
      }, 'no-observed-credited-death', { ms: 20_000, every: 30 }).then(() => true, () => false);
      await adapter.duel(d, p);
      check(await observation, 'no-observed-credited-death');
      await until(async () => {
        const [a, b] = await pair();
        return a?.connected && b?.connected && b.self === ids.p &&
          [actor(a, ids.p), actor(b, ids.p)].every((now) => now?.alive && now.hp > 0 && now.life > before.life);
      }, 'guest-respawn-not-seen-on-both', { ms: 12_000 });
    });

    await run('desktop-reconnect', async () => {
      need(adapter.socketPath && /^\/[^?#]*$/.test(adapter.socketPath) && adapter.driveDesktop, 'socket-reconnect-mapping-missing');
      const context = await browser.newContext(variant.desktop);
      try {
        const gate = await wsGate(context, cfg.origin, adapter.socketPath);
        const temp = await context.newPage();
        temp.setDefaultTimeout(5_000);
        await adapter.observe?.(temp, cfg.origin);
        await temp.goto(`${cfg.origin}/`, { waitUntil: 'domcontentloaded', timeout: 12_000 });
        await adapter.enterGuest(temp, 'reconnect');
        const before = await until(async () => {
          const [a, b] = await Promise.all([read(temp), read(p)]);
          return gate.active && linked(a, b) && [a, b];
        }, 'reconnect-guest-not-linked');
        let navigations = 0;
        temp.on('framenavigated', (frame) => { if (frame === temp.mainFrame()) navigations++; });
        const actions = gate.attempts;
        const start = performance.now();
        await gate.drop();
        let signalled;
        try {
          signalled = await until(async () => adapter.reconnecting ? adapter.reconnecting(temp) : (await read(temp))?.connected === false,
            'disconnect-not-signalled', { ms: 5_000 }).catch(() => false);
          await sleep(1_250);
          const peer = await read(p);
          check(peer?.connected && peer.self === before[1].self && peer.world === before[1].world && peer.tick > before[1].tick,
            'control-peer-did-not-stay-connected');
        } finally { gate.restore(); }
        const resumed = await until(async () => {
          const [a, b] = await Promise.all([read(temp), read(p)]);
          return gate.attempts > actions && linked(a, b) && a.world === before[0].world && a.tick > before[0].tick && a;
        }, 'automatic-live-rejoin-failed', { ms: 15_000 });
        check(navigations === 0, 'reconnect-required-navigation');
        check(signalled, 'disconnect-not-signalled');
        const pose = check(await fromPeer(p, resumed.self), 'reconnected-guest-missing-on-phone');
        await adapter.driveDesktop(temp);
        await until(async () => {
          const now = await fromPeer(p, resumed.self);
          return now && now.alive && distance(pose, now) >= moveMin;
        }, 'reconnected-movement-not-seen');
        return { msFromDropToVerifiedPlay: Math.round(performance.now() - start), sameGuestActor: resumed.self === before[0].self,
          visibleDisconnectChecked: typeof adapter.reconnecting === 'function' };
      } finally { await context.close(); }
    });

    await run('desktop-frame-pacing', () => frameSample(d));
    await run('phone-frame-pacing', () => frameSample(p));
  } finally {
    for (const id of worldSteps) if (!steps.has(id)) r.blocked(id, 'earlier-journey-check-did-not-pass');
  }
}

async function main() {
  const cfg = config(process.argv.slice(2));
  const r = recorder();
  const report = { schema: 1, time: new Date().toISOString(), mode: cfg.mode, origin: cfg.origin,
    ...(cfg.sha ? { expectedRevision: cfg.sha } : {}), steps: r.steps };
  let browser, adapter, desktop, phone;
  try {
    const require = createRequire(import.meta.url);
    const { chromium } = require(process.env.QA_PLAYWRIGHT_MODULE ?? 'playwright-core');
    browser = await chromium.launch({ ...(process.env.QA_CHROMIUM ? { executablePath: process.env.QA_CHROMIUM } : {}), timeout: 15_000 });
    report.browser = browser.version();
    if (cfg.adapterFile) await r.step('load-adapter', async () => {
      adapter = (await import(pathToFileURL(resolve(cfg.adapterFile)))).default;
      check(adapter && typeof adapter === 'object', 'invalid-adapter');
    });
    [desktop, phone] = await Promise.all([open(browser, 'desktop', cfg, r, adapter), open(browser, 'phone', cfg, r, adapter)]);
    await r.step('public-health', async () => {
      need(desktop.loaded, 'page-not-loaded');
      need(adapter?.health, 'health-observer-not-provided');
      const status = await adapter.health(desktop.page);
      check(Number.isInteger(status) && status >= 200 && status < 300, 'public-health-not-ok');
      return { status };
    });
    await r.step('guest-admin-read-denied', async () => {
      need(desktop.loaded, 'page-not-loaded');
      need(adapter?.unauthenticatedAdminStatus, 'admin-route-observer-not-provided');
      const status = await adapter.unauthenticatedAdminStatus(desktop.page);
      check(status === 401 || status === 403, 'admin-api-not-explicitly-denied');
      return { status };
    });
    const revisionPassed = await r.step('deployed-revision', async () => {
      need(cfg.sha, 'expected-revision-not-provided');
      need(adapter?.revision, 'revision-observer-not-provided');
      need(desktop.loaded && phone.loaded, 'page-not-loaded');
      const got = await Promise.all([adapter.revision(desktop.page), adapter.revision(phone.page)]);
      check(got.every((sha) => sha === cfg.sha), 'public-revision-mismatch');
    });
    if (revisionPassed) report.verifiedRevision = cfg.sha;
    if (desktop.loaded && phone.loaded && ((cfg.mode !== 'live' && !cfg.sha) || revisionPassed) && adapter?.read) await exercise(browser, r, cfg, adapter, desktop, phone);
    else for (const id of worldSteps) r.blocked(id, !desktop.loaded || !phone.loaded ? 'page-not-loaded' : !adapter?.read ? 'world-observer-not-provided' : 'revision-not-verified');
    for (const [name, device] of [['desktop', desktop], ['phone', phone]]) {
      if (device.loaded) await r.step(`${name}-uncaught-browser-errors`, () => {
        check(device.pageErrors === 0, 'uncaught-page-error');
        return { count: device.pageErrors };
      });
    }
  } catch (error) {
    await r.step('runner', () => { throw error; });
  } finally {
    await browser?.close().catch(() => {});
  }
  for (const id of manualSteps) r.blocked(id, 'separate-manual-evidence-required');
  const result = `${JSON.stringify(report, null, 2)}\n`;
  if (cfg.out) await writeFile(cfg.out, result, { flag: 'wx' });
  process.stdout.write(result);
  const runtimeSteps = r.steps.filter((s) => !manualSteps.includes(s.id));
  process.exitCode = runtimeSteps.some((s) => s.status === 'fail') ? 1 : runtimeSteps.some((s) => s.status === 'blocked') ? 2 : 0;
}

main().catch((error) => { console.error(safeError(error)); process.exitCode = 1; });
