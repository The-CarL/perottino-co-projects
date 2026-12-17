// Start the built game on loopback. This slows only paint, not the actual server or WebSocket.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

const origin = new URL(process.env.APP_ORIGIN || 'http://127.0.0.1:8080');
if (origin.hostname !== '127.0.0.1' || origin.protocol !== 'http:') {
  throw Error('Run this regression only against the trusted local build');
}
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || '/app/node_modules/playwright-core');
const executablePath = process.env.CHROMIUM_PATH || '/usr/bin/chromium-headless-shell';

async function until(predicate, failure) {
  const expires = performance.now() + 2500;
  do {
    if (predicate()) return;
    await sleep(20);
  } while (performance.now() < expires);
  assert.fail(failure);
}

await test('First drive dismisses onboarding and key release sends neutral input without an animation frame', {timeout: 60_000}, async t => {
  const health = await fetch(new URL('/healthz', origin), { signal: AbortSignal.timeout(3000) });
  assert.equal(health.status, 200);
  const { ok, version } = await health.json();
  assert.equal(ok, true);
  if (process.env.EXPECTED_REVISION) assert.equal(version, process.env.EXPECTED_REVISION);
  const browser = await chromium.launch({ executablePath, args: ['--no-sandbox', '--disable-webgl'] });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1200, height: 760 } });
  page.setDefaultTimeout(10_000);
  await page.addInitScript(() => {
    const original = window.requestAnimationFrame.bind(window);
    let frozen = false;
    window.freezeForInputRegression = () => { frozen = true; };
    window.requestAnimationFrame = callback => original(time => { if (!frozen) callback(time); });
  });
  const inputs = [];
  page.on('websocket', socket => {
    if (new URL(socket.url()).pathname !== '/live') return;
    socket.on('framesent', ({ payload }) => {
      if (typeof payload !== 'string') return;
      const { type, x, y, fire } = JSON.parse(payload);
      if (type === 'input') inputs.push({ x, y, fire });
    });
  });
  await page.goto(origin.href);
  const hints = page.locator('[data-fr=hints]');
  await hints.waitFor();
  await page.evaluate(() => window.freezeForInputRegression());
  const baseline = inputs.length;
  // Synchronize just after a neutral keepalive so a short key stroke cannot
  // rely on that interval to see it instead of an independent key edge.
  await until(() => inputs.length > baseline, 'Input keepalive stopped while rendering was held');
  const beforeDrive = inputs.length;
  await page.keyboard.press('KeyD', { delay: 60 });
  await until(() => inputs.slice(beforeDrive).some(input => input.x > .8), 'The first key stroke was lost while rendering was held');
  const drive = inputs.findIndex((input, i) => i >= beforeDrive && input.x > .8);
  assert.equal(await hints.isVisible(), false, 'Transmitting the first drive should dismiss visible onboarding before the next animation frame');
  await until(() => inputs.slice(drive + 1).some(({ x, y, fire }) => !x && !y && !fire), 'Neutral input was not transmitted after key release');
  // Exercise the frame in which a modal closes. No intervening frame or
  // keepalive should be required to re-arm controls. Synchronous DOM events
  // here deliberately close and re-enter in one turn; the test above uses
  // the real keyboard protocol.
  await page.evaluate(() => document.querySelector('[data-fr-open=standings]').click());
  await until(() => inputs.length > drive + 2, 'Keepalive stopped in standings');
  await page.waitForFunction(() => document.querySelector('#inputs').classList.contains('hidden'), null, {polling: 25});
  const afterMenu = inputs.length;
  await page.evaluate(() => {
    document.querySelector('.fr-close').click();
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyA' }));
  });
  await until(() => inputs.slice(afterMenu).some(input => input.x < -.8), 'First key after closing standings was discarded');
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  const left = inputs.findIndex((input, i) => i >= afterMenu && input.x < -.8);
  await until(() => inputs.slice(left + 1).some(input => !input.x && !input.y && !input.fire), 'Blur did not stop held input');
  t.diagnostic(`Local health ${version}: trusted keyboard drive and neutral release on the real socket; hints hidden with paint held`);
});
