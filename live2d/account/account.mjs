import { createHash, randomBytes } from 'node:crypto';
import { authorizationCodePattern, oauthSecretPattern, ProviderError, subjectPattern } from './provider.mjs';
import { renderAccountPage } from './presentation.mjs';
import { InvalidCookieEnvelope, splitCookieHeader } from './cookie-envelope.mjs';

export const sessionCookie = '__Host-lantern-account';
export const flowCookie = '__Host-lantern-oauth';
export const appearances = Object.freeze(['amber', 'mint', 'violet']);
const flowLifetime = 10 * 60 * 1000;
const guestReturnGrace = 60 * 1000;
const maxSessionLifetime = 60 * 60 * 1000;
const routeMethods = Object.freeze({
  '/account': ['GET', 'POST'], '/api/account/me': ['GET', 'PATCH'],
  '/auth/login': ['POST'], '/auth/signup': ['POST'], '/auth/recover': ['POST'],
  '/auth/callback': ['GET'], '/auth/logout': ['POST'],
});
const callbackStatus = Object.freeze({
  incomplete: 'That verification step didn’t complete. You can try again or go back to the game.',
  unavailable: 'Sign-in is temporarily unavailable. Please try again or go back to the game.',
});
const makeSecret = () => randomBytes(32).toString('base64url');
const hashKey = (...parts) => createHash('sha256').update(JSON.stringify(parts)).digest('base64url');
const isSecret = value => typeof value === 'string' && oauthSecretPattern.test(value);

function cookieMatch(request, name) {
  let match;
  for (const entry of splitCookieHeader(request.headers.get('cookie') ?? '')) {
    const eq = entry.indexOf('=');
    if ((eq < 0 ? entry : entry.slice(0, eq)) !== name) continue;
    // Ambiguity is not absence: callers must not commit a guest-only bank
    // when they cannot tell which account session was presented.
    if (eq < 0 || match !== undefined) throw new InvalidCookieEnvelope('ambiguous_account_cookie');
    match = entry.slice(eq + 1);
  }
  return match ?? null;
}

function cookieValue(request, name) {
  const match = cookieMatch(request, name);
  return isSecret(match) ? match : null;
}

function cookie(name, value, maxAge) {
  // Lax permits the top-level Cognito GET callback and its redirect. All app writes check Origin.
  return `${name}=${value}; Max-Age=${maxAge}; Path=/; Secure; HttpOnly; SameSite=Lax`;
}

function respond(status, body, extra = {}, cookies = []) {
  const headers = new Headers({
    'cache-control': 'private, no-store', 'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY',
    'cross-origin-resource-policy': 'same-origin',
    'strict-transport-security': 'max-age=31536000', ...extra,
  });
  for (const value of cookies) headers.append('set-cookie', value);
  return new Response(body, { status, headers });
}

const json = (status, body, extra = {}) => respond(status, JSON.stringify(body), {
  'content-type': 'application/json; charset=utf-8', ...extra,
});
const redirect = (location, ...cookies) => respond(303, null, { location }, cookies);

function profileShape(record) {
  if (record === null) return { displayName: null, appearance: null, lifetimeLightBanked: 0 };
  const { displayName, appearance, lifetimeLightBanked } = record;
  if ((displayName !== null || appearance !== null) && !validCosmetics(displayName, appearance)) {
    throw new Error('invalid_stored_profile');
  }
  if (!Number.isSafeInteger(lifetimeLightBanked) || lifetimeLightBanked < 0) throw new Error('invalid_stored_profile');
  return { displayName, appearance, lifetimeLightBanked };
}

function validCosmetics(displayName, appearance) {
  return typeof displayName === 'string' && [...displayName].length <= 20 && displayName === displayName.trim() &&
    /^[\p{L}\p{M}\p{N} ’'_-]+$/u.test(displayName) && /[\p{L}\p{N}]/u.test(displayName) &&
    !/\p{Default_Ignorable_Code_Point}/u.test(displayName) && appearances.includes(appearance);
}

async function limitedText(request) {
  const limit = 1024;
  const length = request.headers.get('content-length');
  if (length && (!/^\d+$/.test(length) || Number(length) > limit)) return null;
  if (!request.body) return '';
  const reader = request.body.getReader();
  try {
    const data = new Uint8Array(limit);
    let offset = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) return new TextDecoder('utf-8', { fatal: true }).decode(data.subarray(0, offset));
      if (offset + value.byteLength > limit) { await reader.cancel(); return null; }
      data.set(value, offset);
      offset += value.byteLength;
    }
  } catch { return null; }
  finally { reader.releaseLock(); }
}

