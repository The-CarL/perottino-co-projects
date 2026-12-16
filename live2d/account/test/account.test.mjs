import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { createAccountService, flowCookie, sessionCookie } from '../account.mjs';
import { createDynamoAccountStore } from '../store.mjs';
import { fixtureProvider, fixtureStore } from './fixture.mjs';

const config = { origin: 'https://game.invalid', loginOrigin: 'https://identity.invalid', issuer: 'https://issuer.invalid/local_pool' };
const direct = 'https://random-direct-origin.invalid';
const initialTime = 1_800_000_000_000;
function request(path, { method = 'GET', origin = config.origin, base = config.origin, headers, body } = {}) {
  return new Request(new URL(path, base), { method, headers: { ...(origin && { Origin: origin }), ...headers }, body });
}
const pair = (resp, name) => resp.headers.getSetCookie().find(value => value.startsWith(`${name}=`))?.split(';', 1)[0];
const edit = (value, accountCookie, options) => request('/api/account/me', { method: 'PATCH', body: JSON.stringify(value),
  headers: { 'content-type': 'application/json', cookie: accountCookie }, ...options });
const mine = (svc, value, options) => svc.handle(request('/api/account/me', { headers: value ? { cookie: value } : {}, ...options }));

function setup() {
  let now = initialTime;
  const calls = [], store = fixtureStore(), clock = () => now;
  const provider = fixtureProvider(config, clock, calls);
  const service = () => createAccountService({ config, provider, store, clock });
  return { service, store, calls, advance: ms => { now += ms; } };
}
async function start(svc, route = 'login') {
  const begin = await svc.handle(request(`/auth/${route}`, { method: 'POST' }));
  assert.equal(begin.status, 303);
  const pending = pair(begin, flowCookie);
  assert.match(begin.headers.getSetCookie()[0], /; Path=\/; Secure; HttpOnly; SameSite=Lax$/);
  const state = new URL(begin.headers.get('location')).searchParams.get('state');
  return { pending, state };
}
const finish = (svc, pending, state, code, previous = '') => svc.handle(request(`/auth/callback?${new URLSearchParams({ state, code })}`,
  { origin: null, headers: { cookie: [pending, previous, '__Host-lantern-guest=fixture-guest'].filter(Boolean).join('; ') } }));

