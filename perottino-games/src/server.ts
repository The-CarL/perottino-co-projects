import { createServer } from 'node:http';
import type { IncomingMessage } from 'node:http';
import { readFileSync } from 'node:fs';
import QRCode from 'qrcode';
import { WebSocket, WebSocketServer } from 'ws';
import { Access } from './access.js';
import { roomCode, Rooms, view } from './rooms.js';

const assets = new Map<string, { type: string; bytes: Buffer }>(([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/app.css', ['app.css', 'text/css; charset=utf-8']],
] as const).map(([path, [file, type]]) => [path, { type, bytes: readFileSync(new URL(`../../public/${file}`, import.meta.url)) }]));

type Options = { origin: string; sessionKey: string; invites: string[]; db: string };
const expectedErrors = new Set(['room_unavailable', 'room_not_found', 'bad_code', 'room_full', 'already_started', 'host_only', 'round_in_progress', 'need_three_players', 'not_in_room', 'no_round', 'stale_round', 'bad_choice', 'round_closed', 'bad_action']);
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('bad_action');
  return value as Record<string, unknown>;
}
async function readJSON(req: IncomingMessage): Promise<unknown> {
  // Drain oversized requests without retaining their contents.
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    const bytes = Buffer.from(chunk);
    length += bytes.length;
    if (length <= 1024) chunks.push(bytes);
    else { req.resume(); throw new Error('bad_action'); }
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
export function createGameServer(options: Options) {
  const url = new URL(options.origin);
  if (url.origin !== options.origin || (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))) throw new Error('Use an HTTPS origin outside loopback');
  const socketOrigin = url.origin.replace(/^http/, 'ws');
  const access = new Access(options.invites, options.sessionKey, url.protocol === 'https:');
  const rooms = new Rooms(options.db);
  const server = createServer({ requestTimeout: 10_000 }, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', `default-src 'self'; connect-src 'self' ${socketOrigin}; base-uri 'none'; frame-ancestors 'none'; form-action 'self'`);
    const send = (status: number) => { res.writeHead(status); res.end(); };
    if (req.url === '/session' && req.method === 'POST') {
      if (req.headers.origin !== options.origin || req.headers['content-type'] !== 'application/json') return send(403);
      try {
        const cookie = access.issue(object(await readJSON(req)).token);
        if (!cookie) return send(401);
        res.setHeader('Set-Cookie', cookie);
        return send(204);
      } catch { return send(400); }
    }
    const path = req.url?.split('?')[0] ?? '';
    const asset = assets.get(path);
    // The shell contains no room data. A same-origin request checks access after
    // navigation, including when a link was opened from another site or app.
    if (asset && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': asset.type }); res.end(asset.bytes); return;
    }
    if (!access.player(req.headers.cookie)) return send(401);
    if (req.url === '/session' && req.method === 'GET') return send(204);
    if (path === '/room-qr' && req.method === 'GET') {
      const code = new URL(req.url!, options.origin).searchParams.get('room') ?? '';
      if (!roomCode.test(code)) return send(400);
      try {
        const svg = await QRCode.toString(new URL(`/?room=${code}`, options.origin).href, { type: 'svg', errorCorrectionLevel: 'M' });
        res.writeHead(200, { 'Content-Type': 'image/svg+xml' }); res.end(svg); return;
      } catch { return send(500); }
    }
    return send(404);
  });
  const wss = new WebSocketServer({ noServer: true, maxPayload: 2048, perMessageDeflate: false });
  type Peer = { socket: WebSocket; player: string; cookie: string | undefined; code?: string; alive: boolean };
  const peers = new Set<Peer>();
  server.on('upgrade', (req, socket, head) => {
    const status = req.url !== '/live' ? '404 Not Found'
      : req.headers.origin !== options.origin ? '403 Forbidden'
      : !access.player(req.headers.cookie) ? '401 Unauthorized' : null;
    if (status) { socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`); return; }
    wss.handleUpgrade(req, socket, head, ws => connect(ws, req.headers.cookie));
  });
  function send(peer: Peer, message: unknown) {
    if (peer.socket.readyState !== WebSocket.OPEN) return;
    if (peer.socket.bufferedAmount > 64 * 1024 || !access.player(peer.cookie)) { peer.socket.terminate(); return; }
    peer.socket.send(JSON.stringify(message));
  }
  function connect(socket: WebSocket, cookie: string | undefined) {
    const player = access.player(cookie);
    if (!player) { socket.terminate(); return; }
    const peer: Peer = { socket, player, cookie, alive: true };
    peers.add(peer);
    socket.on('close', () => peers.delete(peer));
    socket.on('error', () => socket.terminate());
    socket.on('pong', () => { peer.alive = true; });
    socket.on('message', (bytes, binary) => {
      if (!access.player(cookie)) { socket.terminate(); return; }
      let requestId: string | undefined;
      try {
        if (binary) throw new Error('bad_action');
        const action = object(JSON.parse(bytes.toString()));
        if (typeof action.requestId === 'string' && action.requestId.length <= 64) requestId = action.requestId;
        if (action.type === 'ping') { send(peer, { type: 'pong' }); return; }
        const room = action.type === 'create' ? rooms.create(player)
          : action.type === 'join' && typeof action.code === 'string' ? rooms.join(action.code.trim().toUpperCase(), player)
          : action.type === 'start' && peer.code ? rooms.start(peer.code, player)
          : action.type === 'choose' && peer.code && typeof action.choice === 'number' && typeof action.round === 'number' ? rooms.choose(peer.code, player, action.choice, action.round)
          : (() => { throw new Error('bad_action'); })();
        peer.code = room.code;
        for (const recipient of peers) if (recipient.code === room.code) send(recipient, { type: 'state', ...view(room, recipient.player), ...(peer === recipient && requestId !== undefined ? { requestId } : {}) });
      } catch (error) {
        const code = error instanceof SyntaxError ? 'bad_action' : error instanceof Error && expectedErrors.has(error.message) ? error.message : 'internal_error';
        if (code === 'internal_error') console.error('Unexpected game operation failure');
        send(peer, { type: 'error', code, requestId });
      }
    });
  }
  const heartbeat = setInterval(() => {
    for (const peer of peers) {
      if (!peer.alive || !access.player(peer.cookie)) { peer.socket.terminate(); continue; }
      if (peer.socket.readyState === WebSocket.OPEN) { peer.alive = false; peer.socket.ping(); }
    }
  }, 25_000).unref();
  return { server, close: () => {
    clearInterval(heartbeat);
    for (const peer of peers) peer.socket.terminate();
    wss.close();
    rooms.close();
    return new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
  } };
}
