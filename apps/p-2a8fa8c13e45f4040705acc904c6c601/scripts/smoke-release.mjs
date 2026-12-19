// Tests exactly the Iron Meridian public entrypoint. Optionally route directly to
// the owned ALB before DNS cutover, retaining normal SNI, Host and cert validation.
import { strict as assert } from 'node:assert';
import { lookup } from 'node:dns';
import { request } from 'node:https';
import { setTimeout as delay } from 'node:timers/promises';
import { WebSocket } from 'ws';

const hostname = 'game.apps.co.carloperottino.com';
const origin = `https://${hostname}`;
const revision = process.argv[2];
const alb = process.argv[3];
assert(/^[a-f0-9]{40}$/.test(revision ?? ''), 'Usage: node scripts/smoke-release.mjs <expected Git SHA> [owned-alb.us-east-1.elb.amazonaws.com]');
if (alb) assert(/^[a-z0-9-]+\.us-east-1\.elb\.amazonaws\.com$/.test(alb), 'Only specify your verified us-east-1 ELB DNS name');
const routing = alb ? { lookup(host, options, cb) {
  assert.equal(host, hostname);
  lookup(alb, options, cb);
} } : {};
const sockets = [];

function get(path) {
  return new Promise((resolve, reject) => {
    const req = request(`${origin}${path}`, { ...routing, timeout:6000, headers:{accept:'application/json, text/html'} }, (res) => {
      const peer = res.socket.getPeerCertificate();
      if (!res.socket.authorized || !peer?.valid_to) {
        req.destroy(new Error('Valid public TLS chain required'));
        return;
      }
      const tls = {validTo:peer.valid_to, protocol:res.socket.getProtocol()};
      const chunks = [];
      let n = 0;
      res.on('data', (part) => {
        n += part.length;
        if (n > 128_000) req.destroy(new Error('Unexpectedly large smoke response'));
        else chunks.push(part);
      });
      res.on('end', () => resolve({status:res.statusCode, headers:res.headers, data:Buffer.concat(chunks).toString('utf8'), tls}));
      res.on('error', reject);
    });
    req.once('timeout', () => req.destroy(new Error(`Timed out on ${path}`)));
    req.once('error', reject);
    req.end();
  });
}
function withTimeout(factory) {
  let timer;
  return Promise.race([factory(), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Timed out on WSS')), 8000); })]).finally(() => clearTimeout(timer));
}
function guest() {
  return withTimeout(() => new Promise((resolve, reject) => {
    const ws = new WebSocket(`wss://${hostname}/play`, {origin, ...routing, handshakeTimeout:6000});
    const peer = {ws, id:null, states:0, others:new Set(), acked:false, firstStateMs:null};
    sockets.push(ws);
    const started = performance.now();
    ws.on('error', reject);
    ws.on('close', (code) => { if (!peer.acked) reject(new Error(`Guest closed (${code})`)); });
    ws.on('message', (data) => {
      const msg = JSON.parse(data);
      if (msg.type === 'welcome') {
        peer.id = msg.id;
        ws.send(JSON.stringify({type:'input', seq:1, mx:0, my:0, aim:1, fire:false}));
      } else if (msg.type === 'state' && peer.id) {
        peer.firstStateMs ??= Math.round(performance.now() - started);
        peer.states++;
        for (const p of msg.players) if (p.id !== peer.id && p.bot === false) peer.others.add(p.id);
        if (msg.ack >= 1) peer.acked = true;
        if (peer.acked) resolve(peer);
      }
    });
  }));
}
function deniedOrigin() {
  return withTimeout(() => new Promise((resolve, reject) => {
    const ws = new WebSocket(`wss://${hostname}/play`, {origin:'https://example.invalid', ...routing, handshakeTimeout:6000});
    sockets.push(ws);
    ws.on('error', (err) => {
      if (err.message.includes('Unexpected server response: 403')) resolve();
      else reject(err);
    });
    ws.on('open', () => reject(new Error('Untrusted WebSocket origin accepted')));
  }));
}

try {
  const [health, page, admin, account] = await Promise.all([get('/healthz'), get('/'), get('/api/admin'), get('/api/account')]);
  assert.equal(health.status, 200);
  assert.deepEqual(JSON.parse(health.data), {ok:true, revision});
  assert.equal(page.status, 200);
  assert.match(page.data, /Iron Meridian/i);
  assert.equal(admin.status, 401);
  assert.equal(account.status, 200);
  assert.equal(JSON.parse(account.data).account, null);
  assert.equal(JSON.parse(account.data).available, true, 'Account support must be configured');
  await deniedOrigin();
  const [a,b] = await Promise.all([guest(), guest()]);
  for (let i = 0; i < 40 && (!a.others.has(b.id) || !b.others.has(a.id)); i++) await delay(50);
  assert(a.id !== b.id && a.others.has(b.id) && b.others.has(a.id), 'Guests did not encounter each other');
  console.log(JSON.stringify({origin, revision, route:alb ? 'owned preflight ALB' : 'public DNS', tls:health.tls, secureGuestPage:true,
    accountAvailable:true, unauthenticatedAdminDenied:true, unrelatedOriginDenied:true, guestPairCoVisible:true,
    guestFirstStateMs:[a.firstStateMs, b.firstStateMs]}, null, 2));
} finally {
  for (const socket of sockets) socket.terminate();
}
