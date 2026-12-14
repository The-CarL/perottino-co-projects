'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createHandler } = require('../index');

const release = '0123456789abcdef0123456789abcdef01234567';
const assetReads = [];
const handler = createHandler({
  release, sessions: [], readAsset: async name => { assetReads.push(name); return '<!doctype html>'; },
});
const request = (method, rawPath, body) => handler({ rawPath, requestContext: { http: { method } }, body });

test('serves the planner and both API routes through one Function URL handler', async () => {
  const html = await request('GET', '/');
  assert.equal(html.statusCode, 200);
  assert.equal(html.body, '<!doctype html>');
  assert.match(html.headers['content-type'], /^text\/html/);
  const result = await request('GET', '/api/program');
  assert.equal(result.statusCode, 200);
  assert.deepEqual(JSON.parse(result.body), { release, sessions: [] });
  const plan = await request('POST', '/api/plan', JSON.stringify({ ids: [], budget: 50, walk: false }));
  assert.equal(plan.statusCode, 200);
  assert.deepEqual(JSON.parse(plan.body), { total: 0, remaining: 50, conflicts: [] });
});

test('does not read files outside the public URL allowlist and handles static methods', async () => {
  const before = assetReads.length;
  assert.equal((await request('GET', '/program.json')).statusCode, 404);
  assert.equal((await request('GET', '/../index.js')).statusCode, 404);
  const wrongMethod = await request('POST', '/');
  assert.equal(wrongMethod.statusCode, 405);
  assert.equal(wrongMethod.headers.allow, 'GET, HEAD');
  assert.equal(assetReads.length, before);
  const head = await request('HEAD', '/');
  assert.equal(head.statusCode, 200);
  assert.equal(head.body, '');
});
