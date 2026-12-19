import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { isIP } from 'node:net';
import { ranges, validateConfig } from '../config.mjs';
import { createCognito, createDynamoStore } from './aws.mjs';
import { OWNER_EMAIL_SHA } from './owner-policy.mjs';

const COOKIE = '__Host-iron-session';
const CONFIG_ROW = 'GAME#live';
const skins = Object.freeze([
  Object.freeze({ id: 'desert', label: 'Desert' }), Object.freeze({ id: 'carbon', label: 'Carbon' }),
  Object.freeze({ id: 'cobalt', label: 'Cobalt' }), Object.freeze({ id: 'ember', label: 'Ember' }),
]);
const skinIds = new Set(skins.map(({ id }) => id));
const preferenceDefaults = Object.freeze({ sound: true, reducedMotion: false });
const statCaps = Object.freeze({ kills: 100, deaths: 100, shots: 10000, hits: 10000, seconds: 3600 });
const careerRanks = [
  { title: 'Cadet', points: 0 },
  { title: 'Field Pilot', points: 30 },
  { title: 'Vanguard', points: 120 },
  { title: 'Relay Ace', points: 360 },
  { title: 'Meridian Veteran', points: 900 },
];
const achievementsList = [
  { id: 'first-mark', title: 'First Mark', description: 'Score your first elimination.', stat: 'kills', threshold: 1 },
  { id: 'relay-veteran', title: 'Relay Veteran', description: 'Score 25 eliminations.', stat: 'kills', threshold: 25 },
  { id: 'on-target', title: 'On Target', description: 'Land 50 hits.', stat: 'hits', threshold: 50 },
  { id: 'hold-the-line', title: 'Hold the Line', description: 'Play for 10 minutes while signed in.', stat: 'seconds', threshold: 600 },
];
const fieldLabels = {
  botCount: 'AI combatants', botDifficulty: 'AI difficulty', speed: 'Movement speed', projectileSpeed: 'Projectile speed',
  damage: 'Damage per hit', fireIntervalMs: 'Fire interval (ms)', respawnMs: 'Respawn delay (ms)', maxHp: 'Maximum integrity',
};
const fields = Object.freeze(Object.entries(ranges).map(([key, [min, max, integral]]) => Object.freeze({ key, label: fieldLabels[key] ?? key, type: integral ? 'integer' : 'number', min, max })));
const idPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const sessionPattern = /^[A-Za-z0-9_-]{43}$/;
const hmacPattern = /^[a-f0-9]{64}$/;
const sha = (v) => createHash('sha256').update(v).digest('hex');
const userRow = (id) => `USER#${id}`;
const sessionRow = (token) => `SESSION#${sha(token)}`;
const epochRow = (emailKey) => `EPOCH#${emailKey}`;
const own = (value, key) => Object.hasOwn(value, key);
const object = (value) => value && typeof value === 'object' && !Array.isArray(value);
const error = (status, message) => { throw Object.assign(new Error(), { status, publicMessage: message }); };
const guardExact = (value, allowedKeys) => {
  if (!object(value) || Object.keys(value).some((key) => !allowedKeys.includes(key))) error(400, 'This request contains an unsupported field.');
};
function nameValue(input) {
  const value = typeof input === 'string' ? input.trim().replace(/ +/g, ' ') : '';
  if (!/^[A-Za-z0-9][A-Za-z0-9 _-]{1,19}$/.test(value)) error(400, 'Use a 2–20 character callsign with letters, numbers, spaces, hyphens or underscores.');
  return value;
}
function emailValue(input) {
  const value = typeof input === 'string' ? input.trim().toLowerCase() : '';
  if (value.length > 254 || !/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,63}$/.test(value)) error(400, 'Enter a valid email address.');
  return value;
}
function passwordValue(input, fresh = false) {
  if (typeof input !== 'string' || input.length < (fresh ? 12 : 1) || input.length > 128 || /[\u0000-\u001f\u007f]/.test(input)) {
    error(400, fresh ? 'Use a password between 12 and 128 characters.' : 'Enter your password.');
  }
  return input;
}
function codeValue(input) {
  const value = typeof input === 'string' ? input.trim() : '';
  if (!/^\d{6}$/.test(value)) error(400, 'Enter the 6-digit code.');
  return value;
}
function sessionToken(req) {
  if (typeof req.headers.cookie !== 'string') return null;
  const found = req.headers.cookie.split(';').map((part) => part.trim()).filter((part) => part.startsWith(`${COOKIE}=`));
  if (found.length !== 1) return null;
  const value = found[0].slice(COOKIE.length + 1);
  return sessionPattern.test(value) ? value : null;
}
function sessionCookie(token, duration) { return `${COOKIE}=${token}; Path=/; Max-Age=${duration}; HttpOnly; Secure; SameSite=Strict`; }
function body(req) {
  if (!/^application\/json(?:\s*;\s*charset\s*=\s*utf-8)?$/i.test(req.headers['content-type'] ?? '')) error(415, 'Send a JSON request.');
  const length = req.headers['content-length'];
  if (length !== undefined && Number(length) > 8192) { req.resume(); error(413, 'This request is too large.'); }
  return new Promise((resolve, reject) => {
    let size = 0, full = false;
    const chunks = [];
    req.on('data', (chunk) => {
      if (full) return;
      size += chunk.length;
      if (size > 8192) {
        full = true;
        chunks.length = 0;
        reject({ status: 413, publicMessage: 'This request is too large.' });
      } else chunks.push(chunk);
    });
    req.on('error', reject);
    req.on('end', () => {
      if (full) return;
      try { resolve(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)))); }
      catch { reject({ status: 400, publicMessage: 'This request is not valid JSON.' }); }
    });
  });
}
function json(res, status, value) {
  const payload = JSON.stringify(value);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Length': Buffer.byteLength(payload) });
  res.end(payload);
}
function callerAddress(req, trustAlb) {
  // ALB is the only allowed network caller when trust is enabled. Default append mode puts the true address last.
  const forwarded = req.headers['x-forwarded-for'];
  const last = (Array.isArray(forwarded) ? forwarded.at(-1) : forwarded)?.split(',').at(-1)?.trim();
  return (trustAlb && isIP(last ?? '') ? last : req.socket.remoteAddress) || 'unknown';
}
function baseProfile(id, name = `Pilot-${id.slice(0, 5).toUpperCase()}`) {
  return { name, skin: 'desert', preferences: { ...preferenceDefaults } };
}
function careerFrom({ kills, seconds }) {
  // Cosmetic and derived on read, so existing profiles advance without a migration.
  const count = (value) => Number.isSafeInteger(value) && value > 0 ? value : 0;
  const points = Math.min(Number.MAX_SAFE_INTEGER, count(kills) * 5 + Math.floor(count(seconds) / 60));
  const next = careerRanks.findIndex((tier) => points < tier.points);
  return {
    rank: careerRanks[next < 0 ? careerRanks.length - 1 : next - 1].title,
    points,
    next: next < 0 ? null : { rank: careerRanks[next].title, points: careerRanks[next].points },
  };
}
function present(id, appSession, profile, adminSub) {
  const progress = Object.fromEntries(Object.keys(statCaps).map((key) => [key, profile[`stat_${key}`] ?? 0]));
  return {
    id, name: profile.name, skin: skinIds.has(profile.skin) ? profile.skin : 'desert', admin: !!adminSub && id === adminSub && appSession.ownerAuthorized === true,
    preferences: { sound: profile.preferences?.sound !== false, reducedMotion: profile.preferences?.reducedMotion === true },
    progress, career: careerFrom(progress),
    achievements: achievementsList.map(({ id, title, description, stat, threshold }) => ({ id, title, description, earned: progress[stat] >= threshold })),
  };
}
function profileInput(value, current) {
  guardExact(value, ['name', 'skin', 'preferences']);
  const name = own(value, 'name') ? nameValue(value.name) : current.name;
  const skin = own(value, 'skin') ? value.skin : current.skin;
  if (!skinIds.has(skin)) error(400, 'Choose one of the listed skins.');
  const preferences = { ...current.preferences };
  if (own(value, 'preferences')) {
    guardExact(value.preferences, Object.keys(preferenceDefaults));
    for (const [key, setting] of Object.entries(value.preferences)) {
      if (typeof setting !== 'boolean') error(400, 'Each preference must be on or off.');
      preferences[key] = setting;
    }
  }
  return { name, skin, preferences };
}
const actionSpecs = Object.freeze({
  '/api/account': { method: 'GET', action: 'account' },
  '/api/account/signup': { method: 'POST', action: 'signup', fields: ['email', 'password', 'name'], rate: 4 },
  '/api/account/confirm': { method: 'POST', action: 'confirm', fields: ['email', 'code'], rate: 15 },
  '/api/account/resend': { method: 'POST', action: 'resend', fields: ['email'], rate: 4 },
  '/api/account/login': { method: 'POST', action: 'login', fields: ['email', 'password'], rate: 15 },
  '/api/account/forgot': { method: 'POST', action: 'forgot', fields: ['email'], rate: 4 },
  '/api/account/reset': { method: 'POST', action: 'reset', fields: ['email', 'code', 'password'], rate: 15 },
  '/api/account/logout': { method: 'POST', action: 'logout', fields: [] },
  '/api/account/profile': { method: 'PATCH', action: 'profile', fields: ['name', 'skin', 'preferences'], rate: 30 },
  '/api/admin': { method: 'GET', action: 'admin' },
  '/api/admin/config': { method: 'PATCH', action: 'save', fields: ['revision', 'config'], rate: 20 },
});
function providerError(err, action) {
  if (['TooManyRequestsException', 'TooManyFailedAttemptsException', 'LimitExceededException', 'TooManyFailedAttempts'].includes(err.name)) error(429, 'Too many attempts. Wait a moment and retry.');
  if (['UsernameExistsException', 'UserNotFoundException', 'NotAuthorizedException', 'InvalidParameterException', 'UserNotConfirmedException'].includes(err.name)) {
    if (['forgot', 'resend', 'signup'].includes(action)) return;
    if (action === 'login') error(401, 'Could not sign in. Check your email and password, or confirm your email first.');
    error(400, 'This code could not be accepted. Request a new code and try again.');
  }
  if (['CodeMismatchException', 'ExpiredCodeException', 'AliasExistsException'].includes(err.name)) error(400, 'This code could not be accepted. Request a new code and try again.');
  if (['InvalidPasswordException', 'PasswordHistoryPolicyViolationException'].includes(err.name)) error(400, 'This password could not be used. Choose a different one.');
  throw err;
}
const recoveryRejections = new Set([
  'CodeMismatchException', 'ExpiredCodeException', 'InvalidPasswordException',
  'PasswordHistoryPolicyViolationException', 'UserNotFoundException', 'InvalidParameterException',
  'NotAuthorizedException', 'UserNotConfirmedException', 'TooManyRequestsException', 'TooManyFailedAttemptsException', 'LimitExceededException',
]);
function safeStatus(callback) {
  const aggregate = {};
  // Only numbers/booleans and release metadata, never player or request objects.
  for (const [key, value] of Object.entries(callback() ?? {}).slice(0, 40)) {
    if (!/^[a-z][a-z0-9]{0,32}$/i.test(key)) continue;
    if (typeof value === 'boolean' || Number.isFinite(value) || (key === 'revision' && (value === 'development' || /^[a-f0-9]{7,64}$/.test(value)))) aggregate[key] = value;
  }
  return aggregate;
}

