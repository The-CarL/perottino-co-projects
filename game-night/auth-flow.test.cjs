'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { readAuthConfig, beginLogin, matchesTransaction } = require('./auth-flow.cjs');

const settings = {
  ClientId: 'test123', LoginOrigin: 'https://login.example.test', Issuer: 'https://issuer.example.test/pool',
  CallbackUrl: 'https://game.example.test/auth/callback', LogoutUrl: 'https://game.example.test/',
};

test('authorization uses the configured callback and S256 without exposing the verifier', () => {
  const config = readAuthConfig(settings);
  const { url, transaction } = beginLogin(config, 1000);
  const dest = new URL(url);
  assert.equal(dest.origin + dest.pathname, settings.LoginOrigin + '/oauth2/authorize');
  assert.equal(dest.searchParams.get('client_id'), settings.ClientId);
  assert.equal(dest.searchParams.get('redirect_uri'), settings.CallbackUrl);
  assert.equal(dest.searchParams.get('response_type'), 'code');
  assert.equal(dest.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(dest.searchParams.get('code_challenge'), createHash('sha256').update(transaction.verifier).digest('base64url'));
  assert.equal(dest.searchParams.get('state'), transaction.state);
  assert.equal(dest.searchParams.get('nonce'), transaction.nonce);
  assert.ok(!url.includes(transaction.verifier));
  assert.equal(new Set(Object.values(transaction).slice(0, 3)).size, 3);
  assert.notEqual(beginLogin(config, 1000).transaction.state, transaction.state);
});

test('checks state and expiry, rejecting malformed and cross-transaction callbacks', () => {
  const config = readAuthConfig(settings);
  const { transaction } = beginLogin(config, 1000);
  assert.equal(matchesTransaction(transaction, transaction.state, 1599), true);
  assert.equal(matchesTransaction(transaction, transaction.state, 1600), false);
  for (const state of [null, [], '', 'é'.repeat(43), beginLogin(config, 1000).transaction.state]) {
    assert.equal(matchesTransaction(transaction, state, 1001), false);
  }
});

test('rejects non-HTTPS, ambiguous or unregistered route shapes', () => {
  for (const change of [
    {LoginOrigin: 'http://login.example.test'}, {Issuer: 'https://issuer.example.test/'},
    {CallbackUrl: 'https://game.example.test/auth/callback?next=/somewhere'},
    {CallbackUrl: 'https://game.example.test/other'}, {LogoutUrl: 'https://other.example.test/'},
  ]) assert.throws(() => readAuthConfig({...settings, ...change}));
});
