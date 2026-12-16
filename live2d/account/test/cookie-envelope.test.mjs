import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inspect } from 'node:util';
import { createAccountService, flowCookie, sessionCookie } from '../account.mjs';
import { normalizeLambdaV2CookieHeader } from '../cookie-envelope.mjs';
import { fixtureProvider, fixtureStore } from './fixture.mjs';

const config = {
  origin: 'https://game.invalid', loginOrigin: 'https://identity.invalid',
  issuer: 'https://issuer.invalid/cookie_fixture',
};
const privateMarker = 'fixture-private-cookie';
const guest = `__Host-lantern-guest=${privateMarker}`;
const token = Buffer.alloc(32, 0x61).toString('base64url');
const otherToken = Buffer.alloc(32, 0x62).toString('base64url');
const session = `${sessionCookie}=${token}`;
const otherSession = `${sessionCookie}=${otherToken}`;

const normalize = fields => normalizeLambdaV2CookieHeader({ version: '2.0', ...fields });
const playRequest = cookie => new Request(`${config.origin}/api/play/input`, {
  headers: cookie ? { cookie } : {},
});

function setup() {
  let now = 1_800_000_000_000;
  const clock = () => now;
  const store = fixtureStore(), storeCalls = [];
  for (const [name, method] of Object.entries(store)) {
    if (typeof method !== 'function') continue;
    store[name] = (...args) => {
      storeCalls.push(name);
      return method.apply(store, args);
    };
  }
  const account = createAccountService({ config, store, clock, provider: fixtureProvider(config, clock) });
  return { account, storeCalls, advance: ms => { now += ms; } };
}

async function signIn({ account, storeCalls }) {
  const begin = await account.handle(new Request(`${config.origin}/auth/login`, {
    method: 'POST', headers: { origin: config.origin },
  }));
  assert.equal(begin.status, 303);
  const pending = responseCookie(begin, flowCookie);
  const query = new URLSearchParams({ state: new URL(begin.headers.get('location')).searchParams.get('state'), code: 'fixture-a' });
  const callback = await account.handle(new Request(`${config.origin}/auth/callback?${query}`, {
    headers: { cookie: pending },
  }));
  assert.equal(callback.status, 303);
  const issued = responseCookie(callback, sessionCookie);
  storeCalls.length = 0;
  return issued;
}

function responseCookie(response, name) {
  const value = response.headers.getSetCookie().find(cookie => cookie.startsWith(`${name}=`));
  assert.ok(value, `fixture must issue ${name}`);
  return value.split(';', 1)[0];
}

function sanitizedTypeError(message) {
  return error => {
    assert.ok(error instanceof TypeError);
    assert.equal(error.message, message);
    const diagnostic = inspect(error, { customInspect: false });
    for (const secret of [privateMarker, token, otherToken]) {
      assert.ok(!diagnostic.includes(secret), 'error must not disclose fixture cookie data');
    }
    return true;
  };
}

const invalidEnvelope = sanitizedTypeError('invalid_cookie_envelope');
const ambiguousAccount = sanitizedTypeError('ambiguous_account_cookie');

async function assertPrincipalRejection({ account, storeCalls }, cookie, expectedError, label) {
  // Construct the Request first so Fetch's header validation cannot satisfy this assertion.
  const request = playRequest(cookie);
  await assert.rejects(async () => account.resolveVerifiedPrincipal(request), expectedError, label);
  assert.deepEqual(storeCalls, [], label);
}

test('v2 normalization returns an empty string when there are no cookies', () => {
  assert.equal(normalize({}), '');
  assert.equal(normalize({ headers: { origin: config.origin }, cookies: [] }), '');
});

test('v2 normalization reads a case-insensitive Cookie header and trims pair boundaries', () => {
  assert.equal(normalize({ headers: { CoOkIe: `  ${guest} ;  preference=fixture==  ` } }),
    `${guest}; preference=fixture==`);
});

test('v2 normalization joins the cookies array when no Cookie header is present', () => {
  assert.equal(normalize({ cookies: [`  ${guest}  `, ' preference=fixture '] }), `${guest}; preference=fixture`);
});

test('v2 normalization keeps disjoint pairs from both representations', () => {
  const combined = normalize({ headers: { cookie: guest }, cookies: ['preference=fixture'] });
  assert.deepEqual(combined.split('; ').sort(), [guest, 'preference=fixture'].sort());
});

test('an exact cross-source mirror normalizes to one pair and resolves a verified principal', async () => {
  const env = setup();
  const issued = await signIn(env);
  const combined = normalize({ headers: { cookie: ` ${issued} ` }, cookies: [issued] });
  assert.equal(combined, issued);
  assert.deepEqual(await env.account.resolveVerifiedPrincipal(playRequest(combined)), {
    issuer: config.issuer, subject: 'fixture-a',
  });
  assert.deepEqual(env.storeCalls, ['getSession']);
});

