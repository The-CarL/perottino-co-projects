import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDynamoAccountStore } from '../store.mjs';

const table = 'fixture-account-table';
const owner = 'a'.repeat(43);
const event = { depositId: 'opaque-fixture-deposit-id', ownerKey: owner, amount: 2 };
function setup(respond) {
  const history = [];
  const store = createDynamoAccountStore({ tableName: table, client: {
    async send(command) { const name = command.constructor.name; history.push([name, command.input]); return respond?.(name, command.input) ?? {}; },
  } });
  return { store, history };
}

test('flow creation and atomic expiry-aware take, with TTL on ephemeral records only', async () => {
  const data = { state: 'fixture-state', nonce: 'fixture-nonce', verifier: 'fixture-verifier', expiresAt: 1700000000123 };
  let consumed = false;
  const { store, history } = setup((name) => {
    if (name !== 'DeleteCommand') return {};
    if (consumed) throw Object.assign(new Error(), { name: 'ConditionalCheckFailedException' });
    consumed = true;
    return { Attributes: { pk: 'FLOW#opaque-flow', ...data, ttl: 1700000001 } };
  });
  await store.putFlow('opaque-flow', data);
  assert.deepEqual(history[0], ['PutCommand', { TableName: table, Item: { pk: 'FLOW#opaque-flow', ...data, ttl: 1700000001 },
    ConditionExpression: 'attribute_not_exists(pk)' }]);
  assert.deepEqual(await store.takeFlow('opaque-flow', 1700000000000), data);
  assert.deepEqual(history[1], ['DeleteCommand', { TableName: table, Key: { pk: 'FLOW#opaque-flow' },
    ConditionExpression: '#exp > :now', ExpressionAttributeNames: { '#exp': 'expiresAt' },
    ExpressionAttributeValues: { ':now': 1700000000000 }, ReturnValues: 'ALL_OLD' }]);
  assert.equal(await store.takeFlow('opaque-flow', 1700000000000), null);
});

test('strong session/profile reads, expiry metadata, no cosmetic mutation of lifetime total', async () => {
  const session = { issuer: 'https://issuer.invalid/pool', subject: 'fixture-sub', expiresAt: 1700000000123 };
  const { store, history } = setup((name, input) => {
    if (input.Key?.pk.startsWith('SESSION#') && name === 'GetCommand') return { Item: { ...session, ttl: 1700000001, email: 'discard' } };
    if (name === 'UpdateCommand') return { Attributes: { displayName: 'River', appearance: 'mint', lifetimeLightBanked: 7 } };
    if (name === 'GetCommand') return { Item: { lifetimeLightBanked: 7 } };
  });
  await store.putSession('session-hash', session);
  assert.deepEqual(history[0][1].Item, { pk: 'SESSION#session-hash', ...session, ttl: 1700000001 });
  assert.deepEqual(await store.getSession('session-hash'), session);
  assert.equal(history[1][1].ConsistentRead, true);
  await store.deleteSession('session-hash');
  assert.deepEqual(history[2][1], { TableName: table, Key: { pk: 'SESSION#session-hash' } });
  assert.deepEqual(await store.getProfile(owner), { displayName: null, appearance: null, lifetimeLightBanked: 7 });
  assert.equal(history[3][1].ConsistentRead, true);
  assert.deepEqual(await store.updateProfile(owner, { displayName: 'River', appearance: 'mint' }),
    { displayName: 'River', appearance: 'mint', lifetimeLightBanked: 7 });
  assert.deepEqual(history[4][1].ExpressionAttributeNames, { '#name': 'displayName', '#look': 'appearance' });
});

