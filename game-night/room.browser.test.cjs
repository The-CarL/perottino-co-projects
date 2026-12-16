'use strict';
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { readFileSync } = require('node:fs');
const { createServer } = require('node:http');
const { test } = require('node:test');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const { service } = require('./room.cjs');

const assets = new Map([
  ['/', ['text/html', 'index.html']],
  ['/client.js', ['text/javascript', 'client.js']],
  ['/style.css', ['text/css', 'style.css']],
]);

async function fixture(t) {
  let now = 1000;
  let transient = false;
  const rooms = new Map();
  const run = service({
    admit: async () => true,
    get: async id => structuredClone(rooms.get(id)),
    put: async (room, rev) => {
      if (rooms.get(room.id)?.rev !== rev) return false;
      rooms.set(room.id, structuredClone(room));
      return true;
    },
  }, () => now);
  const server = createServer(async (req, res) => {
    const path = new URL(req.url, 'http://localhost').pathname;
    const asset = assets.get(path);
    if (asset) {
      res.writeHead(200, { 'content-type': asset[0] });
      res.end(readFileSync(`${__dirname}/${asset[1]}`));
      return;
    }
    if (req.method !== 'POST' || !/^\/api\/(create|join|state)$/.test(path)) {
      res.writeHead(404).end();
      return;
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const result = path === '/api/state' && transient
      ? { status: 503, data: { error: 'Room service unavailable. Try again shortly.' } }
      : await run(path.slice(5), JSON.parse(Buffer.concat(chunks)));
    res.writeHead(result.status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(result.data));
  });
  server.listen(0, '127.0.0.1');
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE || '/usr/bin/chromium-headless-shell' });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(5000);
  await page.goto(origin);
  await createRoom(page, 'Original host');
  return { page, origin, expire: () => { now += 86400; }, outage: value => { transient = value; } };
}

async function createRoom(page, name) {
  await page.getByLabel('Your display name').fill(name);
  await page.getByRole('button', { name: 'Create room' }).click();
  await page.getByText(`Your seat: ${name} (host)`, { exact: true }).waitFor();
}

test('expired room reload offers a working start-over path', async t => {
  const { page, origin, expire } = await fixture(t);
  const oldRoom = page.url();
  expire();
  const response = page.waitForResponse(r => r.url() === `${origin}/api/state`);
  await page.reload();
  assert.equal((await response).status(), 404);
  await page.getByRole('heading', { name: 'Room unavailable' }).waitFor();
  assert.equal(await page.getByRole('button', { name: /reconnect/i }).count(), 0);
  await page.getByRole('link', { name: 'Start your own room' }).click();
  await createRoom(page, 'New host');
  assert.notEqual(page.url(), oldRoom);
});

test('transient failure on reload retains the seat and reconnects to it', async t => {
  const { page, origin, outage } = await fixture(t);
  const oldRoom = page.url();
  const storageKey = 'signal-stack:seat:' + new URL(oldRoom).searchParams.get('room');
  const saved = await page.evaluate(key => localStorage.getItem(key), storageKey);
  assert.ok(saved);
  outage(true);
  const response = page.waitForResponse(r => r.url() === `${origin}/api/state`);
  await page.reload();
  assert.equal((await response).status(), 503);
  await page.getByRole('status').filter({ hasText: 'Could not reconnect.' }).waitFor();
  assert.equal(await page.getByRole('link', { name: 'Start your own room' }).count(), 0);
  assert.ok(await page.evaluate(({ key, seat }) => localStorage.getItem(key) === seat, { key: storageKey, seat: saved }));
  outage(false);
  await page.getByRole('button', { name: /reconnect/i }).click();
  await page.getByText('Your seat: Original host (host)', { exact: true }).waitFor();
  await page.getByRole('status').filter({ hasText: 'Connected to your original seat.' }).waitFor();
  assert.equal(await page.locator('#players li').count(), 1);
  assert.equal(page.url(), oldRoom);
});

test('candidate account controls recover from an outage and sign out with a same-origin POST', async t => {
  let sessionStatus = 503;
  let logoutOrigin;
  const roomId = 'r'.repeat(32), invite = 'i'.repeat(32);
  const server = createServer((req, res) => {
    const path = new URL(req.url, 'http://localhost').pathname;
    if (path === '/auth/session') return res.writeHead(sessionStatus).end();
    if (path === '/auth/login') {
      sessionStatus = 204; // Models a completed managed flow; no live provider.
      return res.writeHead(303, { location: '/' }).end();
    }
    if (path === '/auth/logout' && req.method === 'POST') {
      logoutOrigin = req.headers.origin;
      if (logoutOrigin !== origin || req.headers.accept !== 'application/json') return res.writeHead(403).end();
      sessionStatus = 401;
      return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ logout: 'https://login.example/logout' }));
    }
    if (path === '/api/host-rooms' || path === '/api/state') {
      const chunks = [];
      req.on('data', chunk => chunks.push(chunk));
      req.on('end', () => {
        const payload = JSON.parse(Buffer.concat(chunks));
        const valid = path === '/api/host-rooms' || (payload.asHost === true && payload.roomId === roomId && !payload.secret);
        const body = path === '/api/host-rooms' ? { rooms: [{ roomId, hostName: 'Recovered host', expires: 1797400000 }] } :
          { roomId, seatId: 'host-seat', host: true, invite, seats: [{ id: 'host-seat', name: 'Recovered host', role: 'host' }] };
        const status = sessionStatus === 204 && valid ? 200 : 401;
        res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(status === 200 ? body : { error: 'Sign in.' }));
      });
      return;
    }
    const asset = assets.get(path);
    if (!asset) return res.writeHead(404).end();
    res.writeHead(200, { 'content-type': asset[0], 'referrer-policy': 'no-referrer',
      'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; form-action 'none'" });
    res.end(readFileSync(`${__dirname}/${asset[1]}`, 'utf8').replace('data-enabled="false"', 'data-enabled="true"'));
  });
  server.listen(0, '127.0.0.1');
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE || '/usr/bin/chromium-headless-shell' });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(5000);
  await page.route('https://login.example/logout', route => route.fulfill({ status: 200, contentType: 'text/plain', body: 'Managed logout fixture' }));
  await page.goto(origin);
  const retry = page.getByRole('button', { name: 'Check sign-in again' });
  await retry.waitFor();
  sessionStatus = 401;
  await retry.click();
  const signIn = page.getByRole('link', { name: 'Open host sign-in' });
  await signIn.click();
  await page.getByText('Signed in as a host.', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Find my active rooms' }).click();
  await page.getByRole('link', { name: /^Resume as Recovered host/ }).click();
  await page.getByText('Your seat: Recovered host (host)', { exact: true }).waitFor();
  assert.equal(new URL(page.url()).searchParams.get('host'), '1');
  await page.getByText('Signed in as a host.', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.getByText('Managed logout fixture').waitFor();
  await page.goto(origin);
  await signIn.waitFor();
  assert.equal(logoutOrigin, origin);
});
