// Reproducible inspection of the rendered guest HUD and keyboard traversal.
import { createRequire } from 'node:module';
import { parseArgs } from 'node:util';
import { isIPv4 } from 'node:net';
import { check, frameSample, safeError, until } from './lib.mjs';
import wire from './wire.mjs';

const live = 'https://game.apps.co.carloperottino.com';
const { values } = parseArgs({ options: { origin: { type: 'string', default: live }, 'expect-sha': { type: 'string' },
  'compare-pacing': { type: 'boolean' }, 'stage-ip': { type: 'string' }, 'controls-retest': { type: 'boolean' } } });
const origin = new URL(values.origin);
const loopback = origin.hostname === '127.0.0.1';
const sample = (page) => frameSample(page, { allowShort: true });
const validate = () => {
  check(origin.href === `${origin.origin}/` && (origin.origin === live ||
    origin.protocol === 'http:' && loopback), 'review-origin-not-allowed');
  check(/^[a-f0-9]{40}$/.test(values['expect-sha']), 'full-expected-sha-required');
  check(!values['stage-ip'] || origin.origin === live && isIPv4(values['stage-ip']), 'stage-map-requires-canonical-tls');
  check(!values['controls-retest'] || loopback, 'controls-retest-requires-loopback');
};

async function load(page) {
  const started = performance.now();
  const response = await page.goto(origin.href, { waitUntil: 'domcontentloaded', timeout: 24_000 });
  check(response?.ok() && new URL(page.url()).origin === origin.origin, 'review-navigation-failed');
  const byMs = () => Math.round(performance.now() - started);
  const domReadyByMs = byMs();
  const [liveHudByMs] = await Promise.all([
    page.locator('#connection[data-state=live]').waitFor({ timeout: 20_000 }).then(byMs),
    wire.revision(page).then((revision) => check(revision === values['expect-sha'], 'public-revision-mismatch')),
  ]);
  return { domReadyByMs, liveHudByMs };
}

async function testKeyboard(page) {
  const focus = () => page.evaluate(() => {
    const e = document.activeElement;
    const key = ['arena', 'score-button', 'controls-button', 'sound-button'].includes(e?.id) ? e.id :
      e?.matches('.account-link') ? 'account' : e?.closest('#score-panel') ? 'score-dialog' : 'other';
    return { key, visibleOutline: getComputedStyle(e).outlineStyle !== 'none',
      scoreboardOpen: Boolean(document.querySelector('#score-panel[open]')) };
  });
  const traversal = [];
  for (const action of ['Tab', 'Tab', 'Tab', 'Escape', 'Tab', 'Tab', 'Tab']) {
    await page.keyboard.press(action);
    traversal.push({ action, ...await focus() });
  }
  const interception = traversal[1]?.key === 'arena' &&
    traversal[2]?.scoreboardOpen && traversal[3]?.key === 'arena' && traversal[4]?.scoreboardOpen;
  const forwardOrder = ['account', 'arena', 'score-button', 'controls-button', 'sound-button'];
  const reachable = traversal.filter((step) => step.action === 'Tab').slice(0, 5).every((step, i) => step.key === forwardOrder[i]);
  if (await page.locator('#score-panel[open]').isVisible()) await page.keyboard.press('Escape');
  await page.locator('#arena').focus();
  await page.keyboard.press('b');
  const shortcutOpened = (await focus()).scoreboardOpen;
  await page.keyboard.press('Escape');
  const focusReturned = (await focus()).key === 'arena';
  await page.keyboard.press('Tab');
  const traversalResumed = (await focus()).key === 'score-button';
  return { traversal, affectedByTabInterception: interception, forwardTargetsReachable: reachable,
    scoreboardShortcutOpens: shortcutOpened, focusReturned, traversalResumed };
}

async function testAudio(page) {
  const button = page.locator('#sound-button');
  const state = () => button.evaluate((e) => ({ pressed: e.getAttribute('aria-pressed'),
    enabled: e.dataset.sound === 'on', consistentLabel: e.textContent.trim() === (e.dataset.sound === 'on' ? 'Audio on' : 'Audio off') }));
  const assertState = async (enabled, code) => {
    const s = await state();
    check(s.pressed === String(enabled) && s.enabled === enabled && s.consistentLabel, code);
  };
  const audio = await page.context().newCDPSession(page);
  let running = false;
  for (const event of ['contextCreated', 'contextChanged']) {
    audio.on(`WebAudio.${event}`, ({ context }) => { if (context.contextState === 'running') running = true; });
  }
  try {
    await audio.send('WebAudio.enable');
    const initial = await state();
    await assertState(initial.enabled, 'fresh-audio-state-inconsistent');
    // Starting on the scoreboard button after native traversal resumed.
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    check(await button.evaluate((e) => document.activeElement === e), 'audio-not-reachable-by-tab');
    if (initial.enabled) {
      await page.keyboard.press('Space');
      await assertState(false, 'audio-did-not-mute-from-button');
    }
    await page.keyboard.press('Space');
    await assertState(true, 'audio-did-not-enable-from-button');
    await until(() => running, 'webaudio-context-did-not-run');
    await page.locator('#arena').focus();
    await page.keyboard.press('m');
    await assertState(false, 'audio-did-not-mute-from-shortcut');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator('#connection[data-state=live]').waitFor({ timeout: 20_000 });
    await assertState(false, 'audio-mute-preference-not-restored');
    await page.locator('#arena').focus();
    await page.keyboard.press('m');
    await assertState(true, 'audio-did-not-unmute-from-shortcut');
    await button.click();
    await assertState(false, 'audio-did-not-mute-from-click');
    return { nativeTabAndSpace: true, freshPreferenceOn: initial.enabled, webAudioContextRan: running,
      arenaMShortcut: true, muteRestoredAfterReload: true, pointerMute: true };
  } finally { await audio.detach().catch(() => {}); }
}

