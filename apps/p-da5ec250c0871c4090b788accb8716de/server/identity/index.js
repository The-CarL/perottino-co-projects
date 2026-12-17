import { createOAuth, digest, equal, opaque, principal, secret, validEmail } from './oauth.js';
import { IdentityError, presentProfile, profileUpdate } from './profile.js';
import { CALLBACK_PATH, ORIGIN } from './product.js';
import { createStore } from './store.js';

const SESSION = '__Host-flux-id';
const TX = '__Host-flux-oauth';
const TX_SECONDS = 10 * 60;
const SESSION_SECONDS = 7 * 24 * 60 * 60;
const authPaths = new Map(['/api/auth/login', '/api/auth/signup', '/api/auth/recovery'].map(path => [path, path.split('/').at(-1)]));
const sessionKey = token => `session#${digest(token)}`;
const txKey = token => `oauth#${digest(token)}`;
const profileKey = sub => `profile#${sub}`;
const guestMessage = 'Accounts are unavailable in this development build.';

function cookie(req, name) {
  const matches = (req.headers.cookie || '').split(';').map(part => part.trim()).filter(part => part.startsWith(`${name}=`));
  const value = matches.length === 1 ? matches[0].slice(name.length + 1) : null;
  return opaque(value) ? value : null;
}
function setCookie(name, value, age) {
  return `${name}=${value}; Path=/; Max-Age=${age}; SameSite=Lax; Secure; HttpOnly`;
}
function privateHeaders(res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Content-Type-Options', 'nosniff');
}
function json(res, status, value) {
  privateHeaders(res);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(value));
}
function redirect(res, location, cookies) {
  privateHeaders(res);
  if (cookies?.length) res.setHeader('Set-Cookie', cookies);
  res.writeHead(303, { Location: location });
  res.end();
}
function cleanCode(code) {
  return typeof code === 'string' && code.length <= 2048 && /^[A-Za-z0-9._~-]+$/.test(code);
}

