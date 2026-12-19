import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFixture, startIdentityFixture } from './identity-fixture.mjs';

const password = () => `Test-only-${randomUUID()}`;
function client(origin, seed) {
  let cookie = seed;
  return {
    cookie: () => cookie,
    async request(path, { method = 'GET', body, headers = {} } = {}) {
      const response = await fetch(`${origin}${path}`, { method, headers: { ...(method === 'GET' ? {} : { Origin: origin }), ...(cookie ? { Cookie: cookie } : {}),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
      const cookieSet = response.headers.get('Set-Cookie');
      if (cookieSet) cookie = cookieSet.split(';')[0] || null;
      assert.equal(response.headers.get('Cache-Control'), 'no-store');
      return { status: response.status, cookieSet, result: await response.json() };
    },
  };
}
const act = (browser, action, body = {}) => browser.request(`/api/account/${action}`, { method: 'POST', body });
const patch = (browser, path, body) => browser.request(path, { method: 'PATCH', body });

test('guest, native signup, confirmation, recovery, durable profile and session isolation', async (t) => {
  const fixture = createFixture();
  const app = await startIdentityFixture(fixture);
  t.after(app.close);
  const email = 'pilot@fixture.invalid', pass = password(), newPass = password();
  const guest = client(app.origin), first = client(app.origin), second = client(app.origin);
  const account = (who) => who.request('/api/account').then(({ result }) => result.account);
  assert.equal(await account(guest), null);
  assert.equal((await guest.request('/api/admin')).status, 401);
  assert.equal((await patch(guest, '/api/account/profile', { skin: 'cobalt' })).status, 401);
  assert.equal((await act(first, 'signup', { name: 'Night Relay', email, password: pass })).status, 200);
  assert.equal((await act(first, 'login', { email, password: pass })).status, 401);
  assert.equal((await act(first, 'resend', { email })).status, 200);
  assert.equal((await act(first, 'confirm', { email, code: '000000' })).status, 400);
  assert.equal((await act(first, 'confirm', { email, code: fixture.code(email) })).status, 200);
  const logged = await act(first, 'login', { email, password: pass });
  assert.equal(logged.status, 200);
  assert.match(logged.cookieSet, /^__Host-iron-session=[A-Za-z0-9_-]{43}; Path=\/; Max-Age=28800; HttpOnly; Secure; SameSite=Strict$/);
  assert.deepEqual(Object.keys(logged.result.account).sort(), ['achievements','admin','career','id','name','preferences','progress','skin']);
  const mine = logged.result.account.id;
  assert.equal(logged.result.account.name, 'Night Relay');
  assert.equal(logged.result.account.skin, 'desert');
  assert.equal((await first.request('/api/admin')).status, 403);
  assert.equal((await patch(first, '/api/account/profile', { admin: true, id: fixture.adminSub })).status, 400);
  assert.equal((await patch(first, '/api/account/profile', { skin: 'invalid' })).status, 400);
  assert.equal((await first.request('/api/account/profile', { method: 'PATCH', body: { skin: 'carbon' }, headers: { Origin: 'https://outside.invalid' } })).status, 403);
  assert.equal((await patch(first, '/api/account/profile', { skin: 'cobalt', preferences: { sound: false, reducedMotion: true } })).status, 200);
  await Promise.all([app.identity.onStats(mine, { kills: 1, hits: 10, shots: 20, score: 500 }), app.identity.onStats(mine, { kills: 2, seconds: 14, deaths: -1 })]);
  const saved = await account(first);
  assert.equal(saved.progress.kills, 3);
  assert.equal(saved.progress.deaths, 0);
  assert.equal(saved.progress.score, undefined);
  assert.equal(saved.achievements.find(({ id }) => id === 'first-mark').earned, true);
  assert.equal(saved.skin, 'cobalt');
  const other = 'other@fixture.invalid';
  fixture.seed(other, pass);
  const otherAccount = (await act(second, 'login', { email: other, password: pass })).result.account;
  assert.notEqual(otherAccount.id, mine);
  assert.equal(otherAccount.skin, 'desert');
  assert.equal(otherAccount.progress.kills, 0);
  const restarted = await startIdentityFixture(fixture);
  t.after(restarted.close);
  assert.deepEqual(await account(client(restarted.origin, first.cookie())), saved);
  const replay = client(app.origin, first.cookie());
  const cleared = await act(first, 'logout');
  assert.match(cleared.cookieSet, /Max-Age=0; HttpOnly; Secure; SameSite=Strict/);
  assert.equal(await account(replay), null);
  assert.equal((await act(first, 'login', { email, password: pass })).status, 200);
  const otherDevice = client(app.origin);
  assert.equal((await act(otherDevice, 'login', { email, password: pass })).status, 200);
  assert.deepEqual((await act(guest, 'forgot', { email: 'unknown@fixture.invalid' })).result, (await act(guest, 'forgot', { email })).result);
  assert.equal((await act(guest, 'reset', { email, code: '000000', password: newPass })).status, 400);
  assert.equal((await account(first)).id, mine);
  assert.equal((await act(guest, 'reset', { email, code: fixture.code(email), password: newPass })).status, 200);
  assert.equal(await account(first), null);
  assert.equal(await account(otherDevice), null);
  assert.equal((await account(second)).id, otherAccount.id);
  assert.equal((await act(first, 'login', { email, password: pass })).status, 401);
  assert.equal((await act(first, 'login', { email, password: newPass })).status, 200);
  assert.deepEqual(await account(first), saved);
});

test('cosmetic career ranks advance at exact persisted-stat milestones and cannot be edited', async (t) => {
  const fixture = createFixture(), pass = password(), email = 'career@fixture.invalid';
  const id = fixture.seed(email, pass);
  const app = await startIdentityFixture(fixture);
  t.after(app.close);
  const pilot = client(app.origin);
  const account = (who) => who.request('/api/account').then(({ result }) => result.account);
  const cadet = { rank: 'Cadet', points: 0, next: { rank: 'Field Pilot', points: 30 } };
  assert.deepEqual((await act(pilot, 'login', { email, password: pass })).result.account.career, cadet);
  assert.equal((await patch(pilot, '/api/account/profile', { career: { points: 900 } })).status, 400);
  assert.deepEqual((await account(pilot)).career, cadet);
  await app.identity.onStats(id, { kills: 5, seconds: 299 });
  assert.deepEqual((await account(pilot)).career, { ...cadet, points: 29 });
  await app.identity.onStats(id, { seconds: 1 });
  const promoted = { rank: 'Field Pilot', points: 30, next: { rank: 'Vanguard', points: 120 } };
  assert.deepEqual((await account(pilot)).career, promoted);
  await act(pilot, 'logout');
  assert.equal(await account(pilot), null);
  assert.deepEqual((await act(pilot, 'login', { email, password: pass })).result.account.career, promoted);
  for (let batch = 0; batch < 2; batch++) await app.identity.onStats(id, { kills: 100 });
  assert.deepEqual((await account(pilot)).career, { rank: 'Meridian Veteran', points: 1030, next: null });
});

test('admin requires both independently pinned subject and exact verified owner; config uses CAS and persists', async (t) => {
  const fixture = createFixture(), pass = password();
  fixture.seed(fixture.ownerEmail, pass, { id: fixture.adminSub });
  const temp = 'same-reference-wrong-email@fixture.invalid';
  fixture.seed(temp, pass, { id: fixture.adminSub }); // synthetic wire-claim spoof attempt, deliberate fixture-only impossible provider state
  const app = await startIdentityFixture(fixture);
  t.after(app.close);
  const owner = client(app.origin), impersonator = client(app.origin);
  const falseOwner = (await act(impersonator, 'login', { email: temp, password: pass })).result.account;
  assert.equal(falseOwner.admin, false);
  assert.equal((await impersonator.request('/api/admin')).status, 403);
  const actual = await act(owner, 'login', { email: fixture.ownerEmail, password: pass });
  assert.equal(actual.result.account.admin, true);
  assert.match(actual.cookieSet, /Max-Age=3600;/);
  const admin = (await owner.request('/api/admin')).result;
  assert.deepEqual(admin.status, { botCount: 8, humanCount: 4, tickRate: 30, revision: 'development' });
  assert.equal(admin.revision, 0);
  assert.equal((await patch(owner, '/api/admin/config', { revision: 0, config: { projectileSpeed: 700 } })).status, 400);
  assert.equal((await patch(owner, '/api/admin/config', { revision: 0, config: { awardCredits: 100 } })).status, 400);
  assert.equal((await patch(owner, '/api/admin/config', { revision: 0, config: { botCount: '10' } })).status, 400);
  const updated = (await patch(owner, '/api/admin/config', { revision: 0, config: { botCount: 10 } })).result;
  assert.equal(updated.revision, 1);
  assert.equal(updated.config.botCount, 10);
  assert.equal(app.identity.config().botCount, 10);
  assert.equal((await patch(owner, '/api/admin/config', { revision: 0, config: { botCount: 3 } })).status, 409);
  const noGrant = await startIdentityFixture(fixture, { adminSub: undefined });
  t.after(noGrant.close);
  assert.equal(noGrant.identity.config().botCount, 10);
  assert.equal((await client(noGrant.origin, owner.cookie()).request('/api/admin')).status, 403);
  const preGrant = client(noGrant.origin);
  assert.equal((await act(preGrant, 'login', { email: fixture.ownerEmail, password: pass })).result.account.admin, false);
  assert.equal((await client(app.origin, preGrant.cookie()).request('/api/admin')).status, 403, 'a verified pre-grant session must never elevate retroactively');
});

test('expiry, request bounding and rate limiting, guest compatibility', async (t) => {
  const fixture = createFixture();
  let epoch = Date.now();
  const app = await startIdentityFixture(fixture, { now: () => epoch });
  t.after(app.close);
  const browser = client(app.origin);
  const email = 'timer@fixture.invalid', pass = password();
  fixture.seed(email, pass);
  assert.equal((await act(browser, 'login', { email, password: pass })).status, 200);
  epoch += 28_800_000;
  assert.equal((await browser.request('/api/account')).result.account, null);
  assert.equal((await act(browser, 'login', { email, password: 'x'.repeat(9000) })).status, 413);
  assert.equal((await browser.request('/api/account/login', { method: 'POST', body: {}, headers: { 'Content-Type': 'text/plain' } })).status, 415);
  assert.equal((await browser.request('/api/account/login')).status, 405);
  for (let attempt = 0; attempt < 4; attempt++) assert.equal((await act(browser, 'forgot', { email })).status, 200);
  assert.equal((await act(browser, 'forgot', { email })).status, 429);
  const disabled = await startIdentityFixture({});
  t.after(disabled.close);
  assert.equal((await client(disabled.origin).request('/api/account')).result.available, false);
  assert.equal((await act(client(disabled.origin), 'login', { email, password: pass })).status, 503);
});

test('a successful provider password change cannot leave an old admin session valid when storage finalization fails', async (t) => {
  const fixture = createFixture(), pass = password(), next = password(), final = password();
  fixture.seed(fixture.ownerEmail, pass, { id: fixture.adminSub });
  const complete = fixture.store.endRecovery;
  let injected = true, attempted = 0;
  fixture.store.endRecovery = async (...args) => {
    if (injected) { attempted++; throw Error('fault injection'); }
    return complete(...args);
  };
  let clock = Date.now();
  const app = await startIdentityFixture(fixture, { now: () => clock });
  t.after(app.close);
  const admin = client(app.origin), helper = client(app.origin), email = fixture.ownerEmail;
  assert.equal((await act(admin, 'login', { email, password: pass })).result.account.admin, true);
  assert.equal((await act(helper, 'forgot', { email })).status, 200);
  const interrupted = await act(helper, 'reset', { email, code: fixture.code(email), password: next });
  assert.equal(interrupted.status, 503);
  assert.equal(attempted, 3);
  assert.equal((await admin.request('/api/admin')).status, 401);
  assert.equal((await act(helper, 'login', { email, password: next })).status, 409);
  clock += 31_000;
  injected = false;
  assert.equal((await act(helper, 'reset', { email, code: '000000', password: final })).status, 400);
  assert.equal((await admin.request('/api/admin')).status, 401);
  clock += 31_000;
  assert.equal((await act(helper, 'forgot', { email })).status, 200);
  assert.equal((await act(helper, 'reset', { email, code: fixture.code(email), password: final })).status, 200);
  assert.equal((await admin.request('/api/admin')).status, 401);
  assert.equal((await act(helper, 'login', { email, password: final })).result.account.admin, true);
});

test('sign-out drains the exact still-valid device session, then revokes it without touching another device', async (t) => {
  const fixture = createFixture(), pass = password(), email = 'drain@fixture.invalid';
  const id = fixture.seed(email, pass);
  let app, received;
  app = await startIdentityFixture(fixture, { beforeLogout: async ({ id, sessionKey }) => {
    assert.equal((await fixture.store.get(`SESSION#${sessionKey}`)).id, id);
    received = sessionKey;
    await app.identity.onStats(id, { kills: 1 });
  } });
  t.after(app.close);
  const device = client(app.origin), other = client(app.origin);
  await act(device, 'login', { email, password: pass });
  await act(other, 'login', { email, password: pass });
  const current = await app.identity.sessionFor({ headers: { cookie: device.cookie() } });
  assert.equal(Object.keys(current).includes('sessionKey'), false);
  assert.equal((await act(device, 'logout')).status, 200);
  assert.equal(received, current.sessionKey);
  assert.equal(await fixture.store.get(`SESSION#${received}`), undefined);
  const survivor = (await other.request('/api/account')).result.account;
  assert.equal(survivor.id, id);
  assert.equal(survivor.progress.kills, 1);
});

test('replacement login returns progress and rank earned by the session it drains', async (t) => {
  const fixture = createFixture(), pass = password(), email = 'replace@fixture.invalid';
  const id = fixture.seed(email, pass);
  let app;
  const drained = [];
  app = await startIdentityFixture(fixture, { beforeLogout: async (session) => {
    drained.push(session);
    await app.identity.onStats(session.id, { kills: 1, seconds: 1 });
  } });
  t.after(app.close);
  const device = client(app.origin), independent = client(app.origin);
  const account = (who) => who.request('/api/account').then(({ result }) => result.account);
  assert.equal((await act(device, 'login', { email, password: pass })).status, 200);
  assert.equal((await act(independent, 'login', { email, password: pass })).status, 200);
  await app.identity.onStats(id, { kills: 4, seconds: 299 });
  const replacedCookie = device.cookie(), stale = client(app.origin, replacedCookie);
  const replaced = await app.identity.sessionFor({ headers: { cookie: replacedCookie } });
  assert.equal(replaced.career.rank, 'Cadet');
  assert.equal((await act(device, 'login', { email, password: password() })).status, 401);
  assert.deepEqual(drained, []);
  assert.deepEqual(await account(device), replaced);

  const response = await act(device, 'login', { email, password: pass });
  assert.equal(response.status, 200);
  assert.notEqual(device.cookie(), replacedCookie);
  assert.deepEqual(drained, [{ id, sessionKey: replaced.sessionKey }]);
  assert.equal(response.result.account.progress.kills, 5);
  assert.equal(response.result.account.career.rank, 'Field Pilot');
  assert.deepEqual(response.result.account, await account(device));
  assert.deepEqual(response.result.account, await account(independent));
  assert.equal(await account(stale), null);
});
