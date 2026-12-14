'use strict';
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { createServer } = require('node:http');
const { test } = require('node:test');
const { makeHandler, memoryStore } = require('./index');
const token = '8'.repeat(32);
const path = `/r/${token}`;
const options = { token, expiresAt: 300, now: () => 100 };
const event = (method, rawPath, body) => ({ rawPath, requestContext: { http: { method } }, headers: { 'content-type': 'application/json' }, body });

test('concurrent joins keep all six seats, reject overflow, and do not duplicate a retried join', async () => {
  const handler = makeHandler({ ...options, store: memoryStore() });
  const payloads = Array.from({ length: 6 }, (_, i) => ({ id: randomUUID(), name: `Player ${i + 1}` }));
  const join = (payload) => handler(event('POST', `${path}/roster`, JSON.stringify(payload)));
  assert.deepEqual((await Promise.all(payloads.map(join))).map((res) => res.statusCode), Array(6).fill(200));
  assert.equal((await join({ ...payloads[0], name: 'Not a new seat' })).statusCode, 200);
  assert.equal((await join({ id: randomUUID(), name: 'Overflow' })).statusCode, 409);
  const { names } = JSON.parse((await handler(event('GET', `${path}/roster`))).body);
  assert.deepEqual(names.sort(), payloads.map((p) => p.name));
});

test('unknown invite, invalid nickname, and expired room do not access the roster', async () => {
  const noAccess = { read: async () => assert.fail('storage should not be called') };
  const handler = makeHandler({ ...options, store: noAccess });
  assert.equal((await handler(event('GET', '/r/not-an-invite/roster'))).statusCode, 404);
  assert.equal((await handler(event('POST', `${path}/roster`, JSON.stringify({ id: randomUUID(), name: '   ' })))).statusCode, 400);
  const expired = makeHandler({ ...options, now: () => 300, store: noAccess });
  assert.equal((await expired(event('GET', `${path}/roster`))).statusCode, 410);
});

test('independent mobile-sized browser contexts open the same link and see both nicknames', async (t) => {
  const { chromium } = require(process.env.PLAYWRIGHT_MODULE ?? '/app/node_modules/playwright-core');
  const handler = makeHandler({ ...options, store: memoryStore() });
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const result = await handler({ ...event(req.method, req.url, body), headers: req.headers });
    res.writeHead(result.statusCode, result.headers).end(result.body);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM ?? '/usr/bin/chromium-headless-shell' });
  t.after(() => browser.close());
  const url = `http://127.0.0.1:${server.address().port}${path}`;
  const a = await browser.newContext({ viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true });
  const b = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const p1 = await a.newPage();
  const p2 = await b.newPage();
  await Promise.all([p1.goto(url), p2.goto(url)]);
  await p1.getByLabel('Nickname').fill('First');
  await p1.getByRole('button', { name: 'Join room' }).click();
  await p1.getByRole('listitem').filter({ hasText: 'First' }).waitFor();
  await p2.getByLabel('Nickname').fill('<b>Second</b>');
  await p2.getByRole('button', { name: 'Join room' }).click();
  for (const page of [p1, p2]) {
    await page.getByText('<b>Second</b>', { exact: true }).waitFor({ timeout: 10000 });
    assert.deepEqual(await page.getByRole('listitem').allTextContents(), ['First', '<b>Second</b>']);
  }
});
