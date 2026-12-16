'use strict';

const { randomBytes, createHash } = require('node:crypto');
const { beginLogin, matchesTransaction } = require('./auth-flow.cjs');
const { exchangeIdentity } = require('./auth-token.cjs');
const loginCookie = '__Host-signal-login';
const sessionCookie = '__Host-signal-host';
const sessionLifetime = 8 * 3600;
const key = () => randomBytes(32).toString('base64url');
const digest = value => createHash('sha256').update(value).digest('hex');
const cookie = (name, value, age) => `${name}=${value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${age}`;

function readCookie(event, name) {
  const parts = Array.isArray(event.cookies) ? event.cookies : [event.headers?.cookie || ''];
  const prefix = `${name}=`;
  const values = parts.flatMap(part => part.split(';')).map(part => part.trim())
    .filter(part => part.startsWith(prefix)).map(part => part.slice(prefix.length));
  return values.length === 1 && /^[A-Za-z0-9_-]{43}$/.test(values[0]) ? digest(values[0]) : null;
}

function authService(config, store, { now = () => Math.floor(Date.now()/1000), exchange = exchangeIdentity } = {}) {
  const respond = (statusCode, body = '', cookies = [], location) => ({ statusCode, body, cookies, headers: {
    'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff', ...(location ? { location } : {}),
  } });
  const redirect = (url, cookies) => respond(303, '', cookies, url);
  const retry = () => respond(400, 'Sign-in did not finish. Return to the app and start sign-in again.', [cookie(loginCookie, '', 0)]);
  return async event => {
    const method = event.requestContext?.http?.method;
    const path = event.rawPath;
    if (!['/auth/login', '/auth/callback', '/auth/session', '/auth/logout'].includes(path)) return respond(404);
    if (method !== (path === '/auth/logout' ? 'POST' : 'GET')) return respond(405);
    const time = now();
    const session = readCookie(event, sessionCookie);
    const browser = readCookie(event, loginCookie);
    try {
      if (path === '/auth/login') {
        if (!await store.admit('login', time, 120)) return respond(429, 'Sign-in is busy. Try again shortly.');
        const binding = key();
        const { transaction, url } = beginLogin(config, time);
        if (!await store.create(`login#${digest(binding)}`, transaction, transaction.state)) return respond(503);
        return redirect(url, [cookie(loginCookie, binding, transaction.expires - time)]);
      }
      if (path === '/auth/callback') {
        if (!browser || !event.rawQueryString || event.rawQueryString.length > 4096) return retry();
        const query = new URLSearchParams(event.rawQueryString);
        const states = query.getAll('state');
        if (states.length !== 1 || !/^[A-Za-z0-9_-]{43}$/.test(states[0])) return retry();
        const transaction = await store.consume(`login#${browser}`, states[0], time);
        if (!matchesTransaction(transaction, states[0], time) || query.has('error') || query.getAll('code').length !== 1) return retry();
        let identity;
        try { identity = await exchange(config, transaction, query.get('code')); } catch { return retry(); }
        const secret = key();
        if (session) await store.revoke(`host#${session}`);
        if (!await store.create(`host#${digest(secret)}`, { ...identity, expires: now() + sessionLifetime })) return retry();
        return redirect(`${config.appOrigin}/`, [cookie(loginCookie, '', 0), cookie(sessionCookie, secret, sessionLifetime)]);
      }
      if (path === '/auth/logout') {
        if (event.headers?.origin !== config.appOrigin) return respond(403);
        if (session) await store.revoke(`host#${session}`);
        if (browser) await store.revoke(`login#${browser}`);
        const url = new URL('/logout', config.loginOrigin);
        url.search = new URLSearchParams({ client_id: config.clientId, logout_uri: config.logoutUrl });
        return redirect(url.href, [cookie(loginCookie, '', 0), cookie(sessionCookie, '', 0)]);
      }
      const identity = session && await store.read(`host#${session}`);
      return identity?.expires > time && identity.issuer === config.issuer && identity.subject
        ? respond(204) : respond(401, 'Sign-in required.');
    } catch {
      // Fail closed during storage outages. Never log provider URLs, cookie values or payloads.
      return respond(503, 'Account service unavailable. Return to the app and try again shortly.');
    }
  };
}
module.exports = { authService };
