import assert from 'node:assert/strict';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { test } from 'node:test';
import { createAccountService, flowCookie, sessionCookie } from '../account.mjs';
import { createManagedAccount } from '../bootstrap.mjs';
import { InvalidCookieEnvelope } from '../cookie-envelope.mjs';
import { fixtureProvider, fixtureStore } from './fixture.mjs';

const config = {
  origin: 'https://game.invalid', loginOrigin: 'https://identity.invalid', issuer: 'https://issuer.invalid/local_pool',
};
const now = 1_800_000_000_000;
const until = now + 660_000;
const guest = '__Host-lantern-guest=synthetic-guest-private';
const cookieHeader = `theme=synthetic-theme; ${guest}; other=synthetic-other`;
const modes = ['login', 'signup', 'recover'];

function request(path, { method = 'GET', base = config.origin, origin = config.origin, cookies, body } = {}) {
  const headers = new Headers();
  if (origin !== null) headers.set('Origin', origin);
  if (cookies !== undefined) headers.set('Cookie', cookies);
  return new Request(new URL(path, base), { method, headers, body });
}

function setup(hold, exchangeVerifiedCode) {
  const clock = () => now;
  const store = fixtureStore();
  const holdCalls = [], flowWrites = [], exchanges = [];
  const putFlow = store.putFlow;
  store.putFlow = async (key, flow) => {
    flowWrites.push({ key, flow });
    await putFlow(key, flow);
  };
  const provider = fixtureProvider(config, clock);
  const exchange = exchangeVerifiedCode ?? provider.exchangeVerifiedCode;
  provider.exchangeVerifiedCode = async args => {
    exchanges.push(args.code);
    return exchange(args);
  };
  const options = { config, provider, store, clock };
  if (hold) options.holdGuestForAccount = args => {
    holdCalls.push(args);
    return hold(args);
  };
  const service = createAccountService(options);
  return { service, store, holdCalls, flowWrites, exchanges };
}

function start(env, mode, options) {
  return env.service.handle(request(`/auth/${mode}`, { method: 'POST', ...options }));
}

async function assertNotDisclosed(response, ...markers) {
  const body = await response.text();
  const wire = `${JSON.stringify([...response.headers])}\n${body}`;
  for (const marker of markers) assert.ok(!wire.includes(String(marker)), `private fixture value was disclosed: ${marker}`);
  return body;
}

async function assertStarted(env, response, mode) {
  assert.equal(response.status, 303);
  const location = new URL(response.headers.get('location'));
  assert.equal(location.origin, config.loginOrigin);
  assert.equal(location.pathname, `/${mode}`);
  const cookies = response.headers.getSetCookie();
  assert.equal(cookies.length, 1);
  assert.ok(cookies[0].startsWith(`${flowCookie}=`));
  assert.match(cookies[0], /; Max-Age=600;.*; Secure; HttpOnly; SameSite=Lax$/);
  assert.equal(env.flowWrites.length, 1);
  assert.equal(env.store.flows.size, 1);
  const [{ expiresAt, state }] = env.store.flows.values();
  assert.equal(expiresAt, now + 600_000);
  assert.equal(location.searchParams.get('state'), state);
  assert.equal(await assertNotDisclosed(response, until, 'synthetic-guest-private', 'synthetic-theme', 'synthetic-other'), '');
  return { state, pending: cookies[0].split(';', 1)[0] };
}

for (const mode of modes) {
  test(`POST /auth/${mode} awaits the guest hold before writing the flow or redirecting`, async () => {
    const { promise: hold, resolve } = Promise.withResolvers();
    const env = setup(() => hold);
    const pending = start(env, mode, { cookies: cookieHeader });
    let settled = false;
    pending.then(() => { settled = true; }, () => { settled = true; });
    try {
      await nextTurn();
      assert.deepEqual(env.holdCalls, [{ cookieHeader, until }]);
      assert.equal(settled, false, 'response must wait for the hold result');
      assert.equal(env.flowWrites.length, 0, 'no putFlow while the hold is pending');
      assert.equal(env.store.flows.size, 0);
    } finally {
      resolve('held');
    }
    await assertStarted(env, await pending, mode);
    assert.deepEqual(env.holdCalls, [{ cookieHeader, until }], 'one hold per start');
  });
}

test('no active guest permits account entry, including when there is no Cookie header', async () => {
  for (const cookies of [undefined, cookieHeader]) {
    const env = setup(async () => 'no_active_guest');
    await assertStarted(env, await start(env, 'login', { cookies }), 'login');
    assert.deepEqual(env.holdCalls, [{ cookieHeader: cookies ?? '', until }]);
  }
});

