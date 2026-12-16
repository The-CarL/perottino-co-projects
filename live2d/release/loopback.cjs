'use strict';

// Local transport fixture only: exercise the actual v2 entry point, not a
// parallel Express/browser API. Do not publish this server or use real auth.
const { createServer } = require('node:http');
const { createServer: createHttpsServer } = require('node:https');

function makeEvent(req, bytes) {
  const at = req.url.indexOf('?');
  const rawPath = at < 0 ? req.url : req.url.slice(0, at);
  const rawQueryString = at < 0 ? '' : req.url.slice(at + 1);
  const headers = { ...req.headers };
  const cookies = typeof headers.cookie === 'string'
    ? headers.cookie.split(';').map(value => value.trim()).filter(Boolean)
    : [];
  delete headers.cookie;
  const queryStringParameters = Object.create(null);
  for (const [key, value] of new URLSearchParams(rawQueryString)) {
    queryStringParameters[key] = Object.hasOwn(queryStringParameters, key)
      ? `${queryStringParameters[key]},${value}` : value;
  }
  const body = bytes.toString('utf8');
  const isBase64Encoded = !Buffer.from(body, 'utf8').equals(bytes);
  return {
    version: '2.0',
    rawPath,
    rawQueryString,
    headers,
    ...(cookies.length ? { cookies } : {}),
    ...(rawQueryString ? { queryStringParameters } : {}),
    requestContext: {
      http: {
        method: req.method,
        path: rawPath,
        protocol: `HTTP/${req.httpVersion}`,
        sourceIp: req.socket.remoteAddress,
      },
    },
    ...(bytes.length ? { body: isBase64Encoded ? bytes.toString('base64') : body } : {}),
    isBase64Encoded,
  };
}

function listenLoopback(handler, port = 0, tls) {
  if (typeof handler !== 'function') throw new TypeError('A Function URL handler is required');
  const handleRequest = async (req, res) => {
    try {
      // Retain one byte above this fixture's ceiling. The dispatcher's lower
      // 2 KiB limit still sees realistic requests and returns its own 413.
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        if (size < 8193) {
          const kept = chunk.subarray(0, 8193 - size);
          size += kept.byteLength;
          chunks.push(kept);
        }
      }
      const value = await handler(makeEvent(req, Buffer.concat(chunks)));
      const headers = { ...value.headers };
      if (value.cookies?.length) headers['set-cookie'] = value.cookies;
      const body = value.isBase64Encoded ? Buffer.from(value.body, 'base64') : value.body;
      res.writeHead(value.statusCode, headers).end(body);
    } catch {
      if (!res.headersSent) res.writeHead(500, { 'cache-control': 'private, no-store' });
      res.end();
    }
  };
  const server = tls ? createHttpsServer(tls, handleRequest) : createServer(handleRequest);
  server.requestTimeout = 10_000;
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', reject);
      resolve(server);
    });
  });
}

exports.listenLoopback = listenLoopback;
