'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createApi } = require('../lib/api');

const release = '0123456789abcdef0123456789abcdef01234567';
const sessions = [
  { id: 'a', title: 'Print', venue: 'Hall', theme: 'Paper', start: '09:00', end: '10:00', price: 35 },
  { id: 'b', title: 'Record', venue: 'Studio', theme: 'Sound', start: '09:30', end: '10:15', price: 20 },
];
const route = createApi({ release, sessions: sessions.map(s => ({ ...s, internal: true })) });
const request = (method, rawPath, body, isBase64Encoded = false) =>
  route({ rawPath, requestContext: { http: { method } }, body, isBase64Encoded });

test('GET /api/program returns the release and only the public session fields', () => {
  const response = request('GET', '/api/program');
  assert.equal(response.statusCode, 200);
  assert.match(response.headers['content-type'], /^application\/json/);
  assert.deepEqual(JSON.parse(response.body), { release, sessions });
});

test('POST /api/plan returns budget and overlap results for plain or encoded JSON', () => {
  const body = JSON.stringify({ ids: ['a', 'b'], budget: 50, walk: false });
  for (const response of [request('POST', '/api/plan', body),
    request('POST', '/api/plan', Buffer.from(body).toString('base64'), true)]) {
    assert.equal(response.statusCode, 200);
    assert.deepEqual(JSON.parse(response.body), {
      total: 55, remaining: -5, conflicts: [{ ids: ['a', 'b'], type: 'overlap' }],
    });
  }
});

test('POST /api/plan rejects malformed and invalid input', () => {
  for (const body of [undefined, '{', 'null', '{"ids":["z"],"budget":50,"walk":false}']) {
    assert.equal(request('POST', '/api/plan', body).statusCode, 400);
  }
  assert.equal(request('POST', '/api/plan', ' '.repeat(33 * 1024)).statusCode, 413);
});

test('handles API routing without claiming static page requests', () => {
  const wrongMethod = request('GET', '/api/plan');
  assert.equal(wrongMethod.statusCode, 405);
  assert.equal(wrongMethod.headers.allow, 'POST');
  assert.equal(request('GET', '/api/other').statusCode, 404);
  assert.equal(request('GET', '/'), null);
});
