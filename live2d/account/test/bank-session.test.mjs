import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { createAccountService, sessionCookie } from '../account.mjs';
import { createDynamoAccountStore } from '../store.mjs';
import { fixtureProvider } from './fixture.mjs';

const tableName = 'fixture-account-table';
const now = 1_800_000_000_000;
const config = {
  origin: 'https://game.invalid', loginOrigin: 'https://identity.invalid', issuer: 'https://issuer.invalid/pool',
};
const token = Buffer.alloc(32, 42).toString('base64url');
const session = `${sessionCookie}=${token}`;
const guest = '__Host-lantern-guest=guest-fixture';
const hash = (...parts) => createHash('sha256').update(JSON.stringify(parts)).digest('base64url');
const pk = `SESSION#${hash(token)}`;
const deposit = { depositId: 'fixture-bank-session', amount: 2 };
const record = { issuer: config.issuer, subject: 'fixture-a', expiresAt: now + 3_600_000 };
const request = (cookie = guest, origin = config.origin, path = '/api/play/input') =>
  new Request(`${origin}${path}`, { method: 'POST', headers: { cookie, origin } });

function setup() {
  let currentTime = now;
  let unavailable = false;
  const clock = () => currentTime;
  const history = [];
  const records = new Map([[pk, record]]);
  const store = createDynamoAccountStore({ tableName, client: {
    async send(command) {
      const input = command.input;
      history.push([command.constructor.name, input]);
      if (unavailable) throw new Error('fixture_read_failure');
      if (command.constructor.name === 'GetCommand') return { Item: records.get(input.Key.pk) };
      assert.equal(command.constructor.name, 'DeleteCommand');
      records.delete(input.Key.pk);
      return {};
    },
  } });
  const account = createAccountService({ config, store, clock, provider: fixtureProvider(config, clock) });
  return {
    account, history, records,
    setClock: ms => { currentTime = ms; },
    failReads: () => { unavailable = true; },
  };
}

test('verified bank preparation strongly reads one session and produces three private transaction items with no writes', async () => {
  const { account, history } = setup();
  const items = await account.prepareVerifiedBank(request(`${guest}; ${session}`), deposit);
  assert.deepEqual(history, [['GetCommand', { TableName: tableName, Key: { pk }, ConsistentRead: true }]]);
  assert.deepEqual(items.map(item => Object.keys(item)), [['Put'], ['Update'], ['ConditionCheck']]);
  assert.equal(items[0].Put.Item.ownerKey.S, hash(config.issuer, record.subject));
  assert.equal(items[0].Put.Item.amount.N, '2');
  assert.equal(items[1].Update.Key.pk.S, `PLAYER#${hash(config.issuer, record.subject)}`);
  assert.deepEqual(items[2].ConditionCheck, {
    TableName: tableName, Key: { pk: { S: pk } },
    ConditionExpression: '#issuer = :issuer AND #subject = :subject AND #exp = :expiresAt AND #exp > :now',
    ExpressionAttributeNames: { '#issuer': 'issuer', '#subject': 'subject', '#exp': 'expiresAt' },
    ExpressionAttributeValues: {
      ':issuer': { S: record.issuer }, ':subject': { S: record.subject },
      ':expiresAt': { N: String(record.expiresAt) }, ':now': { N: String(now) },
    },
  });
  assert.ok(!JSON.stringify(items).includes(token), 'transaction must not need a raw cookie value');
});

test('only a missing account cookie on a canonical trusted request takes the guest bank path', async () => {
  const { account, history } = setup();
  assert.equal(await account.prepareVerifiedBank(request(), deposit), null);
  for (const cookie of [`${sessionCookie}=invalid`, `${sessionCookie}=`]) {
    await assert.rejects(account.prepareVerifiedBank(request(cookie), deposit), /bank_identity_unavailable/);
  }
  await assert.rejects(account.prepareVerifiedBank(request(`${session}; ${session}`), deposit), /ambiguous_account_cookie/);
  await assert.rejects(account.prepareVerifiedBank(request(session, 'https://direct.invalid'), deposit), /bank_identity_unavailable/);
  assert.deepEqual(history, []);
});

test('revoked, changed, expired or unreadable presented sessions do not produce a guest bank', async () => {
  const env = setup();
  const action = () => env.account.prepareVerifiedBank(request(session), deposit);
  env.setClock(record.expiresAt);
  await assert.rejects(action, /bank_identity_unavailable/);
  env.setClock(now);
  env.records.set(pk, { ...record, issuer: 'https://other.invalid' });
  await assert.rejects(action, /bank_identity_unavailable/);
  env.records.delete(pk);
  await assert.rejects(action, /bank_identity_unavailable/);
  env.failReads();
  await assert.rejects(action, /fixture_read_failure/);
  assert.ok(env.history.every(([op]) => op === 'GetCommand'));
});

test('explicit logout deletes the exact row a bank prepared before logout would conditionally require', async () => {
  const { account, history, records } = setup();
  const pending = await account.prepareVerifiedBank(request(session), deposit);
  const response = await account.handle(request(`${guest}; ${session}`, config.origin, '/auth/logout'));
  assert.equal(response.status, 303);
  assert.equal(response.headers.getSetCookie().length, 2);
  assert.ok(response.headers.getSetCookie().every(cookie => !cookie.includes(guest)));
  assert.deepEqual(history[1], ['DeleteCommand', { TableName: tableName, Key: { pk: pending[2].ConditionCheck.Key.pk.S } }]);
  assert.equal(records.has(pk), false);
  await assert.rejects(account.prepareVerifiedBank(request(session), deposit), /bank_identity_unavailable/);
  assert.equal(await account.prepareVerifiedBank(request(), deposit), null);
});
