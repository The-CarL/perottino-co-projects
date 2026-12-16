'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createHandler } = require('../dispatch.cjs');

const origin = 'https://lantern.example.test';
const state = '/api/play/state';
const writes = ['/api/play/join', '/api/play/input'];
const playResult = {
  statusCode: 200,
  headers: {
    'Content-Type': 'application/json',
    'Cache-Control': 'public, max-age=600',
    'Access-Control-Allow-Origin': '*',
    'access-control-allow-credentials': 'true',
  },
  body: '{"world":{"revision":7}}',
  cookies: [
    'lantern_guest=synthetic-a; Path=/api/play; Secure; HttpOnly; SameSite=Lax',
    'lantern_fixture=synthetic-b; Path=/api/play; Secure',
  ],
};
const assetResult = {
  statusCode: 200,
  headers: { 'content-type': 'text/css', 'Set-Cookie': 'header_fixture=synthetic' },
  body: 'body { color: navy; }',
  cookies: ['array_fixture=synthetic'],
};

function eventFor(method, rawPath, overrides = {}) {
  const headers = { host: 'function-url.example.test' };
  const write = method === 'POST';
  if (write) Object.assign(headers, { origin, 'content-type': 'application/json' });
  return {
    version: '2.0',
    routeKey: '$default',
    rawPath,
    rawQueryString: '',
    headers,
    requestContext: { http: { method, path: rawPath, protocol: 'HTTP/1.1' } },
    isBase64Encoded: false,
    ...(write ? { body: '{}' } : {}),
    ...overrides,
  };
}

function setup({ canonicalOrigin = origin, play = () => playResult } = {}) {
  const calls = [];
  const record = (target, respond) => async (event) => {
    calls.push({ target, event, atCall: structuredClone(event) });
    return respond(event);
  };
  const handler = createHandler({
    canonicalOrigin,
    play: record('play', play),
    assets: record('assets', () => assetResult),
  });
  return { handler, calls };
}

function headerValues(response, name) {
  return Object.entries(response.headers ?? {})
    .filter(([key]) => key.toLowerCase() === name)
    .map(([, value]) => value);
}

function assertNoCookies(response, label) {
  assert.equal(response.cookies?.length ?? 0, 0, `${label}: Lambda cookies`);
  assert.deepEqual(headerValues(response, 'set-cookie'), [], `${label}: Set-Cookie header`);
}

function assertPrivate(response, label) {
  const controls = headerValues(response, 'cache-control');
  assert.ok(controls.length > 0, `${label}: missing Cache-Control`);
  for (const value of controls) {
    assert.ok(value.toLowerCase().split(',').some((v) => v.trim() === 'no-store'),
      `${label}: expected no-store, got ${value}`);
  }
  const corsHeaders = Object.keys(response.headers ?? {})
    .filter((key) => /^access-control-/i.test(key));
  assert.deepEqual(corsHeaders, [], `${label}: CORS headers`);
}

async function forward({ handler, calls }, event, target) {
  const label = `${event.requestContext.http.method} ${event.rawPath}`;
  const original = structuredClone(event);
  const response = await handler(event);
  assert.equal(calls.length, 1, `${label}: delegate call count`);
  const [call] = calls.splice(0);
  assert.equal(call.target, target, label);
  assert.strictEqual(call.event, event, `${label}: delegate must receive the original event`);
  assert.deepEqual(call.atCall, original, `${label}: event changed before delegation`);
  assert.deepEqual(event, original, `${label}: event changed during handling`);
  return response;
}

async function reject({ handler, calls }, event, { status, allow, reason } = {}) {
  const label = `${event.requestContext.http.method} ${event.rawPath}${reason ? ` (${reason})` : ''}`;
  const response = await handler(event);
  if (status === undefined) {
    // The brief requires rejection, not specific codes for origin/body failures.
    assert.ok(Number.isInteger(response.statusCode) && response.statusCode >= 400 &&
      response.statusCode < 500, `${label}: expected a client error, got ${response.statusCode}`);
  } else {
    assert.equal(response.statusCode, status, label);
  }
  assert.equal(calls.length, 0, `${label}: rejected request reached a delegate`);
  if (allow) {
    const methods = headerValues(response, 'allow').flatMap((value) => value.split(','))
      .map((method) => method.trim()).sort();
    assert.deepEqual(methods, [...allow].sort(), `${label}: Allow`);
  }
  assertPrivate(response, label);
  assertNoCookies(response, label);
}