async function signIn(svc, code, previous) {
  const { pending, state } = await start(svc);
  const done = await finish(svc, pending, state, code, previous);
  assert.equal(done.status, 303);
  assert.equal(done.headers.get('location'), '/account');
  assert.equal(done.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(done.headers.getSetCookie().length, 2);
  assert.ok(done.headers.getSetCookie().every(value => value.startsWith('__Host-lantern-oauth=') || value.startsWith('__Host-lantern-account=')));
  const account = pair(done, sessionCookie);
  assert.ok(account);
  return account;
}

test('two isolated identities, owner-only cosmetics/score, exact deposit replay, and a fresh session restore', async () => {
  const env = setup();
  const first = env.service(), otherInstance = env.service();
  const alice = await signIn(first, 'fixture-a');
  const bob = await signIn(otherInstance, 'fixture-b');
  assert.deepEqual(await (await mine(first, alice)).json(), { displayName: null, appearance: null, lifetimeLightBanked: 0 });
  const cosmetic = { displayName: 'River Sparrow', appearance: 'mint' };
  assert.equal((await otherInstance.handle(edit(cosmetic, alice))).status, 200);
  const principal = await first.resolveVerifiedPrincipal(request('/api/play/input', { headers: { cookie: alice } }));
  const event = { depositId: randomUUID(), ...principal, amount: 2 };
  assert.equal(await first.recordConfirmedDeposit(event), 'applied');
  assert.equal(await otherInstance.recordConfirmedDeposit(event), 'duplicate');
  await assert.rejects(otherInstance.recordConfirmedDeposit({ ...event, subject: 'fixture-b' }), /conflicting_deposit/);
  assert.deepEqual(await first.readPublicAppearance(principal), cosmetic);
  assert.deepEqual(await (await mine(first, bob)).json(), { displayName: null, appearance: null, lifetimeLightBanked: 0 });
  assert.equal((await first.handle(request('/api/account/me?subject=fixture-a', { headers: { cookie: bob } }))).status, 400);
  assert.equal((await first.handle(edit({ ...cosmetic, subject: 'fixture-a' }, bob))).status, 400);
  assert.equal((await first.handle(edit({ ...cosmetic, lifetimeLightBanked: 1000 }, bob))).status, 400);
  assert.equal((await first.handle(edit({ ...cosmetic, displayName: 'no@address.invalid' }, bob))).status, 400);
  assert.equal((await first.handle(edit({ ...cosmetic, appearance: 'injected-css' }, bob))).status, 400);
  assert.equal((await first.handle(edit({ ...cosmetic, displayName: 'x'.repeat(2048) }, bob))).status, 400);
  const logout = await first.handle(request('/auth/logout', { method: 'POST', headers: { cookie: `${alice}; __Host-lantern-guest=fixture-guest` } }));
  assert.equal(logout.headers.get('location'), `${config.loginOrigin}/logout`);
  assert.ok(logout.headers.getSetCookie().every(value => /Max-Age=0/.test(value) && !value.includes('guest')));
  assert.equal((await mine(otherInstance, alice)).status, 401);
  const fresh = await signIn(otherInstance, 'fixture-a');
  assert.notEqual(fresh, alice);
  assert.deepEqual(await (await mine(first, fresh)).json(), { ...cosmetic, lifetimeLightBanked: 2 });
  assert.equal(await otherInstance.recordConfirmedDeposit({ ...event, depositId: randomUUID(), amount: 1 }), 'applied');
  assert.deepEqual(await (await mine(first, fresh)).json(), { ...cosmetic, lifetimeLightBanked: 3 });
  assert.ok([...env.store.sessions.keys()].every(key => ![alice, bob, fresh].some(value => value.endsWith(key))));
});

test('blocks anonymous, wrong-origin, cross-origin edits and duplicate-cookie reads; outages fail closed', async () => {
  const env = setup(), svc = env.service();
  const alice = await signIn(svc, 'fixture-a');
  assert.equal((await mine(svc)).status, 401);
  assert.equal((await mine(svc, alice, { base: direct })).status, 404);
  assert.equal((await mine(svc, `${alice}; ${alice}`)).status, 400);
  assert.equal((await mine(svc, `${sessionCookie}=invalid`)).status, 401);
  assert.equal(await svc.resolveVerifiedPrincipal(request('/api/play/input', { base: direct, headers: { cookie: alice } })), null);
  assert.equal((await svc.handle(edit({ displayName: 'Guest', appearance: 'mint' }, alice, { origin: 'https://cross-origin.invalid' }))).status, 403);
  assert.equal((await svc.handle(request('/auth/signup', { method: 'POST', origin: null }))).status, 403);
  assert.equal((await svc.handle(request('/auth/logout', { method: 'GET', headers: { cookie: alice } }))).status, 405);
  assert.equal(await svc.handle(request('/api/account/deposit', { method: 'POST' })), null);
  const good = await mine(svc, alice);
  assert.equal(good.headers.get('cache-control'), 'private, no-store');
  assert.equal(good.headers.get('access-control-allow-origin'), null);
  const goodGetSession = env.store.getSession;
  env.store.getSession = async () => { throw new Error('private detail never serialize'); };
  const failure = await mine(svc, alice);
  assert.equal(failure.status, 503);
  assert.deepEqual(await failure.json(), { error: 'account_unavailable' });
  await assert.rejects(svc.resolveVerifiedPrincipal(request('/api/play/input', { headers: { cookie: alice } })));
  assert.equal((await mine(svc)).status, 401); // guest path need not read DynamoDB.
  env.store.getSession = goodGetSession;
  env.store.getProfile = async () => { throw new Error('private detail never serialize'); };
  const failedPage = await svc.handle(request('/account', { headers: { cookie: alice } }));
  assert.equal(failedPage.status, 503);
  assert.doesNotMatch(await failedPage.text(), /private detail|Lifetime light banked/);
});

test('private bank builder validates the principal and derives the same owner address as the standalone writer', async () => {
  const requests = [];
  const store = createDynamoAccountStore({ tableName: 'account-fixture', client: {
    async send(command) { requests.push(command); return {}; },
  } });
  const service = createAccountService({ config, store });
  const event = { depositId: randomUUID(), issuer: config.issuer, subject: 'fixture-a', amount: 2 };
  const items = service.buildDepositTransactionItems({ ...event, ownerKey: 'z'.repeat(43) });
  assert.equal(requests.length, 0);
  const owner = items[0].Put.Item.ownerKey.S;
  assert.match(owner, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(owner, 'z'.repeat(43));
  assert.equal(owner, createHash('sha256').update(JSON.stringify([event.issuer, event.subject])).digest('base64url'));
  assert.notEqual(service.buildDepositTransactionItems({ ...event, subject: 'fixture-b' })[0].Put.Item.ownerKey.S, owner);
  assert.equal(items[1].Update.Key.pk.S, `PLAYER#${owner}`);
  for (const invalidPrincipal of [{ issuer: 'https://wrong.invalid' }, { subject: ' ' }, { subject: undefined }]) {
    assert.throws(() => service.buildDepositTransactionItems({ ...event, ...invalidPrincipal }), /invalid_verified_principal/);
  }
  for (const invalidDeposit of [{ depositId: 'short' }, { amount: 3 }]) {
    assert.throws(() => service.buildDepositTransactionItems({ ...event, ...invalidDeposit }), /invalid_confirmed_deposit/);
  }
  assert.equal(requests.length, 0);
  assert.equal(await service.recordConfirmedDeposit(event), 'applied');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].input.TransactItems[0].Put.Item.ownerKey, owner);
});

