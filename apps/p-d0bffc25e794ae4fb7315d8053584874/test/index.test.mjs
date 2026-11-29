import test from 'node:test';
import assert from 'node:assert/strict';
import build from '../build.mjs';

test('the build emits public/index.html with the Hello, world! heading', () => {
  const files = build();
  assert.ok(Array.isArray(files));
  assert.equal(files.length, 1);
  const [page] = files;
  assert.equal(page.path, 'public/index.html');
  assert.equal(typeof page.content, 'string');
  assert.match(page.content, /<body>\s*<main>\s*<h1>Hello, world!<\/h1>\s*<\/main>\s*<\/body>/);
});
