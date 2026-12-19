import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { parseArgs } from 'node:util';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { memoryProvider, memoryStore } from './identity-fixture.mjs';
import { connect } from './socket.mjs';
import { humanSafeError, parseTarget, reportFor, requireCheck, until, verifyRevision } from './support.mjs';

const { values } = parseArgs({ options: {
  app: { type: 'string' }, port: { type: 'string', default: '8182' }, revision: { type: 'string' }, evidence: { type: 'boolean' },
} });
const port = Number(values.port);
requireCheck(Number.isInteger(port) && port >= 1024 && port <= 65535, 'Supply a valid fixture port');
const target = parseTarget({ origin: `http://127.0.0.1:${port}`, local: true, revision: values.revision });
const report = await reportFor({ ...target, mode: 'loopback app with in-memory identity adapters; no mail delivery' }, 'identity-fixture', values.evidence);
const generated = () => randomBytes(24).toString('base64url');
const owner = { email: `owner-${generated().toLowerCase()}@example.invalid`, password: generated() };
const ordinary = { email: `pilot-${generated().toLowerCase()}@example.invalid`, password: generated() };
const store = memoryStore(), provider = memoryProvider();
const adminSub = provider.prepare(owner.email);
const ownerEmailHash = createHash('sha256').update(owner.email).digest('hex');
const api = async (path, { method = 'GET', data, cookie } = {}) => {
  const headers = { Origin: target.origin };
  if (cookie) headers.Cookie = cookie;
  if (data !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(`${target.origin}${path}`, { method, headers, body: data === undefined ? undefined : JSON.stringify(data), redirect: 'error', signal: AbortSignal.timeout(5_000) });
  return { status: response.status, cookie: response.headers.get('set-cookie'), value: await response.json() };
};
const post = (path, data, cookie) => api(`/api/account/${path}`, { method: 'POST', data, cookie });
const getAccount = (cookie) => api('/api/account', { cookie });
const cookieOnly = (header) => header?.split(';', 1)[0];
function expect(response, expected, description) {
  requireCheck(response.status === expected, `${description} (expected ${expected}, observed ${response.status})`);
  return response.value;
}

async function enroll(user, name) {
  expect(await post('signup', { ...user, name }), 200, 'Synthetic signup');
  expect(await post('login', user), 401, 'Unverified account cannot sign in');
  expect(await post('resend', { email: user.email }), 200, 'Synthetic resend');
  expect(await post('confirm', { email: user.email, code: provider.fixtureCode(user.email) }), 200, 'Fixture confirmation code works');
  return login(user);
}
async function login(user, replacedCookie) {
  const response = await post('login', user, replacedCookie);
  const { account } = expect(response, 200, 'Verified synthetic sign-in');
  const flags = (response.cookie ?? '').split(';').slice(1).map((attribute) => attribute.trim().toLowerCase());
  requireCheck(['httponly', 'secure', 'samesite=strict', 'path=/'].every((flag) => flags.includes(flag)), 'Session cookie missing host, transport, HTTP-only or SameSite protection');
  const cookie = cookieOnly(response.cookie);
  requireCheck(cookie?.startsWith('__Host-'), 'Expected host-only session cookie prefix');
  return { account, cookie };
}

let app, peer, watcher, loginPilot, loginOwner, progressVerified = false, failed = false;
const check = (name, fn) => report.check(name, fn).catch(() => { failed = true; });
try {
  const appFile = values.app ? pathToFileURL(resolve(values.app)) : new URL('../app.mjs', import.meta.url);
  const { createApplication } = await import(appFile.href);
  const { createIdentityWithAdapters } = await import(new URL('./identity/index.mjs', appFile).href);
  const start = async () => {
    app = await createApplication({ origin: target.origin, revision: target.revision, telemetry: false,
      identityFactory: (options) => createIdentityWithAdapters({ ...options, defaults: { ...options.defaults, botCount: 0 }, store, provider, adminSub, ownerEmailHash, refreshMs: 0 }) });
    app.server.listen(port, '127.0.0.1');
    await once(app.server, 'listening');
    await verifyRevision(target);
  };
  await start();
  await check('signup, denial before confirmation, resend, confirm and authorized admin selection (fixture)', async () => {
    loginPilot = await enroll(ordinary, 'QA Operator');
    loginOwner = await enroll(owner, 'QA Commander');
    requireCheck(!loginPilot.account.admin && loginOwner.account.admin, 'Privilege must require verified owner account');
    expect(await api('/api/admin'), 401, 'Anonymous admin denied');
    expect(await api('/api/admin', { cookie: loginPilot.cookie }), 403, 'Verified ordinary player admin denied');
    expect(await api('/api/admin/config', { method: 'PATCH', cookie: loginPilot.cookie, data: { revision: 0, config: { botCount: 3 } } }), 403, 'Ordinary player cannot change configuration');
    return { provider: 'in-memory; no mail delivery', anonymousDenied: true, ordinaryPlayerDenied: true, dedicatedVerifiedOwnerAllowed: true };
  });
  if (loginPilot) {
    await check('saved customization and server-side progress persist through sign-out/re-entry', async () => {
      const { cookie } = loginPilot;
      expect(await api('/api/account/profile', { method: 'PATCH', data: { name: 'QA Mechanic', skin: 'ember', preferences: { sound: false, reducedMotion: true } }, cookie }), 200, 'Validated customization saved');
      peer = connect(target.origin, { cookie });
      await until('live authenticated callsign and skin', () => peer.self?.name === 'QA Mechanic' && peer.self.skin === 'ember' && peer.self.alive, 5_000);
      peer.send({ fire: true });
      await until('server accepted shot from authenticated participant', () => peer.trace.latest?.shots.some(({ owner: id }) => id === peer.id)
        || peer.trace.states.some(({ frame }) => frame.events?.some((event) => event.kind === 'fire' && event.actor === peer.id)), 4_000);
      const before = (await getAccount(cookie)).value.account?.progress.shots;
      requireCheck(Number.isInteger(before), 'Could not read authenticated progress before logout');
      expect(await post('logout', {}, cookie), 200, 'Sign-out succeeds');
      await until('server closes exact signed-out game connection without client cooperation', () => peer.trace.closed, 5_000);
      requireCheck((await getAccount(cookie)).value.account === null, 'Signed-out cookie remains active');
      loginPilot = await login(ordinary);
      requireCheck(loginPilot.account.name === 'QA Mechanic' && loginPilot.account.skin === 'ember'
        && !loginPilot.account.preferences.sound && loginPilot.account.preferences.reducedMotion, 'Customization did not persist across sign-out and re-entry');
      await until('immediately earned server-side shot persisted after sign-out and re-entry', async () => {
        const profile = (await getAccount(loginPilot.cookie)).value.account;
        return profile?.progress.shots > 0;
      }, 4_000);
      progressVerified = true;
      return { savedNameSkinAndPreferences: true, signedOutCookieRejected: true, signedOutSocketClosedByServer: true, shotWasAlreadyFlushedBeforeLogout: before > 0, serverEarnedProgressRetained: true };
    });
    await check('same-device sign-in replacement returns just-earned progress immediately (fixture)', async () => {
      peer?.close();
      const { cookie } = loginPilot;
      const independent = await login(ordinary);
      peer = connect(target.origin, { cookie });
      await until('authenticated device ready for replacement sign-in', () => peer.self?.name === 'QA Mechanic' && peer.self.alive, 5_000);
      expect(await post('login', { email: ordinary.email, password: generated() }, cookie), 401, 'Failed replacement leaves old session intact');
      requireCheck(!peer.trace.closed, 'Rejected login disconnected the playing device');
      const stored = (await getAccount(cookie)).value.account?.progress.shots;
      requireCheck(Number.isInteger(stored), 'Rejected login revoked the previous session');
      requireCheck(peer.send({ fire: true }), 'Could not send a normal shot before replacement');
      await until('world accepts the shot before replacement', () => peer.trace.states.some(({ frame }) =>
        frame.shots.some(({ owner }) => owner === peer.id)
        || frame.events?.some((event) => event.kind === 'fire' && event.actor === peer.id)), 4_000);
      requireCheck((await getAccount(cookie)).value.account?.progress.shots === stored,
        'Shot already flushed before re-login; this fixture run cannot exercise the drain');
      loginPilot = await login(ordinary, cookie);
      await until('server closes the replaced device connection', () => peer.trace.closed, 5_000);
      requireCheck(loginPilot.cookie !== cookie && (await getAccount(cookie)).value.account === null, 'Old session remains valid after replacement');
      requireCheck(loginPilot.account.progress.shots === stored + 1, 'Sign-in response omitted the newly drained shot');
      for (const active of [loginPilot, independent]) {
        requireCheck((await getAccount(active.cookie)).value.account?.progress.shots === stored + 1,
          'The new and separately signed-in device did not both read the saved progress');
      }
      return { unflushedShotReturnedInLogin: true, oldCookieAndSocketRevoked: true, independentlySignedInDeviceRetained: true };
    });
    await check('sign-out on an idle device preserves the same account playing on another device (fixture)', async () => {
      peer?.close();
      const playing = loginPilot;
      const idle = await login(ordinary);
      requireCheck(playing.cookie !== idle.cookie, 'Two sign-ins must create separate sessions');
      peer = connect(target.origin, { cookie: playing.cookie });
      await until('active device enters the live arena on the same account', () => (
        peer.self?.name === 'QA Mechanic' && peer.self.alive
      ), 5_000);
      expect(await post('logout', {}, idle.cookie), 200, 'Sign-out on idle device succeeds');
      requireCheck((await getAccount(idle.cookie)).value.account === null, 'Signed-out idle device is still authenticated');
      requireCheck(Boolean((await getAccount(playing.cookie)).value.account), 'Logging out another session invalidated the active device session');
      requireCheck(!peer.trace.closed && peer.send({ mx: 1 }), 'Active game socket was closed by idle device sign-out');
      const sent = peer.trace.inputs.at(-1).frame.seq;
      await until('active game socket still acks new inputs after other device signs out', () => (
        !peer.trace.closed && peer.trace.latest?.ack === sent
      ), 4_000);
      peer.close();
      return { idleSessionRevoked: true, activeSessionRetained: true, playingDeviceStillAcknowledgedInput: true };
    });
    await check('recovery preserves customization and invalidates former app session (fixture codes)', async () => {
      const email = ordinary.email;
      const newPassword = generated();
      expect(await post('forgot', { email }), 200, 'Recovery request accepted');
      expect(await post('reset', { email, password: newPassword, code: '000000' }), 400, 'Incorrect recovery code is rejected');
      requireCheck(Boolean((await getAccount(loginPilot.cookie)).value.account), 'An incorrect code revoked an otherwise valid session');
      expect(await post('reset', { email, password: newPassword, code: provider.fixtureCode(email) }), 200, 'Fixture recovery code accepts new password');
      requireCheck((await getAccount(loginPilot.cookie)).value.account === null, 'Pre-recovery session remains active');
      expect(await post('login', ordinary), 401, 'Old credentials no longer sign in');
      loginPilot = await login({ email, password: newPassword });
      requireCheck(loginPilot.account.name === 'QA Mechanic' && loginPilot.account.skin === 'ember', 'Profile after recovery did not retain customization');
      if (progressVerified) requireCheck(loginPilot.account.progress.shots > 0, 'Account recovery lost server-earned progress');
      return { incorrectCodeRejected: true, oldSessionRevoked: true, oldPasswordRejected: true, recoveredCustomization: true, recoveredProgress: progressVerified, liveDeliveryTested: false };
    });
  } else report.skip('customization, sign-out/re-entry and recovery', 'Requires synthetic player enrollment');
  if (loginOwner) await check('verified admin changes bots live in two peers and rules survive app replacement (fixture store)', async () => {
    peer?.close();
    peer = connect(target.origin);
    watcher = connect(target.origin);
    const both = (count) => [peer, watcher].every((client) => client.self && client.trace.latest.players.filter(({ bot }) => bot).length === count);
    await until('two active guest participants at zero bots', () => both(0), 4_000);
    const first = expect(await api('/api/admin', { cookie: loginOwner.cookie }), 200, 'Verified owner can read live settings');
    const change = (revision, botCount) => api('/api/admin/config', { method: 'PATCH', cookie: loginOwner.cookie, data: { revision, config: { botCount } } });
    expect(await change(first.revision, 99), 400, 'Out-of-range bot count is rejected');
    const second = expect(await change(first.revision, 3), 200, 'Verified owner changes bot count without restarting');
    requireCheck(second.revision > first.revision, 'Live config revision did not increase');
    await until('both existing peers observe three bots without reconnect', () => both(3), 4_000);
    expect(await change(first.revision, 2), 409, 'Stale admin setting revision cannot clobber latest config');
    peer.close(); watcher.close();
    await app.close();
    await start();
    peer = connect(target.origin);
    watcher = connect(target.origin);
    await until('both replacement process peers still observe three bots', () => both(3), 4_000);
    return { botsBefore: 0, botsAfter: 3, botsAfterAppReplacement: 3, twoExistingConnectionsObservedChange: true,
      invalidRangeRejected: true, staleWriteRejected: true, backingStore: 'fixture memory' };
  });
  else report.skip('verified owner live bot update', 'Requires synthetic owner enrollment');
} catch (error) {
  process.stderr.write(`${humanSafeError(error)}\n`);
  failed = true;
} finally {
  peer?.close(); watcher?.close();
  if (app?.server.listening) await app.close();
  await report.finish();
}
if (failed) process.exitCode = 1;
