import { performance } from 'node:perf_hooks';
import WebSocket from 'ws';
import { createArenaTrace, requireCheck } from './support.mjs';

export function connect(origin, { cookie } = {}) {
  const url = new URL('/play', origin);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  requireCheck(!cookie || ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname), 'Synthetic session must remain on loopback');
  const ws = new WebSocket(url, { origin, ...(cookie ? { headers: { Cookie: cookie } } : {}), handshakeTimeout: 7_000, maxPayload: 1048576 });
  const trace = createArenaTrace();
  ws.on('message', (payload) => trace.received(payload));
  ws.on('close', () => { trace.closed = true; });
  ws.on('error', () => { trace.closed = true; });
  let seq = 0;
  let lastSent = -Infinity;
  return {
    ws, trace,
    get self() { return trace.self(); },
    get id() { return trace.welcome?.id; },
    send({ mx = 0, my = 0, aim = 0, fire = false } = {}) {
      requireCheck(ws.readyState === WebSocket.OPEN, 'Isolated arena socket disconnected');
      if (performance.now() - lastSent < 65) return false;
      const data = JSON.stringify({ type: 'input', seq: ++seq, mx, my, aim, fire });
      trace.sent(data);
      ws.send(data);
      lastSent = performance.now();
      return true;
    },
    close() { if (ws.readyState < WebSocket.CLOSING) ws.terminate(); },
  };
}
