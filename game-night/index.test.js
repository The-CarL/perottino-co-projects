const assert = require('node:assert/strict');
const test = require('node:test');
const {handler} = require('./index');
const request = (method, rawPath = '/') => handler({rawPath, requestContext: {http: {method}}});

test('GET root identifies the release and does not advertise playable rooms', async () => {
  const response = await request('GET');
  assert.equal(response.statusCode, 200);
  assert.match(response.body, /Rooms are not open yet/);
  assert.match(response.body, /Build: /);
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.equal(response.headers['x-content-type-options'], 'nosniff');
});
test('HEAD has no body', async () => {
  const response = await request('HEAD');
  assert.equal(response.statusCode, 200);
  assert.equal(response.body, '');
});
test('unsupported methods on root return 405 with Allow', async () => {
  const response = await request('POST');
  assert.equal(response.statusCode, 405);
  assert.equal(response.headers.allow, 'GET, HEAD');
});
test('unknown paths do not disclose anything about rooms', async () => {
  assert.equal((await request('GET', '/rooms/test')).statusCode, 404);
  assert.equal((await request('POST', '/rooms/test')).statusCode, 404);
  assert.equal((await request('HEAD', '/rooms/test')).body, '');
});
