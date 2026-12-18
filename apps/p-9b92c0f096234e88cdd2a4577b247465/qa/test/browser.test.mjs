import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// A canvas with no game must never pass. Optional because this test actually launches Chromium.
test('loopback fixture: visible canvas is not a verified multiplayer world', { skip: process.env.QA_TEST_BROWSER !== '1', timeout: 35_000 }, async (t) => {
  const server = createServer((_, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><title>Empty Harness Fixture</title><canvas></canvas>');
  });
  t.after(() => server.close());
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const dir = await mkdtemp(join(tmpdir(), 'iron-meridian-qa-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const adapter = join(dir, 'fixture.mjs');
  await writeFile(adapter, 'export default { surface: "canvas", read: () => null, revision: () => "bad" };');
  const cmd = fileURLToPath(new URL('../journey.mjs', import.meta.url));
  const origin = `http://127.0.0.1:${server.address().port}`;

  async function run(args) {
    const child = spawn(process.execPath, [cmd, '--mode', 'fixture', '--origin', origin, '--adapter', adapter, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    const output = [];
    child.stdout.on('data', (data) => output.push(data));
    const [code] = await once(child, 'close');
    assert.equal(code, 1);
    const report = JSON.parse(Buffer.concat(output).toString());
    assert.equal(report.mode, 'fixture');
    const steps = Object.fromEntries(report.steps.map((step) => [step.id, step]));
    assert.equal(steps['desktop-navigate'].status, 'pass');
    assert.equal(steps['phone-navigate'].status, 'pass');
    assert.ok(steps['phone-navigate'].metrics.touchPoints > 0);
    return steps;
  }

  const mismatch = await run(['--expect-sha', 'a'.repeat(40)]);
  assert.equal(mismatch['deployed-revision'].code, 'public-revision-mismatch');
  assert.equal(mismatch['initial-shared-world'].code, 'revision-not-verified');
  const noWorld = await run([]);
  assert.equal(noWorld['initial-shared-world'].code, 'no-shared-world-before-form');
  assert.equal(noWorld['two-guests'].status, 'blocked');
  assert.equal(noWorld['account-recovery'].status, 'blocked');
});
