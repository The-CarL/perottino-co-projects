import { parseArgs } from 'node:util';
import { createRequire } from 'node:module';
import { isIPv4 } from 'node:net';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { writeFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { actor, check, distance, frameSample, linked, mutuallyPresent, need, recorder, safeError, touch, turn, until, world } from './lib.mjs';

const LIVE = 'https://game.apps.co.carloperottino.com';
const worldSteps = ['initial-shared-world', 'two-guests', 'desktop-movement', 'desktop-independent-aim', 'desktop-fire', 'phone-drive-without-fire', 'phone-touch-combination', 'duel-death-respawn', 'desktop-reconnect', 'desktop-reconnect-post-control', 'desktop-frame-pacing', 'phone-frame-pacing'];
const manualSteps = ['visual-fun-accessibility', 'account-journey', 'progress-persistence', 'account-recovery', 'admin-authorization'];
const plannedWorldSteps = (cfg) => cfg.botCombat ? [...worldSteps, 'bot-combat-death-respawn', 'bot-combat-post-respawn-control'] :
  cfg.controlsRetest ? [...worldSteps.filter((id) => id !== 'duel-death-respawn' && !id.endsWith('-frame-pacing')), 'compressed-world'] : worldSteps;
const variant = {
  desktop: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 },
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true,
    userAgent: 'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36' },
};

