// A loopback browser simulation with an in-memory store and mock identity provider.
// This verifies browser behavior, not Cognito email/recovery delivery or live access controls.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { createAccountService, sessionCookie } from '../account.mjs';
import { fixtureProvider, fixtureStore } from './fixture.mjs';

const { chromium, devices } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_CORE ?? '/app/node_modules/playwright-core');
const listen = async listener => {
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  return listener.address().port;
};
let canonical, config, service, browser;
const account = createServer(async (incoming, outgoing) => {
  try {
    const url = new URL(incoming.url, `http://${incoming.headers.host}`);
    if (url.pathname === '/') {
      outgoing.setHeader('content-type', 'text/html; charset=utf-8');
      return outgoing.end('<!doctype html><html lang="en"><title>Guest fixture</title><a href="/account">Account</a></html>');
    }
    if (url.pathname === '/test-join-guest') {
      outgoing.setHeader('set-cookie', `__Host-lantern-guest=${randomUUID()}; Path=/; Secure; HttpOnly; SameSite=Strict`);
      return outgoing.writeHead(204).end();
    }
    const chunks = [];
    for await (const item of incoming) chunks.push(item);
    const request = new Request(url, { method: incoming.method, headers: incoming.headers,
      body: ['GET', 'HEAD'].includes(incoming.method) ? undefined : Buffer.concat(chunks) });
    const response = await service.handle(request) ?? new Response(null, { status: 404 });
    outgoing.statusCode = response.status;
    for (const [name, value] of response.headers) if (name !== 'set-cookie') outgoing.setHeader(name, value);
    if (response.headers.has('set-cookie')) outgoing.setHeader('set-cookie', response.headers.getSetCookie());
    return outgoing.end(Buffer.from(await response.arrayBuffer()));
  } catch { outgoing.writeHead(500).end(); }
});
const identity = createServer((incoming, outgoing) => {
  const url = new URL(incoming.url, config.loginOrigin);
  if (url.pathname === '/logout') return outgoing.writeHead(303, { location: `${canonical}/` }).end();
  if (!['/login', '/signup', '/recover'].includes(url.pathname)) return outgoing.writeHead(404).end();
  const link = (code, text) => {
    const callback = new URL('/auth/callback', canonical);
    callback.searchParams.set('state', url.searchParams.get('state') ?? '');
    if (code) callback.searchParams.set('code', code);
    else callback.searchParams.set('error', 'access_denied');
    return `<a href="${callback.href.replaceAll('&', '&amp;')}">${text}</a>`;
  };
  outgoing.setHeader('content-type', 'text/html; charset=utf-8');
  outgoing.end(`<!doctype html><html lang="en"><title>Synthetic identity fixture</title><h1>Synthetic identity fixture</h1>
    ${link('fixture-a', 'Continue as fixture A')}${link('fixture-b', 'Continue as fixture B')}${link(null, 'Cancel test flow')}</html>`);
});