async function parseCosmetics(request, isForm) {
  const type = request.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
  if (type !== (isForm ? 'application/x-www-form-urlencoded' : 'application/json')) return null;
  const body = await limitedText(request);
  if (body === null) return null;
  let data;
  if (isForm) {
    const values = new URLSearchParams(body);
    if (values.size !== 2 || values.getAll('displayName').length !== 1 || values.getAll('appearance').length !== 1) return null;
    data = Object.fromEntries(values);
  } else {
    try { data = JSON.parse(body); } catch { return null; }
    if (!data || typeof data !== 'object' || Array.isArray(data) || Object.keys(data).length !== 2 ||
        !Object.hasOwn(data, 'displayName') || !Object.hasOwn(data, 'appearance')) return null;
  }
  if (typeof data.displayName !== 'string') return null;
  const displayName = data.displayName.trim().normalize('NFC');
  return validCosmetics(displayName, data.appearance) ? { displayName, appearance: data.appearance } : null;
}

export function createAccountService({ config, provider, store, clock = Date.now, holdGuestForAccount }) {
  if (holdGuestForAccount !== undefined && typeof holdGuestForAccount !== 'function') {
    throw new TypeError('invalid_guest_return_hook');
  }

  function ownerKey(principal) {
    if (principal?.issuer !== config.issuer || typeof principal.subject !== 'string' || !subjectPattern.test(principal.subject)) {
      throw new Error('invalid_verified_principal');
    }
    return hashKey(principal.issuer, principal.subject);
  }

  async function resolveVerifiedPrincipal(request) {
    if (new URL(request.url).origin !== config.origin) return null;
    const token = cookieValue(request, sessionCookie);
    if (!token) return null;
    const session = await store.getSession(hashKey(token));
    if (!session || !Number.isSafeInteger(session.expiresAt) || session.expiresAt <= clock() ||
        session.issuer !== config.issuer || typeof session.subject !== 'string' || !subjectPattern.test(session.subject)) return null;
    return { issuer: session.issuer, subject: session.subject };
  }

  async function prepareVerifiedBank(request, { depositId, amount }) {
    // Only the trusted ingress may construct a canonical request. Never use
    // an origin failure or an unrecognized presented session to bank as guest.
    const invalid = () => new Error('bank_identity_unavailable');
    if (new URL(request.url).origin !== config.origin) throw invalid();
    const token = cookieMatch(request, sessionCookie);
    if (token === null) return null;
    if (!isSecret(token)) throw invalid();
    const sessionKey = hashKey(token);
    const session = await store.getSession(sessionKey);
    const now = clock();
    if (!session || !Number.isSafeInteger(now) || !Number.isSafeInteger(session.expiresAt) || session.expiresAt <= now ||
        session.issuer !== config.issuer || typeof session.subject !== 'string' || !subjectPattern.test(session.subject)) {
      throw invalid();
    }
    const { issuer, subject, expiresAt } = session;
    return [...buildDepositTransactionItems({ depositId, issuer, subject, amount }),
      store.buildSessionCondition({ sessionKey, issuer, subject, expiresAt, now })];
  }

  async function readPublicAppearance(principal) {
    const { displayName, appearance } = profileShape(await store.getProfile(ownerKey(principal)));
    return { displayName, appearance };
  }

  function verifiedDeposit({ depositId, issuer, subject, amount }) {
    if (typeof depositId !== 'string' || !/^[A-Za-z0-9_-]{16,128}$/.test(depositId) || (amount !== 1 && amount !== 2)) {
      throw new Error('invalid_confirmed_deposit');
    }
    return { depositId, ownerKey: ownerKey({ issuer, subject }), amount };
  }

  function buildDepositTransactionItems(deposit) {
    return store.buildDepositTransactionItems(verifiedDeposit(deposit));
  }

  async function recordConfirmedDeposit(deposit) {
    return store.recordDeposit(verifiedDeposit(deposit));
  }

  function page(state, profile = null, message = null, status = 200) {
    return respond(status, renderAccountPage({ state, profile, message, appearances }), {
      'content-type': 'text/html; charset=utf-8', 'referrer-policy': 'same-origin',
      'content-security-policy': `default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'self' ${config.loginOrigin}`,
    });
  }

  async function begin(mode, request) {
    // Ambiguous account cookies must not start a flow or reserve a guest.
    cookieValue(request, sessionCookie);
    cookieValue(request, flowCookie);
    const cookieSecret = makeSecret();
    const flow = { state: makeSecret(), nonce: makeSecret(), verifier: makeSecret(), expiresAt: clock() + flowLifetime };
    const url = provider.authorizationUrl(mode, flow);
    if (holdGuestForAccount) {
      let result;
      try {
        result = await holdGuestForAccount({
          cookieHeader: request.headers.get('cookie') ?? '',
          until: flow.expiresAt + guestReturnGrace,
        });
      } catch {
        // A guest hold may have landed; the world owns its bounded retry
        // behavior. Do not issue a provider redirect on an uncertain outcome.
      }
      if (result !== 'held' && result !== 'no_active_guest') {
        return page('unavailable', null, 'Couldn’t confirm a way back to your game. Retry here or return to the game.', 503);
      }
    }
    await store.putFlow(hashKey(cookieSecret, flow.state), flow);
    return redirect(url, cookie(flowCookie, cookieSecret, flowLifetime / 1000));
  }

  async function finish(request, url) {
    const state = url.searchParams.get('state');
    const flowSecret = cookieValue(request, flowCookie);
    const previous = cookieValue(request, sessionCookie);
    if (!isSecret(state) || url.searchParams.getAll('state').length !== 1 || !flowSecret) {
      return redirect('/account?status=incomplete');
    }
    // Wrong state addresses a different record and cannot consume or clear the valid pending flow.
    const flow = await store.takeFlow(hashKey(flowSecret, state), clock());
    if (!flow || flow.state !== state) return redirect('/account?status=incomplete');
    const flowClear = cookie(flowCookie, '', 0);
    const code = url.searchParams.get('code');
    if (url.searchParams.has('error') || url.searchParams.getAll('code').length !== 1 || !authorizationCodePattern.test(code ?? '')) {
      return redirect('/account?status=incomplete', flowClear);
    }
    try {
      const verified = await provider.exchangeVerifiedCode({ code, nonce: flow.nonce, verifier: flow.verifier });
      ownerKey(verified);
      const now = clock();
      const expiresAt = Math.min(verified.expiresAt, now + maxSessionLifetime);
      const maxAge = Math.floor((expiresAt - now) / 1000);
      if (!Number.isSafeInteger(expiresAt) || maxAge <= 0) return redirect('/account?status=incomplete', flowClear);
      if (previous) await store.deleteSession(hashKey(previous));
      const next = makeSecret();
      await store.putSession(hashKey(next), { issuer: verified.issuer, subject: verified.subject, expiresAt });
      return redirect('/account', flowClear, cookie(sessionCookie, next, maxAge));
    } catch (error) {
      return redirect(error instanceof ProviderError && error.code === 'verification_failed' ?
        '/account?status=incomplete' : '/account?status=unavailable', flowClear);
    }
  }

  async function logout(request) {
    const token = cookieValue(request, sessionCookie);
    if (token) await store.deleteSession(hashKey(token));
    return redirect(provider.logoutUrl(), cookie(sessionCookie, '', 0), cookie(flowCookie, '', 0));
  }

  // null means this exact route is not owned by the account module.
  async function handle(request) {
    const url = new URL(request.url);
    const path = url.pathname;
    if (!Object.hasOwn(routeMethods, path)) return null;
    if (url.origin !== config.origin) return json(404, { error: 'not_found' });
    const method = request.method;
    if (!routeMethods[path].includes(method)) return json(405, { error: 'method_not_allowed' }, { allow: routeMethods[path].join(', ') });
    if (method !== 'GET' && request.headers.get('origin') !== config.origin) return json(403, { error: 'origin_required' });
    const api = path === '/api/account/me';
    try {
      if (path === '/auth/callback') return await finish(request, url);
      if (path === '/auth/logout') return await logout(request);
      if (path.startsWith('/auth/')) return await begin(path.slice('/auth/'.length), request);
      // Do not support caller-selected owners, query overrides, deposits or score mutations.
      if (api && url.search) return json(400, { error: 'invalid_request' });
      const principal = await resolveVerifiedPrincipal(request);
      const status = url.searchParams.get('status');
      const message = Object.hasOwn(callbackStatus, status) ? callbackStatus[status] : null;
      if (!principal) return api ? json(401, { error: 'sign_in_required' }) : page('guest', null, message, method === 'POST' ? 401 : 200);
      const key = ownerKey(principal);
      if (method === 'GET') {
        const profile = profileShape(await store.getProfile(key));
        return api ? json(200, profile) : page('verified', profile, message);
      }
      const edit = await parseCosmetics(request, !api);
      if (!edit) return api ? json(400, { error: 'invalid_profile' }) : page('verified', profileShape(await store.getProfile(key)),
        'Choose a nickname using 1–20 letters, digits, spaces, apostrophes, hyphens or underscores, and select an appearance.', 400);
      const updated = profileShape(await store.updateProfile(key, edit));
      return api ? json(200, updated) : page('verified', updated, 'Your profile is saved.');
    } catch (error) {
      // Do not serialize provider, SDK or request errors; they can embed codes, claims and keys.
      if (error instanceof InvalidCookieEnvelope) {
        if (path === '/auth/callback') return redirect('/account?status=incomplete');
        return api ? json(400, { error: 'invalid_request' }) :
          page('unavailable', null, 'Couldn’t continue with this browser session. Please try again.', 400);
      }
      if (path === '/auth/callback') return redirect('/account?status=unavailable');
      if (path === '/auth/logout') return page('unavailable', null, 'Couldn’t sign out. Please try again.', 503);
      return api ? json(503, { error: 'account_unavailable' }) : page('unavailable', null, null, 503);
    }
  }
  return Object.freeze({ handle, resolveVerifiedPrincipal, prepareVerifiedBank, readPublicAppearance,
    buildDepositTransactionItems, recordConfirmedDeposit });
}