function config(argv) {
  const { values } = parseArgs({ args: argv, options: { mode: { type: 'string', default: 'live' }, origin: { type: 'string', default: LIVE },
    'expect-sha': { type: 'string' }, 'controlled-duel': { type: 'boolean' }, 'force-fallback': { type: 'boolean' },
    'stage-ip': { type: 'string' }, 'bot-combat': { type: 'boolean' }, 'controls-retest': { type: 'boolean' },
    adapter: { type: 'string' }, out: { type: 'string' } } });
  const origin = new URL(values.origin);
  const loopback = origin.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname);
  check(['live', 'integration', 'fixture'].includes(values.mode), 'invalid-run-mode');
  check(!origin.username && !origin.password && !origin.search && !origin.hash && origin.pathname === '/', 'origin-only-required');
  check(values.mode === 'live' ? origin.origin === LIVE : values.mode === 'fixture' ? loopback : loopback || origin.protocol === 'https:', 'run-target-not-allowed');
  check(!values['expect-sha'] || /^[0-9a-f]{40}$/.test(values['expect-sha']), 'full-expected-sha-required');
  check(!values['stage-ip'] || values.mode === 'integration' && origin.origin === LIVE &&
    isIPv4(values['stage-ip']), 'stage-map-requires-canonical-tls-integration');
  check(!values['bot-combat'] || values.mode === 'integration' && (loopback || values['stage-ip']),
    'bot-combat-requires-loopback-or-verified-stage');
  check(!values['controls-retest'] || values.mode === 'integration' && loopback && values['expect-sha'] &&
    !values['bot-combat'] && !values['controlled-duel'] && !values['force-fallback'], 'controls-retest-requires-exact-loopback');
  return { mode: values.mode, origin: origin.origin, sha: values['expect-sha'], controlledDuel: values['controlled-duel'],
    forceFallback: values['force-fallback'], stageIp: values['stage-ip'], botCombat: values['bot-combat'], controlsRetest: values['controls-retest'],
    adapterFile: values.adapter, out: values.out };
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
  const observeDrive = async (page, peer, id, drive, notSeen) => {
    const before = await until(async () => {
      const [self, other] = await Promise.all([fromPeer(page, id), fromPeer(peer, id)]);
      return self?.alive && other?.alive && self.life === other.life && other;
    }, 'movement-baseline-not-live-on-both');
    // Watch while the keys are held: waiting until dispatch returns misses
    // short live intervals whenever a bot destroys the test tank immediately after.
    let observe = true;
    const motion = until(async () => {
      if (!observe) return { stopped: true };
      const after = await fromPeer(peer, id);
      if (!after) return false;
      if (after.life !== before.life || !after.alive) return { ended: true };
      const units = distance(before, after);
      return units >= moveMin && { units };
    }, notSeen, { ms: 8_000, every: 45 }).then((result) => ({ result }), (error) => ({ error }));
    try {
      await drive(page);
      const { result, error } = await motion;
      if (error) throw error;
      check(result.ended || Number.isFinite(result.units), notSeen);
      return result;
    } finally { observe = false; }
  };
  const confirmedDrive = async (page, peer, id, drive, notSeen, maxRuns = 1) => {
    for (let i = 0; i < maxRuns; i++) {
      const result = await observeDrive(page, peer, id, drive, notSeen);
      if (!result.ended) return { worldUnitsMoved: Math.round(result.units), ...(i ? { lifeInterruptedAttempts: i } : {}) };
    }
    need(false, 'life-ended-during-movement-observation');
  };
  const quietForFire = async (page, ids) => {
    if (cfg.mode !== 'live' && !cfg.stageIp) return;
    const state = await read(page);
    need(state?.connected && state.actors.every((p) => p.bot || [ids.d, ids.p].includes(p.id)),
      'public-fire-needs-quiet-arena');
  };
  try {
    if (!await run('initial-shared-world', async () => {
      check(typeof adapter.surface === 'string' && adapter.surface.length, 'missing-arena-surface');
      if (!adapter.readySurface) await Promise.all([
        until(() => surface(d).isVisible(), 'desktop-arena-surface-not-visible', { ms: 12_000 }),
        until(() => surface(p).isVisible(), 'phone-arena-surface-not-visible', { ms: 12_000 }),
      ]);
      const first = await until(async () => {
        const [a, b] = await pair();
        return a?.connected && b?.connected && a.world === b.world && [a, b];
      }, 'no-shared-world-before-form');
      await until(async () => {
        const [a, b] = await pair();
        return a?.connected && b?.connected && a.world === first[0].world && b.world === first[1].world && a.tick > first[0].tick && b.tick > first[1].tick;
      }, 'world-tick-not-advancing');
      const [desktopSurface, phoneSurface] = await Promise.all([adapter.readySurface?.(d), adapter.readySurface?.(p)]);
      const finished = performance.now();
      return { desktopMsSinceNavigationStart: Math.round(finished - desktop.began), phoneMsSinceNavigationStart: Math.round(finished - phone.began),
        ...(desktopSurface ? { desktopSurface } : {}), ...(phoneSurface ? { phoneSurface } : {}) };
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

    if (cfg.controlsRetest) await run('compressed-world', async () => {
      need(adapter.binarySnapshots, 'compressed-observer-not-provided');
      return until(async () => {
        const desktopSnapshots = adapter.binarySnapshots(d), phoneSnapshots = adapter.binarySnapshots(p);
        return desktopSnapshots >= 3 && phoneSnapshots >= 3 && { desktopSnapshots, phoneSnapshots };
      }, 'gzip-snapshots-not-seen-on-both');
    });

    await run('phone-drive-without-fire', async () => {
      need(adapter.driveTouch, 'touch-drive-mapping-missing');
      return confirmedDrive(p, d, ids.p,
        (page) => touch(page, (send) => adapter.driveTouch(page, send), { minContacts: 1 }),
        'touch-move-not-seen-by-desktop', 2);
    });

    await run('desktop-movement', async () => {
      need(adapter.driveDesktop, 'desktop-drive-mapping-missing');
      return confirmedDrive(d, p, ids.d, adapter.driveDesktop, 'desktop-move-not-seen-by-phone');
    });

    await run('desktop-independent-aim', async () => {
      need(adapter.aimDesktop && adapter.driveAimDesktop, 'desktop-aim-mapping-missing');
      let anchor;
      const before = await until(async () => {
        const state = await read(p), pose = state?.connected && actor(state, ids.d);
        if (!pose?.alive) { anchor = null; return false; }
        // Verify a genuine stop after the prior, released drive keys. A fixed
        // sleep does not guarantee it when rendering or delivery stalls.
        const now = performance.now();
        if (!anchor || anchor.pose.life !== pose.life || distance(anchor.pose, pose) > stillMax / 4) {
          anchor = { tick: state.tick, pose, at: now };
          return false;
        }
        return state.tick > anchor.tick && now - anchor.at >= 175 && pose;
      }, 'stable-idle-aim-baseline-not-established');
      await adapter.aimDesktop(d);
      const aimed = await until(async () => {
        const now = await fromPeer(p, ids.d);
        return now && now.alive && now.life === before.life && turn(before, now) >= aimMin && now;
      }, 'desktop-aim-not-seen-by-phone');
      check(distance(before, aimed) <= stillMax, 'aim-moves-idle-tank');
      await sleep(350); // Let the turret settle after crossing the first angle threshold.
      const settled = check(await fromPeer(p, ids.d), 'desktop-actor-missing-on-phone');
      await adapter.driveAimDesktop(d);
      const combined = await until(async () => {
        const now = await fromPeer(p, ids.d);
        return now && now.alive && now.life === settled.life && turn(settled, now) >= aimMin && distance(settled, now) >= moveMin && now;
      }, 'simultaneous-drive-aim-not-seen').catch(async () => {
        const after = await fromPeer(p, ids.d);
        check(after?.alive && after.life === settled.life, 'desktop-life-changed-during-combined-control');
        check(distance(settled, after) >= moveMin, 'desktop-drive-during-aim-not-seen');
        check(turn(settled, after) >= aimMin, 'desktop-aim-during-drive-not-seen');
        return after;
      });
      return { idleAimChangeRad: +turn(before, aimed).toFixed(2), idleDrift: +distance(before, aimed).toFixed(1),
        combinedAimChangeRad: +turn(settled, combined).toFixed(2), combinedWorldUnitsMoved: Math.round(distance(settled, combined)) };
    });

    await run('desktop-fire', async () => {
      need(adapter.fireDesktop, 'desktop-fire-mapping-missing');
      await quietForFire(d, ids);
      const before = check(await fromPeer(p, ids.d), 'desktop-actor-missing-on-phone');
      await adapter.fireDesktop(d);
      await until(async () => {
        const now = await fromPeer(p, ids.d);
        return now && now.shots > before.shots;
      }, 'desktop-fire-not-seen-by-phone');
    });

    await run('phone-touch-combination', async () => {
      need(adapter.driveAimFireTouch, 'touch-controls-mapping-missing');
      await quietForFire(p, ids);
      const before = check(await fromPeer(d, ids.p), 'phone-actor-missing-on-desktop');
      const touchMetrics = await touch(p, (send) => adapter.driveAimFireTouch(p, send, { orthogonalAim: cfg.controlsRetest }));
      const aimVsTranslation = (after) => turn(after, { aim: Math.atan2(after.y - before.y, after.x - before.x) });
      const combined = await until(async () => {
        const now = await fromPeer(d, ids.p);
        return now && now.alive && now.life === before.life && distance(before, now) >= moveMin && turn(before, now) >= aimMin &&
          now.shots > before.shots && (!cfg.controlsRetest || aimVsTranslation(now) >= 1) && now;
      }, 'touch-drive-aim-fire-not-seen');
      return { ...touchMetrics, worldUnitsMoved: Math.round(distance(before, combined)), angleChangeRad: +turn(before, combined).toFixed(2),
        uniqueProjectilesSeen: combined.shots - before.shots, ...(cfg.controlsRetest ? { aimVsTranslationRad: +aimVsTranslation(combined).toFixed(2) } : {}) };
    });

    if (cfg.botCombat) {
      steps.add('duel-death-respawn');
      r.blocked('duel-death-respawn', 'bot-combat-is-not-guest-duel');
      const respawned = await run('bot-combat-death-respawn', async () => {
        need(adapter.botEncounter, 'bot-encounter-ui-mapping-missing');
        const state = check(await read(p), 'bot-encounter-world-unavailable');
        const subject = check(actor(state, ids.d), 'desktop-actor-missing-on-phone');
        const credit = new Map(state.actors.filter((a) => a.bot).map(({ id }) => [id, adapter.killsBetween?.(p, id, ids.d) ?? 0]));
        need(credit.size && adapter.killsBetween, 'bot-encounter-needs-bots-and-credit');
        const down = async () => {
          const observed = await fromPeer(p, ids.d);
          return observed && !observed.alive && observed.life >= subject.life &&
            [...credit].some(([id, count]) => adapter.killsBetween(p, id, ids.d) > count);
        };
        check(await adapter.botEncounter(d, down), 'no-peer-observed-bot-death');
        const visible = await until(() => adapter.downedNotice?.(d), 'respawn-notice-not-seen', { ms: 2_000 }).catch(() => false);
        await until(async () => (await pair()).every((state) => {
          const now = state?.connected && actor(state, ids.d);
          return now?.alive && now.life > subject.life && now.hp > 0;
        }), 'bot-encounter-respawn-not-seen', { ms: 12_000 });
        return { respawnNoticeSeen: visible };
      });
      if (respawned) await run('bot-combat-post-respawn-control', async () => {
        need(adapter.driveDesktop, 'desktop-drive-mapping-missing');
        return confirmedDrive(d, p, ids.d, adapter.driveDesktop, 'bot-encounter-return-to-control-not-seen');
      });
    } else if (!cfg.controlsRetest) await run('duel-death-respawn', async () => {
      need(cfg.mode !== 'live' || cfg.controlledDuel, 'controlled-live-duel-window-not-confirmed');
      need(adapter.duel, 'duel-mapping-missing');
      need(adapter.killsBetween, 'duel-credit-observer-missing');
      const a = check(await read(d), 'duel-world-unavailable');
      const before = check(actor(a, ids.p), 'phone-actor-missing-on-desktop');
      const shooter = check(actor(a, ids.d), 'duel-shooter-missing');
      const creditedBefore = adapter.killsBetween(d, ids.d, ids.p);
      check(before.alive && shooter.alive, 'duel-actor-not-in-live-state');
      // The adapter must only use normal inputs against these two synthetic guests.
      // Install the observer before firing to catch a short death window.
      let observe = true;
      const observation = until(async () => {
        if (!observe) return 'stopped';
        const now = await fromPeer(d, ids.p);
        return now && !now.alive && now.life >= before.life &&
          adapter.killsBetween(d, ids.d, ids.p) > creditedBefore;
      }, 'no-observed-credited-death', { ms: 55_000, every: 50 }).then(() => true, () => false);
      let inputEvidence;
      try { inputEvidence = await adapter.duel(d, p, cfg); }
      catch (error) { observe = false; throw error; }
      check(await observation, 'no-observed-credited-death');
      await until(async () => {
        const [a, b] = await pair();
        return a?.connected && b?.connected && b.self === ids.p &&
          [actor(a, ids.p), actor(b, ids.p)].every((now) => now?.alive && now.hp > 0 && now.life > before.life);
      }, 'guest-respawn-not-seen-on-both', { ms: 12_000 });
      return inputEvidence;
    });

    let recoveryContext, recovered;
    try {
      const rejoined = await run('desktop-reconnect', async () => {
        need(adapter.socketPath && /^\/[^?#]*$/.test(adapter.socketPath), 'socket-reconnect-mapping-missing');
        const context = cfg.controlsRetest ? desktop.context : (recoveryContext = await browser.newContext(variant.desktop));
        const gate = cfg.controlsRetest ? null : await wsGate(context, cfg.origin, adapter.socketPath);
        const temp = cfg.controlsRetest ? d : await context.newPage();
        if (gate) {
          temp.setDefaultTimeout(5_000);
          await adapter.observe?.(temp, cfg.origin);
          await temp.goto(`${cfg.origin}/`, { waitUntil: 'domcontentloaded', timeout: 12_000 });
          await adapter.enterGuest(temp, 'reconnect');
        }
        const before = await until(async () => {
          const [a, b] = await Promise.all([read(temp), read(p)]);
          return (!gate || gate.active) && mutuallyPresent(a, b) && [a, b];
        }, 'reconnect-guest-not-linked');
        let navigations = 0;
        temp.on('framenavigated', (frame) => { if (frame === temp.mainFrame()) navigations++; });
        const actions = gate?.attempts;
        if (cfg.controlsRetest) await temp.bringToFront();
        const start = performance.now();
        await (gate ? gate.drop() : context.setOffline(true));
        let signalled;
        try {
          signalled = await until(async () => !gate ? (await temp.evaluate(() => navigator.onLine === false)) &&
            await temp.locator('#connection[data-state="offline"]').isVisible() &&
            await temp.locator('#deploy-title').filter({ hasText: /^Device offline$/ }).isVisible() :
            adapter.reconnecting ? adapter.reconnecting(temp) : (await read(temp))?.connected === false,
            'disconnect-not-signalled', { ms: 5_000 }).catch(() => false);
          const holdStart = gate ? before[1] : check(await read(p), 'offline-peer-missing-at-hold-start');
          await sleep(1_250);
          const peer = await read(p);
          check(peer?.connected && peer.self === before[1].self && peer.world === before[1].world && peer.tick > holdStart.tick,
            'control-peer-did-not-stay-connected');
        } finally {
          if (gate) gate.restore();
          else await context.setOffline(false);
        }
        const restoredAt = performance.now();
        const resumed = await until(async () => {
          const [a, b] = await Promise.all([read(temp), read(p)]);
          return (!gate || gate.attempts > actions) && mutuallyPresent(a, b) && a.world === before[0].world && a.tick > before[0].tick &&
            (gate || (await temp.evaluate(() => navigator.onLine === true) && await temp.locator('#connection[data-state="live"]').isVisible() &&
              adapter.binarySnapshots?.(temp) > 0)) && a;
        }, 'automatic-live-rejoin-failed', { ms: 15_000 });
        check(navigations === 0, 'reconnect-required-navigation');
        check(signalled, 'disconnect-not-signalled');
        recovered = { page: temp, id: resumed.self, start, restoredAt };
        return { msFromDropToSharedState: Math.round(performance.now() - start), sameGuestActor: resumed.self === before[0].self,
          visibleDisconnectChecked: !gate || typeof adapter.reconnecting === 'function',
          ...(!gate ? { browserOfflineThenOnline: true, peerAdvancedWhileOffline: true, compressedAfterRejoin: true,
            msFromOnlineToSharedState: Math.round(performance.now() - restoredAt) } : {}) };
      });
      if (rejoined) await run('desktop-reconnect-post-control', async () => {
        need(adapter.driveDesktop, 'desktop-drive-mapping-missing');
        const movement = await confirmedDrive(recovered.page, p, recovered.id, adapter.driveDesktop, 'reconnected-movement-not-seen', 2);
        const now = performance.now();
        return { ...movement, msFromDropToVerifiedPlay: Math.round(now - recovered.start),
          ...(cfg.controlsRetest ? { msFromOnlineToVerifiedPlay: Math.round(now - recovered.restoredAt) } : {}) };
      });
    } finally { await recoveryContext?.close(); }

    if (!cfg.controlsRetest) {
      await run('desktop-frame-pacing', () => frameSample(d));
      await run('phone-frame-pacing', () => frameSample(p));
    }
  } finally {
    for (const id of plannedWorldSteps(cfg)) if (!steps.has(id)) r.blocked(id, 'earlier-journey-check-did-not-pass');
  }
}

async function main() {
  const cfg = config(process.argv.slice(2));
  const r = recorder(process.env.QA_PROGRESS === '1' ? ({ id, status, code, elapsedMs }) =>
    process.stderr.write(`${id}: ${status}${code ? ` (${code})` : ''}${elapsedMs === undefined ? '' : ` ${elapsedMs}ms`}\n`) : undefined);
  const report = { schema: 1, time: new Date().toISOString(), mode: cfg.mode, origin: cfg.origin,
    ...(cfg.controlsRetest ? { scope: 'controls-and-offline-retest' } : {}),
    ...(cfg.forceFallback ? { forcedWebGLDisabled: true } : {}),
    ...(cfg.stageIp ? { browserDnsOverriddenForTlsStage: true } : {}),
    ...(cfg.sha ? { expectedRevision: cfg.sha } : {}), steps: r.steps };
  let browser, adapter, desktop, phone;
  try {
    const require = createRequire(import.meta.url);
    const { chromium } = require(process.env.QA_PLAYWRIGHT_MODULE ?? 'playwright-core');
    const args = [
      ...(cfg.forceFallback ? ['--disable-webgl'] : []),
      ...(cfg.stageIp ? [`--host-resolver-rules=MAP ${new URL(LIVE).hostname} ${cfg.stageIp}`] : []),
    ];
    browser = await chromium.launch({ ...(process.env.QA_CHROMIUM ? { executablePath: process.env.QA_CHROMIUM } : {}),
      args, timeout: 15_000 });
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
    else for (const id of plannedWorldSteps(cfg)) r.blocked(id, !desktop.loaded || !phone.loaded ? 'page-not-loaded' : !adapter?.read ? 'world-observer-not-provided' : 'revision-not-verified');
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
