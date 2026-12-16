import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { generateKeyPair, SignJWT } from 'jose';
import { createCognitoProvider, parseCustomerAuth, ProviderError } from '../provider.mjs';

const input = {
  ClientId: 'localtestclient', LoginOrigin: 'https://identity.invalid', Issuer: 'https://issuer.invalid/local_pool',
  CallbackUrl: 'https://game.invalid/auth/callback', LogoutUrl: 'https://game.invalid/', GoogleEnabled: 'false',
};
const config = parseCustomerAuth(input);
const secret = () => randomBytes(32).toString('base64url');
const flow = { state: secret(), nonce: secret(), verifier: secret() };
const now = 1_800_000_000_000;

test('authorization and logout pin the registered URLs and derive an S256 challenge', () => {
  const provider = createCognitoProvider(config);
  for (const [mode, pathname] of [['login', '/oauth2/authorize'], ['signup', '/signup'], ['recover', '/forgotPassword']]) {
    const location = new URL(provider.authorizationUrl(mode, flow));
    assert.equal(location.origin, input.LoginOrigin);
    assert.equal(location.pathname, pathname);
    assert.equal(location.searchParams.get('redirect_uri'), input.CallbackUrl);
    assert.equal(location.searchParams.get('client_id'), input.ClientId);
    assert.equal(location.searchParams.get('response_type'), 'code');
    assert.equal(location.searchParams.get('code_challenge_method'), 'S256');
    assert.equal(location.searchParams.get('code_challenge'), createHash('sha256').update(flow.verifier).digest('base64url'));
    assert.ok(!location.searchParams.has('code_verifier'));
    assert.equal(location.searchParams.get('state'), flow.state);
    assert.equal(location.searchParams.get('nonce'), flow.nonce);
  }
  assert.throws(() => provider.authorizationUrl('constructor', flow));
  const logout = new URL(provider.logoutUrl());
  assert.equal(logout.pathname, '/logout');
  assert.equal(logout.searchParams.get('logout_uri'), input.LogoutUrl);
  for (const bad of ['https://game.invalid/', 'https://game.invalid/auth/callback?next=x', 'http://game.invalid/auth/callback',
    'https://wrong.invalid/auth/callback']) assert.throws(() => parseCustomerAuth({ ...input, CallbackUrl: bad }));
});

test('code exchange uses the exact callback, then checks signed identity, nonce, verification and expiry', async () => {
  const pair = await generateKeyPair('RS256');
  const other = await generateKeyPair('RS256');
  const claims = { iss: config.issuer, aud: config.clientId, sub: 'local-synthetic',
    email: 'fixture@example.invalid', email_verified: true, token_use: 'id', nonce: flow.nonce,
    iat: now / 1000, exp: now / 1000 + 3600 };
  let response;
  const provider = createCognitoProvider(config, {
    keyResolver: pair.publicKey, clock: () => now,
    fetchImpl: async (url, options) => {
      assert.equal(url.href, `${config.loginOrigin}/oauth2/token`);
      assert.equal(options.redirect, 'error');
      assert.equal(options.method, 'POST');
      assert.equal(options.body.get('redirect_uri'), config.callbackUrl);
      assert.equal(options.body.get('grant_type'), 'authorization_code');
      assert.equal(options.body.get('code_verifier'), flow.verifier);
      return response;
    },
  });
  const exchange = () => provider.exchangeVerifiedCode({ code: 'fixture-code', verifier: flow.verifier, nonce: flow.nonce });
  const sign = async (fields, key) => Response.json({ id_token: await new SignJWT(fields)
    .setProtectedHeader({ alg: 'RS256' }).sign(key), access_token: 'discard-only', refresh_token: 'discard-only' });
  response = await sign(claims, pair.privateKey);
  assert.deepEqual(await exchange(), { issuer: config.issuer, subject: 'local-synthetic', expiresAt: now + 3600_000 });
  const verificationFailed = e => e instanceof ProviderError && e.code === 'verification_failed';
  for (const delta of [{ email_verified: false }, { email_verified: 'true' }, { email: undefined }, { nonce: secret() },
    { iss: 'https://wrong.invalid/local_pool' }, { aud: 'wrong' }, { aud: [config.clientId, 'other'] }, { sub: '' },
    { token_use: 'access' }, { exp: now / 1000 - 1 }, { exp: undefined }, { iat: now / 1000 + 120 }]) {
    response = await sign({ ...claims, ...delta }, pair.privateKey);
    await assert.rejects(exchange, verificationFailed);
  }
  response = await sign(claims, other.privateKey);
  await assert.rejects(exchange, verificationFailed);
  response = new Response('not echoed', { status: 503 });
  await assert.rejects(exchange, e => e instanceof ProviderError && e.code === 'provider_unavailable');
  response = new Response('not echoed', { status: 400 });
  await assert.rejects(exchange, verificationFailed);
});
