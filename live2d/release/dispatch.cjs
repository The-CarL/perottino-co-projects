'use strict';

// The public edge is not an authorization boundary: the Function URL is also
// reachable. Apply the same checks regardless of the ingress used.
const MAX_BODY_BYTES = 2048;
const PLAY_METHODS = new Map([
  ['/api/play/join', 'POST'],
  ['/api/play/state', 'GET'],
  ['/api/play/input', 'POST'],
]);

const SECURITY_HEADERS = Object.freeze({
  'cache-control': 'private, no-store',
  'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
  'strict-transport-security': 'max-age=31536000',
});

// Carry only headers the application deliberately exposes. Lambda's top-level
// cookies array is the sole way a play handler can issue Set-Cookie.
const FORWARDED_RESPONSE_HEADERS = new Set(['content-type', 'allow', 'retry-after', 'x-game-build']);
const RESPONSE_HEADERS = /^[\x20-\x7E]*$/;
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const JSON_TYPE = /^application\/json(?:\s*;\s*[^,]+)?$/i;

function requestHeader(headers, name) {
  if (!headers || typeof headers !== 'object') return undefined;
  let value;
  let found = false;
  for (const [key, candidate] of Object.entries(headers)) {
    if (key.toLowerCase() !== name) continue;
    if (found || typeof candidate !== 'string') return null;
    found = true;
    value = candidate;
  }
  return value;
}

function writeEnvelopeError(event) {
  // A join may be an empty POST. Origin is checked before this function.
  if (event.rawPath === '/api/play/join' && (event.body == null || event.body === '')) {
    return null;
  }
  if (!JSON_TYPE.test(requestHeader(event.headers, 'content-type') || '')) {
    return [415, 'unsupported_media_type'];
  }
  if (typeof event.body !== 'string' || !event.body.length) return [400, 'invalid_body'];
  if (event.isBase64Encoded) {
    if (event.body.length > Math.ceil(MAX_BODY_BYTES / 3) * 4) return [413, 'body_too_large'];
    if (!BASE64.test(event.body)) return [400, 'invalid_body'];
    if (Buffer.byteLength(event.body, 'base64') > MAX_BODY_BYTES) return [413, 'body_too_large'];
  } else if (Buffer.byteLength(event.body, 'utf8') > MAX_BODY_BYTES) {
    return [413, 'body_too_large'];
  }
  // The world owns JSON schema, guest identity, rate limits, and scoring.
  return null;
}

function normalizeResponse(value, method, isPlay) {
  const { statusCode, headers, body, cookies, isBase64Encoded } = value ?? {};
  if (!Number.isInteger(statusCode) || statusCode < 200 || statusCode > 599 ||
      typeof body !== 'string') throw new Error('Invalid response envelope');
  const clean = {};
  for (const [key, data] of Object.entries(headers ?? {})) {
    const lower = key.toLowerCase();
    if (FORWARDED_RESPONSE_HEADERS.has(lower) && typeof data === 'string' &&
        RESPONSE_HEADERS.test(data)) clean[lower] = data;
  }
  const out = {
    statusCode,
    headers: { ...clean, ...SECURITY_HEADERS },
    body: method === 'HEAD' ? '' : body,
  };
  if (method !== 'HEAD' && isBase64Encoded === true) out.isBase64Encoded = true;
  if (isPlay && cookies !== undefined) {
    if (!Array.isArray(cookies) || !cookies.every(value => typeof value === 'string' && RESPONSE_HEADERS.test(value))) {
      throw new Error('Invalid cookie envelope');
    }
    out.cookies = cookies;
  }
  return out;
}

function errorResponse(method, statusCode, code, allow) {
  return normalizeResponse({
    statusCode,
    headers: { 'content-type': 'application/json; charset=utf-8', ...(allow ? { allow } : {}) },
    body: JSON.stringify({ error: code }),
  }, method, false);
}

function createHandler({ canonicalOrigin, play, assets }) {
  const origin = new URL(canonicalOrigin);
  if (canonicalOrigin !== origin.origin || !(
    origin.protocol === 'https:' ||
    (origin.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname))
  ) || typeof play !== 'function' || typeof assets !== 'function') {
    throw new TypeError('Expected a canonical origin and two request handlers');
  }
  return async function handler(event) {
    const method = event?.requestContext?.http?.method;
    const path = event?.rawPath;
    if (event?.version !== '2.0' || typeof method !== 'string' || typeof path !== 'string' ||
        !/^\/[a-zA-Z0-9/_.-]*$/.test(path) || path.includes('//') || /(?:^|\/)\.{1,2}(?:\/|$)/.test(path)) {
      return errorResponse(method, 404, 'not_found');
    }
    const playMethod = PLAY_METHODS.get(path);
    if (playMethod) {
      if (method !== playMethod) return errorResponse(method, 405, 'method_not_allowed', playMethod);
      const caller = requestHeader(event.headers, 'origin');
      if ((method === 'POST' || caller !== undefined) && caller !== canonicalOrigin) {
        return errorResponse(method, 403, 'origin_forbidden');
      }
      if (method === 'POST') {
        const problem = writeEnvelopeError(event);
        if (problem) return errorResponse(method, ...problem);
      }
    } else {
      // Deliberately do not load or fall through to dormant account routes,
      // including variant case, trailing slash or alternate account names.
      if (/^\/(?:api|accounts?|auth)(?:[\/_.-]|$)/i.test(path)) {
        return errorResponse(method, 404, 'not_found');
      }
      if (method !== 'GET' && method !== 'HEAD') return errorResponse(method, 405, 'method_not_allowed', 'GET, HEAD');
    }
    try {
      return normalizeResponse(await (playMethod ? play(event) : assets(event)), method, Boolean(playMethod));
    } catch {
      // Slot errors never echo request headers, callback queries, or bodies.
      return errorResponse(method, 500, 'internal_error');
    }
  };
}

exports.createHandler = createHandler;