test('createHandler requires an HTTPS origin and both delegates, with a localhost HTTP exception', async () => {
  const options = { canonicalOrigin: origin, play: () => playResult, assets: () => assetResult };
  for (const required of Object.keys(options)) {
    const incomplete = { ...options };
    delete incomplete[required];
    assert.throws(() => createHandler(incomplete), `missing ${required}`);
  }
  assert.throws(() => createHandler({ ...options, canonicalOrigin: 'http://lantern.example.test' }));
  const localhost = 'http://localhost:8080';
  const fixture = setup({ canonicalOrigin: localhost });
  const event = eventFor('POST', writes[0]);
  event.headers.origin = localhost;
  assert.equal((await forward(fixture, event, 'play')).statusCode, 200);
});

test('GET state allows no Origin or exact Origin and forwards the complete v2 event', async () => {
  const fixture = setup();
  for (const caller of [undefined, origin]) {
    const event = eventFor('GET', state, {
      rawQueryString: 'since=7&tag=a%2Bb&tag=b+c',
      queryStringParameters: { since: '7', tag: 'a+b,b c' },
      cookies: ['lantern_guest=synthetic-reader', 'fixture=a%2Bb'],
    });
    if (caller !== undefined) event.headers.origin = caller;
    const response = await forward(fixture, event, 'play');
    assert.equal(response.statusCode, 200);
    assert.equal(response.body, playResult.body);
    assert.deepEqual(response.cookies, playResult.cookies);
    assertPrivate(response, state);
  }
});

test('POST join and input accept JSON (including parameters) and preserve play cookies', async () => {
  const fixture = setup();
  for (const [path, type, body] of [
    [writes[0], 'application/json', '{}'],
    [writes[1], 'application/json; charset=utf-8', '{"seq":1,"dx":0,"dy":1}'],
  ]) {
    const event = eventFor('POST', path, {
      body,
      rawQueryString: 'fixture=1&fixture=2',
      cookies: ['lantern_guest=synthetic-writer', 'fixture=b%2Bc'],
    });
    event.headers['content-type'] = type;
    const response = await forward(fixture, event, 'play');
    assert.equal(response.statusCode, 200, path);
    assert.equal(response.body, playResult.body, path);
    assert.deepEqual(response.cookies, playResult.cookies, path);
  }
});

test('GET and HEAD asset requests delegate but cannot issue cookies in either response field', async () => {
  const fixture = setup();
  for (const method of ['GET', 'HEAD']) {
    const event = eventFor(method, '/style.css', {
      rawQueryString: 'v=1&v=2',
      cookies: ['fixture=synthetic-asset-client'],
    });
    const response = await forward(fixture, event, 'assets');
    assert.equal(response.statusCode, 200, method);
    assert.deepEqual(headerValues(response, 'content-type'), ['text/css'], method);
    assert.equal(response.body, method === 'HEAD' ? '' : assetResult.body, method);
    assertNoCookies(response, method);
  }
});

test('unknown API paths and account/auth variants return 404 without falling through to assets', async () => {
  const fixture = setup();
  for (const path of [
    '/api', '/api/other', '/api/play/state/', '/api/play/join/extra', '/api/play/input-v2',
    '/account', '/Account/profile', '/account-settings', '/api/account/me',
    '/auth', '/auth/callback', '/auth-callback', '/api/auth/session',
  ]) {
    await reject(fixture, eventFor('GET', path), { status: 404 });
  }
  await reject(fixture, eventFor('POST', '/auth/callback'), { status: 404 });
});

test('plural account prefixes are disabled too', async () => {
  const fixture = setup();
  await reject(fixture, eventFor('GET', '/accounts'), { status: 404 });
  await reject(fixture, eventFor('HEAD', '/accounts/profile'), { status: 404 });
});

test('disallowed methods on known play and asset paths return 405 with the route-specific Allow', async () => {
  const fixture = setup();
  for (const [path, methods, allow] of [
    [state, ['POST', 'HEAD', 'OPTIONS'], ['GET']],
    [writes[0], ['GET', 'OPTIONS'], ['POST']],
    [writes[1], ['GET', 'PUT'], ['POST']],
    ['/style.css', ['POST', 'OPTIONS'], ['GET', 'HEAD']],
  ]) {
    for (const method of methods) {
      await reject(fixture, eventFor(method, path), { status: 405, allow });
    }
  }
});

