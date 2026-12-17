// Read-only/synthetic anonymous public smoke. No sign-up, email or account credentials.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ORIGIN, CALLBACK_PATH } from '../server/identity/product.js';
import { secret } from '../server/identity/oauth.js';

const optIn = process.env.FLUX_IDENTITY_SMOKE_PUBLIC === '1';
const auth = JSON.parse(readFileSync(new URL('../identity-ops/product-output.json', import.meta.url))).customerAuth;
const request = (path, init = {}) => fetch(new URL(path, ORIGIN), { signal: AbortSignal.timeout(6000), redirect: 'manual', ...init });
const post = (path, origin, cookie) => request(path, {
  method: 'POST', headers: { 'content-type': 'application/json', origin, ...(cookie ? { cookie } : {}) }, body: '{}',
});
const sessionCookieRemoval = cookie => cookie.startsWith('__Host-flux-id=; ') && cookie.includes('Max-Age=0');

test('deployed public identity: guest, hosted entry, callback cancellation/replay, logout and origin gates', { skip: !optIn }, async () => {
  const expected = process.env.FLUX_PUBLIC_RELEASE_SHA;
  assert.ok(/^[0-9a-f]{40}$/.test(expected || ''), 'Pin the observed ECS release SHA');
  const health = await request('/healthz');
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { ok: true, version: expected });
  const page = await request('/');
  assert.equal(page.status, 200);
  assert.ok((page.headers.get('content-type') || '').startsWith('text/html'));
  await page.arrayBuffer();
  const status = await request('/api/session');
  assert.equal(status.status, 200);
  assert.equal(status.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await status.json(), { session: null });
  assert.equal((await request('/api/admin')).status, 403);
  assert.equal((await post('/api/config', ORIGIN)).status, 403);
  assert.equal((await post('/api/profile', ORIGIN)).status, 401);
  assert.equal((await post('/api/profile', 'https://elsewhere.example.invalid')).status, 403);
  assert.equal((await post('/api/auth/logout', 'https://elsewhere.example.invalid')).status, 403);
  assert.equal((await request(CALLBACK_PATH)).headers.get('location'), '/?account=expired');

  for (const [intent, providerPath] of [['login', '/oauth2/authorize'], ['signup', '/signup'], ['recovery', '/forgotPassword']]) {
    const tx = await request(`/api/auth/${intent}`, { headers: { 'sec-fetch-site': 'same-origin' } });
    assert.equal(tx.status, 303);
    assert.equal(tx.headers.get('cache-control'), 'no-store');
    assert.equal(tx.headers.get('referrer-policy'), 'no-referrer');
    const txCookie = tx.headers.getSetCookie()[0];
    assert.ok(/^__Host-flux-oauth=[\w-]{43}; Path=\/; Max-Age=600; SameSite=Lax; Secure; HttpOnly$/.test(txCookie), 'Opaque secure transaction cookie');
    const cookie = txCookie.split(';')[0];
    const provider = new URL(tx.headers.get('location'));
    assert.equal(provider.origin, auth.LoginOrigin);
    assert.equal(provider.pathname, providerPath);
    assert.equal(provider.searchParams.get('client_id'), auth.ClientId);
    assert.equal(provider.searchParams.get('redirect_uri'), auth.CallbackUrl);
    assert.equal(provider.searchParams.get('code_challenge_method'), 'S256');
    for (const key of ['state', 'nonce', 'code_challenge']) assert.ok(/^[\w-]{43}$/.test(provider.searchParams.get(key)), `Opaque ${key}`);
    if (intent === 'login') {
      const invalid = await request(`${CALLBACK_PATH}?error=access_denied&state=${secret()}`, { headers: { cookie } });
      assert.equal(invalid.headers.get('location'), '/?account=expired');
      assert.ok(!invalid.headers.has('set-cookie'), 'Mismatched callback did not clear the in-flight transaction');
      const callback = `${CALLBACK_PATH}?error=access_denied&state=${provider.searchParams.get('state')}`;
      const canceled = await request(callback, { headers: { cookie } });
      assert.equal(canceled.status, 303);
      assert.equal(canceled.headers.get('location'), '/?account=error');
      assert.ok(canceled.headers.getSetCookie().some(value => value.startsWith('__Host-flux-oauth=; ') && value.includes('Max-Age=0')));
      const replay = await request(callback, { headers: { cookie } });
      assert.equal(replay.headers.get('location'), '/?account=expired');
    } else {
      const logout = await post('/api/auth/logout', ORIGIN, cookie);
      assert.equal(logout.status, 200);
      assert.ok(logout.headers.getSetCookie().some(sessionCookieRemoval));
      const destination = new URL((await logout.json()).logoutUrl);
      assert.equal(destination.origin, auth.LoginOrigin);
      assert.equal(destination.pathname, '/logout');
      assert.equal(destination.searchParams.get('logout_uri'), auth.LogoutUrl);
    }
  }
});
