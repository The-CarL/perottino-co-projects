'use strict';

// Synthetic browser contexts driving the actual dispatch/Stormglass API
// over loopback HTTPS. This does not exercise the client UI or DynamoDB.
const assert = require('node:assert/strict');
const { chromium } = require('/app/node_modules/playwright-core');
const { createGuestApplication } = require('../../release/guest-app.cjs');
const { listenLoopback } = require('../../release/loopback.cjs');
const { makeLocalTls } = require('../../test-support/local-tls.cjs');
const { createMemoryStore } = require('../../world/store.cjs');

async function run() {
  let now = 1_800_000_000_000;
  let handler;
  let dropInput = false;
  const server = await listenLoopback(async event => {
    const result = await handler(event);
    if (dropInput && event.rawPath === '/api/play/input') {
      dropInput = false;
      assert.equal(result.statusCode, 200);
      assert.equal(JSON.parse(result.body).inputResult, 'committed');
      return { statusCode: 503, headers: { 'cache-control': 'private, no-store' }, body: '{"error":"temporarily_unavailable"}' };
    }
    return result;
  }, 0, await makeLocalTls());
  const origin = `https://127.0.0.1:${server.address().port}`;
  handler = createGuestApplication({
    canonicalOrigin: origin, clock: () => now, game: 'stormglass', store: createMemoryStore(),
    assets: async ({ rawPath }) => rawPath === '/' ? {
      statusCode: 200, headers: { 'content-type': 'text/html' }, body: '<!doctype html><title>Wire fixture</title>',
    } : { statusCode: 404, body: '' },
  });
  let browser;
  try {
    browser = await chromium.launch({ executablePath: '/usr/bin/chromium-headless-shell' });
    const ctxA = await browser.newContext({ ignoreHTTPSErrors: true });
    const ctxB = await browser.newContext({ ignoreHTTPSErrors: true });
    const a = await ctxA.newPage();
    const b = await ctxB.newPage();
    await Promise.all([a.goto(origin), b.goto(origin)]);
    const fetchPlay = (page, route, body) => page.evaluate(async ({ route, body }) => {
      const response = await fetch(`/api/play/${route}`, body ? {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      } : {});
      return { status: response.status, body: await response.json(), cache: response.headers.get('cache-control') };
    }, { route, body });
    const okay = async (...args) => {
      const response = await fetchPlay(...args);
      assert.equal(response.status, 200);
      assert.match(response.cache, /\bno-store\b/);
      return response.body;
    };
    const state = page => okay(page, 'state?since=0');
    const joinA = await okay(a, 'join', {});
    assert.equal((await fetchPlay(b, 'state')).status, 401);
    assert.deepEqual((await state(a)).players.map(p => p.id), [joinA.self.id]);
    const joinB = await okay(b, 'join', {});
    assert.notEqual(joinA.self.id, joinB.self.id);
    assert.equal((await state(a)).players.length, 1, 'do not publish join without cookie proof');
    await state(b);
    assert.equal((await state(a)).players.length, 2);
    assert.deepEqual(Object.keys((await state(a)).players.find(p => p.id === joinB.self.id)), ['id', 'label', 'x', 'y']);
    for (const [ctx, page] of [[ctxA, a], [ctxB, b]]) {
      const [cookie] = await ctx.cookies();
      assert.equal(cookie.name, '__Host-lantern-guest');
      assert.equal(cookie.secure && cookie.httpOnly && cookie.sameSite === 'Strict', true);
      assert.equal(await page.evaluate(() => document.cookie), '');
    }

    async function walk(page, view, target, done) {
      const point = snapshot => snapshot.players.find(p => p.id === snapshot.self.id);
      const close = snapshot => Math.hypot(point(snapshot).x - target.x, point(snapshot).y - target.y) < 0.001;
      done ??= close;
      for (let i = 0; i < 16 && !done(view); i++) {
        assert.equal(close(view), false, 'reached target without the expected transition');
        const { x, y } = point(view);
        const divisor = Math.max(49, Math.hypot(target.x - x, target.y - y));
        now += 200;
        view = await okay(page, 'input', {
          seq: view.self.lastSeq + 1, dx: (target.x - x) / divisor, dy: (target.y - y) / divisor,
        });
      }
      assert.ok(done(view), 'bounded movement did not reach target');
      return view;
    }
    const pickup = (page, view) => walk(page, view, view.self.personalSpark, s => s.self.carrying);
    const west = await walk(a, await pickup(a, await state(a)), { x: 146, y: 344 }, s => !s.self.carrying);
    assert.equal(west.self.bankedLight, 1);
    const offerB = await state(b);
    assert.equal(offerB.self.bankedLight, 0);
    assert.equal(offerB.self.peerOpportunity.mastId, 'north');
    assert.ok(offerB.self.peerOpportunity.expiresAt - offerB.serverTime >= 10_000);
    const north = await walk(b, await pickup(b, offerB), { x: 300, y: 107 }, s => !s.self.carrying);
    assert.equal(north.self.bankedLight, 2);
    assert.equal(north.self.lastAction.points, 2);
    const offerA = await state(a);
    assert.equal(offerA.self.bankedLight, 1);
    assert.equal(offerA.self.peerOpportunity.mastId, 'east');
    assert.ok(offerA.self.peerOpportunity.expiresAt - offerA.serverTime >= 10_000);

    // Set up contact just outside east, then omit the committed bank response.
    const view = await walk(a, await pickup(a, offerA), { x: 424, y: 359 });
    assert.equal(view.self.carrying, true);
    now += 200;
    dropInput = true;
    const uncertainSeq = view.self.lastSeq + 1;
    assert.equal((await fetchPlay(a, 'input', { seq: uncertainSeq, dx: 1, dy: 0 })).status, 503);
    await a.close();
    now += 16_000;
    const onlyB = await state(b);
    assert.deepEqual(onlyB.players.map(p => p.id), [joinB.self.id]);
    const aAgain = await ctxA.newPage();
    await aAgain.goto(origin);
    const resumed = await state(aAgain);
    assert.equal(resumed.self.id, joinA.self.id);
    assert.equal(resumed.self.carrying, false);
    assert.equal(resumed.self.bankedLight, 3);
    assert.deepEqual(resumed.self.lastAction, { seq: uncertainSeq, type: 'bank', mastId: 'east', points: 2 });
    assert.equal(resumed.self.lastSeq, uncertainSeq);
    assert.equal((await state(b)).players.length, 2);
    assert.equal((await aAgain.request.get(`${origin}/auth/callback`)).status(), 404);
    console.log('Stormglass browser wire: two contexts, private Secure/HttpOnly cookies, reciprocal +2 with >=10s on each first GET, no ghost, presence expiry, and committed bank recovered by same-cookie GET without replay; accounts unavailable.');
  } finally {
    try {
      if (browser) await browser.close();
    } finally {
      await new Promise(resolve => server.close(resolve));
    }
  }
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