test('POST requires exact configured Origin, not one inferred from the request Host', async () => {
  const fixture = setup();
  for (const path of writes) {
    for (const [caller, reason] of [
      [undefined, 'missing Origin'],
      ['null', 'opaque Origin'],
      ['https://function-url.example.test', 'Origin matches request Host only'],
      ['http://lantern.example.test', 'different scheme'],
      [`${origin}:8443`, 'different port'],
      [`${origin}/`, 'non-exact Origin'],
    ]) {
      const event = eventFor('POST', path);
      if (caller === undefined) delete event.headers.origin;
      else event.headers.origin = caller;
      await reject(fixture, event, { reason });
    }
  }
});

test('GET state rejects a present mismatched Origin', async () => {
  const fixture = setup();
  for (const caller of ['https://elsewhere.example.test', 'null', `${origin}/`]) {
    const event = eventFor('GET', state);
    event.headers.origin = caller;
    await reject(fixture, event, { reason: `Origin ${caller}` });
  }
});

test('empty same-origin joins pass through; other writes require a JSON body', async () => {
  const fixture = setup();
  for (const path of writes) {
    for (const type of [undefined, 'text/plain', 'application/jsonp']) {
      const event = eventFor('POST', path);
      if (type === undefined) delete event.headers['content-type'];
      else event.headers['content-type'] = type;
      await reject(fixture, event, { reason: `Content-Type ${type ?? 'missing'}` });
    }
  }
  for (const body of [undefined, '']) {
    const event = eventFor('POST', writes[0], { body, headers: { origin } });
    assert.equal((await forward(fixture, event, 'play')).statusCode, 200);
    await reject(fixture, { ...event, headers: {} }, { status: 403, reason: 'missing Origin on empty join' });
  }
  await reject(fixture, eventFor('POST', writes[1], { body: '' }), { reason: 'empty input body' });
  await reject(fixture, eventFor('POST', writes[1], { body: 'not base64!', isBase64Encoded: true }),
    { reason: 'invalid base64 body' });
});

test('the 2048-byte limit counts UTF-8 bytes after decoding and does not rewrite the event', async () => {
  const fixture = setup();
  const atLimit = JSON.stringify({ fixture: 'é'.repeat(1017) });
  // Add a single ASCII byte to valid JSON without adding another multibyte character.
  const overLimit = `${atLimit} `;
  assert.equal(Buffer.byteLength(atLimit), 2048);
  assert.equal(Buffer.byteLength(overLimit), 2049);
  assert.ok(overLimit.length < 2048);
  for (const isBase64Encoded of [false, true]) {
    const encode = (value) => isBase64Encoded ? Buffer.from(value).toString('base64') : value;
    const [body, tooLarge] = [encode(atLimit), encode(overLimit)];
    if (isBase64Encoded) {
      assert.ok(body.length > 2048);
      assert.equal(body.length, tooLarge.length, 'encoded length alone cannot distinguish the boundary');
    }
    const path = isBase64Encoded ? writes[1] : writes[0];
    await reject(fixture, eventFor('POST', path, { body: tooLarge, isBase64Encoded }),
      { reason: `2049 decoded bytes, base64=${isBase64Encoded}` });
    assert.equal((await forward(fixture, eventFor('POST', path, { body, isBase64Encoded }), 'play'))
      .statusCode, 200, `2048 decoded bytes, base64=${isBase64Encoded}`);
  }
});

test('state delegate errors are private, do not echo thrown diagnostics, and do not poison retries', async () => {
  const fixture = setup({
    play(event) {
      if (event.rawQueryString === 'fixture=expired') {
        return { ...playResult, statusCode: 401, body: '{"error":"expired"}' };
      }
      if (event.rawQueryString === 'fixture=throw') throw new Error(event.cookies[0]);
      return playResult;
    },
  });
  const expired = await forward(fixture, eventFor('GET', state, { rawQueryString: 'fixture=expired' }), 'play');
  assert.equal(expired.statusCode, 401);
  assert.deepEqual(expired.cookies, playResult.cookies);
  assertPrivate(expired, 'expired state');

  const syntheticCookie = 'lantern_guest=synthetic-private-diagnostic';
  const failure = await forward(fixture, eventFor('GET', state, {
    rawQueryString: 'fixture=throw',
    cookies: [syntheticCookie],
  }), 'play');
  assert.equal(failure.statusCode, 500);
  assert.ok(!JSON.stringify(failure).includes('synthetic-private-diagnostic'));
  assertPrivate(failure, 'failed state');
  assertNoCookies(failure, 'failed state');

  const retried = await forward(fixture, eventFor('GET', state, { cookies: [syntheticCookie] }), 'play');
  assert.equal(retried.statusCode, 200);
  assert.equal(retried.body, playResult.body);
  assertPrivate(retried, 'recovered state');
});
