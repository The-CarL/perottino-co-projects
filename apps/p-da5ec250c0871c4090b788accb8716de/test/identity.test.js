import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createIdentity, createIdentityService } from '../server/identity/index.js';
import { createOAuth, digest, secret, principal } from '../server/identity/oauth.js';
import { ORIGIN, parseCustomerAuth } from '../server/identity/product.js';
import { nextProgression, presentProfile } from '../server/identity/profile.js';

const outputs = JSON.parse(readFileSync(new URL('../identity-ops/product-output.json', import.meta.url))).customerAuth;
const fixture = { sub: 'pilot-1', email: 'test-a@example.invalid', email_verified: true, iss: outputs.Issuer };
function memoryStore() {
  const rows = new Map();
  let config = null, world = null;
  return {
    rows, async put(k, v) { rows.set(k, v); }, async get(k) { return rows.get(k); },
    async remove(k) { const value = rows.get(k); rows.delete(k); return value; },
    async updateProfile(k, patch) { const value = { ...rows.get(k), ...patch }; rows.set(k, value); return value; },
    async record(k, delta) { const p = rows.get(k); rows.set(k, { ...p, progression: nextProgression(p?.progression, delta) }); },
    async loadConfig() { return config; }, async saveConfig(v) { config = v; },
    async loadWorld() { return world; }, async saveWorld(v) { world = v; },
  };
}
async function call(service, url, { method = 'GET', cookie, origin = ORIGIN, site = 'same-origin', body = {} } = {}) {
  const req = { url, method, headers: { cookie, origin, 'sec-fetch-site': site } };
  const headers = {};
  const res = {
    setHeader(key, value) { headers[key.toLowerCase()] = value; },
    writeHead(status, newHeaders = {}) { this.status = status; for (const [k, v] of Object.entries(newHeaders)) this.setHeader(k, v); },
    end(data) { this.body = data ? JSON.parse(data) : null; },
  };
  return { handled: await service.request(req, res, body), status: res.status, headers, body: res.body };
}
const firstCookie = (response, n = 0) => response.headers['set-cookie'][n].split(';')[0];
const callbackAt = (state, code = 'fixture-code') => `/auth/callback?state=${state}&code=${code}`;
function setup(adminEmail = 'different@example.invalid') {
  const store = memoryStore();
  let verifyToken, received = 0, clock = 1_000_000_000_000;
  const oauth = createOAuth(outputs, {
    fetcher: async (url, req) => {
      received++;
      assert.equal(url.href, `${outputs.LoginOrigin}/oauth2/token`);
      assert.equal(req.method, 'POST');
      assert.equal(req.redirect, 'error');
      assert.equal(req.body.get('grant_type'), 'authorization_code');
      assert.equal(req.body.get('client_id'), outputs.ClientId);
      assert.equal(req.body.get('redirect_uri'), outputs.CallbackUrl);
      assert.equal(req.body.get('code'), 'fixture-code');
      assert.equal(req.body.get('code_verifier').length, 43);
      return Response.json({ id_token: 'fixture-token' });
    }, verifier: { async verify(token) { assert.equal(token, 'fixture-token'); return verifyToken; } },
  });
  const service = createIdentityService({ store, oauth, adminEmail, now: () => clock });
  async function start(path = '/api/auth/login', claims = fixture) {
    const response = await call(service, path);
    const next = new URL(response.headers.location);
    verifyToken = { nonce: next.searchParams.get('nonce'), ...claims };
    return { response, next, cookie: firstCookie(response), state: next.searchParams.get('state') };
  }
  async function login(claims, opts = {}) {
    const tx = await start(undefined, claims);
    return call(service, callbackAt(tx.state), { site: 'cross-site', cookie: tx.cookie, ...opts });
  }
  return { start, login, store, service, count: () => received, advance: ms => { clock += ms; } };
}

test('product rejects unpinned redirects and wrong login region; no Host-derived destination', () => {
  assert.ok(parseCustomerAuth(outputs).poolId);
  assert.throws(() => parseCustomerAuth({ ...outputs, CallbackUrl: `${ORIGIN}/fake` }));
  assert.throws(() => parseCustomerAuth({ ...outputs, LoginOrigin: outputs.LoginOrigin.replace('us-east-1', 'us-west-2') }));
  assert.throws(() => parseCustomerAuth({ ...outputs, ClientSecret: 'unexpected' }));
});

