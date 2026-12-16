import { createHash } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify } from 'jose';

const managedPaths = Object.freeze({ login: '/oauth2/authorize', signup: '/signup', recover: '/forgotPassword' });
const secretPattern = /^[A-Za-z0-9_-]{43}$/;
const codePattern = /^[A-Za-z0-9._~-]{1,2048}$/;
export const subjectPattern = /^[A-Za-z0-9_-]{1,128}$/;
export const oauthSecretPattern = secretPattern;
export const authorizationCodePattern = codePattern;

export class ProviderError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

function httpsUrl(input) {
  if (typeof input !== 'string' || !input.startsWith('https://')) throw new Error('invalid_auth_config');
  const url = new URL(input);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.href !== input) {
    throw new Error('invalid_auth_config');
  }
  return url;
}

export function parseCustomerAuth(input) {
  const source = typeof input === 'string' ? JSON.parse(input) : input;
  const { ClientId, LoginOrigin, Issuer, CallbackUrl, LogoutUrl } = source ?? {};
  if (typeof LoginOrigin !== 'string' || !/^https:\/\/[a-z0-9.-]+$/.test(LoginOrigin) ||
      typeof Issuer !== 'string' || !/^https:\/\/[a-z0-9.-]+\/[A-Za-z0-9_-]+$/.test(Issuer) ||
      typeof ClientId !== 'string' || !/^[A-Za-z0-9]{1,128}$/.test(ClientId)) throw new Error('invalid_auth_config');
  const login = httpsUrl(`${LoginOrigin}/`);
  const issuer = httpsUrl(Issuer);
  const callback = httpsUrl(CallbackUrl);
  const logout = httpsUrl(LogoutUrl);
  if (login.origin !== LoginOrigin || issuer.href !== Issuer || callback.pathname !== '/auth/callback' ||
      logout.pathname !== '/' || callback.origin !== logout.origin) throw new Error('invalid_auth_config');
  return Object.freeze({ clientId: ClientId, loginOrigin: LoginOrigin, issuer: Issuer, callbackUrl: CallbackUrl,
    logoutUrl: LogoutUrl, origin: callback.origin });
}

// Dependencies are injected only by process bootstrap or tests, never by a request.
export function createCognitoProvider(config, { fetchImpl = globalThis.fetch, keyResolver, clock = Date.now } = {}) {
  const keys = keyResolver ?? createRemoteJWKSet(new URL(`${config.issuer}/.well-known/jwks.json`), { timeoutDuration: 3000 });
  function authorizationUrl(mode, { state, nonce, verifier }) {
    if (!Object.hasOwn(managedPaths, mode) || ![state, nonce, verifier].every(value => typeof value === 'string' && secretPattern.test(value))) {
      throw new Error('invalid_auth_flow');
    }
    const url = new URL(managedPaths[mode], config.loginOrigin);
    url.search = new URLSearchParams({
      client_id: config.clientId,
      redirect_uri: config.callbackUrl,
      response_type: 'code',
      scope: 'openid email',
      state,
      nonce,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
    });
    return url.href;
  }

  async function exchangeVerifiedCode({ code, verifier, nonce }) {
    if (typeof code !== 'string' || !codePattern.test(code) || ![verifier, nonce].every(value => typeof value === 'string' && secretPattern.test(value))) {
      throw new ProviderError('verification_failed');
    }
    let response;
    try {
      response = await fetchImpl(new URL('/oauth2/token', config.loginOrigin), {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
        body: new URLSearchParams({ grant_type: 'authorization_code', client_id: config.clientId, code,
          redirect_uri: config.callbackUrl, code_verifier: verifier }),
      });
    } catch {
      throw new ProviderError('provider_unavailable');
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new ProviderError(response.status >= 500 || response.status === 429 ? 'provider_unavailable' : 'verification_failed');
    }
    try {
      const { id_token: idToken } = await response.json();
      if (typeof idToken !== 'string' || idToken.length > 16_384) throw new Error();
      const currentDate = new Date(clock());
      const { payload } = await jwtVerify(idToken, keys, {
        algorithms: ['RS256'], issuer: config.issuer, audience: config.clientId, currentDate,
        requiredClaims: ['sub', 'iat', 'exp', 'nonce', 'token_use', 'email_verified', 'email'],
      });
      if (payload.aud !== config.clientId || payload.token_use !== 'id' || payload.nonce !== nonce ||
          payload.email_verified !== true || typeof payload.email !== 'string' || !payload.email ||
          typeof payload.sub !== 'string' || !subjectPattern.test(payload.sub) ||
          !Number.isSafeInteger(payload.iat) || payload.iat * 1000 > currentDate.getTime() + 10_000 ||
          !Number.isSafeInteger(payload.exp) || !Number.isSafeInteger(payload.exp * 1000) || payload.iat >= payload.exp) {
        throw new Error();
      }
      return { issuer: config.issuer, subject: payload.sub, expiresAt: payload.exp * 1000 };
    } catch (error) {
      if (error.code === 'ERR_JWKS_TIMEOUT' || error.name === 'AbortError' || error.name === 'TimeoutError') {
        throw new ProviderError('provider_unavailable');
      }
      throw new ProviderError('verification_failed');
    }
  }

  function logoutUrl() {
    const url = new URL('/logout', config.loginOrigin);
    url.search = new URLSearchParams({ client_id: config.clientId, logout_uri: config.logoutUrl });
    return url.href;
  }
  return Object.freeze({ authorizationUrl, exchangeVerifiedCode, logoutUrl });
}
