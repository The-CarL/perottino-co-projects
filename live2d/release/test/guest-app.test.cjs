'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createMemoryStore } = require('../../world/store.cjs');
const { createGuestApplication, createDeployedGuestApplication } = require('../guest-app.cjs');

const canonicalOrigin = 'https://lantern.example.test';
const assets = async () => ({ statusCode: 404, body: '' });

test('the actual v2 guest application preserves private sessions and resumes after handler replacement', async () => {
  let now = Date.UTC(2026, 0, 1);
  const options = { canonicalOrigin, assets, store: createMemoryStore(), clock: () => now };
  let app = createGuestApplication(options);
  const sessionA = {};
  const sessionB = {};

  const request = async (session, method, rawPath, { body, query = '', origin, fetchSite } = {}) => {
    const result = await app({
      version: '2.0',
      rawPath,
      rawQueryString: query,
      requestContext: { http: { method } },
      headers: {
        ...(origin ? { origin } : {}),
        ...(fetchSite ? { 'sec-fetch-site': fetchSite } : {}),
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      cookies: session.cookie ? [session.cookie] : [],
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    assert.match(result.headers['cache-control'], /\bprivate, no-store\b/);
    if (result.cookies) {
      assert.equal(result.cookies.length, 1);
      const [value] = result.cookies;
      assert.equal(/^__Host-lantern-guest=[^;]+; Path=\/; Max-Age=3600; Secure; HttpOnly; SameSite=Strict$/.test(value), true);
      session.cookie = value.split(';')[0];
      assert.equal(result.body.includes(session.cookie.split('=')[1]), false);
    }
    return { status: result.statusCode, data: JSON.parse(result.body) };
  };

  const join = (session, body) => request(session, 'POST', '/api/play/join', { body, origin: canonicalOrigin });
  const state = (session, query = '') => request(session, 'GET', '/api/play/state', { query });
  assert.deepEqual(await state({}), { status: 401, data: { error: 'session_required' } });
  assert.equal((await request({}, 'POST', '/api/play/join', { origin: 'https://other.example.test' })).status, 403);
  assert.equal((await request({}, 'POST', '/api/play/join', { origin: canonicalOrigin, fetchSite: 'cross-site' })).status, 403);
  assert.equal((await request({}, 'GET', '/account')).status, 404);
  const a = await join(sessionA);
  assert.equal(a.status, 200);
  assert.equal((await state(sessionA)).status, 200);
  const b = await join(sessionB, {});
  assert.equal(b.status, 200);
  assert.notEqual(a.data.self.id, b.data.self.id);
  assert.equal(sessionA.cookie === sessionB.cookie, false);
  assert.equal((await state(sessionB, `since=${b.data.revision}`)).status, 200);
  const both = await state(sessionA);
  assert.equal(both.status, 200);
  assert.deepEqual(new Set(both.data.players.map(player => player.id)), new Set([a.data.self.id, b.data.self.id]));
  assert.equal((await state(sessionA, 'since=bad')).status, 400);

  now += 16_000;
  assert.deepEqual((await state(sessionB)).data.players.map(player => player.id), [b.data.self.id]);
  app = createGuestApplication(options);
  const resumed = await state(sessionA);
  assert.equal(resumed.status, 200);
  assert.deepEqual(resumed.data.self, a.data.self);
  assert.equal(resumed.data.players.filter(player => player.id === a.data.self.id).length, 1);
});

test('deployed guest app rejects missing DynamoDB configuration rather than substituting memory', () => {
  assert.throws(() => createDeployedGuestApplication({ assets, environment: { LANTERN_PLAY_ORIGIN: canonicalOrigin } }));
});
