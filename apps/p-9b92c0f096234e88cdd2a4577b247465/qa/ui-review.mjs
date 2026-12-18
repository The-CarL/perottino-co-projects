// Reproducible inspection of the rendered guest HUD and keyboard traversal.
import { createRequire } from 'node:module';
import { parseArgs } from 'node:util';
import { check, frameSample, safeError } from './lib.mjs';
import wire from './wire.mjs';

const live = 'https://game.apps.co.carloperottino.com';
const { values } = parseArgs({ options: { origin: { type: 'string', default: live }, 'expect-sha': { type: 'string' },
  'compare-pacing': { type: 'boolean' } } });
const origin = new URL(values.origin);
const validate = () => {
  check(origin.href === `${origin.origin}/` && (origin.origin === live ||
    origin.protocol === 'http:' && origin.hostname === '127.0.0.1'), 'review-origin-not-allowed');
  check(/^[a-f0-9]{40}$/.test(values['expect-sha']), 'full-expected-sha-required');
  check(!values['compare-pacing'] || origin.hostname === '127.0.0.1', 'motion-sample-loopback-only');
};

async function load(page) {
  const response = await page.goto(origin.href, { waitUntil: 'domcontentloaded', timeout: 24_000 });
  check(response?.ok() && new URL(page.url()).origin === origin.origin, 'review-navigation-failed');
  check(await wire.revision(page) === values['expect-sha'], 'public-revision-mismatch');
  await page.locator('#connection[data-state=live]').waitFor({ timeout: 20_000 });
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

const geometry = (page) => page.evaluate(() => {
  const layout = {};
  for (const id of ['arena', 'drive-pad', 'aim-pad', 'fire-button', 'hp-text', 'status-label', 'kill-count', 'score-button']) {
    const node = document.getElementById(id), r = node.getBoundingClientRect();
    layout[id] = { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height),
      fullyInViewport: r.x >= 0 && r.y >= 0 && r.right <= innerWidth && r.bottom <= innerHeight,
      fontPx: Math.round(parseFloat(getComputedStyle(node).fontSize) * 10) / 10 };
  }
  return { width: innerWidth, height: innerHeight, pageWidth: document.documentElement.scrollWidth,
    didScroll: scrollY !== 0, touchPoints: navigator.maxTouchPoints,
    reducedMotionActive: document.querySelector('#shell').hasAttribute('data-reduced-motion'), layout };
});

async function main() {
  validate();
  const require = createRequire(import.meta.url);
  const { chromium } = require(process.env.QA_PLAYWRIGHT_MODULE ?? 'playwright-core');
  const browser = await chromium.launch({ executablePath: process.env.QA_CHROMIUM });
  try {
    const desktop = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const pacing = values['compare-pacing'] ? { blank: await frameSample(desktop) } : null;
    await load(desktop);
    if (pacing) {
      pacing.renderer = await desktop.evaluate(() => {
        const r = document.querySelector('#arena')?.dataset.renderer;
        return ['webgl2', 'canvas3d', 'canvas2d'].includes(r) ? r : 'unknown';
      });
      pacing.idle = await frameSample(desktop);
      const sample = frameSample(desktop);
      await desktop.keyboard.down('KeyD');
      try {
        await desktop.keyboard.down('KeyF');
        try { pacing.driveAndFire = await sample; } finally { await desktop.keyboard.up('KeyF'); }
      } finally { await desktop.keyboard.up('KeyD'); }
    }
    const keyboard = await testKeyboard(desktop);
    await desktop.context().close();
    const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true,
      isMobile: true, deviceScaleFactor: 3, reducedMotion: 'reduce' });
    await load(phone);
    const portrait = await geometry(phone);
    await phone.setViewportSize({ width: 844, height: 390 });
    const landscape = await geometry(phone);
    await phone.setViewportSize({ width: 320, height: 568 });
    const compactPortrait = await geometry(phone);
    console.log(JSON.stringify({ time: new Date().toISOString(), origin: origin.origin, verifiedRevision: values['expect-sha'],
      browser: browser.version(), keyboard, portrait, landscape, compactPortrait, ...(pacing ? { pacing } : {}) }, null, 2));
    if (keyboard.affectedByTabInterception || !keyboard.forwardTargetsReachable || !keyboard.scoreboardShortcutOpens ||
        !keyboard.focusReturned || !keyboard.traversalResumed) process.exitCode = 1;
  } finally { await browser.close(); }
}

main().catch((error) => { console.error(safeError(error)); process.exitCode = 1; });
