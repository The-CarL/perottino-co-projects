'use strict';

const MAX_JSON_BYTES = 12 * 1024;
const OPERATION_TIMEOUT_MS = 1_000;
const isRevision = (value) => Number.isSafeInteger(value) && value >= 0;
const isRoom = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function parseRoom(json, revision) {
  let room;
  try {
    room = JSON.parse(json);
  } catch {
    throw new Error('Invalid room JSON');
  }
  if (!isRoom(room) || !Object.hasOwn(room, 'revision') || room.revision !== revision) {
    throw new Error('Room JSON revision does not match DynamoDB revision');
  }
  return room;
}

function createDynamoStore({ client, commands, tableName, key = 'lantern-relay-v1' } = {}) {
  if (typeof tableName !== 'string' || tableName.trim() === '') {
    throw new TypeError('Expected a DynamoDB table name');
  }
  if (typeof key !== 'string' || key.length === 0 || Buffer.byteLength(key, 'utf8') > 2048) {
    throw new TypeError('Expected a DynamoDB string partition key of 1–2048 UTF-8 bytes');
  }

  async function send(commandName, input) {
    if (client === undefined || commands === undefined) {
      // Supported Lambda Node.js runtimes provide this v3 SDK. Local fakes need
      // neither the SDK nor AWS credentials. Reuse the lazily initialized client.
      const sdk = require('@aws-sdk/client-dynamodb');
      if (client === undefined) {
        client = new sdk.DynamoDBClient({
          maxAttempts: 1,
          retryMode: 'standard',
          requestHandler: { connectionTimeout: 250, requestTimeout: 750 },
        });
      }
      if (commands === undefined) commands = sdk;
    }

    const controller = new AbortController();
    let timer;
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => {
        const error = new Error('DynamoDB room operation timed out');
        error.name = 'TimeoutError';
        reject(error);
        controller.abort();
      }, OPERATION_TIMEOUT_MS);
    });
    try {
      const command = new commands[commandName](input);
      return await Promise.race([client.send(command, { abortSignal: controller.signal }), deadline]);
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    async read() {
      const { Item } = await send('GetItemCommand', {
        TableName: tableName,
        Key: { roomKey: { S: key } },
        ConsistentRead: true,
      });
      if (Item === undefined) return null;
      const storedRevision = Item?.revision?.N;
      const json = Item?.roomJson?.S;
      if (typeof storedRevision !== 'string' || !/^(0|[1-9]\d{0,15})$/.test(storedRevision) ||
          !isRevision(Number(storedRevision)) || typeof json !== 'string') {
        throw new Error('Invalid DynamoDB room item');
      }
      if (Buffer.byteLength(json, 'utf8') > MAX_JSON_BYTES) {
        throw new RangeError('DynamoDB room JSON exceeds 12 KiB');
      }
      return parseRoom(json, Number(storedRevision));
    },

    async compareAndSet(expectedRevision, nextRoom) {
      if (expectedRevision !== null && !isRevision(expectedRevision)) {
        throw new TypeError('Expected null or a nonnegative safe-integer revision');
      }
      const nextRevision = isRoom(nextRoom) ? nextRoom.revision : undefined;
      if (!isRevision(nextRevision) || (expectedRevision !== null && nextRevision <= expectedRevision)) {
        throw new RangeError('Next room revision must be a nonnegative safe integer greater than any expected revision');
      }
      const json = JSON.stringify(nextRoom);
      if (typeof json !== 'string') throw new TypeError('Expected a serializable room object');
      if (Buffer.byteLength(json, 'utf8') > MAX_JSON_BYTES) {
        throw new RangeError('DynamoDB room JSON exceeds 12 KiB');
      }
      // Guard against a custom toJSON or getter changing what actually gets stored.
      parseRoom(json, nextRevision);

      try {
        await send('PutItemCommand', {
          TableName: tableName,
          Item: {
            roomKey: { S: key },
            revision: { N: String(nextRevision) },
            roomJson: { S: json },
          },
          ...(expectedRevision === null ? {
            ConditionExpression: 'attribute_not_exists(#key)',
            ExpressionAttributeNames: { '#key': 'roomKey' },
          } : {
            ConditionExpression: '#revision = :expected',
            ExpressionAttributeNames: { '#revision': 'revision' },
            ExpressionAttributeValues: { ':expected': { N: String(expectedRevision) } },
          }),
        });
        return true;
      } catch (error) {
        // A timeout, throttle or transport failure is not proof that no write landed.
        if (error?.name === 'ConditionalCheckFailedException') return false;
        throw error;
      }
    },
  };
}

module.exports = { createDynamoStore };
