// Lambda Function URL payload v2 boundary for the exact account routes.
// The release owner supplies a verifier backed by trusted ingress evidence.
// Host, Origin and caller-controlled forwarded headers do not provide that evidence.
import { normalizeLambdaV2CookieHeader } from './cookie-envelope.mjs';

const accountPaths = new Set([
  '/account', '/api/account/me', '/auth/login', '/auth/signup',
  '/auth/recover', '/auth/callback', '/auth/logout',
]);
const accountNamespace = /^\/(?:accounts?|auth|api\/accounts?)(?:[\/_.-]|$)/i;
const validPath = /^\/[a-zA-Z0-9/_.-]*$/;
const dotSegment = /(?:^|\/)\.{1,2}(?:\/|$)/;
const base64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const maxBodyBytes = 1024;
const maxQueryLength = 8192;
const privateCache = 'private, no-store';

function errorResponse(statusCode, error, method) {
  return {
    statusCode,
    headers: {
      'cache-control': privateCache, 'referrer-policy': 'no-referrer',
      'content-type': 'application/json; charset=utf-8', 'x-content-type-options': 'nosniff',
    },
    body: method === 'HEAD' ? '' : JSON.stringify({ error }),
  };
}

function requestHeaders(event) {
  // Deliberately do not forward Host, forwarded headers, or ingress credentials.
  const allowed = new Set(['origin', 'content-type', 'content-length']);
  const headers = new Headers();
  for (const [name, value] of Object.entries(event.headers ?? {})) {
    const key = name.toLowerCase();
    if (!allowed.has(key)) continue;
    if (headers.has(key) || typeof value !== 'string') throw new Error('bad_headers');
    headers.set(key, value);
  }
  const cookie = normalizeLambdaV2CookieHeader(event);
  if (cookie) headers.set('cookie', cookie);
  return headers;
}

function requestBody(event, method) {
  if (event.body == null || event.body === '') return undefined;
  if (typeof event.body !== 'string' || method === 'GET' || method === 'HEAD') throw new Error('bad_body');
  if (event.isBase64Encoded === true) {
    if (event.body.length > Math.ceil(maxBodyBytes / 3) * 4 || !base64.test(event.body) ||
        Buffer.byteLength(event.body, 'base64') > maxBodyBytes) throw new Error('bad_body');
    return Buffer.from(event.body, 'base64');
  }
  if (Buffer.byteLength(event.body, 'utf8') > maxBodyBytes) throw new Error('bad_body');
  return Buffer.from(event.body, 'utf8');
}

function accountRequest(event, publicOrigin, path, method) {
  const rawQuery = event.rawQueryString ?? '';
  if (typeof rawQuery !== 'string' || rawQuery.length > maxQueryLength ||
      /[^\x21-\x7e]|#/.test(rawQuery)) throw new Error('bad_query');
  const href = `${publicOrigin}${path}${rawQuery ? `?${rawQuery}` : ''}`;
  const request = new Request(href, {
    method, headers: requestHeaders(event), body: requestBody(event, method),
  });
  // Do not silently repair a query that the URL parser would rewrite.
  if (request.url !== href) throw new Error('bad_url');
  return request;
}

async function lambdaResponse(response, method) {
  if (!(response instanceof Response) || response.status < 200) throw new Error('bad_response');
  const headers = Object.fromEntries(response.headers);
  delete headers['set-cookie'];
  headers['cache-control'] = privateCache;
  headers['referrer-policy'] ??= 'no-referrer';
  const cookies = response.headers.getSetCookie();
  return {
    statusCode: response.status, headers,
    body: method === 'HEAD' ? '' : await response.text(),
    ...(cookies.length && { cookies }),
  };
}

export function createLambdaAccountAdapter({ account, publicOrigin, verifyViewer, enabled = false }) {
  const origin = new URL(publicOrigin);
  if (origin.protocol !== 'https:' || origin.origin !== publicOrigin) throw new TypeError('Expected the exact HTTPS origin');
  return async function handleAccount(event) {
    const path = event?.rawPath;
    const method = event?.requestContext?.http?.method;
    const notFound = () => errorResponse(404, 'not_found', method);
    if (typeof path !== 'string' || !validPath.test(path) || path.includes('//') || dotSegment.test(path)) return notFound();
    if (!accountPaths.has(path)) return accountNamespace.test(path) ? notFound() : null;
    if (event.version !== '2.0' || enabled !== true ||
        typeof verifyViewer !== 'function' || typeof account?.handle !== 'function') return notFound();
    try {
      if (await verifyViewer(event) !== true) return notFound();
    } catch {
      return notFound();
    }
    let request;
    try {
      if (typeof method !== 'string' || !/^[A-Z]+$/.test(method)) throw new Error('bad_method');
      request = accountRequest(event, publicOrigin, path, method);
    } catch {
      return errorResponse(400, 'invalid_request', method);
    }
    try {
      return await lambdaResponse(await account.handle(request), method);
    } catch {
      // Request/SDK/provider errors can contain credentials or callback details.
      return errorResponse(503, 'account_unavailable', method);
    }
  };
}
