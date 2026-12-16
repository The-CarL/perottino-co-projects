import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLambdaAccountAdapter } from '../lambda-adapter.mjs';

const publicOrigin = 'https://play.lantern.test';
const allowedRoutes = [
  ['/account', 'GET'],
  ['/auth/login', 'POST'],
  ['/auth/signup', 'POST'],
  ['/auth/recover', 'POST'],
  ['/auth/logout', 'POST'],
  ['/auth/callback', 'GET'],
  ['/api/account/me', 'GET'],
];
const unavailableRoutes = [
  '/auth', '/api/account', '/account/settings', '/account/',
  '/auth/callback/extra', '/api/account/me/', '/api/account/unknown', '/api/accounts/me',
  '/auth/%6cogin', '/auth/./login', '/account/../account',
];
const verified = { enabled: true, verifyViewer: () => true };

function event(rawPath, { method = 'GET', rawQueryString = '', headers, ...fields } = {}) {
  return {
    version: '2.0',
    rawPath,
    rawQueryString,
    headers: { host: 'function-url.invalid', ...headers },
    requestContext: {
      domainName: 'function-url.invalid',
      http: { method, path: rawPath, protocol: 'HTTP/1.1' },
    },
    isBase64Encoded: false,
    ...fields,
  };
}

function fixture(options = verified, respond = () => new Response('fixture response', { status: 202 })) {
  const requests = [];
  const handle = createLambdaAccountAdapter({
    account: {
      handle(request) {
        requests.push(request);
        return respond(request);
      },
    },
    publicOrigin,
    ...options,
  });
  return { handle, requests };
}

function responseHeaders(result) {
  assert.ok(result && typeof result === 'object', 'expected a Lambda response, not guest fallthrough');
  assert.ok(Number.isInteger(result.statusCode));
  assert.equal(typeof result.body, 'string');
  assert.ok(result.headers && typeof result.headers === 'object');
  return new Headers(result.headers);
}

function assertPrivate(result, minStatus, maxStatus = minStatus) {
  const headers = responseHeaders(result);
  assert.ok(result.statusCode >= minStatus && result.statusCode <= maxStatus,
    `expected ${minStatus}–${maxStatus}, got ${result.statusCode}`);
  const directives = (headers.get('cache-control') ?? '').toLowerCase().split(',').map(value => value.trim());
  assert.ok(directives.includes('no-store'), 'error response must not be stored in a cache');
  assert.equal(headers.has('set-cookie'), false);
  if (result.cookies !== undefined) assert.deepEqual(result.cookies, []);
  assert.doesNotMatch(JSON.stringify(result), /fixture-private-[a-z]+/);
}

test('unrelated and merely similar paths return null without calling the account service', async () => {
  for (const enabled of [true, false]) {
    const { handle, requests } = fixture({ ...verified, enabled });
    for (const path of ['/', '/api/play/input', '/accounting', '/author']) {
      assert.equal(await handle(event(path)), null, path);
    }
    assert.deepEqual(requests, []);
  }
});

test('a verified viewer reaches every exact account route with the canonical URL and original method', async () => {
  const seen = [];
  const { handle, requests } = fixture({ enabled: true, verifyViewer: input => { seen.push(input); return true; } });
  for (const [path, method] of allowedRoutes) {
    const input = event(path, { method });
    const result = await handle(input);
    responseHeaders(result);
    assert.equal(result.statusCode, 202, path);
    assert.equal(result.body, 'fixture response', path);
    assert.ok(requests.at(-1) instanceof Request, path);
    assert.equal(requests.at(-1).url, `${publicOrigin}${path}`);
    assert.equal(requests.at(-1).method, method, path);
    assert.deepEqual(seen.at(-1), input);
  }
  assert.equal(requests.length, allowedRoutes.length);
});

test('bare namespaces and nonexact descendants close even for a verified viewer', async () => {
  const { handle, requests } = fixture();
  for (const path of unavailableRoutes) {
    const result = await handle(event(path));
    assert.equal(result?.statusCode, 404, path);
    assertPrivate(result, 404);
  }
  assert.deepEqual(requests, []);
});

const closedModes = [
  ['omitted enable flag', { verifyViewer: verified.verifyViewer }],
  ['disabled', { ...verified, enabled: false }],
  ['no verifier', { enabled: true }],
  ['verifier returns false', { enabled: true, verifyViewer: () => false }],
  ['verifier resolves false', { enabled: true, verifyViewer: async () => false }],
  ['verifier is truthy but not explicitly true', { enabled: true, verifyViewer: () => 'fixture-verified' }],
  ['verifier throws', { enabled: true, verifyViewer: () => { throw new Error('fixture-private-verifier'); } }],
  ['verifier rejects', { enabled: true, verifyViewer: async () => { throw new Error('fixture-private-verifier'); } }],
];

for (const [mode, options] of closedModes) {
  test(`${mode}: account namespace returns a private 404 without dispatch`, async () => {
    const { handle, requests } = fixture(options);
    for (const [path, method] of [...allowedRoutes, ...unavailableRoutes.map(path => [path, 'GET'])]) {
      const result = await handle(event(path, {
        method,
        rawQueryString: 'code=fixture-private-query',
        headers: { origin: publicOrigin, 'x-forwarded-host': new URL(publicOrigin).host },
        cookies: ['session=fixture-private-cookie'],
      }));
      assert.equal(result?.statusCode, 404, path);
      assertPrivate(result, 404);
    }
    assert.deepEqual(requests, []);
  });
}

