import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { CognitoJwtVerifier } from 'aws-jwt-verify';
import { parseCustomerAuth } from './product.js';

export const digest = value => createHash('sha256').update(value).digest('base64url');
export const secret = () => randomBytes(32).toString('base64url');
export const opaque = value => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
export const equal = (a, b) => opaque(a) && opaque(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b));
export const validEmail = value => typeof value === 'string' && value.length <= 254 &&
  /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(value);

// Neither the email nor any OAuth token is persisted. The admin marker is
// only made after verification and only if the claim meets the configured restriction.
export function principal(claims, nonce, issuer, adminDigest) {
  if (claims.iss !== issuer || !equal(claims.nonce, nonce) ||
      typeof claims.sub !== 'string' || !/^[a-z0-9-]{1,128}$/i.test(claims.sub) ||
      claims.email_verified !== true || !validEmail(claims.email)) return null;
  const sub = digest(`${issuer}\0${claims.sub}`);
  return equal(digest(claims.email.toLowerCase()), adminDigest) ? { sub, adminDigest } : { sub };
}

const hostedPath = { login: '/oauth2/authorize', signup: '/signup', recovery: '/forgotPassword' };
export function createOAuth(outputs, { fetcher = fetch, verifier } = {}) {
  const auth = parseCustomerAuth(outputs);
  const jwt = verifier ?? CognitoJwtVerifier.create({
    userPoolId: auth.poolId, tokenUse: 'id', clientId: auth.ClientId,
  });
  return {
    issuer: auth.Issuer,
    start(action, { state, nonce, verifier }) {
      const url = new URL(hostedPath[action], auth.LoginOrigin);
      url.search = new URLSearchParams({
        client_id: auth.ClientId, response_type: 'code', redirect_uri: auth.CallbackUrl,
        scope: 'openid email', state, nonce, code_challenge: digest(verifier), code_challenge_method: 'S256',
      });
      return url.href;
    },
    async exchange(code, verifier) {
      const response = await fetcher(new URL('/oauth2/token', auth.LoginOrigin), {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(6000),
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
        body: new URLSearchParams({
          grant_type: 'authorization_code', code, code_verifier: verifier,
          client_id: auth.ClientId, redirect_uri: auth.CallbackUrl,
        }),
      });
      if (!response.ok) throw new Error('Cognito code exchange failed');
      const tokens = await response.json();
      if (typeof tokens.id_token !== 'string' || tokens.id_token.length > 16_384) throw new Error('Missing ID token');
      return jwt.verify(tokens.id_token);
    },
    logoutUrl() {
      const url = new URL('/logout', auth.LoginOrigin);
      url.search = new URLSearchParams({ client_id: auth.ClientId, logout_uri: auth.LogoutUrl });
      return url.href;
    },
  };
}
