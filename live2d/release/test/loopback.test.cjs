'use strict';

const assert = require('node:assert/strict');
const { once } = require('node:events');
const test = require('node:test');
const { createHandler } = require('../dispatch.cjs');
const { listenLoopback } = require('../loopback.cjs');

test('loopback composes with v2 dispatcher; cookies, query and JSON survive HTTP', async t => {
  let dispatch;
  const server = await listenLoopback(event => dispatch(event));
  t.after(() => {
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    return closed;
  });
  const { address, port } = server.address();
  assert.equal(address, '127.0.0.1');
  const canonicalOrigin = `http://${address}:${port}`;
  let calls = 0;
  dispatch = createHandler({
    canonicalOrigin,
    assets: () => ({ statusCode: 200, body: 'fixture' }),
    play(event) {
      calls++;
      assert.equal(event.version, '2.0');
      assert.equal(event.rawPath, '/api/play/join');
      assert.equal(event.rawQueryString, 'sample=1&sample=2&name=%2B');
      assert.equal(event.queryStringParameters.sample, '1,2');
      assert.equal(event.queryStringParameters.name, '+');
      assert.equal(event.headers.origin, canonicalOrigin);
      assert.deepEqual(event.cookies, ['fixture_a=one', 'fixture_b=two']);
      assert.equal(event.body, '{}');
      assert.equal(event.isBase64Encoded, false);
      return {
        statusCode: 200,
        body: '{}',
        cookies: [
          'fixture_a=three; Path=/; HttpOnly; Secure; SameSite=Strict',
          'fixture_b=four; Path=/; HttpOnly; Secure; SameSite=Strict',
        ],
      };
    },
  });
  const path = `${canonicalOrigin}/api/play/join?sample=1&sample=2&name=%2B`;
  const request = { method: 'POST', headers: {
    origin: canonicalOrigin, cookie: 'fixture_a=one; fixture_b=two', 'content-type': 'application/json',
  } };
  const result = await fetch(path, { ...request, body: '{}' });
  assert.equal(result.status, 200);
  assert.deepEqual(result.headers.getSetCookie().map(value => value.split(';')[0]), ['fixture_a=three', 'fixture_b=four']);
  assert.match(result.headers.get('cache-control'), /\bno-store\b/);
  assert.equal(await result.text(), '{}');
  const over = await fetch(path, { ...request, body: 'a'.repeat(2200) });
  assert.equal(over.status, 413);
  assert.equal(calls, 1);
});
