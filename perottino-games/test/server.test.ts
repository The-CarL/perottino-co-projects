import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { test } from 'node:test';
import { WebSocket } from 'ws';
import { createGameServer } from '../src/server.js';

const token = () => randomBytes(32).toString('hex');
// Use an HTTPS public origin as seen behind a proxy, and loopback for test traffic.
const origin = 'https://plot.example.test';

async function launch(invites: string[]) {
  const game = createGameServer({ origin, invites, sessionKey: token(), db: ':memory:' });
  game.server.listen(0, '127.0.0.1');
  await once(game.server, 'listening');
  const address = game.server.address();
  assert(address && typeof address === 'object');
  const base = `127.0.0.1:${address.port}`;
  const login = (value: string, requestOrigin = origin) => fetch(`http://${base}/session`, {
    method: 'POST', headers: { Origin: requestOrigin, 'Content-Type': 'application/json' }, body: JSON.stringify({ token: value }),
  });
  const socket = (cookie?: string, requestOrigin = origin) => new WebSocket(`ws://${base}/live`, { origin: requestOrigin, headers: cookie ? { Cookie: cookie } : {} });
  const getCookie = async (invite: string) => {
    const res = await login(invite);
    assert.equal(res.status, 204);
    const cookie = res.headers.get('set-cookie')!;
    assert.match(cookie, /HttpOnly; SameSite=Strict; Secure/);
    return cookie.split(';')[0]!;
  };
  return { ...game, base, login, socket, getCookie };
}
function rejected(ws: WebSocket) {
  return new Promise<number | undefined>((resolve, reject) => {
    ws.once('unexpected-response', (req, res) => { res.resume(); req.destroy(); resolve(res.statusCode); });
    ws.once('error', reject);
    ws.once('open', () => { ws.terminate(); reject(new Error('Upgrade should have been denied')); });
  });
}
async function action(ws: WebSocket, data: object) {
  const requestId = token();
  const response = new Promise<any>((resolve, reject) => {
    const closed = () => { ws.off('message', receive); reject(new Error('Socket closed before response')); };
    const receive = (raw: Buffer) => {
      const message = JSON.parse(String(raw));
      if (message.requestId !== requestId) return;
      ws.off('message', receive);
      ws.off('close', closed);
      resolve(message);
    };
    ws.on('message', receive);
    ws.once('close', closed);
  });
  ws.send(JSON.stringify({ ...data, requestId }));
  return response;
}

test('HTTP and WebSocket access require an invite session, independent of room codes', { timeout: 8_000 }, async () => {
  const invite = token();
  const g = await launch([invite]);
  try {
    assert.equal((await fetch(`http://${g.base}/session`)).status, 401);
    assert.equal((await g.login(invite, 'https://other.example.test')).status, 403);
    const cookie = await g.getCookie(invite);
    assert.equal((await fetch(`http://${g.base}/session`, { headers: { Cookie: cookie } })).status, 204);
    assert.equal(await rejected(g.socket()), 401);
    assert.equal(await rejected(g.socket(cookie, 'https://other.example.test')), 403);
    assert.equal(await rejected(g.socket(`${cookie.slice(0, -1)}z`)), 401);
    const host = g.socket(cookie);
    await once(host, 'open');
    const room = await action(host, { type: 'create' });
    assert.equal(room.type, 'state');
    assert.equal((await g.login(room.code)).status, 401);
  } finally { await g.close(); }
});

test('mobile shell is credential-free; QR and heartbeat require an invite session', { timeout: 8_000 }, async () => {
  const invite = token();
  const g = await launch([invite]);
  try {
    const base = `http://${g.base}`;
    const response = await fetch(`${base}/?room=ABC12345`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-security-policy')!, /connect-src 'self' wss:\/\/plot\.example\.test/);
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
    const html = await response.text();
    assert.match(html, /<meta name="viewport"/);
    assert.match(html, /src="\/app\.js"/);
    assert(!html.includes(invite));
    const qrPath = `${base}/room-qr?room=ABC12345`;
    assert.equal((await fetch(qrPath)).status, 401);
    const cookie = await g.getCookie(invite);
    const headers = { Cookie: cookie };
    assert.equal((await fetch(`${base}/room-qr?room=bad`, { headers })).status, 400);
    const qr = await fetch(qrPath, { headers });
    assert.equal(qr.status, 200);
    assert.equal(qr.headers.get('content-type'), 'image/svg+xml');
    assert.match(await qr.text(), /^<svg/);
    const ws = g.socket(cookie);
    await once(ws, 'open');
    const pong = once(ws, 'message');
    ws.send(JSON.stringify({ type: 'ping' }));
    assert.deepEqual(JSON.parse(String((await pong)[0])), { type: 'pong' });
  } finally { await g.close(); }
});

test('20 connected test players across three rooms; WebSocket reconnect restores a private choice', { timeout: 10_000 }, async () => {
  const invites = Array.from({ length: 20 }, token);
  const g = await launch(invites);
  try {
    const cookies = await Promise.all(invites.map(g.getCookie));
    const clients = await Promise.all(cookies.map(async cookie => {
      const ws = g.socket(cookie);
      await once(ws, 'open');
      return ws;
    }));
    const groups = [clients.slice(0, 6), clients.slice(6, 13), clients.slice(13)];
    const codes: string[] = [];
    for (const group of groups) {
      const host = group[0]!;
      const created = await action(host, { type: 'create' });
      codes.push(created.code);
      for (const guest of group.slice(1)) assert.equal((await action(guest, { type: 'join', code: created.code })).code, created.code);
      const started = await action(host, { type: 'start' });
      assert.equal(started.count, group.length);
      assert.equal(started.round.stage, 'choosing');
      assert.equal((await action(host, { type: 'choose', round: started.round.id, choice: 1 })).round.ownChoice, 1);
    }
    assert.equal(new Set(codes).size, 3);
    const closed = once(clients[0]!, 'close');
    clients[0]!.terminate();
    await closed;
    const returning = g.socket(cookies[0]);
    await once(returning, 'open');
    const resumed = await action(returning, { type: 'join', code: codes[0] });
    assert.equal(resumed.count, 6);
    assert.equal(resumed.round.ownChoice, 1);
    const guestView = await action(clients[1]!, { type: 'join', code: codes[0] });
    assert.equal(guestView.round.ownChoice, null);
    assert.equal(guestView.round.submitted, 1);
    assert.equal('totals' in guestView.round, false);
  } finally { await g.close(); }
});