/** Internal dependency-bound construction, shared by production adapter and isolated test fixtures. */
export async function createIdentityWithAdapters({ origin, defaults, status = () => ({}), beforeLogout, store, provider, adminSub, trustAlb = false, ownerEmailHash = OWNER_EMAIL_SHA, now = Date.now, refreshMs = 10_000 }) {
  const enabled = Boolean(store && provider);
  let live = Object.freeze({ ...defaults });
  let revision = 0, updatedAt = null;
  let stopped = false;
  const timestamp = () => Math.floor(now() / 1000);

  async function refreshConfig() {
    const row = await store.get(CONFIG_ROW);
    if (row && Number.isSafeInteger(row.revision) && row.revision > revision) {
      live = Object.freeze({ ...defaults, ...validateConfig(row.config) });
      revision = row.revision;
      updatedAt = row.updatedAt ?? null;
    }
  }
  function scheduleRefresh() {
    if (!stopped && enabled && refreshMs > 0) {
      timer = setTimeout(async () => {
        try { await refreshConfig(); } catch { /* Keep last-known rules during brief store outages. */ }
        finally { scheduleRefresh(); }
      }, refreshMs).unref();
    }
  }
  let timer;
  if (enabled) {
    try { await refreshConfig(); } catch (err) { console.warn('[identity] initial rules load failed:', err.name); }
    scheduleRefresh();
  }
  async function sessionFor(req) {
    const token = sessionToken(req);
    if (!enabled || !token) return null;
    const session = await store.get(sessionRow(token));
    if (!session || !idPattern.test(session.id ?? '') || !hmacPattern.test(session.emailKey ?? '') || !Number.isSafeInteger(session.ttl) || session.ttl <= timestamp()) return null;
    const [epoch, profile] = await Promise.all([store.get(epochRow(session.emailKey)), store.get(userRow(session.id))]);
    if (!profile || epoch?.recoveryId || (epoch?.epoch ?? 0) !== session.epoch) return null;
    const account = present(session.id, session, profile, adminSub);
    return Object.defineProperty(account, 'sessionKey', { value: sha(token), enumerable: false });
  }
  async function onStats(id, delta) {
    if (!enabled || !idPattern.test(id ?? '') || !object(delta)) return;
    const changes = {};
    for (const [key, cap] of Object.entries(statCaps)) {
      if (Number.isSafeInteger(delta[key]) && delta[key] > 0 && delta[key] <= cap) changes[key] = delta[key];
    }
    if (Object.keys(changes).length) await store.stats(userRow(id), changes);
  }
  function adminPayload() { return { config: live, fields, revision, updatedAt, status: safeStatus(status) }; }
  async function requireAccount(req, admin = false) {
    const account = await sessionFor(req);
    if (!account) error(401, 'Sign in to continue.');
    if (admin && !account.admin) error(403, 'This account is not authorized for live operations.');
    return account;
  }
  async function revokeCurrentSession(req, token) {
    let previousId;
    if (beforeLogout) {
      const clock = new AbortController();
      try {
        const session = await sessionFor(req);
        previousId = session?.id;
        if (session) await Promise.race([
          beforeLogout({ id: session.id, sessionKey: session.sessionKey }),
          delay(2500, undefined, { signal: clock.signal }).then(() => { throw Error('Drain deadline'); }),
        ]);
      } catch { console.warn('[identity] game drain did not complete before revocation'); }
      finally { clock.abort(); }
    }
    // Even if the game drain fails, never leave a cookie usable after a reported sign-out.
    await store.remove(sessionRow(token));
    return previousId;
  }
  async function finishRecovery(key, attemptId, changed) {
    for (let round = 0; round < 3; round++) {
      try { if (await store.endRecovery(key, attemptId, changed)) return true; } catch { /* Retry boundedly; the persisted gate remains closed. */ }
      if (round < 2) await delay(100 * (round + 1));
    }
    console.error('[identity:critical] recovery pending; session access remains blocked until verified recovery completes');
    return false;
  }
  async function resetPassword(email, data) {
    const code = codeValue(data.code), password = passwordValue(data.password, true);
    const key = epochRow(await provider.emailKey(email));
    const attemptId = randomUUID();
    const recovery = await store.beginRecovery(key, attemptId, timestamp());
    if (!recovery) error(409, 'A recovery attempt is already in progress. Wait a moment and retry.');
    let failure;
    try { await provider.reset(email, code, password); } catch (err) { failure = err; }
    if (failure) {
      // Only a definitive rejection can unlock a fresh guard. A prior unresolved attempt, timeout or 5xx
      // may already have changed the provider password and must never restore old session access.
      if (recoveryRejections.has(failure.name)) {
        if (!recovery.inherited) await finishRecovery(key, attemptId, false);
        throw failure;
      }
      console.error('[identity:critical] provider recovery outcome unknown; session access remains blocked');
      error(503, 'Recovery could not be completed. Request a new code before trying again.');
    }
    if (!await finishRecovery(key, attemptId, true)) error(503, 'Your password changed, but recovery could not finish. Request a new code before trying again.');
  }
  async function providerAction(action, email, data, res, req) {
    if (action === 'signup') {
      const name = nameValue(data.name), password = passwordValue(data.password, true);
      const id = await provider.signup(email, password);
      if (idPattern.test(id ?? '')) await store.insert(userRow(id), baseProfile(id, name));
    } else if (action === 'confirm') await provider.confirm(email, codeValue(data.code));
    else if (action === 'resend') await provider.resend(email);
    else if (action === 'forgot') await provider.forgot(email);
    else if (action === 'reset') await resetPassword(email, data);
    else if (action === 'login') {
      const password = passwordValue(data.password);
      const emailKey = await provider.emailKey(email);
      const recovery = await store.get(epochRow(emailKey));
      const epoch = recovery?.epoch ?? 0;
      const verified = await provider.login(email, password);
      if (!verified?.verified || !idPattern.test(verified.id ?? '') || verified.email !== email) error(401, 'Could not sign in. Check your credentials and confirm your email.');
      if (recovery?.recoveryId) error(409, 'Sign-in is paused for this account. Request a new recovery code to finish.');
      const id = verified.id;
      // Grant elevation only on a fresh provider-verified sign-in while the subject pin is active.
      // A normal session created before the grant never upgrades retroactively.
      const ownerAuthorized = id === adminSub && sha(verified.email) === ownerEmailHash;
      const latest = await store.get(epochRow(emailKey));
      if (latest?.recoveryId || (latest?.epoch ?? 0) !== epoch) error(409, 'The account changed during sign-in. Try again.');
      const profileKey = userRow(id);
      let profile = await store.get(profileKey);
      if (!profile) {
        const initial = baseProfile(id);
        profile = (await store.insert(profileKey, initial)) ? initial : await store.get(profileKey);
        if (!profile) throw Error('Profile not found after create');
      }
      const old = sessionToken(req);
      const replacedId = old ? await revokeCurrentSession(req, old) : undefined;
      if (replacedId === id) {
        // An authenticated same-account replacement may have just saved gameplay
        // progress. Return the committed profile rather than the pre-drain snapshot.
        profile = await store.get(profileKey);
        if (!profile) throw Error('Profile not found after session replacement');
      }
      const token = randomBytes(32).toString('base64url');
      const duration = ownerAuthorized ? 3600 : 28_800;
      const session = { id, ownerAuthorized, emailKey, epoch, ttl: timestamp() + duration };
      if (!await store.insert(sessionRow(token), session)) throw Error('Session collision');
      res.setHeader('Set-Cookie', sessionCookie(token, duration));
      return { account: present(id, session, profile, adminSub) };
    }
    return { ok: true };
  }
  async function handle(req, res) {
    const path = (req.url ?? '').split('?', 1)[0];
    if (!own(actionSpecs, path)) return false;
    const spec = actionSpecs[path];
    const { action } = spec;
    try {
      if (req.method !== spec.method) { res.setHeader('Allow', spec.method); error(405, 'This request method is not supported.'); }
      if (spec.method !== 'GET' && req.headers.origin !== origin) error(403, 'This request must originate from Iron Meridian.');
      if (action === 'account') return json(res, 200, { account: await sessionFor(req), available: enabled, skins }), true;
      if (action === 'admin') {
        await requireAccount(req, true);
        await refreshConfig();
        return json(res, 200, adminPayload()), true;
      }
      if (!enabled) error(503, 'Accounts are unavailable. You can still play as a guest.');
      let account;
      if (action === 'save' || action === 'profile') account = await requireAccount(req, action === 'save');
      if (spec.rate) {
        const minute = Math.floor(timestamp() / 60);
        const address = sha(callerAddress(req, trustAlb));
        if (!await store.rate(`RATE#${action}#${address}#${minute}`, spec.rate, timestamp() + 120)) {
          res.setHeader('Retry-After', String(60 - timestamp() % 60));
          error(429, 'Too many attempts. Wait a moment and retry.');
        }
      }
      const data = await body(req);
      guardExact(data, spec.fields);
      if (action === 'logout') {
        const token = sessionToken(req);
        if (token) await revokeCurrentSession(req, token);
        res.setHeader('Set-Cookie', sessionCookie('', 0));
        json(res, 200, { ok: true });
      } else if (action === 'profile') {
        const profile = await store.setProfile(userRow(account.id), profileInput(data, account));
        // Never let a profile write change server-authorized identity or privileges.
        json(res, 200, { account: present(account.id, { ownerAuthorized: account.admin }, profile, adminSub) });
      } else if (action === 'save') {
        if (!Number.isSafeInteger(data.revision) || data.revision < 0 || data.revision >= Number.MAX_SAFE_INTEGER) error(400, 'Reload live operations and retry.');
        let patch;
        try { patch = validateConfig(data.config); } catch { error(400, 'Review the allowed settings and numeric ranges.'); }
        if (!Object.keys(patch).length) error(400, 'No game settings were supplied.');
        await refreshConfig();
        const next = { ...live, ...patch };
        if (revision !== data.revision || !await store.writeConfig(CONFIG_ROW, data.revision, next)) error(409, 'The settings changed elsewhere. Refresh and reapply your changes.');
        await refreshConfig();
        json(res, 200, adminPayload());
      } else {
        const email = emailValue(data.email);
        let result;
        try { result = await providerAction(action, email, data, res, req); }
        catch (err) { providerError(err, action); result = { ok: true }; }
        json(res, 200, result);
      }
    } catch (err) {
      if (!err.publicMessage) console.warn(`[identity] ${action} unavailable:`, err.name);
      json(res, err.status ?? 503, { error: err.publicMessage ?? 'Accounts are temporarily unavailable. Please try again.' });
    }
    return true;
  }
  return { handle, sessionFor, onStats, config: () => live, close() { stopped = true; clearTimeout(timer); } };
}

export async function createIdentity({ origin, defaults, status, beforeLogout }) {
  const e = process.env;
  const [pool, clientId, secretArn, table] = [e.IRON_IDENTITY_POOL_ID, e.IRON_IDENTITY_CLIENT_ID, e.IRON_IDENTITY_CLIENT_SECRET_ARN, e.IRON_IDENTITY_TABLE];
  const configured = [pool, clientId, secretArn, table];
  if (configured.every((v) => !v) && e.NODE_ENV !== 'production') return createIdentityWithAdapters({ origin, defaults, status });
  if (!configured.every(Boolean)) throw Error('Incomplete IRON_IDENTITY configuration');
  if (e.IRON_IDENTITY_ADMIN_SUB && !idPattern.test(e.IRON_IDENTITY_ADMIN_SUB)) throw Error('Invalid IRON_IDENTITY_ADMIN_SUB');
  return createIdentityWithAdapters({ origin, defaults, status, beforeLogout, adminSub: e.IRON_IDENTITY_ADMIN_SUB, trustAlb: e.IRON_IDENTITY_TRUST_ALB === '1',
    store: createDynamoStore(table, { region: pool.split('_')[0] }), provider: createCognito({ pool, clientId, secretArn }) });
}
