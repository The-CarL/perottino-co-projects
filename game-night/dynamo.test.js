'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {makeDynamoStore} = require('./dynamo');

const room = {id: 'sample', revision: 1, expiresAt: 100, stage: 'lobby', members: []};

test('dynamo reads consistently by key and returns a detached room', async () => {
  const store = makeDynamoStore({table: 'pilot', client: {async send(command) {
    assert.equal(command.constructor.name, 'GetItemCommand');
    assert.deepEqual(command.input, {TableName: 'pilot', Key: {id: {S: room.id}}, ConsistentRead: true});
    return {Item: {room: {S: JSON.stringify(room)}}};
  }}});
  assert.deepEqual(await store.read(room.id), room);
  assert.notEqual(await store.read(room.id), room);
});

test('dynamo writes require a fresh key or matching revision and include numeric TTL', async () => {
  const writes = [];
  const store = makeDynamoStore({table: 'pilot', client: {async send(command) {
    assert.equal(command.constructor.name, 'PutItemCommand');
    writes.push(command.input);
  }}});
  assert.equal(await store.replace(room, null), true);
  assert.equal(writes[0].ConditionExpression, 'attribute_not_exists(id)');
  assert.deepEqual(writes[0].Item.expiresAt, {N: '100'});
  assert.equal(await store.replace({...room, revision: 2}, 1), true);
  assert.equal(writes[1].ConditionExpression, 'revision = :previous');
  assert.deepEqual(writes[1].ExpressionAttributeValues, {':previous': {N: '1'}});
});

test('conditional conflicts are retryable but other failures are not disguised as conflicts', async () => {
  let name = 'ConditionalCheckFailedException';
  const store = makeDynamoStore({table: 'pilot', client: {async send() {
    throw Object.assign(new Error(), {name});
  }}});
  assert.equal(await store.replace(room, 1), false);
  name = 'AccessDeniedException';
  await assert.rejects(store.replace(room, 1), {name});
});
