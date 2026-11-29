import test from 'node:test';
import assert from 'node:assert/strict';
import build from '../build.mjs';

test('the build emits public/index.html with the Hello, world! heading in the body', () => {
  const files = build();
  assert.equal(Array.isArray(files), true);
  assert.equal(files.length, 1);
  const [page] = files;
  assert.equal(page.path, 'public/index.html');
  assert.equal(typeof page.content, 'string');
  const bodyStart = page.content.indexOf('<body>');
  const bodyEnd = page.content.indexOf('</body>');
  const heading = page.content.indexOf('<h1>Hello, world!</h1>');
  assert.equal(bodyStart >= 0 && heading > bodyStart && heading < bodyEnd, true);
});
