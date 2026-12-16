import { createRequire } from 'node:module';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_CORE || '/app/node_modules/playwright-core');
const url = process.argv[2] || 'http://127.0.0.1:4371/';
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium-headless-shell' });
const errors = [];
const testContext = async options => {
  const context = await browser.newContext(options);
  await context.addInitScript(() => {
    window.__previewPolicyViolations = [];
    document.addEventListener('securitypolicyviolation', event => window.__previewPolicyViolations.push(event.violatedDirective));
  });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  const response = await page.goto(url, { waitUntil: 'load' });
  assert.equal(response.status(), 200);
  await page.getByText('Early preview', { exact: true }).waitFor();
  assert.equal(await page.locator('#light-banked').textContent(), '0');
  return page;
};
const readCarry = async (page, value) => {
  await page.waitForFunction(expected => document.querySelector('#carrying').dataset.value === String(expected), value, { timeout: 5000 });
};
const readBank = async (page, value) => {
  await page.waitForFunction(expected => document.querySelector('#light-banked').textContent === String(expected), value, { timeout: 5000 });
};
const tapLandmark = async (page, x, y) => {
  await page.locator('#playfield').scrollIntoViewIfNeeded();
  const p = await page.locator('#playfield svg.scene').evaluate((svg, [x, y]) => {
    const point = new DOMPoint(x, y).matrixTransform(svg.getScreenCTM());
    return { x: point.x, y: point.y };
  }, [x, y]);
  await page.touchscreen.tap(p.x, p.y);
};
try {
  const desktop = await testContext({ viewport: { width: 1280, height: 820 }, reducedMotion: 'reduce' });
  await desktop.getByRole('group', { name: 'Glade playfield' }).focus();
  const axis = async (key, dim, target) => {
    await desktop.keyboard.down(key);
    try {
      const compare = typeof target === 'number' && ['ArrowLeft', 'ArrowUp'].includes(key) ? 'le' : 'ge';
      await desktop.waitForFunction(({ dim, target, compare }) => {
        const matrix = document.querySelector('#player').transform.baseVal.getItem(0).matrix;
        return compare === 'le' ? matrix[dim] <= target : matrix[dim] >= target;
      }, { dim, target, compare }, { timeout: 5000 });
    } finally {
      await desktop.keyboard.up(key);
    }
  };
  await axis('ArrowUp', 'f', 233);
  await axis('ArrowLeft', 'e', 200);
  await readCarry(desktop, 1);
  await axis('ArrowRight', 'e', 380);
  await readBank(desktop, 1);
  assert.equal(await desktop.locator('#boost-east').isVisible(), true);
  await desktop.getByRole('button', { name: 'Restart run' }).click();
  await readBank(desktop, 0);
  await readCarry(desktop, 0);
  assert.deepEqual(await desktop.evaluate(() => window.__previewPolicyViolations), []);
  console.log('Desktop Chromium: keyboard collect/bank, opposite boost, restart, no CSP violation');

  const mobile = await testContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  assert(await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await tapLandmark(mobile, 179, 230);
  await readCarry(mobile, 1);
  await tapLandmark(mobile, 400, 230);
  await readBank(mobile, 1);
  await mobile.locator('#boost-east:visible').waitFor();
  await tapLandmark(mobile, 621, 230);
  await readCarry(mobile, 2);
  await tapLandmark(mobile, 400, 230);
  await readBank(mobile, 3);
  assert.deepEqual(await mobile.evaluate(() => window.__previewPolicyViolations), []);
  assert.deepEqual(errors, []);
  console.log('390 px Chromium phone emulation: touch collect/bank, double light to 3, no horizontal overflow, no JavaScript or CSP error');
} finally {
  await browser.close();
}
