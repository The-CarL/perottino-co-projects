import test from 'node:test';
import assert from 'node:assert/strict';
import build from '../build.mjs';

test('the generated public page has the required heading', () => {
  const html = build()['index.html'];
  assert.strictEqual(typeof html, 'string');
  const heading = /<body>\s*<main>\s*<h1>([^<]*)<\/h1>/.exec(html);
  assert.ok(heading, 'Expected an h1 in the main content of the generated index.html');
  assert.strictEqual(heading[1], 'Hello, world!');
});
