import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('the shipped page has exactly one heading with the exact greeting', () => {
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const headings = [...html.matchAll(/<(h[1-6])(?=[\s/>])[^>]*>/gi)];
  assert.equal(headings.length, 1);
  assert.equal(headings[0][1].toLowerCase(), 'h1');

  const contentStart = headings[0].index + headings[0][0].length;
  const content = /^([^<]*)<\/h1\s*>/i.exec(html.slice(contentStart));
  assert.ok(content, 'the h1 must contain plain text followed by its closing tag');
  assert.equal(content[1], 'Hello, world!');
});
