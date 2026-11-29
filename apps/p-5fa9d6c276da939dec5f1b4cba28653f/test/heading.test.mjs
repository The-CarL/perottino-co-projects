import test from 'node:test';
import assert from 'node:assert/strict';
import build from '../build.mjs';

test('the shipped page has exactly one heading with the exact greeting', () => {
  const files = build().filter((file) => file.path === 'public/index.html');
  assert.equal(files.length, 1);
  const html = files[0].content;
  const openings = Array.from(html.matchAll(/<(h[1-6])(?=[\s/>])[^>]*>/gi));
  assert.equal(openings.length, 1);
  assert.equal(openings[0][1].toLowerCase(), 'h1');
  const heading = /<h1(?=[\s>])[^>]*>([^<]*)<\/h1\s*>/i.exec(html);
  assert.ok(heading, 'expected a complete h1 with plain text');
  assert.equal(heading[1], 'Hello, world!');
});