test('deposit builder synchronously returns native transaction items in order without IO', () => {
  const { store, history } = setup();
  const inputs = [event, { depositId: 'a'.repeat(14) + '_-', ownerKey: 'b'.repeat(41) + '-_', amount: 1 },
    { ...event, depositId: 'z'.repeat(128) }];
  for (const { depositId, ownerKey, amount } of inputs) {
    assert.deepEqual(store.buildDepositTransactionItems({ depositId, ownerKey, amount }), [
      { Put: {
        TableName: table,
        Item: { pk: { S: `DEPOSIT#${depositId}` }, ownerKey: { S: ownerKey }, amount: { N: String(amount) } },
        ConditionExpression: 'attribute_not_exists(pk)',
      } },
      { Update: {
        TableName: table,
        Key: { pk: { S: `PLAYER#${ownerKey}` } },
        UpdateExpression: 'ADD #total :amount',
        ExpressionAttributeNames: { '#total': 'lifetimeLightBanked' },
        ExpressionAttributeValues: { ':amount': { N: String(amount) } },
      } },
    ]);
  }
  assert.deepEqual(history, []);
});

test('deposit builder returns fresh items, including nested AttributeValues', () => {
  const { store } = setup();
  const first = store.buildDepositTransactionItems(event);
  const second = store.buildDepositTransactionItems(event);
  assert.deepEqual(second, first);

  function assertFresh(left, right, path) {
    if (left === null || typeof left !== 'object') return;
    assert.notStrictEqual(left, right, `shared reference at ${path}`);
    for (const key of Object.keys(left)) assertFresh(left[key], right[key], `${path}.${key}`);
  }
  assertFresh(first, second, 'TransactItems');
});

test('deposit builder synchronously rejects invalid fields without IO', () => {
  const { store, history } = setup();
  const invalid = {
    depositId: [undefined, 123, '', 'd'.repeat(15), 'd'.repeat(129), 'invalid/deposit-id'],
    ownerKey: [undefined, 123, '', 'a'.repeat(42), 'a'.repeat(44), 'a'.repeat(42) + '/'],
    amount: [undefined, null, '2', 0, -1, 1.5, 3, NaN, Infinity],
  };
  for (const [field, values] of Object.entries(invalid)) {
    for (const value of values) {
      assert.throws(() => store.buildDepositTransactionItems({ ...event, [field]: value }),
        { message: 'invalid_deposit' }, `${field}=${String(value)}`);
    }
  }
  assert.deepEqual(history, []);
});

test('atomic receipt + ADD, exact replays only, and unresolved failures stay retryable', async () => {
  let result = 'success';
  const { store, history } = setup(name => {
    if (name === 'TransactWriteCommand' && result !== 'success') throw new Error('simulated transport ambiguity');
    if (name === 'GetCommand' && result === 'ambiguous') return { Item: { ownerKey: owner, amount: event.amount } };
    if (name === 'GetCommand' && result === 'conflict') return { Item: { ownerKey: 'b'.repeat(43), amount: 1 } };
    if (name === 'GetCommand' && result === 'unreadable') throw new Error('simulated read outage');
    return {};
  });
  assert.equal(await store.recordDeposit(event), 'applied');
  const tx = history[0][1].TransactItems;
  assert.equal(tx.length, 2);
  assert.deepEqual(tx[0].Put.Item, { pk: `DEPOSIT#${event.depositId}`, ownerKey: owner, amount: 2 });
  assert.equal(tx[0].Put.ConditionExpression, 'attribute_not_exists(pk)');
  assert.deepEqual(tx[1].Update, { TableName: table, Key: { pk: `PLAYER#${owner}` }, UpdateExpression: 'ADD #total :amount',
    ExpressionAttributeNames: { '#total': 'lifetimeLightBanked' }, ExpressionAttributeValues: { ':amount': 2 } });
  result = 'ambiguous';
  assert.equal(await store.recordDeposit(event), 'duplicate');
  assert.deepEqual(history.at(-1), ['GetCommand', { TableName: table, Key: { pk: `DEPOSIT#${event.depositId}` }, ConsistentRead: true }]);
  result = 'conflict';
  await assert.rejects(store.recordDeposit(event), /conflicting_deposit/);
  result = 'absent';
  await assert.rejects(store.recordDeposit(event), /deposit_unconfirmed/);
  result = 'unreadable';
  await assert.rejects(store.recordDeposit(event), /deposit_unconfirmed/);
  await assert.rejects(store.recordDeposit({ ...event, amount: 3 }), /invalid_deposit/);
});
