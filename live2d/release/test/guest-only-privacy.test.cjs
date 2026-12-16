'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createGuestApplication } = require('../guest-app.cjs');
const { createMemoryStore } = require('../../world/store.cjs');

const origin = 'https://game.example.test';
const functionHost = 'guest-function.example.test';
const guestName = '__Host-lantern-guest';
const accountToken = 'synthetic-account-cookie-marker';
const bearerToken = 'synthetic-account-bearer-marker';
const accountId = 'synthetic-account-id-marker';
const callbackCode = 'synthetic-callback-code-marker';
const accountName = '__Host-lantern-account';
const accountCookie = `${accountName}=${accountToken}`;
const accountHeaders = { authorization: `Bearer ${bearerToken}`, 'x-account-id': accountId };
const input = { seq: 1, dx: 1, dy: 0 };
const joinPath = '/api/play/join';
const statePath = '/api/play/state';
const inputPath = '/api/play/input';

function v2(method, rawPath, { cookies, headers, body, query = '' } = {}) {
  return {
    version: '2.0',
    routeKey: '$default',
    rawPath,
    rawQueryString: query,
    headers: { host: functionHost, ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
    requestContext: { domainName: functionHost, http: { method, path: rawPath, protocol: 'HTTP/1.1' } },
    isBase64Encoded: false,
    ...(cookies !== undefined ? { cookies } : {}),
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  };
}

function lane() {
  let now = Date.UTC(2026, 0, 1);
  const assetCalls = [];
  const handler = createGuestApplication({
    canonicalOrigin: origin,
    store: createMemoryStore(),
    clock: () => now,
    // Deliberately permissive: a disabled account surface must stop at the
    // dispatcher, not rely on the downstream static map returning 404.
    assets: async event => {
      assetCalls.push([event.requestContext.http.method, event.rawPath]);
      return {
        statusCode: 200,
        body: 'public asset fixture',
        headers: {
          'Cache-Control': 'public, max-age=600',
          ETag: '"fixture"',
          'Set-Cookie': accountCookie,
          Authorization: accountHeaders.authorization,
          'Access-Control-Allow-Origin': '*',
        },
        cookies: [accountCookie],
      };
    },
  });
  return { handler, assetCalls, advance: ms => { now += ms; } };
}

function check(response, status, { label, secrets = [], issueGuest = false } = {}) {
  assert.equal(response.statusCode, status, label);
  const headers = Object.entries(response.headers).map(([key, value]) => [key.toLowerCase(), value]);
  const cacheControls = headers.filter(([key]) => key === 'cache-control');
  assert.equal(cacheControls.length, 1, `${label}: expected one Cache-Control header`);
  const directives = cacheControls[0][1].toLowerCase().split(',').map(value => value.trim());
  assert.ok(directives.includes('private') && directives.includes('no-store'), `${label}: cache policy`);
  assert.ok(!directives.includes('public'), `${label}: public cache directive`);
  const forbiddenHeader =
    /^(?:access-control-|set-cookie$|authorization$|www-authenticate$|etag$|last-modified$|surrogate-control$|cdn-cache-control$)/;
  assert.ok(headers.every(([key]) => !forbiddenHeader.test(key)), `${label}: unexpected credential, CORS or cache header`);
  const cookies = response.cookies ?? [];
  assert.equal(cookies.length, issueGuest ? 1 : 0, `${label}: issued cookie count`);
  const publicResponse = JSON.stringify([response.headers, response.body]);
  const markers = [accountToken, bearerToken, accountId, callbackCode, ...secrets];
  assert.ok(markers.every(secret => !publicResponse.includes(secret) &&
    cookies.every(cookie => !cookie.includes(secret))), `${label}: credential or callback data leaked`);
  if (!issueGuest) return;
  const pair = cookies[0].split(';')[0];
  const token = pair.slice(guestName.length + 1);
  assert.ok(pair.startsWith(`${guestName}=`) && /^[A-Za-z0-9_-]{43}$/.test(token),
    `${label}: expected only an opaque guest cookie`);
  assert.ok(!publicResponse.includes(token), `${label}: guest token outside the cookie envelope`);
  return { pair, token, self: JSON.parse(response.body).self };
}

async function join(handler, { headers, ...options } = {}, secrets = []) {
  const response = await handler(v2('POST', joinPath, { ...options, headers: { origin, ...headers } }));
  return check(response, 200, { label: 'guest join', secrets, issueGuest: true });
}

test('the same state URL stays guest-specific with account credentials and cache validators present', async () => {
  const { handler, assetCalls, advance } = lane();
  const a = await join(handler);
  const b = await join(handler, { headers: accountHeaders, cookies: [accountCookie] }, [a.token]);
  assert.notEqual(a.self.id, b.self.id);

  const get = (cookies, headers = accountHeaders) => handler(v2('GET', statePath, {
    query: 'since=0',
    cookies,
    headers: {
      ...headers,
      'if-none-match': '*',
      'if-modified-since': 'Tue, 01 Jan 2030 00:00:00 GMT',
    },
  }));
  const secrets = [a.token, b.token];
  for (const guest of [a, b, a]) {
    const response = await get([accountCookie, guest.pair]);
    check(response, 200, { label: 'credentialed state', secrets });
    assert.deepEqual(JSON.parse(response.body).self, guest.self);
  }

  // A valid guest token in an account cookie or Authorization is not guest
  // authentication, even immediately after a successful personalized read.
  for (const [label, response] of [
    ['account-only state', await get([`${accountName}=${a.token}`])],
    ['anonymous state', await get(undefined, {})],
  ]) {
    check(response, 401, { label, secrets });
    assert.deepEqual(JSON.parse(response.body), { error: 'session_required' });
  }
  advance(200);
  const accountWrite = await handler(v2('POST', inputPath, {
    headers: { ...accountHeaders, authorization: `Bearer ${a.token}`, origin },
    cookies: [accountCookie],
    body: input,
  }));
  check(accountWrite, 401, { label: 'account-only input', secrets });
  assert.deepEqual(JSON.parse(accountWrite.body), { error: 'session_required' });
  const actualGuest = await get([a.pair]);
  check(actualGuest, 200, { label: 'guest after denied account input', secrets });
  assert.deepEqual(JSON.parse(actualGuest.body).self, a.self);
  assert.deepEqual(assetCalls, []);
});

test('exact Origin and method gates leave a live guest sequence untouched, then canonical input succeeds', async () => {
  const { handler, advance } = lane();
  const guest = await join(handler);
  const cookies = [guest.pair];
  const secrets = [guest.token];
  const state = () => handler(v2('GET', statePath, { cookies }));
  const before = await state(); // Admit the guest before checking for side effects.
  check(before, 200, { label: 'initial state', secrets });
  advance(200);

  for (const [label, headers] of [
    ['missing Origin on authenticated input', {}],
    ['conflicting case variants', { origin, Origin: 'https://other.example.test' }],
    ['combined repeated Origin', { origin: `${origin},${origin}` }],
    ['sibling origin despite canonical forwarded host', {
      origin: 'https://sibling.example.test', 'x-forwarded-host': new URL(origin).host,
    }],
    ['exact Origin but same-site provenance', { origin, 'sec-fetch-site': 'same-site' }],
  ]) {
    const response = await handler(v2('POST', inputPath, { cookies, headers, body: input }));
    check(response, 403, { label, secrets });
  }
  for (const [method, path, allow] of [
    ['GET', joinPath, 'POST'],
    ['HEAD', inputPath, 'POST'],
    ['OPTIONS', inputPath, 'POST'],
  ]) {
    const label = `${method} ${path}`;
    const response = await handler(v2(method, path, { cookies, headers: { origin } }));
    check(response, 405, { label, secrets });
    assert.equal(response.headers.allow, allow, label);
    if (method === 'HEAD') assert.equal(response.body, '', label);
  }
  const unchanged = await state();
  check(unchanged, 200, { label: 'state after denials', secrets });
  assert.equal(JSON.parse(unchanged.body).revision, JSON.parse(before.body).revision);
  assert.deepEqual(JSON.parse(unchanged.body).self, guest.self);

  const accepted = await handler(v2('POST', inputPath, {
    cookies, headers: { origin, 'sec-fetch-site': 'same-origin' }, body: input,
  }));
  check(accepted, 200, { label: 'canonical input on Function URL envelope', secrets });
  assert.equal(JSON.parse(accepted.body).self.lastSeq, input.seq);
});

test('ambiguous or malformed guest cookies cannot resume or silently join; a clean retry works', async () => {
  const { handler } = lane();
  const guest = await join(handler);
  const secrets = [guest.token];

  for (const [label, cookies] of [
    ['duplicate live guest cookie', [guest.pair, guest.pair]],
    ['live cookie with malformed duplicate', [guest.pair, guestName]],
    ['malformed guest value alongside account cookie', [accountCookie, `${guestName}=synthetic-invalid`]],
  ]) {
    for (const [method, path] of [['GET', statePath], ['POST', joinPath]]) {
      const response = await handler(v2(method, path, { cookies, headers: { ...accountHeaders, origin } }));
      check(response, 401, { label: `${label}: ${method}`, secrets });
      assert.deepEqual(JSON.parse(response.body), { error: 'session_ended' });
    }
  }
  const recovered = await handler(v2('POST', joinPath, { cookies: [guest.pair], headers: { origin } }));
  check(recovered, 200, { label: 'clean guest retry', secrets });
  assert.deepEqual(JSON.parse(recovered.body).self, guest.self);
});

test('credentialed asset reads are inert and account routes never fall through to assets', async () => {
  const { handler, assetCalls } = lane();
  const guest = await join(handler);
  const credentials = { cookies: [accountCookie, guest.pair], headers: { ...accountHeaders, origin } };
  const secrets = [guest.token];
  for (const method of ['GET', 'HEAD']) {
    const response = await handler(v2(method, '/style.css', credentials));
    check(response, 200, { label: `${method} asset`, secrets });
    assert.equal(response.body, method === 'HEAD' ? '' : 'public asset fixture');
  }
  for (const [method, path] of [
    ['GET', '/api/account/profile'],
    ['HEAD', '/Accounts/preferences'],
    ['GET', '/auth/callback'],
    ['POST', '/api/auth/logout'],
  ]) {
    const response = await handler(v2(method, path, { ...credentials, query: `code=${callbackCode}` }));
    check(response, 404, { label: `${method} disabled account surface`, secrets });
    assert.equal(response.body, method === 'HEAD' ? '' : '{"error":"not_found"}');
  }
  assert.deepEqual(assetCalls, [['GET', '/style.css'], ['HEAD', '/style.css']]);
});
