'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { generateKeyPairSync, sign } = require('node:crypto');
const { exchangeIdentity } = require('./auth-token.cjs');

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'fixture', use: 'sig', alg: 'RS256' };
const config = { loginOrigin: 'https://login.example.test', issuer: 'https://issuer.example.test/pool', clientId: 'client123',
  callbackUrl: 'https://game.example.test/auth/callback' };
const transaction = { verifier: 'synthetic-verifier', nonce: 'synthetic-nonce' };
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const token = (claims, header) => {
  const input = `${encode({ alg: 'RS256', kid: jwk.kid, ...header })}.${encode({ iss: config.issuer, aud: config.clientId,
    nonce: transaction.nonce, iat: 900, exp: 1100, token_use: 'id', email_verified: true, sub: 'fixture-user', ...claims })}`;
  return `${input}.${sign('RSA-SHA256', Buffer.from(input), privateKey).toString('base64url')}`;
};
const fixture = (id, keys = [jwk], calls = []) => ({ now: () => 1000, fetcher: async (url, options) => {
  calls.push({ url, options });
  return Response.json(url === `${config.loginOrigin}/oauth2/token` ? { id_token: id } : { keys });
} });
const exchange = options => exchangeIdentity(config, transaction, 'test-code', options);

test('exchanges a code only at the pinned endpoint and returns the verified issuer/subject only', async () => {
  const calls = [];
  assert.deepEqual(await exchange(fixture(token({}, { jku: 'https://untrusted.example.test' }), [jwk], calls)),
    { issuer: config.issuer, subject: 'fixture-user' });
  assert.deepEqual(calls.map(({url}) => url), [`${config.loginOrigin}/oauth2/token`, `${config.issuer}/.well-known/jwks.json`]);
  assert.ok(calls.every(({options}) => options.redirect === 'error'));
  assert.deepEqual(Object.fromEntries(calls[0].options.body), { grant_type: 'authorization_code', client_id: config.clientId,
    redirect_uri: config.callbackUrl, code: 'test-code', code_verifier: transaction.verifier });
});

test('rejects wrongly bound, expired, unverified or premature signed identities', async () => {
  for (const claims of [{ iss: 'https://other.example.test' }, { aud: 'other' }, { nonce: 'other' }, { token_use: 'access' },
    { exp: 1000 }, { email_verified: 'true' }, { nbf: 1001 }, { iat: 1061 }, { sub: '' }]) {
    await assert.rejects(exchange(fixture(token(claims))), { message: 'Invalid identity response' });
  }
});

test('rejects bad signatures, unexpected algorithms and absent or ambiguous keys', async () => {
  const id = token();
  const [head, payload, signature] = id.split('.');
  const changed = Buffer.from(signature, 'base64url');
  changed[0] ^= 1;
  for (const options of [fixture(`${head}.${payload}.${changed.toString('base64url')}`), fixture(id, []), fixture(id, [jwk,jwk]),
    fixture(token({}, { alg: 'none' })), fixture(token({}, { crit: ['foo'] }))]) {
    await assert.rejects(exchange(options), { message: 'Invalid identity response' });
  }
});

test('provider failures and oversized responses fail closed without exposing provider details', async () => {
  for (const fetcher of [async () => { throw new Error('private provider detail'); },
    async () => new Response('x'.repeat(65537)), async () => new Response('private detail', { status: 400 })]) {
    await assert.rejects(exchange({ fetcher }), { message: 'Invalid identity response' });
  }
});
