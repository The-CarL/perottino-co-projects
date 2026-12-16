import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { publicAssets } from '../release/bundle.mjs';
import { createGuestApplication } from '../release/guest-app.cjs';
import { listenLoopback } from '../release/loopback.cjs';
import { makeLocalTls } from '../test-support/local-tls.cjs';
import { createMemoryStore } from '../world/store.cjs';

const [portArg = '8443', assetDir, ...extra] = process.argv.slice(2);
const port = Number(portArg);
if (!/^\d+$/.test(portArg) || !Number.isInteger(port) || port < 1024 || port > 65535 || extra.length) {
  throw new Error('Usage: node live2d/stormglass/local.mjs [port>=1024] [client-asset-dir]');
}
const files = new Map();
if (assetDir) {
  for (const [path, mime, filename] of publicAssets) {
    files.set(path, { statusCode: 200, headers: { 'content-type': mime }, body: await readFile(resolve(assetDir, filename), 'utf8') });
  }
} else {
  files.set('/', {
    statusCode: 200, headers: { 'content-type': 'text/html; charset=utf-8' },
    body: '<!doctype html><title>Stormglass guest wire fixture</title><p>Loopback API only; pass the matching client asset directory to play.</p>',
  });
}
files.set('/healthz', {
  statusCode: 200, headers: { 'content-type': 'application/json; charset=utf-8' },
  body: JSON.stringify({ status: 'ok', mode: 'loopback-memory', world: 'stormglass' }),
});
const origin = `https://127.0.0.1:${port}`;
const app = createGuestApplication({
  canonicalOrigin: origin, game: 'stormglass', store: createMemoryStore(),
  assets: async ({ rawPath }) => files.get(rawPath) ?? { statusCode: 404, body: '' },
});
const server = await listenLoopback(app, port, await makeLocalTls());
console.log(`${origin} (Stormglass; loopback HTTPS with a disposable cert, memory store)`);
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => server.close());
