'use strict';

const { createPublicKey, verify } = require('node:crypto');

const invalid = () => new Error('Invalid identity response');
function decodeSegment(segment) {
  if (!/^[A-Za-z0-9_-]+$/.test(segment)) throw invalid();
  const data = Buffer.from(segment, 'base64url');
  if (data.toString('base64url') !== segment) throw invalid();
  return data;
}
function decodeObject(segment) {
  const value = JSON.parse(decodeSegment(segment).toString('utf8'));
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  return value;
}

async function fetchJson(url, fetcher, options, maxBytes) {
  const response = await fetcher(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(2200) });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw invalid();
  }
  const reader = response.body.getReader();
  const chunks = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > maxBytes) {
        await reader.cancel();
        throw invalid();
      }
      chunks.push(Buffer.from(value));
    }
  } finally { reader.releaseLock(); }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

// Call only after the browser-bound login transaction has been consumed.
async function exchangeIdentity(config, transaction, code, { fetcher = fetch, now = () => Date.now()/1000 } = {}) {
  try {
    if (typeof code !== 'string' || !/^[\x21-\x7e]{1,2048}$/.test(code)) throw invalid();
    const tokenResponse = await fetchJson(`${config.loginOrigin}/oauth2/token`, fetcher, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'authorization_code', client_id: config.clientId,
        redirect_uri: config.callbackUrl, code, code_verifier: transaction.verifier }),
    }, 65536);
    const token = tokenResponse?.id_token;
    if (typeof token !== 'string' || token.length > 16384) throw invalid();
    const segments = token.split('.');
    if (segments.length !== 3) throw invalid();
    const [header, payload, signature] = segments;
    const { alg, kid, crit } = decodeObject(header);
    if (alg !== 'RS256' || typeof kid !== 'string' || !kid || kid.length > 256 || crit !== undefined) throw invalid();
    const jwks = await fetchJson(`${config.issuer}/.well-known/jwks.json`, fetcher, {}, 65536);
    if (!Array.isArray(jwks?.keys)) throw invalid();
    const candidates = jwks.keys.filter(key => key?.kid === kid);
    if (candidates.length !== 1) throw invalid();
    const [jwk] = candidates;
    if (jwk.kty !== 'RSA' || jwk.alg !== 'RS256' || jwk.use !== 'sig') throw invalid();
    const key = createPublicKey({ key: jwk, format: 'jwk' });
    if (key.asymmetricKeyDetails?.modulusLength < 2048 ||
        !verify('RSA-SHA256', Buffer.from(`${header}.${payload}`), key, decodeSegment(signature))) throw invalid();
    const claims = decodeObject(payload);
    const time = now();
    if (!Number.isFinite(time) || claims.iss !== config.issuer || claims.aud !== config.clientId ||
        claims.token_use !== 'id' || claims.email_verified !== true || !transaction.nonce ||
        claims.nonce !== transaction.nonce || !Number.isSafeInteger(claims.exp) || time >= claims.exp ||
        !Number.isSafeInteger(claims.iat) || claims.iat > time + 60 || claims.iat >= claims.exp ||
        (claims.nbf !== undefined && (!Number.isSafeInteger(claims.nbf) || claims.nbf > time)) ||
        typeof claims.sub !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(claims.sub)) throw invalid();
    return { issuer: config.issuer, subject: claims.sub };
  } catch {
    // Provider details may contain credentials or user data. Never surface them.
    throw invalid();
  }
}

module.exports = { exchangeIdentity };