test('real duplicate pairs survive normalization at max multiplicity and stop principal resolution', async () => {
  const cases = [
    { label: 'header only', headerCount: 2, arrayCount: 0 },
    { label: 'array only', headerCount: 0, arrayCount: 2 },
    { label: 'header has more copies', headerCount: 3, arrayCount: 2 },
    { label: 'array has more copies', headerCount: 2, arrayCount: 3 },
    { label: 'both sources repeat the same pair', headerCount: 2, arrayCount: 2 },
  ];
  for (const { label, headerCount, arrayCount } of cases) {
    const repeated = count => Array(count).fill(session);
    const combined = normalize({
      ...(headerCount && { headers: { cookie: repeated(headerCount).join('; ') } }),
      ...(arrayCount && { cookies: repeated(arrayCount) }),
    });
    assert.equal(combined, repeated(Math.max(headerCount, arrayCount)).join('; '), label);
    await assertPrincipalRejection(setup(), combined, ambiguousAccount, label);
  }
  const mixed = normalize({
    headers: { cookie: `${session}; ${session}; ${guest}` },
    cookies: [session, guest, guest],
  });
  assert.deepEqual(mixed.split('; ').sort(), [session, session, guest, guest].sort());
  await assertPrincipalRejection(setup(), mixed, ambiguousAccount, 'maximum is computed per exact pair');
});

test('different values for the account cookie reach the strict resolver without a store call', async () => {
  const combined = normalize({ headers: { Cookie: session }, cookies: [otherSession] });
  assert.deepEqual(combined.split('; ').sort(), [session, otherSession].sort());
  await assertPrincipalRejection(setup(), combined, ambiguousAccount, 'conflicting account values');
});

test('comma coalescing, missing delimiters and raw control characters are invalid envelopes', async () => {
  const malformed = [
    ['comma-coalesced pairs', `${session}, ${guest}`],
    ['missing semicolon between pairs', `${guest} ${session}`],
    ['raw CRLF at a trim boundary', `\r\n${guest}`],
    ['raw NUL', `${guest}\x00`],
    ['raw DEL', `${guest}\x7f`],
  ];
  for (const [label, raw] of malformed) {
    assert.throws(() => normalize({ headers: { cookie: raw } }), invalidEnvelope, `${label}: header`);
    assert.throws(() => normalize({ cookies: [raw] }), invalidEnvelope, `${label}: array`);
  }
  // These two values survive Fetch header construction and must fail inside the resolver.
  for (const [label, raw] of malformed.slice(0, 2)) {
    await assertPrincipalRejection(setup(), raw, invalidEnvelope, label);
  }
});

test('duplicate case-variant header keys and non-string cookie-array shapes are rejected', () => {
  assert.throws(() => normalize({ headers: { Cookie: guest, cookie: guest } }), invalidEnvelope);
  for (const [label, cookies] of [
    ['string instead of array', guest],
    ['null instead of array', null],
    ['array-like object', { 0: guest, length: 1 }],
    ['numeric member', [guest, 42]],
    ['null member', [guest, null]],
    ['nested array', [[guest]]],
  ]) {
    assert.throws(() => normalize({ cookies }), invalidEnvelope, label);
  }
});

test('oversized source data, merged data and direct principal input are rejected', async () => {
  const oversized = `${session}; ${guest}${'x'.repeat(16 * 1024)}`;
  assert.throws(() => normalize({ headers: { cookie: oversized } }), invalidEnvelope, 'oversized header');
  assert.throws(() => normalize({ cookies: [oversized] }), invalidEnvelope, 'oversized array');
  // Each source fits the existing 8 KiB envelope limit, but their disjoint union does not.
  const headerPair = `${guest}${'x'.repeat(5000)}`;
  const arrayPair = `preference=${'y'.repeat(5000)}`;
  assert.equal(normalize({ headers: { cookie: headerPair } }), headerPair);
  assert.equal(normalize({ cookies: [arrayPair] }), arrayPair);
  assert.throws(() => normalize({ headers: { cookie: headerPair }, cookies: [arrayPair] }),
    invalidEnvelope, 'oversized union');
  await assertPrincipalRejection(setup(), oversized, invalidEnvelope, 'oversized direct Cookie header');
});

test('a bare account cookie name rejects instead of downgrading to an anonymous principal', async () => {
  await assertPrincipalRejection(setup(), `${guest}; ${sessionCookie}`, ambiguousAccount, 'bare account name');
  await assertPrincipalRejection(setup(), `${sessionCookie}; ${session}`, ambiguousAccount, 'bare name beside a value');
});

test('absent, invalid and expired credentials yield null without an ambiguity error', async () => {
  const env = setup();
  const issued = await signIn(env);
  assert.equal(await env.account.resolveVerifiedPrincipal(playRequest()), null);
  assert.equal(await env.account.resolveVerifiedPrincipal(playRequest(guest)), null);
  assert.equal(await env.account.resolveVerifiedPrincipal(playRequest(`${sessionCookie}=fixture-invalid`)), null);
  assert.deepEqual(env.storeCalls, []);
  assert.equal(await env.account.resolveVerifiedPrincipal(playRequest(session)), null);
  assert.deepEqual(env.storeCalls, ['getSession']);
  env.advance(60 * 60 * 1000 + 1);
  assert.equal(await env.account.resolveVerifiedPrincipal(playRequest(issued)), null);
  assert.deepEqual(env.storeCalls, ['getSession', 'getSession']);
});
