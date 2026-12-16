// Scripted diagnostic for the existing solo preview, not a cold playtest.
// Run against the documented loopback preview; this does not test the release.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { performance } from 'node:perf_hooks';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_CORE || '/app/node_modules/playwright-core');
const url = new URL(process.argv[2] || 'http://127.0.0.1:4371/');
assert.equal(url.hostname, '127.0.0.1', 'Use the loopback preview');
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium-headless-shell' });
const options = { reducedMotion: 'reduce' };
const output = { scripted: true, browser: 'Chromium (touch emulated)', keyboard: null, portrait: [] };
const position = page => page.locator('#player').evaluate(p => {
  const { e, f } = p.transform.baseVal.getItem(0).matrix;
  return [e, f];
});
const carry = async page => Number(await page.locator('#carrying').getAttribute('data-value'));
const load = async context => {
  const page = await context.newPage();
  assert.equal((await page.goto(url.href)).status(), 200);
  await page.getByText('Early preview', { exact: true }).waitFor({ timeout: 3000 });
  return page;
};

try {
  const desktop = await browser.newContext({ ...options, viewport: { width: 1280, height: 820 } });
  const page = await load(desktop);
  assert.equal(await page.evaluate(() => document.activeElement.tagName), 'BODY');
  const [initialX, initialY] = await position(page);
  const axis = async (key, component, threshold, sign) => {
    await page.keyboard.down(key);
    try {
      await page.waitForFunction(({ component, threshold, sign }) => {
        const m = document.querySelector('#player').transform.baseVal.getItem(0).matrix;
        return sign * m[component] >= sign * threshold;
      }, { component, threshold, sign }, { timeout: 3500 });
    } finally {
      await page.keyboard.up(key);
    }
  };
  const started = performance.now();
  await axis('ArrowUp', 'f', 235, -1);
  const afterRelease = await position(page);
  await page.evaluate(() => new Promise(ok => requestAnimationFrame(() => requestAnimationFrame(ok))));
  const afterTwoFrames = await position(page);
  await axis('ArrowLeft', 'e', 200, -1);
  const firstCarryMs = Math.round(performance.now() - started);
  assert.equal(await carry(page), 1);
  await axis('ArrowRight', 'e', 380, 1);
  const firstBankMs = Math.round(performance.now() - started);
  assert.equal(await page.locator('#light-banked').textContent(), '1');
  output.keyboard = {
    viewport: '1280x820', initiallyFocused: 'body', initial: [initialX, initialY], firstCarryMs, firstBankMs,
    driftAfterReleaseInSceneUnits: Math.hypot(...afterTwoFrames.map((x, i) => x - afterRelease[i])),
    oppositeTurnBanked: 1,
  };
  await desktop.close();

  for (const [width, height] of [[412, 839], [360, 640]]) {
    const context = await browser.newContext({ ...options, viewport: { width, height }, isMobile: true, hasTouch: true });
    const touch = await load(context);
    await touch.locator('#playfield').scrollIntoViewIfNeeded();
    const points = await touch.locator('#playfield').evaluate(field => {
      const label = field.querySelector('.field-label.west').getBoundingClientRect();
      const svg = field.querySelector('svg.scene');
      const scenePoint = (x, y) => {
        const p = new DOMPoint(x, y).matrixTransform(svg.getScreenCTM());
        return [p.x, p.y];
      };
      const labelCenter = new DOMPoint(label.x + label.width / 2, label.y + label.height / 2);
      const labelScene = labelCenter.matrixTransform(svg.getScreenCTM().inverse());
      return {
        label: [labelCenter.x, labelCenter.y], labelScene: [labelScene.x, labelScene.y],
        west: scenePoint(179, 230), home: scenePoint(400, 230),
      };
    });
    await touch.touchscreen.tap(...points.label);
    await touch.waitForFunction(([x, y]) => {
      const m = document.querySelector('#player').transform.baseVal.getItem(0).matrix;
      // Chromium rounds touch coordinates; allow up to a few scene units.
      return Math.hypot(m.e - x, m.f - y) < 4;
    }, points.labelScene, { timeout: 3500 });
    const labelCarry = await carry(touch);
    const startArt = performance.now();
    await touch.touchscreen.tap(...points.west);
    await touch.waitForFunction(() => document.querySelector('#carrying').dataset.value === '1', null, { timeout: 3500 });
    const carryFromArt = await carry(touch);
    await touch.touchscreen.tap(...points.home);
    await touch.waitForFunction(() => document.querySelector('#light-banked').textContent === '1', null, { timeout: 3500 });
    output.portrait.push({
      viewport: `${width}x${height}`, labelVerticalOffsetCssPx: Math.round(points.label[1] - points.west[1]),
      labelCarry, carryFromArt, bankAfterArt: 1, artThenHomeMsAfterLabelAttempt: Math.round(performance.now() - startArt),
    });
    await context.close();
  }
  console.log(JSON.stringify(output));
} finally {
  await browser.close();
}
