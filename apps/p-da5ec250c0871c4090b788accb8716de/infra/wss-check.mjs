// Run from a built checkout (npm ci). Safe anonymous smoke, no credentials.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { lookup } from 'node:dns';
import { inflateRawSync } from 'node:zlib';
import WebSocket from 'ws';

const origin = 'https://game.apps.co.carloperottino.com';
const url = 'wss://' + new URL(origin).host + '/live';
const [, , upstream] = process.argv;
if (upstream) assert(/^[a-z0-9-]+\.us-east-1\.elb\.amazonaws\.com$/.test(upstream));
const options = {
  handshakeTimeout: 8000, maxPayload: 1_000_000, perMessageDeflate: false,
  ...(upstream && { lookup: (_host, opts, cb) => lookup(upstream, opts, cb) }),
};
const sockets = new Set();
function socket(webOrigin) {
  const ws = new WebSocket(url, { ...options, origin: webOrigin });
  ws.on('error', () => {}); // operation-local waits handle errors
  sockets.add(ws);
  return ws;
}
function observe(ws, event, test, timeout = 10000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(new Error(`Timed out waiting for ${event}`)), timeout);
    function finish(err, value) {
      clearTimeout(timer);
      ws.off(event, onEvent);
      ws.off('error', finish);
      if (err) reject(err); else resolve(value);
    }
    function onEvent(...items) {
      try {
        const v = test(...items);
        if (v) finish(null, v);
      } catch (err) { finish(err); }
    }
    ws.on(event, onEvent).once('error', finish);
  });
}
const message = (ws, f) => observe(ws, 'message', (buf, binary) => f(
  JSON.parse(binary ? inflateRawSync(buf, { maxOutputLength: 512_000 }) : buf), binary,
));
const send = (ws, value) => ws.send(JSON.stringify(value));
const id = randomBytes(3).toString('hex');
async function join(label) {
  const ws = socket(origin);
  await observe(ws, 'open', () => true);
  const welcome = message(ws, (data, binary) => !binary && data.type === 'welcome' && data);
  send(ws, { type: 'join', name: `QA-${label}-${id}` });
  const data = await welcome;
  assert.equal(data.session, null, 'Anonymous instant entry');
  assert.equal(data.profile.name, `QA-${label}-${id}`);
  return { ws, id: data.id };
}
try {
  const cross = socket('https://example.invalid');
  const denied = await observe(cross, 'unexpected-response', (_req, res) => {
    res.resume();
    return res.statusCode;
  });
  assert.equal(denied, 403, 'Untrusted Origin must be rejected');
  cross.terminate();
  const [a, b] = await Promise.all([join('A'), join('B')]);
  assert.notEqual(a.id, b.id);
  function arena(data, binary) {
    return binary && [a.id, b.id].every(id => data.players.some(p => p.id === id && !p.bot)) && data;
  }
  const [frame] = await Promise.all([message(a.ws, arena), message(b.ws, arena)]);
  assert(frame.players.some(p => p.bot), 'Live bots present');
  const pong = message(a.ws, (data, binary) => !binary && data.type === 'pong' && data.at === 42 && data);
  send(a.ws, { type: 'ping', at: 42 });
  await pong;
  const shot = message(b.ws, (data, binary) => binary && data.events.some(e => e.type === 'shot' && e.id === a.id));
  const fire = setInterval(() => send(a.ws, { type: 'input', x: 0, y: 0, aim: 0, fire: true }), 150);
  try { await shot; } finally { clearInterval(fire); }
  const leave = observe(a.ws, 'close', () => true);
  a.ws.close();
  await leave;
  const c = await join('R');
  assert.notEqual(c.id, a.id);
  await message(b.ws, (data, binary) => binary && data.players.some(p => p.id === c.id)
    && !data.players.some(p => p.id === a.id));
  console.log(JSON.stringify({ route: upstream ? 'ALB direct with production SNI' : 'public DNS',
    wrongOrigin: denied, twoGuestsInSameArena: true, bots: true, pingPong: true,
    orbInputSeenByOtherGuest: true, guestRejoined: true }));
} finally {
  for (const ws of sockets) ws.terminate();
}