const bodyMarker = 'synthetic-private-form-field';
const holdError = 'synthetic-private-hold-error';
const unexpectedResult = 'synthetic-private-unknown-result';
const duplicateGuest = `${guest}; __Host-lantern-guest=synthetic-second-private-guest`;
for (const { name, cookies, hold, mayRejectBeforeHook = false } of [
  { name: 'a rejected hold', cookies: cookieHeader, hold: async () => { throw new Error(holdError); } },
  { name: 'an unrecognized hold result', cookies: cookieHeader, hold: async () => unexpectedResult },
  { name: 'a non-enum result', cookies: cookieHeader, hold: async () => ({ status: 'held' }) },
  {
    name: 'an ambiguous guest cookie', cookies: duplicateGuest, mayRejectBeforeHook: true,
    // Model the hook's rejection without using or testing the world cookie parser.
    hold: async ({ cookieHeader }) => {
      if (cookieHeader === duplicateGuest) throw new InvalidCookieEnvelope('synthetic-private-ambiguity');
      return 'no_active_guest';
    },
  },
]) {
  test(`${name} leaves a same-origin retry and writes no OAuth flow or cookie`, async () => {
    const env = setup(hold);
    const response = await start(env, 'signup', { cookies, body: new URLSearchParams({ fixture: bodyMarker }) });
    assert.ok([400, 503].includes(response.status), `expected a retry error, got ${response.status}`);
    assert.equal(response.headers.get('location'), null);
    assert.deepEqual(response.headers.getSetCookie(), []);
    const html = await assertNotDisclosed(response, until, bodyMarker, holdError, unexpectedResult,
      'synthetic-guest-private', 'synthetic-theme', 'synthetic-other', 'synthetic-second-private-guest', 'synthetic-private-ambiguity');
    assert.ok(!html.includes(config.loginOrigin));
    assert.match(html, /try again|retry/i);
    assert.match(html, /<a\b[^>]*\bhref="\/"[^>]*>\s*Back to game\s*<\/a>/i);
    assert.equal(env.flowWrites.length, 0);
    assert.equal(env.store.flows.size, 0);
    if (!mayRejectBeforeHook || env.holdCalls.length) assert.deepEqual(env.holdCalls, [{ cookieHeader: cookies, until }]);
  });
}

test('method, Origin and host checks precede any guest hold or OAuth flow write', async () => {
  const env = setup(async () => 'held');
  for (const mode of modes) {
    for (const [status, options] of [
      [405, { method: 'GET' }],
      [403, { origin: null }],
      [403, { origin: 'https://other.invalid' }],
      [404, { base: 'https://direct.invalid' }],
    ]) {
      const response = await start(env, mode, { cookies: cookieHeader, ...options });
      assert.equal(response.status, status, `/auth/${mode}: ${JSON.stringify(options)}`);
      assert.equal(response.headers.get('location'), null);
      assert.deepEqual(response.headers.getSetCookie(), []);
    }
  }
  assert.deepEqual(env.holdCalls, []);
  assert.deepEqual(env.flowWrites, []);
});

test('account cookie ambiguity and the cookie envelope limit fail before the guest hold', async () => {
  const env = setup(async () => 'held');
  const accountToken = 'a'.repeat(43), otherToken = 'b'.repeat(43);
  const tooLarge = 'synthetic-private-oversize'.padEnd(8192, 'x');
  for (const cookies of [
    `${guest}; ${sessionCookie}=${accountToken}; ${sessionCookie}=${otherToken}`,
    `${guest}; ${flowCookie}=${accountToken}; ${flowCookie}=${otherToken}`,
    `${guest}; oversized=${tooLarge}`,
  ]) {
    const response = await start(env, 'login', { cookies });
    assert.ok([400, 503].includes(response.status), `expected a retry error, got ${response.status}`);
    assert.equal(response.headers.get('location'), null);
    assert.deepEqual(response.headers.getSetCookie(), []);
    assert.match(await assertNotDisclosed(response, accountToken, otherToken, 'synthetic-private-oversize',
      'synthetic-guest-private'), /try again|retry/i);
  }
  assert.deepEqual(env.holdCalls, []);
  assert.deepEqual(env.flowWrites, []);
});

