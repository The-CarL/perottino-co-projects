import { createReadStream, promises as fs } from 'node:fs';
import { extname, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import { isIP } from 'node:net';

const zip = promisify(gzip);
const compressedAssets = new Map();
const compressible = new Set(['.html', '.css', '.js', '.mjs', '.json', '.svg']);

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export function json(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

export function safeOrigin(req, origin) {
  return req.headers.origin === origin;
}

export function requestIp(req, proxy) {
  // The project target security group accepts ingress only from the ALB. ALB appends
  // the actual address at the right; never accept a client-supplied leftmost value.
  const forwarded = proxy && req.headers['x-forwarded-for'];
  const raw = typeof forwarded === 'string' ? forwarded.split(',').at(-1).trim() : '';
  return canonicalIp(raw) || canonicalIp(req.socket.remoteAddress) || 'unknown';
}

function canonicalIp(value) {
  if (typeof value !== 'string' || value.length > 51 || value.includes('%')) return '';
  const family = isIP(value);
  if (family === 4) return value;
  if (family === 6) return new URL(`http://[${value}]`).hostname.slice(1, -1);
  return '';
}

export async function readJson(req, limit = 4096) {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) throw new HttpError(415, 'Use JSON.');
  if (Number(req.headers['content-length']) > limit) { req.resume(); throw new HttpError(413, 'Request too large.'); }
  let count = 0;
  const parts = [];
  // Preserve the socket long enough to return a useful 413 even on chunked requests.
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    count += chunk.length;
    if (count > limit) { req.resume(); throw new HttpError(413, 'Request too large.'); }
    parts.push(chunk);
  }
  let body;
  try { body = JSON.parse(Buffer.concat(parts).toString('utf8')); } catch { throw new HttpError(400, 'Malformed JSON.'); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Expected an object.');
  return body;
}

export function headers(res, { production, policy } = {}) {
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('referrer-policy', 'same-origin');
  res.setHeader('permissions-policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('x-frame-options', 'DENY');
  if (production) res.setHeader('strict-transport-security', 'max-age=31536000');
  res.setHeader('content-security-policy', policy || "default-src 'self'; connect-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; worker-src 'self' blob:");
}

const contentTypes = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.ico': 'image/x-icon', '.avif': 'image/avif',
  '.woff2': 'font/woff2', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.glb': 'model/gltf-binary', '.wasm': 'application/wasm',
};

export async function serveAsset(req, res, path, publicDir, revision) {
  if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Method not allowed.');
  let requestPath;
  try { requestPath = decodeURIComponent(path); } catch { throw new HttpError(400, 'Invalid path.'); }
  if (requestPath === '/' || requestPath === '/game') requestPath = '/index.html';
  if (requestPath === '/admin' || requestPath === '/admin/') requestPath = '/admin.html';
  if (requestPath.split('/').some(piece => piece.startsWith('.')) || requestPath.includes('\\') || requestPath.includes('\0')) throw new HttpError(404, 'Not found.');
  const file = resolve(publicDir, `.${requestPath}`);
  if (!file.startsWith(`${publicDir}${sep}`)) throw new HttpError(404, 'Not found.');
  const kind = extname(file);
  if (!contentTypes[kind]) throw new HttpError(404, 'Not found.');
  const meta = await fs.stat(file).catch(() => null);
  if (!meta?.isFile()) throw new HttpError(404, 'Not found.');
  const canCompress = compressible.has(kind) && meta.size >= 2048 && meta.size <= 2_097_152;
  const accept = /(?:^|,)\s*gzip(?:\s*;\s*q=([0-9.]+))?\s*(?:,|$)/i.exec(req.headers['accept-encoding'] ?? '');
  const withGzip = canCompress && accept && (accept[1] === undefined || Number(accept[1]) > 0);
  const etag = `"${revision}-${meta.size}-${Math.floor(meta.mtimeMs)}${withGzip ? '-gz' : ''}"`;
  const cache = { etag, 'cache-control': (kind === '.html' || kind === '.js' || kind === '.mjs' || kind === '.css') ? 'no-cache' : 'public, max-age=900', ...(canCompress ? { vary: 'Accept-Encoding' } : {}) };
  if (req.headers['if-none-match'] === etag) { res.writeHead(304, cache); res.end(); return; }
  if (withGzip) {
    const key = `${file}:${etag}`;
    let result = compressedAssets.get(key);
    if (!result) {
      result = fs.readFile(file).then(bytes => zip(bytes, { level: 5 })).catch(error => { compressedAssets.delete(key); throw error; });
      if (compressedAssets.size >= 48) compressedAssets.delete(compressedAssets.keys().next().value);
      compressedAssets.set(key, result);
    }
    const bytes = await result;
    res.writeHead(200, { ...cache, 'content-type': contentTypes[kind], 'content-encoding': 'gzip', 'content-length': bytes.length });
    res.end(req.method === 'HEAD' ? undefined : bytes);
    return;
  }
  res.writeHead(200, { ...cache, 'content-type': contentTypes[kind], 'content-length': meta.size });
  if (req.method === 'HEAD') { res.end(); return; }
  const stream = createReadStream(file);
  stream.on('error', () => res.destroy());
  res.on('close', () => stream.destroy());
  stream.pipe(res);
}

export function throttle({ burst, perSecond, maxKeys = 4096 }) {
  const buckets = new Map();
  let swept = 0;
  return (key, now = Date.now()) => {
    if (now - swept > 30_000) {
      for (const [id, item] of buckets) if (now - item.at > 60_000) buckets.delete(id);
      swept = now;
    }
    let item = buckets.get(key);
    if (!item && buckets.size >= maxKeys) return false;
    item ??= { at: now, tokens: burst };
    item.tokens = Math.min(burst, item.tokens + Math.max(0, now - item.at) * perSecond / 1000);
    item.at = now;
    buckets.set(key, item);
    if (item.tokens < 1) return false;
    item.tokens -= 1;
    return true;
  };
}
