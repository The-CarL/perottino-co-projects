import assert from 'node:assert/strict';

const [host, build] = process.argv.slice(2);
if (!host || !/^[a-f0-9]{40}$/.test(build ?? '')) throw new Error('Usage: node smoke.mjs <absolute https URL> <full Git SHA>');
const base = new URL(host);
assert.equal(base.protocol, 'https:');
assert.equal(base.username + base.password + base.search + base.hash, '');
const allowed = base.hostname === 'game.apps.co.carloperottino.com' || /^[a-z0-9]+\.lambda-url\.[a-z0-9-]+\.on\.aws$/.test(base.hostname);
assert(allowed, 'Expected exact game hostname or a Lambda-managed Function URL');
assert.notEqual(process.env.NODE_TLS_REJECT_UNAUTHORIZED, '0', 'TLS validation must be enabled');
function request(path, method = 'GET') {
  return fetch(new URL(path, base), { method, redirect: 'manual', signal: AbortSignal.timeout(12_000) });
}
const result = await request('/healthz');
assert.equal(result.status, 200);
assert.deepEqual(await result.json(), { status: 'ok', mode: 'solo-preview', build });
const landing = await request('/');
assert.equal(landing.status, 200);
assert.equal(landing.headers.get('x-game-build'), build);
assert.equal(landing.headers.get('cache-control'), 'no-store');
assert.match(landing.headers.get('content-security-policy') ?? '', /frame-ancestors 'none'/);
const html = await landing.text();
assert.match(html, /Lantern Relay/i);
assert.match(html, /preview/i);
for (const asset of ['/style.css', '/game.js']) {
  const assetHead = await request(asset, 'HEAD');
  assert.equal(assetHead.status, 200);
  assert.equal(assetHead.headers.get('x-game-build'), build);
}
assert.equal((await request('/api/play/join', 'POST')).status, 404);
assert.equal((await request('/account')).status, 404);
assert([403, 405].includes((await request('/', 'POST')).status));
console.log(JSON.stringify({ host: base.hostname, build, tls: 'certificate and hostname validated by Node', preview: true, negativeRoutes: true }));
