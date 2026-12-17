// Production transport check. The optional ALB name changes only address
// lookup: TLS still verifies the full public hostname and trusted CA chain.
import assert from 'node:assert/strict';
import { lookup } from 'node:dns';
import { request } from 'node:https';

const origin = 'https://game.apps.co.carloperottino.com';
const host = new URL(origin).hostname;
const [, , version, upstream] = process.argv;
const sha = /^[0-9a-f]{40}$/;

if (version === 'check-unused' && !upstream) {
  const endpoints = ['https://dns.google/resolve', 'https://cloudflare-dns.com/dns-query'];
  await Promise.all(endpoints.flatMap(endpoint => ['A', 'CNAME'].map(async type => {
    const response = await fetch(`${endpoint}?name=${host}.&type=${type}`, {
      headers: { Accept: 'application/dns-json' }, signal: AbortSignal.timeout(8000),
    });
    assert(response.ok, `DNS check for ${host} returned ${response.status}`);
    const answer = await response.json();
    assert(answer.Status === 3 && !answer.Answer?.length,
      `${host} is already in DNS or lookup is inconclusive; refusing DNS write`);
  })));
  console.log(`Two independent public resolvers return NXDOMAIN for ${host}.`);
} else {
  assert(sha.test(version || ''), 'Usage: node infra/https-check.mjs RELEASE_SHA [OWNED_ALB_DNS]');
  if (upstream) assert(/^[a-z0-9-]+\.us-east-1\.elb\.amazonaws\.com$/.test(upstream), 'Expected owned ALB DNS');
  function get(path, limit = 3_000_000) {
    return new Promise((resolve, reject) => {
      const req = request(origin + path, {
        agent: false, signal: AbortSignal.timeout(12_000),
        ...(upstream && { lookup: (_host, opts, cb) => lookup(upstream, opts, cb) }),
      }, res => {
        const { authorized: caVerified } = res.socket;
        const tls = res.socket.getProtocol();
        const bufs = [];
        let size = 0;
        res.on('data', b => {
          size += b.length;
          if (size > limit) return req.destroy(new Error(`Response exceeded ${limit} bytes for ${path}`));
          bufs.push(b);
        });
        res.on('error', reject);
        res.on('end', () => resolve({
          body: Buffer.concat(bufs).toString(), status: res.statusCode, type: res.headers['content-type'],
          tls, caVerified,
        }));
      });
      req.on('error', reject);
      req.end();
    });
  }
  const [health, root, admin] = await Promise.all([get('/healthz', 32768), get('/'), get('/api/admin', 32768)]);
  assert.equal(health.status, 200, '/healthz');
  assert.equal(JSON.parse(health.body).version, version, 'Deployed SHA');
  assert(health.caVerified && ['TLSv1.2', 'TLSv1.3'].includes(health.tls), 'Trusted HTTPS chain');
  assert.equal(root.status, 200, 'Game index');
  assert.match(root.type, /^text\/html/);
  const asset = root.body.match(/<script\b[^>]*\bsrc=["'](\/assets\/[A-Za-z0-9_.-]+\.js)["']/)?.[1];
  assert(asset, 'Built module script in game index');
  const script = await get(asset, 8_000_000);
  assert.equal(script.status, 200, 'Built JS asset');
  assert.match(script.type, /^(?:text|application)\/javascript/);
  assert([401, 403].includes(admin.status), 'Guest cannot read admin endpoint');
  console.log(JSON.stringify({ origin, version, verifiedTLS: health.tls, caVerified: health.caVerified,
    route: upstream ? 'ALB direct with production SNI' : 'public DNS', index: root.status, asset: script.status,
    health: health.status, guestAdmin: admin.status }));
}
