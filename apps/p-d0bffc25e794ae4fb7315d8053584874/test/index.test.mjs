import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('the shipped HTML renders Hello, world! as its main heading', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const body = html.replace(/<!--[\s\S]*?-->/g, '').match(/<body>([\s\S]*?)<\/body>/i);
  assert.ok(body, 'the shipped page has a body');
  assert.match(body[1], /^\s*<main>\s*<h1>Hello, world!<\/h1>\s*<\/main>\s*$/);
});