const geometry = (page) => page.evaluate(() => {
  const layout = {};
  for (const id of ['arena', 'drive-pad', 'aim-pad', 'fire-button', 'hp-text', 'status-label', 'kill-count',
    'score-button', 'controls-button', 'sound-button']) {
    const node = document.getElementById(id), r = node.getBoundingClientRect();
    layout[id] = { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height),
      fullyInViewport: r.x >= 0 && r.y >= 0 && r.right <= innerWidth && r.bottom <= innerHeight,
      fontPx: Math.round(parseFloat(getComputedStyle(node).fontSize) * 10) / 10 };
  }
  return { width: innerWidth, height: innerHeight, pageWidth: document.documentElement.scrollWidth,
    pageHeight: document.documentElement.scrollHeight,
    didScroll: scrollY !== 0, touchPoints: navigator.maxTouchPoints,
    reducedMotionActive: document.querySelector('#shell').hasAttribute('data-reduced-motion'), layout };
});

async function main() {
  validate();
  const require = createRequire(import.meta.url);
  const { chromium } = require(process.env.QA_PLAYWRIGHT_MODULE ?? 'playwright-core');
  const args = values['stage-ip'] ? [`--host-resolver-rules=MAP ${origin.hostname} ${values['stage-ip']}`] : [];
  const browser = await chromium.launch({ executablePath: process.env.QA_CHROMIUM, args });
  try {
    const desktopDevice = { viewport: { width: 1440, height: 900 } };
    let desktop = await browser.newPage(desktopDevice);
    const pacing = values['compare-pacing'] ? { blank: await sample(desktop) } : null;
    const desktopTiming = await load(desktop);
    if (pacing) {
      pacing.renderer = await desktop.evaluate(() => {
        const r = document.querySelector('#arena')?.dataset.renderer;
        return ['webgl2', 'canvas3d', 'canvas2d'].includes(r) ? r : 'unknown';
      });
      pacing.idle = await sample(desktop);
      await desktop.keyboard.down('KeyD');
      try {
        if (loopback) {
          await desktop.keyboard.down('KeyF');
          try { pacing.driveAndFire = await sample(desktop); } finally { await desktop.keyboard.up('KeyF'); }
        } else pacing.driveOnly = await sample(desktop);
      } finally { await desktop.keyboard.up('KeyD'); }
    }
    if (pacing && values['controls-retest']) {
      await desktop.context().close();
      desktop = await browser.newPage(desktopDevice);
      await load(desktop);
    }
    const keyboard = await testKeyboard(desktop);
    const audio = values['controls-retest'] ? await testAudio(desktop).catch((error) => ({ code: safeError(error) })) : null;
    await desktop.context().close();
    const device = { hasTouch: true, isMobile: true, deviceScaleFactor: 3, reducedMotion: 'reduce' };
    const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, ...device });
    const phoneTiming = await load(phone);
    const portrait = await geometry(phone);
    await phone.setViewportSize({ width: 844, height: 390 });
    const landscape = await geometry(phone);
    let compactPortrait;
    if (values['controls-retest']) {
      await phone.context().close();
      const compact = await browser.newPage({ viewport: { width: 320, height: 568 }, ...device });
      await load(compact);
      compactPortrait = await geometry(compact);
    } else {
      await phone.setViewportSize({ width: 320, height: 568 });
      compactPortrait = await geometry(phone);
    }
    const compactPlayFit = compactPortrait.width === 320 && compactPortrait.height === 568 &&
      compactPortrait.pageWidth === 320 && !compactPortrait.didScroll && compactPortrait.touchPoints > 0 &&
      ['arena', 'drive-pad', 'aim-pad', 'fire-button', 'hp-text', 'status-label', 'kill-count'].every((id) => {
        const { width, height, fullyInViewport } = compactPortrait.layout[id];
        const min = ['drive-pad', 'aim-pad', 'fire-button'].includes(id) ? 44 : 1;
        return fullyInViewport && width >= min && height >= min;
      });
    const compactUtilityFit = ['score-button', 'controls-button', 'sound-button'].every((id) => compactPortrait.layout[id].fullyInViewport);
    console.log(JSON.stringify({ time: new Date().toISOString(), origin: origin.origin, verifiedRevision: values['expect-sha'],
      ...(values['stage-ip'] ? { browserDnsOverriddenForTlsStage: true } : {}),
      browser: browser.version(), desktopTiming, phoneTiming, keyboard, portrait, landscape, compactPortrait,
      ...(audio ? { audio, freshCompactPlayFit: compactPlayFit, freshCompactUtilityFit: compactUtilityFit } : {}),
      ...(pacing ? { pacing } : {}) }, null, 2));
    if (keyboard.affectedByTabInterception || !keyboard.forwardTargetsReachable || !keyboard.scoreboardShortcutOpens ||
        !keyboard.focusReturned || !keyboard.traversalResumed || (values['controls-retest'] && (!compactPlayFit || audio?.code))) process.exitCode = 1;
  } finally { await browser.close(); }
}

main().catch((error) => { console.error(safeError(error)); process.exitCode = 1; });