const callbackCode = 'synthetic-private-code';
const providerDetail = 'synthetic-private-provider-outage';
const deniedDetail = 'synthetic-private-denial-description';
for (const { name, status, params, exchange } of [
  { name: 'provider cancel', status: 'incomplete', params: { error: 'access_denied', error_description: deniedDetail } },
  { name: 'provider rejects the code', status: 'incomplete', params: { code: callbackCode } },
  {
    name: 'provider outage', status: 'unavailable', params: { code: callbackCode },
    exchange: async () => { throw new Error(providerDetail); },
  },
]) {
  test(`${name} offers Back to game without changing the guest cookie or holding again`, async () => {
    const env = setup(async () => 'held', exchange);
    const { state, pending } = await assertStarted(env, await start(env, 'recover', { cookies: cookieHeader }), 'recover');
    const callback = await env.service.handle(request(`/auth/callback?${new URLSearchParams({ state, ...params })}`, {
      origin: null, cookies: `${pending}; ${cookieHeader}`,
    }));
    assert.equal(callback.status, 303);
    assert.equal(callback.headers.get('location'), `/account?status=${status}`);
    const cookies = callback.headers.getSetCookie();
    assert.equal(cookies.length, 1);
    assert.ok(cookies[0].startsWith(`${flowCookie}=; Max-Age=0;`), 'clear only the pending OAuth cookie');
    const privateValues = [state, pending, callbackCode, providerDetail, deniedDetail, 'synthetic-guest-private', until];
    await assertNotDisclosed(callback, ...privateValues);
    const page = await env.service.handle(request(callback.headers.get('location'), { cookies: cookieHeader }));
    assert.equal(page.status, 200);
    assert.deepEqual(page.headers.getSetCookie(), []);
    const html = await assertNotDisclosed(page, ...privateValues);
    const back = /<a\b[^>]*\bhref="([^"]+)"[^>]*>\s*Back to game\s*<\/a>/i.exec(html)?.[1];
    assert.equal(back, '/');
    assert.equal(await env.service.handle(request(back, { cookies: cookieHeader })), null, 'game route is not owned by accounts');
    assert.deepEqual(env.exchanges, params.code ? [params.code] : []);
    assert.equal(env.store.sessions.size, 0);
    assert.deepEqual(env.holdCalls, [{ cookieHeader, until }]);
    assert.equal(env.flowWrites.length, 1);
  });
}

test('successful callback creates an account session without holding or changing the guest again', async () => {
  const env = setup(async () => 'held');
  const { state, pending } = await assertStarted(env, await start(env, 'login', { cookies: cookieHeader }), 'login');
  const code = 'fixture-a';
  const response = await env.service.handle(request(`/auth/callback?${new URLSearchParams({ state, code })}`, {
    origin: null, cookies: `${pending}; ${cookieHeader}`,
  }));
  assert.equal(response.status, 303);
  assert.equal(response.headers.get('location'), '/account');
  assert.deepEqual(response.headers.getSetCookie().map(cookie => cookie.split('=', 1)[0]).sort(),
    [flowCookie, sessionCookie].sort());
  await assertNotDisclosed(response, code, state, pending, until, 'synthetic-guest-private');
  assert.deepEqual(env.exchanges, [code]);
  assert.equal(env.store.sessions.size, 1);
  assert.deepEqual(env.holdCalls, [{ cookieHeader, until }]);
  assert.equal(env.flowWrites.length, 1);
});

test('logout clears account cookies only and does not hold the guest', async () => {
  const env = setup(async () => 'held');
  const response = await start(env, 'logout', { cookies: cookieHeader });
  assert.equal(response.status, 303);
  assert.equal(response.headers.get('location'), `${config.loginOrigin}/logout`);
  assert.deepEqual(response.headers.getSetCookie().map(cookie => cookie.split('=', 1)[0]).sort(),
    [flowCookie, sessionCookie].sort());
  assert.ok(response.headers.getSetCookie().every(cookie => cookie.includes('; Max-Age=0;')));
  assert.deepEqual(env.holdCalls, []);
  assert.deepEqual(env.flowWrites, []);
});

test('only component fixtures can omit the hook; managed bootstrap requires it', async () => {
  const env = setup();
  await assertStarted(env, await start(env, 'login'), 'login');
  const options = {
    customerAuth: {
      ClientId: 'syntheticclient', LoginOrigin: config.loginOrigin, Issuer: config.issuer,
      CallbackUrl: `${config.origin}/auth/callback`, LogoutUrl: `${config.origin}/`,
    },
    tableName: 'synthetic-account-test', region: 'us-east-1',
  };
  // Constructors only: do not route requests through the managed provider or store.
  assert.equal(typeof createManagedAccount({ ...options, holdGuestForAccount: async () => 'no_active_guest' }).handle, 'function');
  assert.throws(() => createManagedAccount(options));
});
