import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, TransactWriteCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';

export class StorageRace extends Error {}

function conditions(condition = {}) {
  const names = { '#pk': 'pk' };
  if (condition.absent) return { ConditionExpression: 'attribute_not_exists(#pk)', ExpressionAttributeNames: names };
  const terms = ['attribute_exists(#pk)'];
  const values = {};
  for (const [field, op, value] of [
    ['version', '=', condition.version], ['playerId', '=', condition.playerId],
    ['authEpoch', '=', condition.authEpoch], ['expiresAt', '>', condition.expiresAfter],
  ]) {
    if (value === undefined) continue;
    names[`#${field}`] = field;
    values[`:${field}`] = value;
    terms.push(`#${field} ${op} :${field}`);
  }
  return { ConditionExpression: terms.join(' AND '), ExpressionAttributeNames: names, ...(Object.keys(values).length ? { ExpressionAttributeValues: values } : {}) };
}

export function createDynamoStore(table, region) {
  if (!table) throw new Error('IRON_DDB_TABLE is required');
  const doc = DynamoDBDocumentClient.from(new DynamoDBClient({ region, maxAttempts: 2 }), { marshallOptions: { removeUndefinedValues: true } });
  const send = (command, ms = 4500) => doc.send(command, { abortSignal: AbortSignal.timeout(ms) });
  return {
    async get(pk) {
      const { Item } = await send(new GetCommand({ TableName: table, Key: { pk }, ConsistentRead: true }), 2250);
      return Item ?? null;
    },
    async transact(operations) {
      const TransactItems = operations.map(({ action, row, pk, condition }) => {
        const conditionArgs = conditions(condition);
        if (action === 'put') return { Put: { TableName: table, Item: row, ...conditionArgs } };
        if (action === 'delete') return { Delete: { TableName: table, Key: { pk }, ...conditionArgs } };
        if (action === 'check') return { ConditionCheck: { TableName: table, Key: { pk }, ...conditionArgs } };
        throw new TypeError('Unsupported transaction operation');
      });
      try {
        await send(new TransactWriteCommand({ TransactItems }));
      } catch (err) {
        if (err.name === 'TransactionConflictException' || (err.name === 'TransactionCanceledException'
          && (!err.CancellationReasons?.length || err.CancellationReasons.every(({ Code }) => ['None', 'ConditionalCheckFailed', 'TransactionConflict'].includes(Code))))) {
          throw new StorageRace();
        }
        throw err;
      }
    },
    async takeLimit(pk, limit, expiresAt) {
      try {
        await send(new UpdateCommand({ TableName: table, Key: { pk },
          UpdateExpression: 'SET #expires = if_not_exists(#expires, :expiry) ADD #calls :one',
          ConditionExpression: 'attribute_not_exists(#calls) OR #calls < :limit',
          ExpressionAttributeNames: { '#expires': 'expiresAt', '#calls': 'calls' },
          ExpressionAttributeValues: { ':expiry': expiresAt, ':one': 1, ':limit': limit },
        }));
        return true;
      } catch (err) {
        if (err.name === 'ConditionalCheckFailedException') return false;
        throw err;
      }
    },
  };
}
