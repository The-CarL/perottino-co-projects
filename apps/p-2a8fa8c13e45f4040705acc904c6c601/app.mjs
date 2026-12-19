import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { gzipSync, brotliCompressSync, constants } from 'node:zlib';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { defaults } from './config.mjs';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const mediaTypes = Object.freeze({
  html: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8', json: 'application/json; charset=utf-8',
  svg: 'image/svg+xml', webp: 'image/webp', png: 'image/png', jpg: 'image/jpeg', ico: 'image/x-icon',
  woff: 'font/woff', woff2: 'font/woff2', ogg: 'audio/ogg', mp3: 'audio/mpeg', wav: 'audio/wav',
  glb: 'model/gltf-binary', ktx2: 'image/ktx2', wasm: 'application/wasm', gltf: 'model/gltf+json',
  txt: 'text/plain; charset=utf-8', webmanifest: 'application/manifest+json',
});
const compressible = /^(text\/|application\/(?:json|wasm|manifest)|image\/svg|model\/gltf\+json)/;
const safePath = /^\/(?:[a-zA-Z0-9_-][a-zA-Z0-9_.-]*(?:\/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*)*)?$/;

function asset(name, contents) {
  const type = mediaTypes[name.split('.').at(-1)];
  if (!type) return null;
  const variants = { identity: contents };
  if (contents.length >= 512 && compressible.test(type)) {
    variants.gzip = gzipSync(contents);
    variants.br = brotliCompressSync(contents, { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } });
  }
  return { type, variants: Object.fromEntries(Object.entries(variants).map(([key, body]) => [key,
    {body, etag: `"${createHash('sha256').update(body).digest('base64url')}"`},
  ])) };
}
async function staticAssets(root, vendorDir) {
  const assets = new Map();
  async function scan(base, prefix) {
    for (const entry of await readdir(base, { withFileTypes: true })) {
      const url = `${prefix}/${entry.name}`;
      const target = join(base, entry.name);
      if (!safePath.test(url)) continue;
      if (entry.isDirectory()) await scan(target, url);
      else if (entry.isFile() && Object.hasOwn(mediaTypes, entry.name.split('.').at(-1))) {
        assets.set(url, asset(entry.name, await readFile(target)));
      }
    }
  }
  await scan(root, '');
  // Keep the stable client import, but load only Three's minified WebGL module
  // graph. Avoid transferring/parsing the development bundles (or exposing
  // unused CJS, unminified and WebGPU builds).
  for (const [url, name] of [
    ['/vendor/three.module.js', 'three.module.min.js'],
    ['/vendor/three.core.min.js', 'three.core.min.js'],
  ]) {
    assets.set(url, asset(name, await readFile(join(vendorDir, name))));
  }
  assets.set('/vendor/three-license.txt', asset('three-license.txt', await readFile(join(vendorDir, '..', 'LICENSE'))));
  if (!assets.has('/index.html')) throw new Error('Missing battlefield entry (web/index.html)');
  assets.set('/', assets.get('/index.html'));
  return assets;
}
function bestEncoding(accept, variants) {
  const preferences = new Map(String(accept ?? '').toLowerCase().split(',').map((part) => {
    const [name, q] = part.trim().split(';');
    return [name, q === undefined ? 1 : Number(q.trim().replace(/^q=/, ''))];
  }));
  let selected = 'identity';
  let quality = 0;
  for (const encoding of ['br', 'gzip', 'identity']) {
    const weight = preferences.get(encoding) ?? (encoding === 'identity' ? 0.001 : preferences.get('*') ?? 0);
    if (variants[encoding] && weight > quality) {
      selected = encoding;
      quality = weight;
    }
  }
  return selected;
}
function sendJson(req, res, status, value) {
  const body = JSON.stringify(value);
  res.writeHead(status, {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(body)});
  res.end(req.method === 'HEAD' ? undefined : body);
}
function secureOrigin(value) {
  const url = new URL(value);
  if (!['https:', 'http:'].includes(url.protocol) || url.origin !== value ||
    (url.protocol === 'http:' && !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))) {
    throw new Error('PUBLIC_ORIGIN must be an exact HTTPS origin, or loopback for local tests');
  }
  return url;
}

