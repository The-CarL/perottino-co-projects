import { once } from 'node:events';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApplication } from '../app.mjs';
import { defaults, validateConfig } from '../config.mjs';

const origin = 'https://game.apps.co.carloperottino.com';
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'iron-test-'));
  const staticDir = join(dir, 'web'), vendorDir = join(dir, 'vendor');
  t.after(() => rm(dir, {recursive:true, force:true}));
  await mkdir(staticDir);
  await mkdir(vendorDir);
  await writeFile(join(staticDir, 'index.html'), '<!doctype html><title>Iron Meridian</title>' + '⚙'.repeat(512));
  await writeFile(join(vendorDir, 'three.module.min.js'), 'export { VERSION } from "./three.core.min.js";');
  await writeFile(join(vendorDir, 'three.core.min.js'), 'export const VERSION = 1;');
  await writeFile(join(vendorDir, 'three.webgpu.js'), 'export const UNUSED = true;');
  await writeFile(join(dir, 'LICENSE'), 'MIT license fixture');
  await writeFile(join(staticDir, '.private.json'), '{}');
  let calls = 0;
  let identityClosed = false, gameClosed = false;
  const app = await createApplication({
    origin, staticDir, vendorDir, revision: 'fixture-release', telemetry:false,
    identityFactory: async (deps) => {
      assert.equal(deps.origin, origin);
      return { config: () => deps.defaults, onStats() {}, sessionFor: async () => null,
        handle: async (req, res) => {
          calls++;
          if (req.url !== '/api/test') return false;
          if (req.method === 'PUT') throw new Error('backend down');
          res.end(JSON.stringify({ok:true}));
          return true;
        },
        close: () => { identityClosed = true; },
      };
    },
    gameInstaller: (deps) => {
      assert.equal(deps.origin, origin);
      assert.equal(deps.config(), defaults);
      return {status: () => ({humans:1, bots:deps.config().botCount}), close() { gameClosed = true; }};
    },
  });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  t.after(() => app.close());
  const {port} = app.server.address();
  const get = (path, options) => fetch(`http://127.0.0.1:${port}${path}`, options);
  return { get, port, app, calls: () => calls, closed: () => [identityClosed, gameClosed] };
}

test('health identifies revision; game and deps clean up on shutdown', async (t) => {
  const { get, app, closed } = await fixture(t);
  const res = await get('/healthz');
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), {ok:true, revision:'fixture-release'});
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(res.headers.get('strict-transport-security'), 'max-age=31536000');
  assert.equal(app.status().humans, 1);
  await app.close();
  assert.deepEqual(closed(), [true, true]);
});

test('serves compressed assets, safe module paths and validators; no unapproved routes', async (t) => {
  const { get, port } = await fixture(t);
  const res = await get('/', {headers:{'accept-encoding':'br'}});
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-encoding'), 'br');
  assert.match(res.headers.get('content-security-policy'), /wss:\/\/game\.apps\.co\.carloperottino\.com/);
  assert.match(await res.text(), /Iron Meridian/);
  const etag = res.headers.get('etag');
  const cached = await get('/', {headers:{'accept-encoding':'br','if-none-match':etag}});
  assert.equal(cached.status, 304);
  const head = await get('/', {method:'HEAD'});
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
  const module = await get('/vendor/three.module.js');
  assert.match(module.headers.get('content-type'), /^text\/javascript/);
  assert.match(await module.text(), /from "\.\/three\.core\.min\.js"/);
  assert.equal((await get('/vendor/three.core.min.js')).status, 200);
  assert.equal(await (await get('/vendor/three-license.txt')).text(), 'MIT license fixture');
  assert.equal((await get('/vendor/three.webgpu.js')).status, 404);
  assert.equal((await get('/.private.json')).status, 404);
  assert.equal((await get('/app.mjs')).status, 404);
  assert.equal((await get('/', {method:'POST'})).status, 405);
  const rawStatus = await new Promise((resolve, reject) => {
    const req = httpRequest({host:'127.0.0.1', port, path:'/vendor/../index.html'}, (r) => {r.resume(); resolve(r.statusCode);});
    req.on('error', reject);
    req.end();
  });
  assert.equal(rawStatus, 404);
});

test('requires pinned origin for API writes; rejects cross-site reads; sanitizes server errors', async (t) => {
  const {get, calls} = await fixture(t);
  for (const headers of [{}, {origin:'https://elsewhere.example'}, {origin, 'sec-fetch-site':'cross-site'}]) {
    assert.equal((await get('/api/test', {method:'POST', headers})).status, 403);
  }
  assert.equal((await get('/api/test', {headers:{'sec-fetch-site':'cross-site'}})).status, 403);
  assert.equal(calls(), 0);
  assert.equal((await get('/api/test', {method:'POST', headers:{origin}})).status, 200);
  assert.equal((await get('/api/test')).status, 200);
  assert.equal((await get('/api/unknown')).status, 404);
  const unavailable = await get('/api/test', {method:'PUT', headers:{origin}});
  assert.equal(unavailable.status, 500);
  assert.deepEqual(await unavailable.json(), {error:'unavailable'});
  assert.equal(calls(), 4);
});

test('unknown WebSocket upgrades are closed without passing to the application', async (t) => {
  const {port} = await fixture(t);
  const socket = connect(port, '127.0.0.1');
  socket.setTimeout(1500, () => socket.destroy(new Error('upgrade not closed')));
  socket.write('GET /not-play HTTP/1.1\r\nHost: localhost\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n');
  let response = '';
  socket.on('data', (data) => { response += data; });
  await once(socket, 'end');
  assert.match(response, /^HTTP\/1.1 404 /);
});

test('only validated safe live-config keys and types reach consumers', () => {
  assert.deepEqual(validateConfig(defaults), defaults);
  for (const invalid of [null, [], {speed:'10'}, {botCount:1.5}, {maxHp:Infinity}, {botCount:21}, JSON.parse('{"__proto__":{"speed":16}}')]) {
    assert.throws(() => validateConfig(invalid));
  }
});