test('login, hosted signup and recovery start separate no-store PKCE transactions', async () => {
  const { start, service, store } = setup();
  const seen = new Set();
  for (const [action, hosted] of [['login', '/oauth2/authorize'], ['signup', '/signup'], ['recovery', '/forgotPassword']]) {
    const tx = await start(`/api/auth/${action}`);
    const { next, response, state } = tx;
    assert.equal(response.status, 303);
    assert.equal(response.headers['cache-control'], 'no-store');
    assert.match(response.headers['set-cookie'][0], /^__Host-flux-oauth=.*; Path=\/; Max-Age=600; SameSite=Lax; Secure; HttpOnly$/);
    assert.equal(next.origin, outputs.LoginOrigin);
    assert.equal(next.pathname, hosted);
    assert.equal(next.searchParams.get('redirect_uri'), outputs.CallbackUrl);
    assert.equal(next.searchParams.get('code_challenge_method'), 'S256');
    assert.equal(next.searchParams.get('response_type'), 'code');
    const row = store.rows.get(`oauth#${digest(tx.cookie.split('=')[1])}`);
    assert.equal(digest(row.verifier), next.searchParams.get('code_challenge'));
    assert.equal(row.stateDigest, digest(state));
    assert.equal(row.nonce, next.searchParams.get('nonce'));
    for (const unique of [tx.cookie, state, row.nonce, row.verifier]) {
      assert.ok(!seen.has(unique)); seen.add(unique);
    }
  }
  assert.equal((await call(service, '/api/auth/login', { site: 'cross-site' })).headers.location, '/?account=error');
});

test('callback consumes state once and rejects wrong state, invalid nonce, unverified email, replay and expiry', async () => {
  const { start, login, service, count, advance } = setup();
  const { cookie, state } = await start();
  const bad = await call(service, callbackAt(secret()), { cookie });
  assert.equal(bad.headers.location, '/?account=expired');
  assert.equal(bad.headers['set-cookie'], undefined);
  assert.equal(count(), 0);
  const [a, b] = await Promise.all([1, 2].map(() => call(service, callbackAt(state), { cookie })));
  assert.deepEqual([a.headers.location, b.headers.location].sort(), ['/', '/?account=expired']);
  assert.equal(count(), 1);
  for (const claims of [{ ...fixture, email_verified: false }, { ...fixture, email_verified: 'true' },
    { ...fixture, nonce: secret() }, { ...fixture, iss: 'https://wrong.example.invalid' }]) {
    assert.equal((await login(claims)).headers.location, '/?account=error');
  }
  const expired = await start();
  const before = count();
  advance(601_000);
  assert.equal((await call(service, callbackAt(expired.state), { cookie: expired.cookie })).headers.location, '/?account=expired');
  assert.equal(count(), before);
});