export function createIdentityService({ store, oauth, adminEmail, now = Date.now } = {}) {
  if (Boolean(store) !== Boolean(oauth)) throw new Error('Incomplete identity configuration');
  if (adminEmail && !validEmail(adminEmail)) throw new Error('Invalid administrator restriction');
  const adminDigest = adminEmail ? digest(adminEmail.toLowerCase()) : null;
  const stamp = () => Math.floor(now() / 1000);

  async function authenticated(req) {
    const token = cookie(req, SESSION);
    if (!store || !token) return null;
    const item = await store.get(sessionKey(token));
    if (!item || !Number.isSafeInteger(item.ttl) || item.ttl <= stamp() || !opaque(item.sub)) return null;
    return { sub: item.sub, admin: equal(item.adminDigest, adminDigest) };
  }
  async function session(req) {
    const auth = await authenticated(req);
    return auth && { ...auth, profile: presentProfile(await store.get(profileKey(auth.sub)), auth.sub) };
  }
  async function begin(req, res, action) {
    if (!store || req.headers['sec-fetch-site'] === 'cross-site') return redirect(res, '/?account=error');
    try {
      const tx = secret();
      const nonce = secret();
      const state = secret();
      const verifier = secret();
      await store.put(txKey(tx), { nonce, stateDigest: digest(state), verifier, ttl: stamp() + TX_SECONDS });
      return redirect(res, oauth.start(action, { nonce, state, verifier }), [setCookie(TX, tx, TX_SECONDS)]);
    } catch {
      return redirect(res, '/?account=error');
    }
  }
  async function callback(req, res, query) {
    const tx = cookie(req, TX);
    const state = query.get('state');
    // Never consume or clear a different in-flight transaction on mismatched state.
    if (!store || !tx || !opaque(state) || query.getAll('state').length !== 1) return redirect(res, '/?account=expired');
    let consumed = false;
    const expired = () => redirect(res, '/?account=expired', [setCookie(TX, '', 0)]);
    try {
      const key = txKey(tx);
      const initial = await store.get(key);
      if (!initial || !Number.isSafeInteger(initial.ttl) || initial.ttl <= stamp()) return expired();
      const stateDigest = digest(state);
      if (!equal(stateDigest, initial.stateDigest)) return redirect(res, '/?account=expired');
      const active = await store.remove(key);
      if (!active || active.ttl <= stamp() || !equal(active.stateDigest, stateDigest)) return expired();
      consumed = true;
      const code = query.get('code');
      if (query.has('error') || query.getAll('code').length !== 1 || !cleanCode(code)) throw new Error('OAuth denied');
      const claims = await oauth.exchange(code, active.verifier);
      const identity = principal(claims, active.nonce, oauth.issuer, adminDigest);
      if (!identity) throw new Error('Invalid login identity');
      const prior = cookie(req, SESSION);
      if (prior) await store.remove(sessionKey(prior));
      const token = secret();
      await store.put(sessionKey(token), { ...identity, ttl: stamp() + SESSION_SECONDS });
      return redirect(res, '/', [setCookie(TX, '', 0), setCookie(SESSION, token, SESSION_SECONDS)]);
    } catch {
      return redirect(res, '/?account=error', consumed ? [setCookie(TX, '', 0)] : []);
    }
  }
  async function request(req, res, body) {
    // Parent applies host, body size, content type and rate limits; identity
    // also checks mutation origin so caller mistakes cannot bypass CSRF.
    const [path, query] = (req.url || '').split(/\?(.*)/s, 2);
    const action = authPaths.get(path);
    const isRead = !!action || path === CALLBACK_PATH || path === '/api/session';
    const isWrite = path === '/api/auth/logout' || path === '/api/profile';
    if (!isRead && !isWrite) return false;
    try {
      if (req.method !== (isRead ? 'GET' : 'POST')) throw new IdentityError(405, 'Method not supported.');
      if (isWrite && req.headers.origin !== ORIGIN) throw new IdentityError(403, 'Invalid origin.');
      if (action) await begin(req, res, action);
      else if (path === CALLBACK_PATH) await callback(req, res, new URLSearchParams(query));
      else if (path === '/api/session') {
        const auth = await session(req);
        json(res, 200, { session: auth ? { admin: auth.admin, profile: auth.profile } : null });
      } else if (path === '/api/profile') {
        if (!store) throw new IdentityError(401, guestMessage);
        const auth = await authenticated(req);
        if (!auth) throw new IdentityError(401, 'Sign in to update your pilot.');
        const item = await store.updateProfile(profileKey(auth.sub), profileUpdate(body));
        json(res, 200, { profile: presentProfile(item, auth.sub) });
      } else if (path === '/api/auth/logout') {
        const token = cookie(req, SESSION);
        const tx = cookie(req, TX);
        if (store && token) await store.remove(sessionKey(token));
        if (store && tx) await store.remove(txKey(tx));
        res.setHeader('Set-Cookie', [setCookie(SESSION, '', 0), setCookie(TX, '', 0)]);
        json(res, 200, { logoutUrl: oauth?.logoutUrl() ?? '/' });
      }
    } catch (error) {
      if (!(error instanceof IdentityError)) throw error; // parent logs only kind and sends generic 503
      json(res, error.status, { error: error.message });
    }
    return true;
  }
  return {
    request, session,
    async record(sub, delta, opId) { if (store && opaque(sub)) await store.record(profileKey(sub), delta, opId); },
    async loadConfig() { return store ? store.loadConfig() : null; },
    async saveConfig(config) { if (store) await store.saveConfig(config); },
    async loadWorld() { return store ? store.loadWorld() : null; },
    async saveWorld(world) { if (store) await store.saveWorld(world); },
  };
}

export async function createIdentity() {
  const { NODE_ENV, FLUX_IDENTITY_TABLE, FLUX_CUSTOMER_AUTH, FLUX_ADMIN_EMAIL } = process.env;
  if (NODE_ENV !== 'production' && !FLUX_IDENTITY_TABLE && !FLUX_CUSTOMER_AUTH && !FLUX_ADMIN_EMAIL) return createIdentityService();
  if (!FLUX_IDENTITY_TABLE || !FLUX_CUSTOMER_AUTH || (NODE_ENV === 'production' && !FLUX_ADMIN_EMAIL)) {
    throw new Error('Identity configuration required; production may not fall back to guest mode');
  }
  return createIdentityService({
    store: createStore(FLUX_IDENTITY_TABLE), oauth: createOAuth(JSON.parse(FLUX_CUSTOMER_AUTH)), adminEmail: FLUX_ADMIN_EMAIL,
  });
}
