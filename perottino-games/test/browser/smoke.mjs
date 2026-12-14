import { chromium, webkit } from 'playwright-core';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:net';
import assert from 'node:assert/strict';
import { createGameServer } from '../../dist/src/server.js';

const engine = process.argv[2];
const engines = { chromium, webkit };
if (!Object.hasOwn(engines, engine)) throw new Error("Specify chromium or webkit");

const pickPort = createServer().listen(0, '127.0.0.1');
await once(pickPort, 'listening');
const { port } = pickPort.address();
await new Promise(resolve => pickPort.close(resolve));
const origin = `http://127.0.0.1:${port}`;
const token = () => randomBytes(32).toString('hex');
const invites = [token(), token(), token()];
const game = createGameServer({ origin, invites, sessionKey: token(), db: ':memory:' });
game.server.listen(port, '127.0.0.1');
await once(game.server, 'listening');
let browser;
try {
  browser = await engines[engine].launch();
  const contexts = await Promise.all(invites.map(() => browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })));
  const pages = await Promise.all(contexts.map(c => c.newPage()));
  const [host, guest, third] = pages;
  const errors = [];
  for (const page of pages) {
    page.setDefaultTimeout(15000);
    page.on('pageerror', e => errors.push(e.message));
  }
  async function unlock(page, value) {
    await page.getByLabel('Playtest invite').fill(value);
    await page.getByRole('button', {name: 'Continue'}).click();
  }
  await host.goto(origin);
  await unlock(host, invites[0]);
  await host.getByRole('button', {name: 'Create a room'}).click();
  await host.getByText('1 of 8 seats filled').waitFor();
  const code = await host.locator('#room-code').textContent();
  await host.getByText('Share room link and QR').click();
  const roomLink = await host.getByLabel('Room link').inputValue();
  assert.equal(roomLink, `${origin}/?room=${code}`);
  await host.waitForFunction(() => document.querySelector('#qr').naturalWidth > 0);
  await guest.goto(roomLink);
  await unlock(guest, code);
  await guest.getByText('That invite was not accepted.').waitFor();
  await unlock(guest, invites[1]);
  await guest.getByText('2 of 8 seats filled').waitFor();
  await third.goto(origin);
  await unlock(third, invites[2]);
  await third.getByLabel('Room code').fill(code.toLowerCase());
  await third.getByRole('button', {name: 'Join room'}).click();
  await host.getByRole('button', {name: 'Start round'}).click();
  await guest.getByRole('button', {name: 'A secret passage'}).click();
  await guest.getByText('Your choice: A secret passage').waitFor();
  await host.getByText(/1 of 3 players have chosen/).waitFor();
  assert.equal(await host.getByText(/Your choice:/).count(), 0);
  await guest.reload();
  await guest.getByText('Your choice: A secret passage').waitFor();
  await contexts[1].setOffline(true);
  await guest.getByText(/Offline\./).waitFor();
  assert(await guest.getByRole('button', {name: 'A surprise guest'}).isDisabled());
  await contexts[1].setOffline(false);
  await guest.getByText('Connected', {exact: true}).waitFor();
  await guest.getByText('Your choice: A secret passage').waitFor();
  await guest.getByText('3 of 8 seats filled').waitFor();
  await third.getByRole('button', {name: 'A surprise guest'}).click();
  await host.getByRole('button', {name: 'A secret passage'}).click();
  for (const page of pages) {
    await page.getByText('A secret passage: 2', {exact: true}).waitFor();
    await page.getByText('A surprise guest: 1', {exact: true}).waitFor();
  }
  assert.deepEqual(errors, []);
  console.log(`${engine}: invite gate, link/code join, rendered QR, private picks, reload/offline resync, and shared reveal passed`);
} finally {
  try { await browser?.close(); } finally { await game.close(); }
}
