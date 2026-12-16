import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import assert from 'node:assert/strict';
import test from 'node:test';
import { bundledHandler, template } from '../build.mjs';

const require = createRequire(import.meta.url);
const build = '0123456789abcdef0123456789abcdef01234567';
const configured = { build, role: 'arn:aws:iam::999999999999:role/test', name: 'lantern-test', tags: { test: 'only' } };
const call = (handler, path, method = 'GET') => handler({ rawPath: path, requestContext: { http: { method } } });
const testHandler = require('../handler.cjs').createHandler([['/', ['text/html', '<p>Fixture</p>']]], build);

test('allowlists read-only pages; never routes into a static filesystem', async () => {
  for (const path of ['/account', '/api/play/join', '/%2e%2e/index.html', '/healthz/']) {
    assert.equal((await call(testHandler, path)).statusCode, 404);
  }
  assert.equal((await call(testHandler, '/', 'POST')).statusCode, 405);
  assert.equal((await call(testHandler, '/', 'HEAD')).body, '');
});

test('preview health tags the build and applies browser policy to every response', async () => {
  let result = await call(testHandler, '/healthz');
  assert.equal(result.statusCode, 200);
  assert.deepEqual(JSON.parse(result.body), { status: 'ok', mode: 'solo-preview', build });
  for (const path of ['/', '/healthz', '/missing']) {
    result = await call(testHandler, path);
    assert.equal(result.headers['cache-control'], 'no-store');
    assert.match(result.headers['content-security-policy'], /frame-ancestors 'none'/);
    assert.equal(result.headers['x-content-type-options'], 'nosniff');
  }
});

test('deployable asset bundle renders the committed same-origin files; public direct Invoke is disallowed', async () => {
  const doc = template(configured);
  assert.equal(doc.Resources.AllowPublicUrl.Properties.FunctionUrlAuthType, 'NONE');
  assert.equal(doc.Resources.AllowViaUrlOnly.Properties.InvokedViaFunctionUrl, true);
  assert.equal(doc.Resources.PreviewLogs.Properties.RetentionInDays, 7);
  const code = doc.Resources.Page.Properties.Code.ZipFile;
  assert.equal(code, bundledHandler(build));
  const context = { exports: {}, require, Buffer };
  runInNewContext(code, context);
  for (const [path, name] of [['/', 'index.html'], ['/style.css', 'style.css'], ['/game.js', 'game.js']]) {
    const response = await call(context.exports.handler, path);
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers['x-game-build'], build);
    assert.equal(response.body, readFileSync(new URL(`../public/${name}`, import.meta.url), 'utf8'));
  }
});
