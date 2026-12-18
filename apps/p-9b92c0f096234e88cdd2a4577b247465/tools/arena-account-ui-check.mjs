// Uses the real arena frontend and WebSocket against `npm run dev`.
// The identity response is a browser fixture; this does not test AWS accounts.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const origin = new URL(process.argv[2] ?? 'http://127.0.0.1:8080');
assert.equal(origin.protocol, 'http:');
assert.equal(origin.hostname, '127.0.0.1');
assert.equal(origin.href, `${origin.origin}/`);
const { chromium } = createRequire(import.meta.url)(process.env.QA_PLAYWRIGHT_MODULE ?? '/app/node_modules/playwright-core');
const browser = await chromium.launch({
  executablePath: process.env.QA_CHROMIUM ?? '/usr/bin/chromium-headless-shell',
  args: ['--enable-unsafe-swiftshader'],
});
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.setDefaultTimeout(15_000);
  const errors = [];
  let welcomes = 0;
  let navigations = 0;
  const guest = {
    kind: 'guest', playerId: 'fixture-only', isAdmin: false,
    profile: { displayName: '', paint: 'olive', decals: 'none', reduceMotion: false },
    career: { matches: 0, wins: 0, kills: 0, deaths: 0, damage: 0, score: 0, seconds: 60,
      rank: 'Gunner', achievements: ['first-sortie'] },
  };
  page.on('pageerror', error => errors.push(error.name));
  page.on('framenavigated', frame => { if (frame === page.mainFrame()) ++navigations; });
  page.on('websocket', socket => socket.on('framereceived', ({ payload }) => {
    if (typeof payload !== 'string') return;
    try { if (JSON.parse(payload).t === 'welcome') ++welcomes; } catch { /* other frames */ }
  }));
  await page.route(`${origin.origin}/api/identity/session`, route => route.fulfill({ status: 200, json: guest }));
  await page.goto(origin.href);
  await page.locator('#shell[data-connection="live"]').waitFor({ state: 'visible' });
  assert.equal(welcomes, 1);
  const trigger = page.getByRole('link', { name: 'Account', exact: true });
  await trigger.click();
  const dialog = page.getByRole('dialog', { name: 'Personnel dossier' });
  await dialog.getByText('Playing as a guest', { exact: true }).waitFor({ state: 'visible' });
  assert.equal(await dialog.getByRole('link', { name: /Open arena operations/ }).count(), 0);
  await dialog.getByRole('button', { name: 'Career', exact: true }).click();
  await page.getByRole('heading', { name: 'Career record', exact: true }).waitFor({ state: 'visible' });
  await page.keyboard.press('Escape');
  await page.locator('#iron-account-dialog').waitFor({ state: 'hidden' });
  await page.locator('#shell[data-connection="live"]').waitFor({ state: 'visible' });
  assert.equal(await trigger.evaluate(el => el === document.activeElement), true);
  assert.equal(navigations, 1);
  assert.equal(welcomes, 1);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ loopback: true, identityFixture: true, careerVisible: true,
    guestOperationsHidden: true, returnedToSameLiveTank: true, uncaughtClientErrors: errors.length }));
} finally {
  await browser.close();
}
