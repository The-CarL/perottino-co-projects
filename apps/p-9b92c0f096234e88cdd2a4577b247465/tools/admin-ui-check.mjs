// Loopback browser integration check: production UI + transport + simulation.
// Authentication and durable store are isolated fixtures; never use this script
// as evidence of a verified live owner enrollment.
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';
import { WebSocket } from 'ws';
import { createArena } from '../game/arena.mjs';
import { createApp } from '../server/app.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.QA_PLAYWRIGHT_MODULE ?? '/app/node_modules/playwright-core');
const reserve = createServer();
await new Promise((resolve, reject) => reserve.on('error', reject).listen(0, '127.0.0.1', resolve));
const port = reserve.address().port;
await new Promise(resolve => reserve.close(resolve));
const origin = `http://127.0.0.1:${port}`;
const dir = await mkdtemp(join(tmpdir(), 'iron-admin-fixture-'));
const store = join(dir, 'rules.json');
const adminSession = { subject: 'fixture-command', admin: true, kind: 'account', profile: { name: 'Command fixture' } };
const log = { info() {}, error() {} };
const makeIdentity = () => ({
  async loadConfig() { return JSON.parse(await readFile(store, 'utf8').catch(err => { if (err.code === 'ENOENT') return 'null'; throw err; })); },
  async saveConfig(settings, expected, actor) {
    assert.equal(actor, adminSession);
    assert.equal((await this.loadConfig())?.revision ?? 0, expected);
    const out = { settings, revision: expected + 1 };
    await writeFile(store, JSON.stringify(out));
    return out;
  },
  async getSession(req) { return req.headers.cookie === 'command=fixture' ? adminSession : null; },
  async handle() { return false; },
});
async function start() {
  const app = await createApp({ origin, identity: makeIdentity(), arena: createArena({ seed: 42 }), log, publicDir: fileURLToPath(new URL('../public/', import.meta.url)) });
  await new Promise((resolve, reject) => app.server.on('error', reject).listen(port, '127.0.0.1', resolve));
  return app;
}
let app, browser, observer;
async function waitFor(fn) {
  const limit = Date.now() + 4000;
  while (Date.now() < limit) { if (fn()) return; await delay(20); }
  throw new Error('Live bot count not observed');
}
try {
  app = await start();
  browser = await chromium.launch({ executablePath: process.env.QA_CHROMIUM ?? '/usr/bin/chromium-headless-shell', args: ['--no-sandbox'] });
  const desktop = await browser.newContext({ viewport: { width: 1360, height: 900 } });
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, deviceScaleFactor: 3, hasTouch: true });
  const guest = await phone.newPage();
  await guest.goto(`${origin}/admin`, { waitUntil: 'networkidle' });
  await guest.getByRole('heading', { name: 'Command access required' }).waitFor({ state: 'visible' });
  assert.equal(await guest.getByLabel('Bot Count').count(), 0);
  assert.equal(await guest.locator('body').evaluate(e => e.scrollWidth > window.innerWidth), false);
  await desktop.addCookies([{ name: 'command', value: 'fixture', url: origin }]);
  const page = await desktop.newPage();
  let observed;
  observer = new WebSocket(origin.replace(/^http/, 'ws') + '/ws', { origin });
  observer.on('message', bytes => {
    const message = JSON.parse(bytes.toString());
    if (message.t === 'snapshot') observed = message.tanks.filter(x => x.bot).length;
  });
  await waitFor(() => observed === 6);
  await page.goto(`${origin}/admin`, { waitUntil: 'networkidle' });
  const slider = page.getByLabel('Bot Count', { exact: true });
  await slider.fill('3');
  await page.getByRole('button', { name: 'Apply live settings' }).click();
  await page.getByText('Ruleset R1 is live.', { exact: true }).waitFor({ state: 'visible' });
  await waitFor(() => observed === 3);
  observer.terminate();
  await app.close();
  app = await start();
  await page.reload({ waitUntil: 'networkidle' });
  await slider.waitFor({ state: 'visible' });
  assert.equal(await slider.inputValue(), '3');
  assert.equal(await page.getByText('Ruleset R1', { exact: true }).isVisible(), true);
  assert.equal(app.status().bots, 3);
  console.log(JSON.stringify({ fixture: true, productionUi: true, productionSimulation: true, unauthenticatedMobileDenied: true, defaultBots: 6, liveBots: 3, restoredBots: 3, persistedRevision: 1 }));
} finally {
  observer?.terminate();
  await browser?.close();
  await app?.close();
  await rm(dir, { recursive: true, force: true });
}
