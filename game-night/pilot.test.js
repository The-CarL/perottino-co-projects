'use strict';

const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const {test} = require('node:test');

test('rendered Lambda resolves HTML and static assets through the async handler', async () => {
  const template = JSON.parse(execFileSync('python3', ['render.py', '--pilot'], {cwd: __dirname}));
  const exported = {};
  const build = 'a'.repeat(40);
  const zipFile = template.Resources.Page.Properties.Code.ZipFile;
  new Function('require', 'exports', 'process', zipFile)(
    require, exported, {env: {GAME_NIGHT_BUILD: build}});

  const request = (rawPath, method = 'GET') =>
    exported.handler({rawPath, requestContext: {http: {method}}});
  const root = request('/');
  assert.ok(root instanceof Promise);
  const page = await root;
  assert.equal(page.statusCode, 200);
  assert.match(page.headers['content-type'], /^text\/html/);
  assert.ok(page.body.includes(`data-build="${build}"`));
  assert.equal((await request('/', 'HEAD')).body, '');
  for (const [path, type] of [['/game.css', 'text/css'], ['/game.js', 'application/javascript']]) {
    const asset = await request(path);
    assert.equal(asset.statusCode, 200);
    assert.ok(asset.headers['content-type'].startsWith(type));
    assert.ok(asset.body.length > 0);
  }
  assert.equal((await request('/not-a-route')).statusCode, 404);
  assert.equal((await request('/', 'POST')).statusCode, 405);
  assert.equal((await request('/api/rooms/' + 'b'.repeat(24))).statusCode, 401);
});
