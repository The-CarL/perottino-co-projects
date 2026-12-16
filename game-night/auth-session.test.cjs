'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readAuthConfig } = require('./auth-flow.cjs');
const { authService } = require('./auth-session.cjs');

const config = readAuthConfig({ ClientId: 'demo', LoginOrigin: 'https://login.example', Issuer: 'https://issuer.example/pool',
  CallbackUrl: 'https://game.example/auth/callback', LogoutUrl: 'https://game.example/' });
const event = (path, cookies = [], query = '', method = 'GET', origin = config.appOrigin) => ({ rawPath: path,
  cookies, rawQueryString: query, requestContext: { http: { method } }, headers: { origin } });
const cookiePair = value => value.split(';')[0];
function fixture() {
  const rows = new Map();
  let time = 2000, exchanges = 0, broken = false;
  const store = {
    admit: async () => true,
    create: async (key, data) => { if (rows.has(key)) return false; rows.set(key, data); return true; },
    consume: async (key, state, time) => {
      const tx = rows.get(key);
      if (tx?.state !== state || !(tx.expires > time)) return null;
      rows.delete(key);
      return tx;
    },
    read: async key => rows.get(key), revoke: async key => rows.delete(key),
  };
  const instance = () => authService(config, store, { now: () => time, exchange: async () => {
    exchanges++;
    if (broken) throw new Error('provider outage');
    return { issuer: config.issuer, subject: 'host-1' };
  } });
  return { instance, exchanges: () => exchanges, move: n => { time += n; }, fail: value => { broken = value; } };
}
async function login(run) {
  const start = await run(event('/auth/login'));
  assert.equal(start.statusCode, 303);
  const state = new URL(start.headers.location).searchParams.get('state');
  assert.match(start.cookies[0], /^__Host-signal-login=.*; Path=\/; Secure; HttpOnly; SameSite=Lax; Max-Age=600$/);
  return { jar: [cookiePair(start.cookies[0])], query: `state=${state}&code=fixture` };
}

test('only the initiating browser can finish, and concurrent callbacks exchange once', async () => {
  const f = fixture(), a = f.instance(), b = f.instance();
  const { jar, query } = await login(a);
  const other = await login(b);
  assert.equal((await b(event('/auth/callback', other.jar, query))).statusCode, 400);
  assert.equal(f.exchanges(), 0);
  const callback = event('/auth/callback', jar, query);
  const results = await Promise.all([a(callback), b(callback)]);
  assert.deepEqual(results.map(r => r.statusCode).sort(), [303, 400]);
  assert.equal(f.exchanges(), 1);
  const session = results.find(r => r.statusCode === 303).cookies[1];
  assert.match(session, /^__Host-signal-host=.*; Path=\/; Secure; HttpOnly; SameSite=Lax; Max-Age=28800$/);
  const host = [cookiePair(session)];
  assert.equal((await b(event('/auth/session', host))).statusCode, 204);
  assert.equal((await b.readIdentity(event('/api/create', host))).subject, 'host-1');
  assert.equal(await b.readIdentity(event('/api/create', [...host, ...host])), null);
  assert.equal((await b(event('/auth/session'))).statusCode, 401);
  assert.equal((await a(event('/auth/logout', host, '', 'POST', 'https://other.example'))).statusCode, 403);
  assert.equal((await b(event('/auth/session', host))).statusCode, 204);
  const logout = await a(event('/auth/logout', host, '', 'POST'));
  assert.equal(logout.statusCode, 303);
  assert.equal(new URL(logout.headers.location).searchParams.get('logout_uri'), config.logoutUrl);
  assert.match(logout.cookies[1], /Max-Age=0$/);
  assert.equal((await b(event('/auth/session', host))).statusCode, 401);
  assert.equal(await b.readIdentity(event('/api/create', host)), null);
});

test('browser logout returns a non-cacheable managed logout destination and clears the session', async () => {
  const run = fixture().instance();
  const { jar, query } = await login(run);
  const callback = await run(event('/auth/callback', jar, query));
  const host = [cookiePair(callback.cookies[1])];
  const request = event('/auth/logout', host, '', 'POST');
  request.headers.accept = 'application/json';
  const response = await run(request);
  assert.equal(response.statusCode, 200);
  assert.equal(response.headers['cache-control'], 'no-store');
  const target = new URL(JSON.parse(response.body).logout);
  assert.equal(target.origin, config.loginOrigin);
  assert.equal(target.pathname, '/logout');
  assert.ok(response.cookies.every(value => value.endsWith('Max-Age=0')));
  assert.equal((await run(event('/auth/session', host))).statusCode, 401);
});

test('expiry, provider cancellation and an exchange failure do not allow replay; fresh sign-in recovers', async () => {
  const f = fixture(), run = f.instance();
  let attempt = await login(run);
  f.move(600);
  assert.equal((await run(event('/auth/callback', attempt.jar, attempt.query))).statusCode, 400);
  attempt = await login(run);
  assert.equal((await run(event('/auth/callback', attempt.jar, attempt.query+'&error=access_denied'))).statusCode, 400);
  assert.equal((await run(event('/auth/callback', attempt.jar, attempt.query))).statusCode, 400);
  assert.equal(f.exchanges(), 0);
  f.fail(true);
  attempt = await login(run);
  const failed = event('/auth/callback', attempt.jar, attempt.query);
  assert.equal((await run(failed)).statusCode, 400);
  f.fail(false);
  assert.equal((await run(failed)).statusCode, 400);
  attempt = await login(run);
  const result = await run(event('/auth/callback', attempt.jar, attempt.query));
  assert.equal(result.statusCode, 303);
  assert.equal(f.exchanges(), 2);
  f.move(28800);
  assert.equal((await run(event('/auth/session', [cookiePair(result.cookies[1])]))).statusCode, 401);
});
