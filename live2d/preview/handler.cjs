'use strict';

const common = Object.freeze({
  'cache-control': 'no-store',
  'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
  'strict-transport-security': 'max-age=31536000',
});

function createHandler(assets, build) {
  const exact = new Map(assets);
  const text = 'text/plain; charset=utf-8';
  return async function handler(event) {
    const method = event?.requestContext?.http?.method;
    const path = event?.rawPath;
    function response(statusCode, type, body, more) {
      return { statusCode, headers: { ...common, 'content-type': type, ...more }, body: method === 'HEAD' ? '' : body };
    }
    if (path !== '/healthz' && !exact.has(path)) return response(404, text, 'Not found\n');
    if (method !== 'GET' && method !== 'HEAD') return response(405, text, 'Method not allowed\n', { allow: 'GET, HEAD' });
    if (path === '/healthz') return response(200, 'application/json; charset=utf-8', JSON.stringify({ status: 'ok', mode: 'solo-preview', build }));
    const [type, body] = exact.get(path);
    return response(200, type, body, { 'x-game-build': build });
  };
}

exports.createHandler = createHandler;
