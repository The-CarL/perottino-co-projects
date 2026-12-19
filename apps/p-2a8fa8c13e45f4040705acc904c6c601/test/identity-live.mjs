/** Opt-in deployed flow probe with suppressed-mail Cognito users. --replacement also exercises same-device re-entry. */
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { once } from 'node:events';
import { CognitoIdentityProviderClient, AdminCreateUserCommand, AdminSetUserPasswordCommand, AdminDeleteUserCommand, AdminGetUserCommand, ListTagsForResourceCommand as CognitoTagsCommand } from '@aws-sdk/client-cognito-identity-provider';
import { DynamoDBClient, DescribeTableCommand, ListTagsOfResourceCommand as TableTagsCommand } from '@aws-sdk/client-dynamodb';
import { SecretsManagerClient, DescribeSecretCommand } from '@aws-sdk/client-secrets-manager';
import deployment from '../identity/deployment.json' with { type: 'json' };
import { createIdentity } from '../identity/index.mjs';
import { createDynamoStore } from '../identity/aws.mjs';
import { defaults } from '../config.mjs';

const { environment: env, region, origin } = deployment;
const cfg = { region, maxAttempts: 2, requestHandler: { requestTimeout: 5000 } };
const idp = new CognitoIdentityProviderClient(cfg);
const db = new DynamoDBClient(cfg);
const secrets = new SecretsManagerClient(cfg);
const table = env.IRON_IDENTITY_TABLE;
const store = createDynamoStore(table, cfg);
const UserPoolId = env.IRON_IDENTITY_POOL_ID;
const cleanup = [];
const issuedKeys = new Set();
let stage = 'preflight', server, identity, application, health;
let replacementDrainsPendingShot = false;
const own = (tags) => {
  const expected = JSON.parse(process.env.PEROTTINO_PROJECT_AWS_TAGS ?? '{}');
  assert.ok(Object.keys(expected).length >= 5, 'Base project ownership tags missing');
  for (const [key, value] of Object.entries(expected)) assert.ok(tags[key] === value, 'Base project tags mismatch');
  assert.ok(tags['perottino:application'] === 'iron-meridian' && tags['perottino:component'] === 'identity', 'Application ownership mismatch');
  assert.ok(tags['perottino:created-revision'] === deployment.provisioningRevision, 'Release ownership mismatch');
};
const map = (tags) => Object.fromEntries(tags.map(({ Key, Value }) => [Key, Value]));
const pass = () => `TestONLY-${randomUUID()}!`;
const digest = (token) => createHash('sha256').update(token).digest('hex');
function requireStatus(response, expected) {
  if (response.status !== expected) throw Error(`Expected HTTP ${expected}, got ${response.status}`);
  return response;
}
async function createUser() {
  const email = `synthetic-${randomUUID()}@example.invalid`;
  const password = pass();
  const item = { username: email };
  cleanup.push(item);
  const { User } = await idp.send(new AdminCreateUserCommand({ UserPoolId, Username: email, TemporaryPassword: pass(), MessageAction: 'SUPPRESS',
    UserAttributes: [{ Name: 'email', Value: email }, { Name: 'email_verified', Value: 'true' }] }));
  item.id = User?.Attributes?.find(({ Name }) => Name === 'sub')?.Value;
  assert.match(item.id ?? '', /^[a-f0-9-]{36}$/);
  await idp.send(new AdminSetUserPasswordCommand({ UserPoolId, Username: item.username, Password: password, Permanent: true }));
  return { email, password, id: item.id };
}
function makeClient(base, initialCookie, cookies = issuedKeys) {
  let cookie = initialCookie;
  return {
    cookie: () => cookie,
    async request(path, { method = 'GET', data, sentOrigin = base } = {}) {
      const response = await fetch(`${base}${path}`, { method, headers: { ...(cookie ? { Cookie: cookie } : {}), ...(data ? { 'Content-Type': 'application/json' } : {}), ...(method === 'GET' ? {} : { Origin: sentOrigin }) },
        body: data ? JSON.stringify(data) : undefined, redirect: 'error', signal: AbortSignal.timeout(20_000) });
      const setCookie = response.headers.get('set-cookie');
      if (setCookie) {
        cookie = setCookie.split(';', 1)[0];
        const token = cookie.split('=')[1];
        if (token) cookies.add(`SESSION#${digest(token)}`);
      }
      return { status: response.status, data: await response.json(), setCookie, cache: response.headers.get('cache-control') };
    },
  };
}
const act = (client, endpoint, data = {}) => client.request(`/api/account/${endpoint}`, { method: 'POST', data });
const patch = (client, endpoint, data, sentOrigin) => client.request(endpoint, { method: 'PATCH', data, sentOrigin });
const profile = (client) => client.request('/api/account');