test('accounts isolate profiles and server progression across service and process lifetimes; logout invalidates stored cookie', async () => {
  const { start, service, login, store } = setup();
  const result = await login();
  const a = firstCookie(result, 1);
  const old = await service.session({ headers: { cookie: a } });
  assert.match(result.headers['set-cookie'][1], /^__Host-flux-id=.*; Path=\/; Max-Age=604800; SameSite=Lax; Secure; HttpOnly$/);
  assert.equal(old.admin, false);
  assert.ok(old.sub);
  assert.deepEqual((await call(service, '/api/session', { cookie: a })).body, { session: { admin: false, profile: old.profile } });
  const other = firstCookie(await login({ ...fixture, sub: 'pilot-2', email: 'test-b@example.invalid' }), 1);
  const args = { method: 'POST', cookie: a, body: { name: ' Ångström   8 ', color: '#FF784A', preferences: { sound: false, shake: true } } };
  assert.equal((await call(service, '/api/profile', { ...args, origin: 'https://other.example.invalid' })).status, 403);
  assert.equal((await call(service, '/api/profile', { ...args, cookie: '' })).status, 401);
  for (const body of [{ sub: 'pilot-2' }, { admin: true }, { progression: { kills: 99 } },
    { preferences: { shake: false } }, { name: '<img>' }, { name: 'x'.repeat(21) }, { color: '#333333' }]) {
    assert.equal((await call(service, '/api/profile', { ...args, body })).status, 400);
  }
  const updated = await call(service, '/api/profile', args);
  assert.equal(updated.body.profile.name, 'Ångström 8');
  assert.equal(updated.body.profile.color, '#ff784a');
  await service.record(old.sub, { kills: 10, deaths: 2, bestStreak: 5, seconds: 605 });
  await service.record(old.sub, { kills: 2, deaths: 1, bestStreak: 2, seconds: 1 });
  assert.equal((await call(service, '/api/session', { cookie: other })).body.session.profile.progression.kills, 0);
  const restarted = createIdentityService({ store, oauth: createOAuth(outputs), now: () => 1_000_000_000_001 });
  const resumed = await restarted.session({ headers: { cookie: a } });
  assert.deepEqual(resumed.profile.progression, { kills: 12, deaths: 3, bestStreak: 5, seconds: 606 });
  assert.deepEqual(resumed.profile.achievements, ['first-tag', 'ten-tags', 'hot-streak', 'canyon-regular']);
  assert.deepEqual(resumed.profile.preferences, { sound: false, shake: true });
  assert.equal((await call(service, '/api/auth/logout', { method: 'POST', cookie: a, origin: 'https://other.example.invalid' })).status, 403);
  const transaction = await start();
  const loggedOut = await call(service, '/api/auth/logout', { method: 'POST', cookie: `${a}; ${transaction.cookie}` });
  assert.equal(loggedOut.status, 200);
  assert.equal(new URL(loggedOut.body.logoutUrl).origin, outputs.LoginOrigin);
  assert.equal(new URL(loggedOut.body.logoutUrl).searchParams.get('logout_uri'), outputs.LogoutUrl);
  assert.equal((await call(service, callbackAt(transaction.state), { cookie: transaction.cookie })).headers.location, '/?account=expired');
  assert.equal(await service.session({ headers: { cookie: a } }), null);
  assert.notEqual(await service.session({ headers: { cookie: other } }), null);
  assert.ok(!JSON.stringify([...store.rows]).includes('@example.invalid'));
  assert.ok(!JSON.stringify([...store.rows]).includes(a.split('=')[1]));
});

test('only exact-case-normalized verified email confers admin, rotation invalidates retained markers', async () => {
  const { login, service, store } = setup('test-a@example.invalid');
  const cookie = firstCookie(await login({ ...fixture, email: 'TEST-A@example.invalid' }), 1);
  assert.equal((await call(service, '/api/session', { cookie })).body.session.admin, true);
  const rotated = createIdentityService({ store, oauth: createOAuth(outputs), adminEmail: 'rotated@example.invalid', now: () => 1_000_000_000_000 });
  assert.equal((await call(rotated, '/api/session', { cookie })).body.session.admin, false);
  const nonce = secret();
  assert.equal(principal({ ...fixture, nonce, email: 'test-a+alias@example.invalid' }, nonce, outputs.Issuer, digest(fixture.email)).adminDigest, undefined);
  assert.equal(principal({ ...fixture, nonce, email_verified: false }, nonce, outputs.Issuer, digest(fixture.email)), null);
  assert.equal(presentProfile({}, digest('pilot')).preferences.shake, true);
});

test('session expiry enforced synchronously; guest mode cannot write or silently start in production', async () => {
  const { login, service, advance } = setup();
  const cookie = firstCookie(await login(), 1);
  advance(8 * 24 * 60 * 60_000);
  assert.equal((await call(service, '/api/session', { cookie })).body.session, null);
  const prev = process.env.NODE_ENV;
  try {
    process.env.NODE_ENV = 'production';
    await assert.rejects(createIdentity(), /Identity configuration required/);
  } finally {
    if (prev === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = prev;
  }
  const guest = createIdentityService();
  assert.equal((await call(guest, '/api/profile', { method: 'POST', body: { name: 'Guest' } })).status, 401);
  assert.equal((await call(guest, '/api/session')).body.session, null);
  assert.equal((await call(guest, '/api/auth/recovery')).headers.location, '/?account=error');
  assert.equal((await call(guest, '/api/admin')).handled, false);
  assert.equal((await call(guest, '/api/auth/logout')).status, 405);
  assert.equal(await guest.loadConfig(), null);
  assert.equal(await guest.loadWorld(), null);
});
