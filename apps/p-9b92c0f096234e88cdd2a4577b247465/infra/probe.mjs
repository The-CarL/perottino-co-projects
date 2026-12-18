// Infrastructure-only probe. Never publish this revision in the game DNS.
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
const origin = 'https://game.apps.co.carloperottino.com';
const marker = 'IRON MERIDIAN INFRASTRUCTURE PROBE — NOT THE GAME';
const service = createServer((req, res) => {
  const data = req.url === '/healthz' ? { ok: true, marker } : req.url === '/version'
    ? { releaseSha: process.env.RELEASE_SHA, mode: 'infrastructure-probe', marker } : null;
  res.writeHead(data ? 200 : 404, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(data ?? { error: 'not found', marker }));
});
service.on('upgrade', (req, socket) => {
  const key = req.headers['sec-websocket-key'];
  if (req.url !== '/ws' || req.headers.origin !== origin || req.headers['sec-websocket-version'] !== '13' ||
      typeof key !== 'string' || !/^[A-Za-z0-9+/]{22}==$/.test(key)) {
    socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
    return;
  }
  const accept = createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  const banner = Buffer.from(marker);
  socket.on('error', () => socket.destroy());
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  socket.end(Buffer.concat([Buffer.from([0x81, banner.length]), banner, Buffer.from([0x88, 2, 3, 232])]));
});
service.listen(Number(process.env.PORT ?? 8080), '0.0.0.0');
