import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';

const journey = fileURLToPath(new URL('../journey.mjs', import.meta.url));
const wire = new URL('../wire.mjs', import.meta.url).href;
const testBrowser = process.env.QA_TEST_BROWSER === '1';

async function runJourney(origin, adapter, ...args) {
  const child = spawn(process.execPath, [journey, '--mode', 'fixture', '--origin', origin, '--adapter', adapter, ...args],
    { stdio: ['ignore', 'pipe', 'ignore'] });
  const output = [];
  child.stdout.on('data', (data) => output.push(data));
  const [code] = await once(child, 'close');
  const report = JSON.parse(Buffer.concat(output).toString());
  assert.equal(report.mode, 'fixture');
  return { code, steps: Object.fromEntries(report.steps.map((step) => [step.id, step])) };
}

// A canvas with no game must never pass. Optional because this test actually launches Chromium.
test('loopback fixture: visible canvas is not a verified multiplayer world', { skip: !testBrowser, timeout: 35_000 }, async (t) => {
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
  const origin = `http://127.0.0.1:${server.address().port}`;

  async function run(args) {
    const { code, steps } = await runJourney(origin, adapter, ...args);
    assert.equal(code, 1);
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

// Positive control for the route's interruption/recovery, not a gameplay or production check.
test('loopback fixture: one browser loses its socket, visibly retries and plays after rejoin', { skip: !testBrowser, timeout: 35_000 }, async (t) => {
  const revision = 'a'.repeat(40);
  const server = createServer((req, res) => {
    if (req.url === '/api/admin') { res.writeHead(401).end(); return; }
    if (req.url === '/healthz') { res.writeHead(204).end(); return; }
    if (req.url === '/version') { res.end(revision); return; }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(`<!doctype html>
      <meta name="viewport" content="width=device-width, initial-scale=1"><title>Reconnect Harness Fixture</title>
      <canvas></canvas><p role="status">Connecting</p>
      <script>
        const statusNode = document.querySelector('[role=status]');
        let socket;
        function join() {
          socket = new WebSocket('ws://' + location.host + '/ws');
          socket.onmessage = () => { statusNode.textContent = 'Playable'; };
          socket.onclose = () => { statusNode.textContent = 'Reconnecting'; setTimeout(join, 300); };
        }
        join();
        addEventListener('keydown', (event) => {
          if (event.code === 'ArrowRight' && socket.readyState === WebSocket.OPEN) socket.send('move');
        });
      </script>`);
  });
  const wss = new WebSocketServer({ server, path: '/ws' });
  const actors = new Map();
  let serial = 0, tick = 0;
  wss.on('connection', (socket) => {
    const self = { id: `fixture-${++serial}`, x: 20, y: 20, aim: 0, hp: 100, respawn: 0, kills: 0, deaths: 0 };
    actors.set(socket, self);
    socket.send(JSON.stringify({ t: 'welcome', id: self.id, world: { width: 256, height: 128 } }));
    socket.on('message', (data) => { if (data.toString() === 'move') self.x += 8; });
    socket.on('close', () => { actors.delete(socket); });
  });
  const loop = setInterval(() => {
    const data = JSON.stringify({ t: 'snapshot', tick: ++tick, tanks: [...actors.values()], shots: [] });
    for (const socket of actors.keys()) if (socket.readyState === 1) socket.send(data);
  }, 70);
  t.after(() => {
    clearInterval(loop);
    for (const socket of wss.clients) socket.terminate();
    wss.close();
    server.close();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const dir = await mkdtemp(join(tmpdir(), 'iron-meridian-reconnect-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const adapter = join(dir, 'reconnect.mjs');
  await writeFile(adapter, `import wire from ${JSON.stringify(wire)};
    export default { ...wire,
      driveDesktop: (page) => page.keyboard.press('ArrowRight'),
      reconnecting: (page) => page.getByText('Reconnecting', { exact: true }).isVisible()
    };`);
  const { code, steps } = await runJourney(`http://127.0.0.1:${server.address().port}`, adapter, '--expect-sha', revision);
  assert.equal(steps['two-guests'].status, 'pass');
  assert.equal(steps['desktop-movement'].status, 'pass');
  assert.equal(steps['desktop-reconnect'].status, 'pass', steps['desktop-reconnect'].code);
  assert.equal(steps['desktop-reconnect'].metrics.visibleDisconnectChecked, true);
  assert.equal(steps['desktop-reconnect'].metrics.sameGuestActor, false);
  assert.equal(steps['desktop-reconnect-post-control'].status, 'pass', steps['desktop-reconnect-post-control'].code);
  assert.equal(steps['desktop-reconnect-post-control'].metrics.worldUnitsMoved, 8);
  assert.equal(steps['duel-death-respawn'].status, 'blocked');
  assert.equal(code, 2);
});