export async function createApplication({
  origin = process.env.PUBLIC_ORIGIN || `http://localhost:${process.env.PORT || 8080}`,
  revision = process.env.RELEASE_SHA || 'development',
  staticDir = join(HERE, 'web'), vendorDir = join(HERE, 'node_modules/three/build'),
  identityFactory, gameInstaller, telemetry = process.env.NODE_ENV === 'production',
} = {}) {
  const publicUrl = secureOrigin(origin);
  const assets = await staticAssets(staticDir, vendorDir);
  const wsOrigin = `${publicUrl.protocol === 'https:' ? 'wss:' : 'ws:'}//${publicUrl.host}`;
  const headers = {
    'Content-Security-Policy': ["default-src 'self'", "script-src 'self'", "style-src 'self'", "style-src-attr 'unsafe-inline'",
      `connect-src 'self' ${wsOrigin}`, "img-src 'self' data:", "media-src 'self'", "object-src 'none'", "base-uri 'none'",
      "frame-ancestors 'none'", "form-action 'self'"].join('; '),
    'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer', 'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
    'Cross-Origin-Resource-Policy': 'same-origin',
  };
  if (publicUrl.protocol === 'https:') headers['Strict-Transport-Security'] = 'max-age=31536000';

  let game, closing = false;
  let httpRequests = 0, serverErrors = 0;
  const eventLoop = monitorEventLoopDelay({ resolution: 20 });
  const status = () => ({...game?.status(), revision, uptimeSeconds: Math.floor(process.uptime()),
    memoryMiB: Math.round(process.memoryUsage().rss / (1024 ** 2)),
    eventLoopP95Ms: Math.round(eventLoop.percentile(95) / 1e5) / 10,
  });
  const identity = await (identityFactory ?? (await import('./identity/index.mjs')).createIdentity)({
    origin, defaults, status, beforeLogout: (session) => game?.drainSession?.(session),
  });
  const server = createServer({maxHeaderSize: 8192, requestTimeout: 10_000, headersTimeout: 8_000, keepAliveTimeout: 5000});
  server.on('request', (req, res) => {
    httpRequests++;
    void (async () => {
      for (const [header, value] of Object.entries(headers)) res.setHeader(header, value);
      const path = (req.url || '').split('?', 1)[0];
      if (!safePath.test(path) || path.split('/').some((part) => part === '.' || part === '..' || part.startsWith('.'))) {
        return sendJson(req, res, 404, {error:'not_found'});
      }
      const readOnly = req.method === 'GET' || req.method === 'HEAD';
      if (path === '/healthz' && readOnly) return sendJson(req, res, closing ? 503 : 200, {ok: !closing, revision});
      if (closing) return sendJson(req, res, 503, {error:'restarting'});
      if (path.startsWith('/api/')) {
        res.setHeader('Cache-Control', 'no-store');
        if ((req.headers.origin && req.headers.origin !== origin) ||
          (!readOnly && req.headers.origin !== origin) || req.headers['sec-fetch-site'] === 'cross-site') {
          return sendJson(req, res, 403, {error:'forbidden_origin'});
        }
        if (await identity.handle(req, res)) return;
        return sendJson(req, res, 404, {error:'not_found'});
      }
      if (!readOnly) {
        res.setHeader('Allow', 'GET, HEAD');
        return sendJson(req, res, 405, {error:'method_not_allowed'});
      }
      const file = assets.get(path);
      if (!file) return sendJson(req, res, 404, {error:'not_found'});
      const encoding = bestEncoding(req.headers['accept-encoding'], file.variants);
      const {body, etag} = file.variants[encoding];
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Content-Type', file.type);
      res.setHeader('ETag', etag);
      res.setHeader('Vary', 'Accept-Encoding');
      if (encoding !== 'identity') res.setHeader('Content-Encoding', encoding);
      if (req.headers['if-none-match'] === etag) {
        res.writeHead(304);
        return res.end();
      }
      res.setHeader('Content-Length', body.length);
      res.writeHead(200);
      return res.end(req.method === 'HEAD' ? undefined : body);
    })().catch(() => {
      serverErrors++;
      if (!res.headersSent) sendJson(req, res, 500, {error:'unavailable'});
      else if (!res.writableEnded) res.destroy();
    });
  });
  // Let the game validate every /play upgrade (including disallowed queries).
  // Unrelated paths never reach a second protocol implementation.
  server.on('upgrade', (req, socket) => {
    if (req.url?.split('?', 1)[0] === '/play' && !closing) return;
    socket.on('error', () => socket.destroy());
    const status = closing ? '503 Service Unavailable' : '404 Not Found';
    socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    socket.setTimeout(750, () => socket.destroy());
  });
  game = (gameInstaller ?? (await import('./server/game.mjs')).installGame)({
    server, origin, config: identity.config, onStats: identity.onStats, sessionFor: identity.sessionFor,
    trustAlb: process.env.IRON_TRUST_ALB === '1',
  });
  eventLoop.enable();
  const interval = telemetry ? setInterval(() => {
    // Snapshot is produced by the server; never log per-player profiles, headers or input.
    const snapshot = status();
    const { revision, uptimeSeconds, memoryMiB, eventLoopP95Ms, humans, bots, connections, capacity,
      tick, tickMs, tickP95Ms, droppedTicks, statsErrors, joins, messages, combatKills } = snapshot;
    const finite = (v) => Number.isFinite(v) ? v : undefined;
    console.info(JSON.stringify({type:'iron-health', revision, uptimeSeconds, memoryMiB, eventLoopP95Ms,
      humans:finite(humans), bots:finite(bots), connections:finite(connections), capacity:finite(capacity),
      tick:finite(tick), tickMs:finite(tickMs), tickP95Ms:finite(tickP95Ms), droppedTicks:finite(droppedTicks),
      statsErrors:finite(statsErrors), joins:finite(joins), messages:finite(messages), combatKills:finite(combatKills), httpRequests, serverErrors}));
    httpRequests = serverErrors = 0;
    eventLoop.reset();
  }, 60_000).unref() : null;
  async function close() {
    if (closing) return;
    closing = true;
    clearInterval(interval);
    eventLoop.disable();
    const httpClosed = new Promise((resolve) => server.close(resolve));
    await game.close();
    await identity.close?.();
    await httpClosed;
  }
  return {server, close, status};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.env.NODE_ENV === 'production') {
    if (!process.env.PUBLIC_ORIGIN?.startsWith('https://')) throw new Error('A public HTTPS origin is required in production');
    if (!/^[a-f0-9]{40}$/.test(process.env.RELEASE_SHA || '')) throw new Error('The source commit SHA is required in production');
  }
  const port = Number(process.env.PORT || 8080);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid port');
  const app = await createApplication();
  app.server.listen(port, process.env.HOST || (process.env.NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1'), () => {
    console.info(JSON.stringify({type:'iron-start', port, revision:app.status().revision}));
  });
  for (const signal of ['SIGINT','SIGTERM']) process.once(signal, () => {
    const emergency = setTimeout(() => process.exit(1), 12_000);
    app.close().then(() => { clearTimeout(emergency); }).catch(() => { process.exitCode = 1; });
  });
}
