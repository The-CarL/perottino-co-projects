import { parseArgs } from 'node:util';
import WebSocket from 'ws';
import { humanSafeError, parseTarget, reportFor, requestTarget, requireCheck, verifyRevision } from './support.mjs';

const { values } = parseArgs({ options: { origin: { type: 'string' }, revision: { type: 'string' },
  local: { type: 'boolean' }, evidence: { type: 'boolean' }, 'identity-fixture': { type: 'boolean' },
  'playable-preview': { type: 'boolean' }, 'staged-alb': { type: 'string' } } });
const target = parseTarget(values);
requireCheck(!values['identity-fixture'] || values.local, 'Fixture identity marker only applies to loopback');
const report = await reportFor(target, 'boundary', values.evidence);
const get = (path, init) => requestTarget(target, path, init);

function originRejection() {
  const url = new URL('/play', target.origin);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return new Promise((resolve) => {
    const ws = new WebSocket(url, { origin: 'https://independent-origin.example.test', handshakeTimeout: 4_000 });
    ws.on('error', () => resolve(0));
    ws.on('open', () => { resolve(101); ws.close(); });
    ws.on('unexpected-response', (_request, response) => {
      resolve(response.statusCode);
      response.destroy();
      ws.terminate();
    });
  });
}

let failed = false;
const check = (name, test) => report.check(name, test).catch(() => { failed = true; });
try {
  report.evidence.release = await report.check('target revision', () => verifyRevision(target));
  await check('HTML is scoped to app origin and has baseline browser security headers', async () => {
    const home = await get('/');
    requireCheck(home.status === 200 && home.headers.get('content-type')?.includes('text/html'), 'Expected a successful HTML landing document');
    const csp = home.headers.get('content-security-policy') ?? '';
    const entries = csp.split(';').map((d) => d.trim());
    requireCheck(["default-src 'self'", "script-src 'self'", "frame-ancestors 'none'"].every((d) => entries.includes(d)), 'Missing same-origin script/default or frame protection');
    requireCheck(home.headers.get('x-content-type-options') === 'nosniff' && home.headers.get('referrer-policy') === 'no-referrer', 'Missing no-sniff or no-referrer response policy');
    if (!values.local) requireCheck(Number(/max-age=(\d+)/i.exec(home.headers.get('strict-transport-security') ?? '')?.[1]) >= 31_536_000, 'Public HTTPS is missing year-long HSTS');
    await home.body?.cancel();
    return { sameOriginPolicy: true, frameProtection: true, hstsRequired: !values.local };
  });
  if (values['playable-preview']) await check('landing document identifies the playable preview and requests no indexing', async () => {
    const home = await get('/');
    requireCheck(home.status === 200 && home.headers.get('content-type')?.includes('text/html'), 'Expected the preview HTML document');
    const html = await home.text();
    const previewTitle = /<title>Iron Meridian [^<]*Playable Preview<\/title>/i.test(html);
    const visiblePreviewLabel = /<small>\s*Playable Preview\s*<\/small>/i.test(html);
    const requestsNoIndex = /<meta\s+name=["']robots["']\s+content=["']noindex["']\s*\/?>/i.test(html);
    requireCheck(previewTitle && visiblePreviewLabel && requestsNoIndex, 'Preview label or noindex marker is missing from the landing document');
    return { previewTitle, visiblePreviewLabel, requestsNoIndex };
  });
  await check('known non-public repository files are not web routes', async () => {
    // Exact application layout only; no generic scanning or sensitive response logging.
    const paths = ['/app.mjs', '/server/game.mjs', '/identity/index.mjs', '/package.json'];
    const statuses = [];
    for (const path of paths) {
      const response = await get(path, { method: 'HEAD' });
      statuses.push(response.status);
      requireCheck(response.status === 404, 'A repository-only file responded as publicly routable');
    }
    return { statuses };
  });
  await check('cross-origin API request is denied', async () => {
    const response = await get('/api/account', { headers: { origin: 'https://independent-origin.example.test' } });
    const status = response.status;
    await response.body?.cancel();
    requireCheck(status === 403 && !response.headers.has('access-control-allow-origin'), 'Expected cross-origin denial without CORS access');
    return { status };
  });
  if (values['identity-fixture']) report.skip('anonymous account and admin server authorization', 'Identity is disabled in this fixture');
  else await check('anonymous request cannot read protected administration', async () => {
    const response = await get('/api/admin');
    const status = response.status;
    await response.body?.cancel();
    requireCheck([401, 403].includes(status), 'No explicit anonymous admin denial');
    requireCheck((response.headers.get('cache-control') ?? '').includes('no-store'), 'Protected response must not be cached');
    return { status };
  });
  if (!values.local) report.skip('untrusted WebSocket Origin denial', 'Only exercised on loopback; live run uses standard browser Origin only');
  else await check('untrusted WebSocket origin cannot join', async () => {
    const status = await originRejection();
    requireCheck(status === 403, 'Expected 403 for a non-game browser Origin');
    return { status };
  });
  report.evidence.releaseAfter = await report.check('unchanged target revision after checks', () => verifyRevision(target));
} catch (error) {
  process.stderr.write(`${humanSafeError(error)}\n`);
  failed = true;
} finally {
  await report.finish();
}
if (failed) process.exitCode = 1;
