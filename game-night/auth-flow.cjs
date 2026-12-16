'use strict';

const { randomBytes, createHash, timingSafeEqual } = require('node:crypto');
const transactionLifetime = 600;
const randomKey = () => randomBytes(32).toString('base64url');
const isKey = value => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);

function httpsUrl(raw) {
  if (typeof raw !== 'string') throw new Error('Missing customer auth URL');
  const url = new URL(raw);
  if (url.protocol !== 'https:' || url.username || url.password || url.hash || url.search) {
    throw new Error('Invalid customer auth HTTPS URL');
  }
  return url;
}

function readAuthConfig(settings) {
  const { ClientId, LoginOrigin, Issuer, CallbackUrl, LogoutUrl } = settings;
  const login = httpsUrl(LoginOrigin);
  const issuer = httpsUrl(Issuer);
  const callback = httpsUrl(CallbackUrl);
  const logout = httpsUrl(LogoutUrl);
  if (typeof ClientId !== 'string' || !/^[a-z0-9]+$/.test(ClientId) || login.pathname !== '/' ||
      issuer.pathname === '/' || issuer.pathname.endsWith('/') || callback.pathname !== '/auth/callback' ||
      callback.origin !== logout.origin) throw new Error('Invalid customer auth configuration');
  return Object.freeze({ clientId: ClientId, loginOrigin: login.origin, issuer: Issuer,
    callbackUrl: CallbackUrl, logoutUrl: LogoutUrl, appOrigin: callback.origin });
}

function beginLogin(config, nowSeconds) {
  const transaction = { state: randomKey(), nonce: randomKey(), verifier: randomKey(),
    expires: nowSeconds + transactionLifetime };
  const url = new URL('/oauth2/authorize', config.loginOrigin);
  url.search = new URLSearchParams({ client_id: config.clientId, redirect_uri: config.callbackUrl,
    response_type: 'code', scope: 'openid email', state: transaction.state, nonce: transaction.nonce,
    code_challenge_method: 'S256', code_challenge: createHash('sha256').update(transaction.verifier).digest('base64url') });
  return { url: url.href, transaction };
}

// The caller must bind the transaction to this browser and atomically consume it
// before exchanging the code. This check alone does not prevent replay.
function matchesTransaction(transaction, state, nowSeconds) {
  return !!transaction && Number.isFinite(nowSeconds) && Number.isFinite(transaction.expires) &&
    nowSeconds < transaction.expires && isKey(transaction.state) && isKey(state) &&
    timingSafeEqual(Buffer.from(transaction.state), Buffer.from(state));
}

module.exports = { readAuthConfig, beginLogin, matchesTransaction };
