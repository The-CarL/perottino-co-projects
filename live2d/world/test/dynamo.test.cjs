'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const { compileFunction } = require('node:vm');
const { createDynamoStore } = require('../dynamo.cjs');

class GetItemCommand { constructor(input) { this.input = input; } }
class PutItemCommand { constructor(input) { this.input = input; } }
const commands = { GetItemCommand, PutItemCommand };
const tableName = 'example-lantern-world';
const roomKey = { S: 'lantern-relay-v1' };
const itemFor = (room) => ({
  roomKey,
  revision: { N: String(room.revision) },
  roomJson: { S: JSON.stringify(room) },
});
const failure = (name) => Object.assign(new Error('fake service failure'), { name });

function fixture(respond) {
  const calls = [];
  const client = {
    async send(command, { abortSignal }) {
      assert.ok(abortSignal instanceof AbortSignal);
      assert.equal(abortSignal.aborted, false);
      calls.push(command);
      return respond(command, abortSignal);
    },
  };
  return { client, calls, store: createDynamoStore({ client, commands, tableName }) };
}

test('GetItem is a strong read of exactly one key, and a missing item returns null', async () => {
  const room = { revision: 3, players: [{ id: 'keeper' }] };
  const { calls, store } = fixture(() => (calls.length === 1 ? {} : { Item: itemFor(room) }));
  assert.equal(await store.read(), null);
  const data = await store.read();
  assert.deepEqual(data, room);
  assert.notEqual(data, room);
  assert.equal(calls.length, 2);
  for (const command of calls) {
    assert.ok(command instanceof GetItemCommand);
    assert.deepEqual(command.input, { TableName: tableName, Key: { roomKey }, ConsistentRead: true });
  }
});

test('PutItem conditions create on key absence and an update on the numeric revision', async () => {
  const { calls, store } = fixture(() => ({}));
  const created = { revision: 1, players: [] };
  const replaced = { revision: 3, players: [{ id: 'keeper' }] };
  assert.equal(await store.compareAndSet(null, created), true);
  assert.equal(await store.compareAndSet(1, replaced), true);
  assert.equal(calls.length, 2);
  assert.ok(calls.every((command) => command instanceof PutItemCommand));
  assert.deepEqual(calls[0].input, {
    TableName: tableName,
    Item: itemFor(created),
    ConditionExpression: 'attribute_not_exists(#key)',
    ExpressionAttributeNames: { '#key': 'roomKey' },
  });
  assert.deepEqual(calls[1].input, {
    TableName: tableName,
    Item: itemFor(replaced),
    ConditionExpression: '#revision = :expected',
    ExpressionAttributeNames: { '#revision': 'revision' },
    ExpressionAttributeValues: { ':expected': { N: '1' } },
  });
});

test('a custom partition key is used for both operations', async () => {
  const { calls, client } = fixture(() => ({}));
  const store = createDynamoStore({ client, commands, tableName, key: 'isolated-room' });
  await store.read();
  await store.compareAndSet(null, { revision: 0 });
  assert.deepEqual(calls[0].input.Key.roomKey, { S: 'isolated-room' });
  assert.deepEqual(calls[1].input.Item.roomKey, calls[0].input.Key.roomKey);
});

test('competing writes and a second initialize lose only on a conditional miss', async () => {
  let item;
  const { calls, store } = fixture((command) => {
    if (command instanceof GetItemCommand) return { Item: item };
    const expected = command.input.ExpressionAttributeValues?.[':expected']?.N;
    if (expected === undefined ? item !== undefined : item?.revision.N !== expected) {
      throw failure('ConditionalCheckFailedException');
    }
    item = command.input.Item;
    return {};
  });
  assert.equal(await store.compareAndSet(null, { revision: 1 }), true);
  assert.equal(await store.compareAndSet(null, { revision: 1 }), false);
  const [left, right] = await Promise.all([store.read(), store.read()]);
  const results = await Promise.all([
    store.compareAndSet(left.revision, { revision: left.revision + 1, winner: 'left' }),
    store.compareAndSet(right.revision, { revision: right.revision + 1, winner: 'right' }),
  ]);
  assert.deepEqual(results, [true, false]);
  assert.deepEqual(await store.read(), { revision: 2, winner: 'left' });
  assert.equal(calls.filter((command) => command instanceof PutItemCommand).length, 4);
});

test('service, authorization and ambiguous transport failures propagate without retry', async () => {
  for (const name of ['AccessDeniedException', 'ThrottlingException', 'InternalServerError', 'NetworkingError']) {
    const error = failure(name);
    const { calls, store } = fixture(() => { throw error; });
    await assert.rejects(store.compareAndSet(null, { revision: 1 }), (actual) => actual === error);
    assert.equal(calls.length, 1, name);
  }
  const error = failure('ConditionalCheckFailedException');
  const { calls, store } = fixture(() => { throw error; });
  await assert.rejects(store.read(), (actual) => actual === error);
  assert.equal(calls.length, 1);
});