try {
  const local = process.argv.includes('--local-aws');
  const integratedLocal = process.argv.includes('--app-loopback');
  const replacementCheck = process.argv.includes('--replacement');
  const expectedRelease = process.env.IRON_IDENTITY_EXPECTED_RELEASE ?? '';
  if (local && integratedLocal) throw Error('Select only one loopback transport');
  if (local && replacementCheck) throw Error('Replacement requires the integrated game');
  if (![process.env.IRON_IDENTITY_SYNTHETICS, process.env.PEROTTINO_PROJECT_AWS_SCOPE].every(Boolean) || process.env.IRON_IDENTITY_SYNTHETICS !== 'approved') throw Error('Explicit IRON_IDENTITY_SYNTHETICS=approved and worker ownership environment required');
  if (!local && !integratedLocal && !/^[a-f0-9]{40}$/.test(expectedRelease)) {
    stage = 'public probe requires exact expected release';
    throw Error('Missing deployed release');
  }
  // Reconcile immutable deployment identifiers and ownership before test account writes.
  const [desc, tableTags, poolTags, smTags] = await Promise.all([
    db.send(new DescribeTableCommand({ TableName: table })),
    db.send(new TableTagsCommand({ ResourceArn: deployment.tableArn })),
    idp.send(new CognitoTagsCommand({ ResourceArn: deployment.poolArn })),
    secrets.send(new DescribeSecretCommand({ SecretId: env.IRON_IDENTITY_CLIENT_SECRET_ARN })),
  ]);
  assert.ok(desc.Table.TableId === deployment.tableId && desc.Table.TableArn === deployment.tableArn && desc.Table.TableStatus === 'ACTIVE');
  assert.ok(smTags.ARN === env.IRON_IDENTITY_CLIENT_SECRET_ARN);
  own(map(tableTags.Tags)); own(poolTags.Tags); own(map(smTags.Tags));
  let base = origin;
  if (local || integratedLocal) {
    Object.assign(process.env, env);
    delete process.env.IRON_IDENTITY_ADMIN_SUB;
    delete process.env.IRON_IDENTITY_TRUST_ALB;
    server = createServer(async (req, res) => { if (!await identity?.handle(req, res)) res.writeHead(404).end(); });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const port = server.address().port;
    base = `http://127.0.0.1:${port}`;
    if (integratedLocal) {
      await new Promise((resolve) => server.close(resolve));
      server = undefined;
      const { createApplication } = await import('../app.mjs');
      application = await createApplication({ origin: base, revision: 'development', telemetry: false });
      application.server.listen(port, '127.0.0.1');
      await once(application.server, 'listening');
    } else identity = await createIdentity({ origin: base, defaults, status: () => ({}) });
  } else {
    stage = 'verify public revision and account assets';
    for (const path of ['/healthz', '/', '/account.mjs', '/account.css']) {
      const response = requireStatus(await fetch(`${origin}${path}`, { redirect: 'error', signal: AbortSignal.timeout(8000) }), 200);
      if (path === '/healthz') {
        health = await response.json();
        assert.equal(health.ok, true);
        assert.equal(health.revision, expectedRelease);
      } else await response.arrayBuffer();
    }
  }
  stage = 'anonymous account and admin boundary';
  const a = makeClient(base), b = makeClient(base), secondDevice = makeClient(base), guest = makeClient(base);
  const empty = requireStatus(await profile(guest), 200);
  assert.equal(empty.data.available, true); assert.equal(empty.data.account, null); assert.equal(empty.cache, 'no-store');
  requireStatus(await guest.request('/api/admin'), 401);
  stage = 'create suppressed synthetic users';
  const ua = await createUser(), ub = await createUser();
  stage = 'sign in with Cognito, enforce cookie and no admin';
  const credentials = ({ email, password }) => ({ email, password });
  const bad = await act(a, 'login', { email: ua.email, password: pass() });
  requireStatus(bad, 401);
  const signed = requireStatus(await act(a, 'login', credentials(ua)), 200);
  assert.match(signed.setCookie, /^__Host-iron-session=[A-Za-z0-9_-]{43}; Path=\/; Max-Age=28800; HttpOnly; Secure; SameSite=Strict$/);
  assert.equal(signed.data.account.id, ua.id);
  assert.equal(signed.data.account.admin, false);
  assert.deepEqual(signed.data.account.career, { rank: 'Cadet', points: 0, next: { rank: 'Field Pilot', points: 30 } });
  assert.ok(!Object.hasOwn(signed.data.account, 'sessionKey') && !Object.hasOwn(signed.data.account, 'email'));
  const other = requireStatus(await act(b, 'login', credentials(ub)), 200).data.account;
  assert.equal(requireStatus(await act(secondDevice, 'login', credentials(ua)), 200).data.account.id, ua.id);
  assert.ok(secondDevice.cookie() && secondDevice.cookie() !== a.cookie());
  requireStatus(await a.request('/api/admin'), 403);
  requireStatus(await patch(a, '/api/admin/config', { revision: 0, config: { botCount: 0 } }), 403);
  stage = 'protected customization and account isolation';
  requireStatus(await patch(a, '/api/account/profile', { id: ub.id, admin: true }), 400);
  requireStatus(await patch(a, '/api/account/profile', { skin: 'cobalt' }, 'https://foreign.invalid'), 403);
  const change = { name: 'Smoke Test Pilot', skin: 'cobalt', preferences: { sound: false, reducedMotion: true } };
  const saved = requireStatus(await patch(a, '/api/account/profile', change), 200).data.account;
  for (const key of Object.keys(change)) assert.deepEqual(saved[key], change[key]);
  assert.equal(requireStatus(await profile(a), 200).data.account.skin, 'cobalt');
  assert.deepEqual(requireStatus(await profile(b), 200).data.account, other);
  let replay = makeClient(base, a.cookie());
  if (local) {
    stage = 'DynamoDB additive stats, recovery guard and config CAS expressions';
    const key = `TEST#IDENTITY#${randomUUID()}`;
    const rec = randomUUID(), another = randomUUID();
    try {
      const now = Math.floor(Date.now() / 1000);
      await identity.onStats(ua.id, { hits: 50, seconds: 1 });
      await Promise.all([identity.onStats(ua.id, { kills: 1 }), identity.onStats(ua.id, { kills: 2 })]);
      assert.equal(requireStatus(await profile(a), 200).data.account.progress.kills, 3);
      assert.deepEqual(await store.beginRecovery(key, rec, now), { inherited: false });
      assert.equal(await store.beginRecovery(key, another, now), null);
      assert.equal(await store.endRecovery(key, rec, false), true);
      assert.equal(await store.get(key), undefined);
      assert.deepEqual(await store.beginRecovery(key, rec, now), { inherited: false });
      assert.equal(await store.endRecovery(key, rec, true), true);
      assert.equal(await store.endRecovery(key, rec, true), true);
      assert.equal((await store.get(key)).epoch, 1);
      assert.deepEqual(await store.beginRecovery(key, another, now), { inherited: false });
      assert.equal(await store.endRecovery(key, another, false), true);
      assert.equal((await store.get(key)).epoch, 1);
      await store.remove(key);
      assert.equal(await store.writeConfig(key, 0, defaults), true);
      assert.equal(await store.writeConfig(key, 0, defaults), false);
      assert.equal(await store.writeConfig(key, 1, { ...defaults, botCount: 10 }), true);
      assert.equal(await store.writeConfig(key, 1, defaults), false);
      assert.equal((await store.get(key)).config.botCount, 10);
    } finally { await store.remove(key); }
    requireStatus(await act(a, 'logout'), 200);
  } else {
    const { withArena, verifyReplacement } = await import('./identity-live-arena.mjs');
    if (replacementCheck) {
      stage = 'same-device re-entry drains and returns the pending authoritative shot';
      await verifyReplacement({
        origin: base, cookie: a.cookie(), independent: secondDevice.cookie(), appearance: change,
        read: async (cookie) => requireStatus(await profile(makeClient(base, cookie)), 200).data.account,
        replace: async () => ({
          account: requireStatus(await act(a, 'login', credentials(ua)), 200).data.account, cookie: a.cookie(),
        }),
      });
      replacementDrainsPendingShot = true;
      replay = makeClient(base, a.cookie());
    }
    stage = 'verified WebSocket appearance and retained progress';
    await withArena(base, a.cookie(), change, async ({ verifyFenced }) => {
      // Play briefly, shorter than the periodic 12s flush. Logout must drain accepted progress.
      await delay(3300);
      stage = 'logout drains short match';
      const loggedOut = requireStatus(await act(a, 'logout'), 200);
      assert.match(loggedOut.setCookie, /Max-Age=0/);
      await verifyFenced();
    });
  }
  stage = 'only the logged-out cookie is revoked and progress survives re-entry';
  assert.equal(requireStatus(await profile(replay), 200).data.account, null);
  requireStatus(await replay.request('/api/admin'), 401);
  const stillSignedIn = requireStatus(await profile(secondDevice), 200).data.account;
  assert.equal(stillSignedIn.id, ua.id);
  assert.equal(stillSignedIn.skin, change.skin);
  const relogged = requireStatus(await act(a, 'login', credentials(ua)), 200).data.account;
  assert.deepEqual(relogged.preferences, change.preferences);
  assert.equal(relogged.skin, change.skin);
  assert.ok(relogged.progress.seconds >= (local ? 1 : 2), 'Persisted play progress missing');
  assert.equal(relogged.career.points, relogged.progress.kills * 5 + Math.floor(relogged.progress.seconds / 60));
  if (local) assert.ok(relogged.achievements.find(({ id }) => id === 'on-target').earned);
  for (const client of [a, b, secondDevice]) requireStatus(await act(client, 'logout'), 200);
  if (!local && process.argv.includes('--browser')) {
    stage = 'Chromium in-game account UI';
    const { verifyBrowserAccount } = await import('./identity-browser.mjs');
    await verifyBrowserAccount({ origin: base, user: ua, issuedKeys });
  }
  stage = 'complete';
} catch (err) {
  // Do not print SDK request payloads, cookies, passwords or test identities on failure.
  const safe = err?.message?.match(/^Expected HTTP \d+, got \d+$|^Persisted play progress missing$|^Authenticated battlefield state did not arrive$|^Socket did not fence promptly$|^Authoritative shot did not arrive$|^Authoritative shot already flushed$|^Replacement exceeded the progress flush window$|^Replacement response lacks the just-drained shot$/)?.[0];
  console.error(JSON.stringify({ result: 'failed', stage, browserStep: err.browserStep, class: err.name, safe, awsStatus: err.$metadata?.httpStatusCode }));
  process.exitCode = 1;
} finally {
  let failures = 0, removed = 0, rowsVerifiedAbsent = 0;
  for (const item of cleanup) {
    const params = { UserPoolId, Username: item.username };
    try {
      try { await idp.send(new AdminDeleteUserCommand(params)); }
      catch (err) { if (err.name !== 'UserNotFoundException') throw err; }
      for (let attempt = 0; attempt < 3; attempt++) {
        try { await idp.send(new AdminGetUserCommand(params)); }
        catch (err) { if (err.name === 'UserNotFoundException') { removed++; break; } throw err; }
        if (attempt === 2) throw Error('Synthetic user still exists');
        await delay(250 * (attempt + 1));
      }
    } catch { failures++; }
  }
  const keys = [...issuedKeys, ...cleanup.filter(({ id }) => id).map(({ id }) => `USER#${id}`)];
  for (const key of keys) {
    try {
      await store.remove(key);
      assert.equal(await store.get(key), undefined);
      rowsVerifiedAbsent++;
    } catch { failures++; }
  }
  if (identity) identity.close();
  if (server) await new Promise((resolve) => server.close(resolve));
  if (application) await application.close();
  if (failures) { console.error(JSON.stringify({ cleanupFailures: failures })); process.exitCode = 1; }
if (stage === 'complete' && !failures) console.log(JSON.stringify({ result: 'pass', revision: health?.revision ?? 'loopback runtime using live AWS adapters', integratedApplication: Boolean(health || application), browser: process.argv.includes('--browser'), exactDeviceLogout: true, replacementDrainsPendingShot, temporaryUsersVerifiedAbsent: removed, syntheticRowsVerifiedAbsent: rowsVerifiedAbsent, syntheticUserMailSent: 0 }));
}