test('async verification preserves raw callback query and translates a redirect with separate Set-Cookie values', async () => {
  const rawQueryString = 'state=fixture%2fstate+tail&code=a%2Bb%3D&extra=&extra=%20';
  const headers = {
    'cache-control': 'private, no-store',
    'referrer-policy': 'no-referrer',
    'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
    location: '/account?status=fixture',
  };
  const cookies = [
    'flow=; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=/; Secure; HttpOnly',
    'session=fixture-session; Path=/; Secure; HttpOnly',
  ];
  const { handle, requests } = fixture({ enabled: true, verifyViewer: async () => true }, () => {
    const response = new Response(null, { status: 303, headers });
    for (const cookie of cookies) response.headers.append('Set-Cookie', cookie);
    return response;
  });

  const result = await handle(event('/auth/callback', { rawQueryString }));
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, `${publicOrigin}/auth/callback?${rawQueryString}`);
  assert.equal(requests[0].headers.has('origin'), false, 'do not invent an Origin header');
  const actualHeaders = responseHeaders(result);
  assert.equal(result.statusCode, 303);
  assert.equal(result.body, '');
  for (const [name, value] of Object.entries(headers)) assert.equal(actualHeaders.get(name), value, name);
  assert.equal(actualHeaders.has('set-cookie'), false);
  assert.deepEqual(result.cookies, cookies);
});

test('forwards method, caller Origin, and a text body without rewriting', async () => {
  const { handle, requests } = fixture();
  const body = '{ "displayName": "Élan", "appearance": "mint" }\n';
  const origin = 'https://other-viewer.invalid';
  await handle(event('/api/account/me', {
    method: 'PATCH', headers: { Origin: origin, 'Content-Type': 'application/json' }, body,
  }));
  assert.equal(requests.length, 1);
  const [request] = requests;
  assert.equal(request.url, `${publicOrigin}/api/account/me`);
  assert.equal(request.method, 'PATCH');
  assert.equal(request.headers.get('origin'), origin);
  assert.equal(request.headers.get('content-type'), 'application/json');
  assert.equal(await request.text(), body);
});

test('decodes a base64 event body to the original bytes', async () => {
  const { handle, requests } = fixture();
  const bytes = Buffer.from([0x00, 0xff, 0x2b, 0xc3, 0xa9, 0x0a]);
  await handle(event('/api/account/me', {
    method: 'PATCH',
    headers: { 'content-type': 'application/octet-stream' },
    body: bytes.toString('base64'),
    isBase64Encoded: true,
  }));
  assert.equal(requests.length, 1);
  assert.deepEqual(Buffer.from(await requests[0].arrayBuffer()), bytes);
});

test('merges both inbound cookie sources, collapsing identical pairs but keeping conflicting values', async () => {
  const { handle, requests } = fixture();
  await handle(event('/api/account/me', {
    headers: { CoOkIe: ' session = fixture-a ; header-only=fixture== ; shared=fixture ' },
    cookies: ['session=fixture-a', 'session=fixture-b', 'event-only=fixture', 'shared=fixture'],
  }));
  assert.equal(requests.length, 1);
  const cookie = requests[0].headers.get('cookie');
  assert.ok(cookie);
  const pairs = cookie.split(';').map(pair => {
    const separator = pair.indexOf('=');
    assert.ok(separator > 0, `expected a cookie pair: ${pair}`);
    return `${pair.slice(0, separator).trim()}=${pair.slice(separator + 1).trim()}`;
  });
  assert.deepEqual(pairs.sort(), [
    'event-only=fixture', 'header-only=fixture==', 'session=fixture-a', 'session=fixture-b', 'shared=fixture',
  ]);
});

test('forwards cookies when only one inbound source is present', async () => {
  const { handle, requests } = fixture();
  await handle(event('/api/account/me', { headers: { cookie: 'session=header-fixture' } }));
  await handle(event('/api/account/me', { cookies: ['session=event-fixture'] }));
  assert.deepEqual(requests.map(request => request.headers.get('cookie')), [
    'session=header-fixture', 'session=event-fixture',
  ]);
});

test('malformed v2 requests get sanitized client errors without reaching the account service', async () => {
  const cases = [
    ['unsupported event version', { version: '1.0' }],
    ['missing HTTP method', { requestContext: { http: {} } }],
    ['invalid HTTP method', { method: 'fixture-private-method invalid' }],
    ['query with a fragment separator', { rawQueryString: 'value=fixture-private-query#trailing' }],
    ['query the URL parser would rewrite', { rawQueryString: "value='fixture-private-query'" }],
    ['invalid base64', { method: 'PATCH', body: 'fixture-private-body', isBase64Encoded: true }],
    ['oversized body', { method: 'PATCH', body: 'x'.repeat(1025) }],
  ];
  const { handle, requests } = fixture();
  for (const [label, fields] of cases) {
    const result = await handle(event('/api/account/me', {
      rawQueryString: 'value=fixture-private-query',
      ...fields,
    }));
    assert.ok(result !== null, label);
    assertPrivate(result, 400, 499);
  }
  assert.deepEqual(requests, []);
});

test('account handler throws and rejections produce private server errors and do not break later requests', async () => {
  let attempt = 0;
  const { handle, requests } = fixture(verified, () => {
    if (++attempt === 1) throw new Error('fixture-private-dependency');
    if (attempt === 2) return Promise.reject(new Error('fixture-private-dependency'));
    return new Response('fixture recovered');
  });
  const input = () => event('/api/account/me', {
    method: 'PATCH',
    rawQueryString: 'value=fixture-private-query',
    cookies: ['session=fixture-private-cookie'],
    body: 'fixture-private-body',
  });
  assertPrivate(await handle(input()), 500, 599);
  assertPrivate(await handle(input()), 500, 599);
  const result = await handle(input());
  responseHeaders(result);
  assert.equal(result.statusCode, 200);
  assert.equal(result.body, 'fixture recovered');
  assert.equal(requests.length, 3);
});
