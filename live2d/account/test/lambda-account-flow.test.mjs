import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createAccountService, flowCookie, sessionCookie } from '../account.mjs';
import { createLambdaAccountAdapter } from '../lambda-adapter.mjs';
import { fixtureProvider, fixtureStore } from './fixture.mjs';

const config = {
  origin: 'https://game.invalid', loginOrigin: 'https://identity.invalid',
  issuer: 'https://issuer.invalid/adapter_fixture',
};

test('v2 callback is verified-ingress only and returns separate account cookies without changing guest state', async () => {
  const calls = [];
  const store = fixtureStore();
  const account = createAccountService({ config, provider: fixtureProvider(config, Date.now, calls), store });
  const verifiedEvents = new WeakSet();
  const handler = createLambdaAccountAdapter({
    account, publicOrigin: config.origin, enabled: true,
    verifyViewer: event => verifiedEvents.has(event), // Test harness only; never use this as AWS ingress evidence.
  });
  function send(rawPath, { method = 'GET', headers = {}, rawQueryString = '', cookies, body, direct = false } = {}) {
    const event = { version: '2.0', rawPath, rawQueryString, requestContext: { http: { method } }, headers,
      cookies, body: body && Buffer.from(body).toString('base64'), isBase64Encoded: Boolean(body) };
    if (!direct) verifiedEvents.add(event);
    return handler(event);
  }
  async function begin() {
    const response = await send('/auth/login', { method: 'POST', headers: { origin: config.origin } });
    assert.equal(response.statusCode, 303);
    assert.equal(response.headers['set-cookie'], undefined);
    assert.equal(response.cookies.length, 1);
    const pending = response.cookies[0].split(';', 1)[0];
    assert.ok(pending.startsWith(`${flowCookie}=`));
    const state = new URL(response.headers.location).searchParams.get('state');
    return { pending, state };
  }
  const guest = '__Host-lantern-guest=fixture-guest';
  const { pending, state } = await begin();
  const rawQueryString = `code=fixture%2Da&state=${state}`;
  const directCallback = await send('/auth/callback', { rawQueryString, cookies: [guest, pending], direct: true });
  assert.equal(directCallback.statusCode, 404);
  assert.equal(calls.length, 0);
  assert.equal(store.flows.size, 1);

  const callback = await send('/auth/callback', {
    rawQueryString, headers: { cookie: `${guest}; ${pending}` }, cookies: [guest, pending],
  });
  assert.equal(callback.statusCode, 303);
  assert.equal(callback.headers.location, '/account');
  assert.equal(callback.headers['cache-control'], 'private, no-store');
  assert.equal(callback.headers['referrer-policy'], 'no-referrer');
  assert.equal(callback.headers['set-cookie'], undefined);
  assert.equal(callback.cookies.length, 2);
  assert.ok(callback.cookies[0].startsWith(`${flowCookie}=; Max-Age=0;`));
  const session = callback.cookies[1].split(';', 1)[0];
  assert.ok(session.startsWith(`${sessionCookie}=`));
  assert.deepEqual(calls, ['fixture-a']);
  assert.equal((await send('/api/account/me', { cookies: [session], direct: true })).statusCode, 404);
  assert.equal((await send('/api/account/me')).statusCode, 401);
  assert.equal((await send('/api/account/me', { headers: { cookie: session }, cookies: [guest] })).statusCode, 200);
  const duplicate = await send('/api/account/me', { cookies: [session, session] });
  assert.equal(duplicate.statusCode, 400);
  assert.deepEqual(JSON.parse(duplicate.body), { error: 'invalid_request' });
  const cosmetics = { displayName: 'Robin Étincelle', appearance: 'violet' };
  const edit = await send('/api/account/me', {
    method: 'PATCH', cookies: [session], body: JSON.stringify(cosmetics),
    headers: { origin: config.origin, 'content-type': 'application/json' },
  });
  assert.equal(edit.statusCode, 200);
  assert.deepEqual(JSON.parse(edit.body), { ...cosmetics, lifetimeLightBanked: 0 });

  const canceled = await begin();
  const ambiguous = await send('/auth/callback', {
    rawQueryString: `code=fixture-b&state=${canceled.state}`,
    headers: { cookie: `${guest}; ${session}` },
    cookies: [canceled.pending, session, session],
  });
  assert.equal(ambiguous.headers.location, '/account?status=incomplete');
  assert.equal(ambiguous.cookies, undefined);
  assert.deepEqual(calls, ['fixture-a']);
  assert.equal(store.flows.size, 1); // The legitimate callback can still complete.
  const cancellation = await send('/auth/callback', {
    rawQueryString: `error=access_denied&state=${canceled.state}`, cookies: [guest, session, canceled.pending],
  });
  assert.equal(cancellation.headers.location, '/account?status=incomplete');
  assert.deepEqual(cancellation.cookies.map(value => value.split('=', 1)[0]), [flowCookie]);
  assert.equal((await send('/api/account/me', { cookies: [guest, session] })).statusCode, 200);
  assert.equal(calls.length, 1);
});
