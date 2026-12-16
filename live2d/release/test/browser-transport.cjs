'use strict';

// Exercise the release dispatcher through real isolated browser cookie jars.
// This fixture intentionally drives the original world geometry, not game UI.
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { request } = require('node:https');
const { createGuestApplication } = require('../guest-app.cjs');
const { listenLoopback } = require('../loopback.cjs');
const { makeLocalTls } = require('../../test-support/local-tls.cjs');
const { createMemoryStore } = require('../../world/store.cjs');
const { GEOMETRY } = require('../../world/world.cjs');

const avatar = (view) => view.players.find(({ id }) => id === view.self.id);
const patch = (view, id) => view.patches.find((p) => p.id === id);

async function main() {
  const { chromium } = require(process.env.PLAYWRIGHT_CORE ?? '/app/node_modules/playwright-core');
  let now = 1_700_000_000_000;
  const backing = createMemoryStore();
  let loseBankFor;
  const store = {
    read: backing.read,
    async compareAndSet(revision, next) {
      const committed = await backing.compareAndSet(revision, next);
      if (committed && loseBankFor && next.events.some((event) =>
        event.revision === next.revision && event.type === 'bank' && event.playerId === loseBankFor)) {
        loseBankFor = undefined;
        throw new Error('test transport lost the storage acknowledgment after commit');
      }
      return committed;
    },
  };
  const assets = async ({ rawPath }) => rawPath === '/'
    ? { statusCode: 200, headers: { 'content-type': 'text/html; charset=utf-8' },
      body: '<!doctype html><title>Guest transport fixture</title>' }
    : { statusCode: 404, body: '' };
  let handler;
  const tls = await makeLocalTls();
  const server = await listenLoopback((event) => handler(event), 0, tls);
  const origin = `https://127.0.0.1:${server.address().port}`;
  const newHandler = () => createGuestApplication({ canonicalOrigin: origin, assets, store, clock: () => now });
  let browser;
  try {
    handler = newHandler();
    browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? '/usr/bin/chromium-headless-shell' });
    const open = async (context) => {
      const page = await context.newPage();
      assert.equal((await page.goto(origin)).status(), 200);
      return page;
    };
    async function call(guest, route, body) {
      const result = await guest.page.evaluate(async ({ route, body }) => {
        const res = await fetch(`/api/play/${route}`, body === undefined ? {} : {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
        });
        return { status: res.status, cache: res.headers.get('cache-control'), data: await res.json() };
      }, { route, body });
      assert.equal(result.cache, 'private, no-store');
      if (result.status === 200) guest.view = result.data;
      return result;
    }
    const state = async (guest) => {
      assert.equal((await call(guest, `state?since=${guest.view?.revision ?? 0}`)).status, 200);
      return guest.view;
    };
    const join = async () => {
      const context = await browser.newContext({ ignoreHTTPSErrors: true });
      const guest = { context, page: await open(context) };
      assert.equal((await call(guest, 'state')).status, 401);
      assert.equal((await call(guest, 'join', {})).status, 200);
      const flags = (await context.cookies()).map(({ name, httpOnly, secure, sameSite }) =>
        ({ name, httpOnly, secure, sameSite }));
      assert.deepEqual(flags, [{ name: '__Host-lantern-guest', httpOnly: true, secure: true, sameSite: 'Strict' }]);
      assert.equal(await guest.page.evaluate(() => document.cookie === ''), true);
      await state(guest);
      return guest;
    };
    const step = async (guest, target) => {
      const me = avatar(guest.view);
      const dx = target.x - me.x;
      const dy = target.y - me.y;
      const len = Math.hypot(dx, dy) || 1;
      now += 125;
      const command = { seq: guest.view.self.lastSeq + 1, dx: dx / len, dy: dy / len };
      return { command, ...await call(guest, 'input', command) };
    };
    const travel = async (guest, target, done) => {
      for (let i = 0; i < 24 && !done(guest.view); i++) {
        assert.equal((await step(guest, target)).status, 200);
      }
      assert.ok(done(guest.view), 'did not reach fixture gameplay target');
    };
    const pickup = (guest, id, value) => travel(guest, GEOMETRY[id], (view) => avatar(view).carryValue === value);
    const bank = (guest, total) => travel(guest, GEOMETRY.lantern, (view) => view.self.bankedLight === total);
    const denied = await new Promise((resolve, reject) => {
      const req = request(`${origin}/api/play/join`, {
        ca: tls.cert, method: 'POST', headers: { Origin: 'https://other.example' },
      }, (res) => { res.resume(); resolve(res); });
      req.once('error', reject).end();
    });
    assert.equal(denied.statusCode, 403);
    assert.equal(denied.headers['set-cookie'], undefined);

    const a = await join();
    await pickup(a, 'west', 1); // B has not joined yet.
    const b = await join();
    assert.notEqual(a.view.self.id, b.view.self.id);
    assert.equal(b.view.players.find((p) => p.id === a.view.self.id).carryValue, 1);
    assert.ok((await state(a)).players.some((p) => p.id === b.view.self.id));
    assert.equal((await call(a, 'state?unexpected=1')).status, 400, 'query must reach world validation');
    await bank(a, 1);
    assert.equal(patch(await state(b), 'east').boostUntil, patch(a.view, 'east').boostUntil);
    assert.ok(patch(b.view, 'east').boostUntil > b.view.serverTime);
    await pickup(b, 'east', 2);
    await bank(b, 2);
    assert.equal(patch(await state(a), 'west').boostUntil, patch(b.view, 'west').boostUntil);
    assert.ok(patch(a.view, 'west').boostUntil > a.view.serverTime);
    await pickup(a, 'west', 2);

    const before = a.view;
    await a.context.setOffline(true);
    const reachable = await a.page.evaluate(async () => {
      try { await fetch('/api/play/state'); return true; } catch { return false; }
    });
    assert.equal(reachable, false);
    now += 16_000;
    assert.deepEqual((await state(b)).players.map((p) => p.id), [b.view.self.id]);
    handler = newHandler();
    await a.context.setOffline(false);
    await a.page.close();
    a.page = await open(a.context);
    assert.deepEqual((await state(a)).self, before.self);
    assert.deepEqual(avatar(a.view), avatar(before));
    assert.deepEqual((await state(b)).players.map((p) => p.id).sort(), [a.view.self.id, b.view.self.id].sort());

    loseBankFor = a.view.self.id;
    let lost;
    for (let i = 0; i < 24; i++) {
      const result = await step(a, GEOMETRY.lantern);
      if (result.status === 503) {
        assert.deepEqual(result.data, { error: 'temporarily_unavailable' });
        lost = result.command;
        break;
      }
      assert.equal(result.status, 200);
      assert.equal(a.view.self.bankedLight, 1);
    }
    assert.ok(lost, 'the fixture must lose the acknowledgment for the committed bank');
    handler = newHandler();
    const settled = await state(a);
    assert.equal(settled.self.lastSeq, lost.seq);
    assert.equal(settled.self.bankedLight, 3);
    assert.equal(avatar(settled).carryValue, 0);
    assert.equal((await call(a, 'input', lost)).status, 200);
    assert.equal(a.view.revision, settled.revision);
    assert.equal(a.view.self.bankedLight, 3);
    assert.equal((await state(b)).self.bankedLight, 2);
    console.log('PASS: loopback HTTPS Chromium release transport: mid-play guest, reciprocal +2, isolated cookies, origin/query checks, offline resume, ambiguous-bank idempotency.');
  } finally {
    try { if (browser) await browser.close(); } finally {
      const closed = once(server, 'close');
      server.close();
      await closed;
    }
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
