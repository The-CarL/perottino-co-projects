import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { createCognito } from './cognito.mjs';
import { createDynamoStore, StorageRace } from './dynamo.mjs';
import {
  bad, careerView, cleanProfile, codeInput, conflict, denied, expired, IdentityError, mergeProgress,
  normalizeEmail, passwordInput, PROFILE_DEFAULT, progressDelta,
} from './domain.mjs';
import { clientIP, getCookie, json, readObject, SESSION_COOKIE, setCookie, SIGNUP_COOKIE } from './http.mjs';

const DAY = 24 * 60 * 60;
const GUEST_TTL = 30 * DAY;
const ACCOUNT_TTL = DAY;
const OWNER_TTL = 8 * 60 * 60;
const AUTH_STATE_TTL = 30 * DAY;
const SIGNUP_TTL = 2 * DAY;
const CHECKPOINT_TTL = 7 * DAY;
const RECOVERY_LOCK_SECONDS = 25;
const CONFIG_KEY = 'CONFIG#arena';
const OWNER_KEY = 'ADMIN#owner';
const PREFIX = '/api/identity/';
const postRoutes = new Set(['signup', 'confirm', 'resend', 'signin', 'recovery', 'reset', 'signout', 'profile']);
const isPlayerId = (key) => typeof key === 'string' && /^(A#[0-9a-f]{64}|G#[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/.test(key);
const digest = (text) => createHash('sha256').update(text).digest('hex');
const accountKey = ({ issuer, sub }) => `A#${digest(`${issuer}\0${sub}`)}`;
const absent = { absent: true };
const put = (row, condition = absent) => ({ action: 'put', row, condition });
const remove = (pk, condition) => ({ action: 'delete', pk, condition });
const check = (pk, condition) => ({ action: 'check', pk, condition });
const version = (row) => ({ version: row.version });
const missing = () => new IdentityError(503, 'temporarily_unavailable', 'Identity service is temporarily unavailable. Try again shortly.');
const pendingReset = () => new IdentityError(503, 'recovery_in_progress', 'Password recovery is in progress. Wait a moment, then try again.');
const uncertainReset = () => new IdentityError(503, 'reset_signin_required', 'The password change could not be verified. Wait a moment, then try signing in.');
const throttle = () => new IdentityError(429, 'try_later', 'Too many requests. Wait a few minutes and try again.');

export function createIdentity({
  origin = process.env.IRON_ORIGIN,
  region = process.env.AWS_REGION,
  poolId = process.env.IRON_COGNITO_POOL_ID,
  clientId = process.env.IRON_COGNITO_CLIENT_ID,
  secretId = process.env.IRON_COGNITO_SECRET_ID,
  table = process.env.IRON_DDB_TABLE,
  ownerSub = process.env.IRON_ADMIN_SUB,
  ownerEmailHash = process.env.IRON_ADMIN_EMAIL_SHA256 ?? '',
  trustALB = process.env.IRON_TRUST_ALB === '1',
  adminEnabled = process.env.IRON_ADMIN_ENABLED !== '0',
  store = createDynamoStore(table, region),
  provider = createCognito({ region, poolId, clientId, secretId }),
  now = () => Math.floor(Date.now() / 1000),
  log = (info) => console.error('[iron-identity]', info),
} = {}) {
  const parsedOrigin = new URL(origin);
  if (parsedOrigin.protocol !== 'https:' || parsedOrigin.origin !== origin) throw new Error('IRON_ORIGIN must be the exact HTTPS origin');
  if (ownerEmailHash && !/^[0-9a-f]{64}$/.test(ownerEmailHash)) throw new Error('IRON_ADMIN_EMAIL_SHA256 must be a lowercase SHA-256 digest');
  const canAdmin = adminEnabled && Boolean(ownerEmailHash);
  const ownerPolicy = canAdmin ? digest(`${ownerEmailHash}\0${ownerSub ?? ''}`) : null;
  // Authority is tied to an object minted by this adapter and a current durable session, not to
  // properties a caller could copy off a JSON response or construct from an inbound packet.
  const snapshots = new WeakMap();

  const validSession = (sessionRow) => ({ playerId: sessionRow.playerId, authEpoch: sessionRow.authEpoch, expiresAfter: now() });
  const profileRow = (pk, fields = {}) => ({ pk, version: 1, customized: false,
    profile: { ...PROFILE_DEFAULT }, progress: mergeProgress(), ...fields });
  const emailRowKey = async (email) => `E#${await provider.keyedHash('auth-epoch', email)}`;
  const authRow = (pk) => ({ pk, version: 1, epoch: 0, invalidBefore: 0, expiresAt: now() + AUTH_STATE_TTL });
  const hasRecoveryLock = (row) => row?.pending?.until > now();
  const makeSession = (player, admin, authState) => {
    const raw = randomBytes(32).toString('base64url');
    const maxAge = player.pk.startsWith('G#') ? GUEST_TTL : admin ? OWNER_TTL : ACCOUNT_TTL;
    return { raw, maxAge, row: { pk: `S#${digest(raw)}`, playerId: player.pk, expiresAt: now() + maxAge,
      authEpoch: authState?.epoch ?? 0, emailKey: authState?.pk, ownerProof: admin, ownerPolicy: admin ? ownerPolicy : undefined } };
  };

  async function contextForKey(key) {
    const sessionRow = await store.get(key);
    if (!sessionRow || sessionRow.expiresAt <= now()) return null;
    const isAccount = sessionRow.playerId.startsWith('A#');
    const [player, authState, pin] = await Promise.all([
      store.get(sessionRow.playerId),
      isAccount && sessionRow.emailKey ? store.get(sessionRow.emailKey) : null,
      canAdmin && sessionRow.ownerProof && sessionRow.ownerPolicy === ownerPolicy ? store.get(OWNER_KEY) : null,
    ]);
    if (!player || player.link || (player.expiresAt && player.expiresAt <= now())) return null;
    if (isAccount && hasRecoveryLock(authState)) throw pendingReset();
    if (isAccount && (!authState || authState.epoch !== sessionRow.authEpoch)) return null;
    const ownerTrusted = pin?.playerId === player.pk;
    return { sessionRow: { ...sessionRow, ownerProof: ownerTrusted === true }, player, authState };
  }
  async function readContext(req) {
    const raw = getCookie(req, SESSION_COOKIE);
    return /^[A-Za-z0-9_-]{43}$/.test(raw) ? contextForKey(`S#${digest(raw)}`) : null;
  }
  function view({ sessionRow, player }) {
    const kind = player.pk.startsWith('A#') ? 'account' : 'guest';
    const data = { kind, playerId: player.pk, isAdmin: kind === 'account' && sessionRow.ownerProof === true,
      profile: Object.freeze({ ...player.profile }), career: careerView(player.progress) };
    snapshots.set(data, sessionRow.pk);
    return Object.freeze(data);
  }
  async function session(req) {
    const ctx = await readContext(req);
    return ctx ? view(ctx) : null;
  }
  async function isSessionActive(s) {
    const key = snapshots.get(s);
    if (!key) return false;
    return (await contextForKey(key))?.sessionRow.playerId === s.playerId;
  }
  async function retry(operation) {
    for (let attempt = 0; attempt < 8; attempt++) {
      try { return await operation(); } catch (error) {
        if (!(error instanceof StorageRace)) throw error;
        if (attempt !== 7) await sleep(5 + Math.floor(Math.random() * (12 + attempt * 12)));
      }
    }
    throw conflict();
  }
  function issue(res, player, newSession) {
    setCookie(res, SESSION_COOKIE, newSession.raw, newSession.maxAge);
    return view({ sessionRow: newSession.row, player });
  }
  async function makeGuest(req, res, previousKey = null) {
    // Rate limit only new guest issuance. Existing sessions can always refresh their view.
    if (!previousKey) await takeRate('guest', clientIP(req, trustALB), null, 600, 120, 0);
    return retry(async () => {
      const old = previousKey ? await contextForKey(previousKey) : null;
      const player = profileRow(`G#${randomUUID()}`, { expiresAt: now() + GUEST_TTL });
      const fresh = makeSession(player, false);
      const operations = [put(player), put(fresh.row)];
      if (old) operations.push(remove(old.sessionRow.pk, validSession(old.sessionRow)));
      await store.transact(operations);
      return issue(res, player, fresh);
    });
  }
  async function saveProfile(req, form) {
    const profile = cleanProfile(form);
    return retry(async () => {
      const ctx = await readContext(req);
      if (!ctx) throw expired();
      const updated = { ...ctx.player, profile, customized: true, version: ctx.player.version + 1 };
      const operations = [check(ctx.sessionRow.pk, validSession(ctx.sessionRow)), put(updated, version(ctx.player))];
      if (ctx.authState) operations.push(check(ctx.authState.pk, version(ctx.authState)));
      await store.transact(operations);
      return view({ ...ctx, player: updated });
    });
  }
  async function login(req, res, auth) {
    const id = accountKey(auth);
    const emailKey = await emailRowKey(auth.verifiedEmail);
    return retry(async () => {
      const ctx = await readContext(req);
      if (ctx?.player.pk.startsWith('A#') && ctx.player.pk !== id) {
        throw new IdentityError(409, 'signout_first', 'Sign out before switching to a different account.');
      }
      const [existing, storedAuth] = await Promise.all([store.get(id), store.get(emailKey)]);
      if (hasRecoveryLock(storedAuth)) throw pendingReset();
      if (storedAuth?.invalidBefore >= auth.authAt) throw expired();
      const authState = storedAuth ?? authRow(emailKey);
      const guest = ctx?.player.pk.startsWith('G#') ? ctx.player : null;
      let player = existing ?? profileRow(id);
      const operations = [];
      // A verified Cognito mailbox claim plus the immutable exact allowlist authorizes enrollment.
      // Only one pool subject can ever claim this role, even if a later account reuses the email.
      const eligible = canAdmin && typeof auth.verifiedEmail === 'string' && digest(auth.verifiedEmail.trim().toLowerCase()) === ownerEmailHash
        && auth.proofExp > now() && (!ownerSub || ownerSub === auth.sub);
      const pin = eligible ? await store.get(OWNER_KEY) : null;
      const admin = eligible && (!pin || pin.playerId === id);
      if (admin && !pin) operations.push(put({ pk: OWNER_KEY, playerId: id, pinnedAt: now() }));
      if (guest) {
        const preferGuest = guest.customized && !player.customized;
        player = { ...player, profile: preferGuest ? guest.profile : player.profile,
          customized: player.customized || preferGuest, progress: mergeProgress(player.progress, guest.progress),
          version: existing ? existing.version + 1 : player.version };
        // Preserve a bounded redirect for late authoritative checkpoints. Discard the claimed
        // guest's profile/progress copy. Only recordMatch may follow this redirect for credit.
        operations.push(put({ pk: guest.pk, link: id, expiresAt: now() + CHECKPOINT_TTL, version: guest.version + 1 }, version(guest)));
      }
      if (!existing || guest) operations.push(put(player, existing ? version(existing) : absent));
      else operations.push(check(id, version(existing)));
      if (!storedAuth) operations.push(put(authState));
      else if (!storedAuth.expiresAt || storedAuth.expiresAt < now() + AUTH_STATE_TTL - DAY) {
        const { pending: _ended, ...persist } = storedAuth;
        operations.push(put({ ...persist, expiresAt: now() + AUTH_STATE_TTL, version: storedAuth.version + 1 }, version(storedAuth)));
      } else operations.push(check(emailKey, version(storedAuth)));
      const fresh = makeSession(player, admin, authState);
      operations.push(put(fresh.row));
      if (ctx) operations.push(remove(ctx.sessionRow.pk, validSession(ctx.sessionRow)));
      await store.transact(operations);
      return issue(res, player, fresh);
    });
  }
  async function finishRecovery(key, recoveryId, rejected) {
    await retry(async () => {
      const row = await store.get(key);
      if (row?.pending?.id !== recoveryId) throw uncertainReset();
      const { pending, ...state } = row;
      const next = { ...state, version: row.version + 1,
        epoch: rejected ? pending.epoch : row.epoch,
        invalidBefore: Math.max(pending.invalidBefore, rejected ? 0 : now()),
      };
      await store.transact([put(next, version(row))]);
    });
  }
  async function resetPassword(email, code, password) {
    const key = await emailRowKey(email);
    const recoveryId = randomUUID();
    await retry(async () => {
      const existing = await store.get(key);
      if (hasRecoveryLock(existing)) throw pendingReset();
      const before = existing ?? { ...authRow(key), expiresAt: now() + DAY };
      const until = now() + RECOVERY_LOCK_SECONDS;
      // Fence old application sessions BEFORE the provider can accept a new password.
      // An abandoned lock expires for new login, but the incremented epoch is never rolled back
      // unless Cognito explicitly rejects the code/request. No post-reset JWT is needed.
      const next = { ...before, version: existing ? before.version + 1 : before.version,
        epoch: before.epoch + 1, invalidBefore: Math.max(before.invalidBefore, until),
        pending: { id: recoveryId, until, epoch: before.epoch, invalidBefore: before.invalidBefore },
      };
      next.expiresAt = Math.max(next.expiresAt ?? 0, now() + DAY);
      await store.transact([put(next, existing ? version(existing) : absent)]);
    });
    try {
      await provider.reset(email, code, password);
    } catch (error) {
      if (!(error instanceof IdentityError) || error.status >= 500) {
        log({ action: 'reset_provider_unconfirmed', kind: error?.name, providerRequestId: error?.$metadata?.requestId });
        throw uncertainReset();
      }
      try { await finishRecovery(key, recoveryId, true); }
      catch (failure) {
        log({ action: 'reset_restore_failed', kind: failure?.name, providerRequestId: failure?.$metadata?.requestId });
        throw uncertainReset();
      }
      throw error;
    }
    try { await finishRecovery(key, recoveryId, false); }
    catch (failure) {
      log({ action: 'reset_finalize_failed', kind: failure?.name, providerRequestId: failure?.$metadata?.requestId });
      throw uncertainReset();
    }
  }
  async function takeRate(scope, ip, email, width, traffic, perEmail) {
    const slot = Math.floor(now() / width);
    const expiry = (slot + 2) * width;
    if (!(await store.takeLimit(`R#${scope}#ip#${slot}#${digest(ip)}`, traffic, expiry))) throw throttle();
    if (email) {
      const key = await provider.keyedHash('rate', email);
      if (!(await store.takeLimit(`R#${scope}#email#${slot}#${key}`, perEmail, expiry))) throw throttle();
    }
  }
  async function stageSignup(res, email) {
    const end = now() + SIGNUP_TTL;
    const signature = await provider.keyedHash('signup', `${end}\0${email}`);
    setCookie(res, SIGNUP_COOKIE, `${end}.${signature}`, SIGNUP_TTL);
  }
  async function hasPendingSignup(req, email) {
    const t = getCookie(req, SIGNUP_COOKIE).match(/^(\d{1,12})\.([A-Za-z0-9_-]{43})$/);
    if (!t || Number(t[1]) <= now()) return false;
    const want = await provider.keyedHash('signup', `${t[1]}\0${email}`);
    return timingSafeEqual(Buffer.from(want), Buffer.from(t[2]));
  }
  async function handle(req, res) {
    const path = String(req.url ?? '').split('?', 1)[0];
    if (!path.startsWith(PREFIX)) return false;
    const action = path.slice(PREFIX.length);
    try {
      if (action !== 'session' && !postRoutes.has(action)) throw new IdentityError(404, 'not_found', 'Account action not found.');
      const method = action === 'session' ? 'GET' : 'POST';
      if (req.method !== method) {
        res.setHeader('Allow', method);
        throw new IdentityError(405, 'method_not_allowed', `Use ${method} for this action.`);
      }
      if (method === 'GET') {
        if (req.headers['sec-fetch-site'] === 'cross-site' && req.headers['sec-fetch-mode'] !== 'navigate') throw denied();
        json(res, 200, (await session(req)) ?? await makeGuest(req, res));
        return true;
      }
      if (req.headers.origin !== origin) throw denied();
      const form = await readObject(req);
      if (action === 'profile') {
        json(res, 200, await saveProfile(req, form));
      } else if (action === 'signout') {
        const ctx = await readContext(req);
        json(res, 200, await makeGuest(req, res, ctx?.sessionRow.pk));
      } else {
        const email = normalizeEmail(form.email);
        const ip = clientIP(req, trustALB);
        if (action === 'signin') {
          const password = passwordInput(form.password, false);
          await takeRate('signin', ip, email, 300, 50, 10);
          json(res, 200, await login(req, res, await provider.authenticate(email, password)));
          return true;
        }
        if (action === 'signup') {
          const password = passwordInput(form.password, true);
          await takeRate('verification_send', ip, email, 900, 18, 5);
          if (await provider.signup(email, password)) await stageSignup(res, email);
        }
        if (action === 'confirm' || action === 'resend') {
          if (!await hasPendingSignup(req, email)) {
            throw new IdentityError(400, 'confirmation_browser', 'Use the same browser that began registration to confirm or resend. If you already confirmed, try signing in.');
          }
          if (action === 'confirm') {
            const code = codeInput(form.code);
            await takeRate('confirmation_check', ip, email, 300, 50, 10);
            await provider.confirm(email, code);
            setCookie(res, SIGNUP_COOKIE, '', 0);
          } else {
            await takeRate('verification_send', ip, email, 900, 18, 5);
            await provider.resend(email);
          }
        }
        if (action === 'recovery') {
          await takeRate('verification_send', ip, email, 900, 18, 5);
          await provider.recovery(email);
        }
        if (action === 'reset') {
          const code = codeInput(form.code);
          const password = passwordInput(form.password, true);
          await takeRate('recovery_check', ip, email, 300, 40, 5);
          await resetPassword(email, code, password);
        }
        json(res, 200, { ok: true });
      }
    } catch (error) {
      if (!(error instanceof IdentityError)) log({ action, kind: error?.name ?? 'Error', providerRequestId: error?.$metadata?.requestId });
      if (error?.status === 413) {
        res.setHeader('Connection', 'close');
        req.resume();
      }
      const problem = error instanceof IdentityError ? error : missing();
      json(res, problem.status, { error: { code: problem.code, message: problem.message } });
    }
    return true;
  }

  async function recordMatch(playerId, raw) {
    if (!isPlayerId(playerId)) return null; // A pre-bootstrap socket is playable, but not a durable identity.
    const { matchId, progress } = progressDelta(raw);
    const ledgerKey = `M#${playerId}#${digest(matchId)}`;
    return retry(async () => {
      const source = await store.get(playerId);
      if (!source || (source.expiresAt && source.expiresAt <= now())) return null;
      const player = source.link ? await store.get(source.link) : source;
      if (!player) return null;
      if (await store.get(ledgerKey)) return careerView(player.progress);
      const updated = { ...player, progress: mergeProgress(player.progress, progress), version: player.version + 1 };
      const recordedAt = now();
      await store.transact([put(updated, version(player)), put({ pk: ledgerKey,
        expiresAt: recordedAt + CHECKPOINT_TTL, recordedAt })]);
      return careerView(updated.progress);
    });
  }
  async function getGameConfig() {
    const row = await store.get(CONFIG_KEY);
    return row ? { revision: row.version, config: JSON.parse(row.json) } : { revision: 0, config: null };
  }
  async function putGameConfig(s, expectedRevision, config) {
    const key = snapshots.get(s);
    if (!key || s.isAdmin !== true) throw denied();
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0 || expectedRevision >= Number.MAX_SAFE_INTEGER
      || !config || Object.getPrototypeOf(config) !== Object.prototype) throw bad('Invalid game configuration or revision.');
    let serialized;
    try { serialized = JSON.stringify(config); } catch { throw bad('Invalid game configuration.'); }
    if (Buffer.byteLength(serialized) > 65536) throw bad('Game configuration exceeds 64 KiB.');
    return retry(async () => {
      const ctx = await contextForKey(key);
      if (!ctx?.sessionRow.ownerProof) throw denied();
      const row = await store.get(CONFIG_KEY);
      if ((row?.version ?? 0) !== expectedRevision) throw conflict();
      const revision = expectedRevision + 1;
      await store.transact([
        check(key, validSession(ctx.sessionRow)), check(ctx.authState.pk, version(ctx.authState)),
        check(OWNER_KEY, { playerId: ctx.player.pk }),
        put({ pk: CONFIG_KEY, version: revision, json: serialized }, row ? version(row) : absent),
      ]);
      return { revision, config: JSON.parse(serialized) };
    });
  }
  return Object.freeze({ handle, session, isSessionActive, recordMatch, getGameConfig, putGameConfig });
}