test('callback is cookie/state-bound, one-time and expires; expired sessions cannot bank', async () => {
  const env = setup(), svc = env.service();
  const { pending, state } = await start(svc, 'signup');
  const wrongState = randomBytes(32).toString('base64url');
  assert.equal((await finish(svc, pending, wrongState, 'fixture-a')).headers.get('location'), '/account?status=incomplete');
  assert.equal((await finish(svc, '', state, 'fixture-a')).headers.get('location'), '/account?status=incomplete');
  assert.equal(env.calls.length, 0);
  const attempts = await Promise.all([finish(svc, pending, state, 'fixture-a'), finish(svc, pending, state, 'fixture-a')]);
  assert.equal(env.calls.length, 1);
  assert.equal(attempts.filter(response => pair(response, sessionCookie)).length, 1);
  const live = pair(attempts.find(response => pair(response, sessionCookie)), sessionCookie);
  const cancelled = await start(svc, 'recover');
  const canceledResponse = await svc.handle(request(`/auth/callback?state=${cancelled.state}&error=access_denied&error_description=do-not-echo`,
    { origin: null, headers: { cookie: `${cancelled.pending}; ${live}; __Host-lantern-guest=fixture-guest` } }));
  assert.equal(canceledResponse.headers.get('location'), '/account?status=incomplete');
  assert.ok(canceledResponse.headers.getSetCookie().every(value => value.startsWith(flowCookie)));
  assert.equal((await mine(svc, live)).status, 200);
  const expired = await start(svc);
  env.advance(600_001);
  assert.equal((await finish(svc, expired.pending, expired.state, 'fixture-a')).headers.get('location'), '/account?status=incomplete');
  env.advance(60 * 60 * 1000);
  assert.equal((await mine(svc, live)).status, 401);
  assert.equal(await svc.resolveVerifiedPrincipal(request('/api/play/input', { headers: { cookie: live } })), null);
});