try {
  const port = await listen(account);
  const identityPort = await listen(identity);
  canonical = `http://localhost:${port}`;
  config = { origin: canonical, loginOrigin: `http://127.0.0.1:${identityPort}`, issuer: 'https://test.invalid/fixture' };
  service = createAccountService({ config, provider: fixtureProvider(config, Date.now), store: fixtureStore() });
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? '/usr/bin/chromium-headless-shell' });
  const first = await browser.newContext(devices['Desktop Chrome']);
  const other = await browser.newContext(devices['Pixel 7']);
  const game = await first.newPage();
  const second = await other.newPage();
  const heading = (page, name) => page.getByRole('heading', { name, exact: true });
  const button = (page, name) => page.getByRole('button', { name, exact: true });
  const choose = (page, name) => page.getByRole('link', { name, exact: true }).click();
  const enter = async (page, starter, fixture) => {
    await button(page, starter).click();
    await heading(page, 'Synthetic identity fixture').waitFor();
    await choose(page, fixture);
  };
  await game.goto(canonical);
  await game.evaluate(() => fetch('/test-join-guest'));
  const guest = (await first.cookies(canonical)).find(value => value.name === '__Host-lantern-guest');
  assert.ok(guest?.secure && guest.httpOnly && guest.sameSite === 'Strict');
  await choose(game, 'Account');
  await enter(game, 'Create an account', 'Cancel test flow');
  await game.getByRole('status').getByText('That verification step didn’t complete.', { exact: false }).waitFor();
  assert.equal((await first.cookies(canonical)).find(value => value.name === '__Host-lantern-guest')?.value, guest.value);
  await choose(game, 'Back to game');
  await choose(game, 'Account');
  await enter(game, 'Sign in', 'Continue as fixture A');
  await heading(game, 'Lifetime light banked').waitFor();
  await game.getByLabel('Display name', { exact: true }).fill('River Sparrow');
  await game.getByLabel('Appearance', { exact: true }).selectOption('mint');
  await button(game, 'Save profile').click();
  await game.getByRole('status').getByText('Your profile is saved.').waitFor();
  const aliceCookie = (await first.cookies(canonical)).find(value => value.name === sessionCookie);
  assert.ok(aliceCookie?.secure && aliceCookie.httpOnly && aliceCookie.sameSite === 'Lax');
  const principal = await service.resolveVerifiedPrincipal(new Request(`${canonical}/api/play/input`, {
    headers: { cookie: `${sessionCookie}=${aliceCookie.value}` },
  }));
  const firstDeposit = { depositId: randomUUID(), ...principal, amount: 2 };
  assert.equal(await service.recordConfirmedDeposit(firstDeposit), 'applied');
  await game.reload();
  assert.equal((await game.locator('.total').textContent()).trim(), '2');
  assert.equal((await second.request.get(`${canonical}/api/account/me`)).status(), 401);
  await second.goto(`${canonical}/account`);
  await enter(second, 'Sign in', 'Continue as fixture B');
  await heading(second, 'Lifetime light banked').waitFor();
  assert.equal((await second.locator('.total').textContent()).trim(), '0');
  assert.equal(await second.getByLabel('Display name', { exact: true }).inputValue(), '');
  assert.equal((await second.request.get(`${canonical}/api/account/me?subject=fixture-a`)).status(), 400);
  assert.equal((await second.request.get(`http://127.0.0.1:${port}/api/account/me`)).status(), 404);
  await button(game, 'Sign out').click();
  await game.getByRole('link', { name: 'Account', exact: true }).waitFor();
  assert.equal((await first.cookies(canonical)).some(value => value.name === sessionCookie), false);
  assert.equal((await first.cookies(canonical)).find(value => value.name === '__Host-lantern-guest')?.value, guest.value);
  const third = await browser.newContext(devices['Pixel 7']);
  const clean = await third.newPage();
  await clean.goto(`${canonical}/account`);
  await enter(clean, 'Recover account', 'Continue as fixture A');
  await heading(clean, 'Lifetime light banked').waitFor();
  assert.equal(await clean.getByLabel('Display name', { exact: true }).inputValue(), 'River Sparrow');
  assert.equal(await clean.getByLabel('Appearance', { exact: true }).inputValue(), 'mint');
  assert.equal((await clean.locator('.total').textContent()).trim(), '2');
  assert.equal(await service.recordConfirmedDeposit({ ...firstDeposit, depositId: randomUUID(), amount: 1 }), 'applied');
  await clean.reload();
  assert.equal((await clean.locator('.total').textContent()).trim(), '3');
  console.log('Loopback Chromium desktop and emulated mobile: cancellation/guest cookie, verified callback, save, sign-out, isolated owners, restore and new deposit passed. Mock provider/store only; no mail, live host, device or managed-origin claim.');
} finally {
  await browser?.close();
  await Promise.all([account, identity].map(server => new Promise(resolve => server.close(resolve))));
}