test('invalid, mismatched and malformed persisted items fail closed', async () => {
  const valid = itemFor({ revision: 1 });
  const cases = [
    [null, /Invalid DynamoDB room item/],
    [{}, /Invalid DynamoDB room item/],
    [{ ...valid, roomJson: { N: '1' } }, /Invalid DynamoDB room item/],
    [{ ...valid, revision: { S: '1' } }, /Invalid DynamoDB room item/],
    [{ ...valid, revision: { N: '9007199254740992' } }, /Invalid DynamoDB room item/],
    [{ ...valid, revision: { N: '-1' } }, /Invalid DynamoDB room item/],
    [{ ...valid, revision: { N: '1.1' } }, /Invalid DynamoDB room item/],
    [{ ...valid, revision: { N: '2' } }, /Room JSON revision/],
    [{ ...valid, roomJson: { S: '{"revision":"1"}' } }, /Room JSON revision/],
    [{ ...valid, roomJson: { S: '{}' } }, /Room JSON revision/],
    [{ ...valid, roomJson: { S: '[]' } }, /Room JSON revision/],
    [{ ...valid, roomJson: { S: 'null' } }, /Room JSON revision/],
    [{ ...valid, roomJson: { S: '{"revision":1,"marker":SENSITIVE}' } }, { message: 'Invalid room JSON' }],
  ];
  for (const [Item, expected] of cases) {
    const { calls, store } = fixture(() => ({ Item }));
    await assert.rejects(store.read(), expected);
    assert.equal(calls.length, 1);
  }
});

test('CAS rejects invalid revisions and JSON locally, before sending any command', async () => {
  const { calls, store } = fixture(() => ({}));
  for (const revision of [undefined, -1, 1.5, NaN, '0', Number.MAX_SAFE_INTEGER + 1]) {
    await assert.rejects(store.compareAndSet(revision, { revision: 2 }), /Expected null or/);
  }
  for (const next of [null, [], {}, { revision: '2' }, { revision: 0 }, { revision: 1 }, { revision: Infinity }]) {
    await assert.rejects(store.compareAndSet(1, next), /Next room revision/);
  }
  await assert.rejects(store.compareAndSet(Number.MAX_SAFE_INTEGER, { revision: Number.MAX_SAFE_INTEGER + 1 }),
    /Next room revision/);
  await assert.rejects(store.compareAndSet(null, { revision: 1, toJSON: () => ({ revision: 2 }) }),
    /Room JSON revision/);
  const cyclic = { revision: 1 };
  cyclic.self = cyclic;
  await assert.rejects(store.compareAndSet(null, cyclic), TypeError);
  assert.equal(calls.length, 0);
});

test('the JSON byte limit is inclusive and counts UTF-8 on both paths', async () => {
  let item;
  const { calls, store } = fixture((command) => {
    if (command instanceof GetItemCommand) return { Item: item };
    item = command.input.Item;
    return {};
  });
  const room = { revision: 1, padding: '' };
  const remaining = 12 * 1024 - Buffer.byteLength(JSON.stringify(room));
  room.padding = 'é'.repeat(Math.floor(remaining / 2)) + 'a'.repeat(remaining % 2);
  assert.equal(Buffer.byteLength(JSON.stringify(room)), 12 * 1024);
  assert.equal(await store.compareAndSet(null, room), true);
  assert.deepEqual(await store.read(), room);
  const oversized = { revision: 2, padding: room.padding + 'a' };
  assert.ok(JSON.stringify(oversized).length < 12 * 1024);
  await assert.rejects(store.compareAndSet(1, oversized), /exceeds 12 KiB/);
  assert.equal(calls.length, 2);
  item = itemFor(oversized);
  await assert.rejects(store.read(), /exceeds 12 KiB/);
});

test('runtime SDK and client initialize lazily once with one attempt and low network timeouts', async () => {
  let loads = 0;
  const configs = [];
  const calls = [];
  const fakeSdk = {
    ...commands,
    DynamoDBClient: class {
      constructor(config) { configs.push(config); }
      async send(command) { calls.push(command); return {}; }
    },
  };
  const sandboxModule = { exports: {} };
  const evaluate = compileFunction(readFileSync(require.resolve('../dynamo.cjs'), 'utf8'), ['require', 'module']);
  evaluate((name) => {
    assert.equal(name, '@aws-sdk/client-dynamodb');
    loads++;
    return fakeSdk;
  }, sandboxModule);
  const createStore = sandboxModule.exports.createDynamoStore;
  const store = createStore({ tableName });
  assert.equal(loads, 0);
  assert.equal(await store.read(), null);
  assert.equal(await store.compareAndSet(null, { revision: 1 }), true);
  assert.equal(loads, 1);
  assert.deepEqual(configs, [{
    maxAttempts: 1,
    retryMode: 'standard',
    requestHandler: { connectionTimeout: 250, requestTimeout: 750 },
  }]);
  assert.ok(calls[0] instanceof GetItemCommand);
  assert.ok(calls[1] instanceof PutItemCommand);

  const injected = { async send(command) { assert.ok(command instanceof GetItemCommand); return {}; } };
  assert.equal(await createStore({ tableName, client: injected }).read(), null);
  assert.equal(loads, 2);
  assert.equal(configs.length, 1);
});

test('an unresponsive write times out, aborts and is not retried; read reconciles a committed item', { timeout: 5_000 }, async () => {
  let item;
  let signal;
  let resolveWrite;
  const { calls, store } = fixture((command, abortSignal) => {
    if (command instanceof GetItemCommand) return { Item: item };
    item = command.input.Item;
    signal = abortSignal;
    return new Promise((resolve) => { resolveWrite = resolve; });
  });
  await assert.rejects(store.compareAndSet(null, { revision: 1 }), { name: 'TimeoutError' });
  assert.equal(signal.aborted, true);
  resolveWrite({});
  assert.deepEqual(await store.read(), { revision: 1 });
  assert.equal(calls.filter((command) => command instanceof PutItemCommand).length, 1);
});
