import { randomUUID } from 'node:crypto';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DynamoDBDocumentClient, GetCommand, PutCommand, DeleteCommand, UpdateCommand, TransactWriteCommand,
} from '@aws-sdk/lib-dynamodb';
import { nextProgression, STAT_KEYS } from './profile.js';

const configKey = 'config#game';
const worldKey = 'checkpoint#world';
const RECEIPT_SECONDS = 24 * 60 * 60;
const validOperationId = id => typeof id === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export function createStore(table, client = DynamoDBDocumentClient.from(new DynamoDBClient({ maxAttempts: 3 }))) {
  const send = command => client.send(command, { abortSignal: AbortSignal.timeout(5000) });
  const get = async pk => (await send(new GetCommand({ TableName: table, Key: { pk }, ConsistentRead: true }))).Item;
  const put = (pk, item) => send(new PutCommand({ TableName: table, Item: { ...item, pk } }));
  const remove = async pk => (await send(new DeleteCommand({ TableName: table, Key: { pk }, ReturnValues: 'ALL_OLD' }))).Attributes;

  async function updateProfile(pk, patch) {
    const entries = Object.entries(patch);
    const fields = Object.fromEntries(entries.map(([key], i) => [`#p${i}`, key]));
    const values = Object.fromEntries(entries.map(([, value], i) => [`:p${i}`, value]));
    const expression = entries.map((_, i) => `#p${i} = :p${i}`).join(', ');
    return (await send(new UpdateCommand({
      TableName: table, Key: { pk }, UpdateExpression: `SET ${expression}`,
      ExpressionAttributeNames: fields, ExpressionAttributeValues: values, ReturnValues: 'ALL_NEW',
    }))).Attributes;
  }

  async function record(pk, delta, opId) {
    if (opId !== undefined && !validOperationId(opId)) throw new Error('Invalid progression operation ID');
    if (STAT_KEYS.every(key => !Number.isSafeInteger(delta?.[key]) || delta[key] <= 0)) return;
    const receipt = opId === undefined ? null : `progression-op#${pk}#${opId.toLowerCase()}`;
    const ttl = Math.floor(Date.now() / 1000) + RECEIPT_SECONDS;
    // Different writers can record the same pilot concurrently. CAS only the
    // progression version so edits to paint, preferences, etc. are independent.
    for (let attempt = 0; attempt < 10; attempt++) {
      const item = await get(pk);
      const rev = item?.progressionRev;
      const progression = nextProgression(item?.progression, delta);
      const values = { ':stats': progression, ':next': (rev ?? 0) + 1 };
      if (rev !== undefined) values[':prior'] = rev;
      try {
        // The token deduplicates SDK transport retries of this CAS attempt.
        // The receipt atomically deduplicates caller retries across CAS
        // attempts, connections, and task replacements for at least 24 hours.
        const changes = [{ Update: {
          TableName: table, Key: { pk }, UpdateExpression: 'SET progression = :stats, progressionRev = :next',
          ConditionExpression: rev === undefined ? 'attribute_not_exists(progressionRev)' : 'progressionRev = :prior',
          ExpressionAttributeValues: values,
        } }];
        if (receipt) changes.push({ Put: {
          TableName: table, Item: { pk: receipt, ttl }, ConditionExpression: 'attribute_not_exists(pk)',
        } });
        await send(new TransactWriteCommand({
          ClientRequestToken: randomUUID(), TransactItems: changes,
        }));
        return;
      } catch (error) {
        if (error.name !== 'TransactionCanceledException') throw error;
        if (receipt && error.CancellationReasons?.[1]?.Code === 'ConditionalCheckFailed') return;
        if (!error.CancellationReasons?.length ||
            error.CancellationReasons.some(({ Code }) => !['ConditionalCheckFailed', 'TransactionConflict', 'None'].includes(Code)) ||
            !error.CancellationReasons.some(({ Code }) => Code === 'ConditionalCheckFailed' || Code === 'TransactionConflict')) throw error;
        await sleep(Math.min(100, 4 * 2 ** attempt) * (0.5 + Math.random()));
      }
    }
    throw new Error('Could not record profile progression under contention');
  }

  return {
    get, put, remove, updateProfile, record,
    async loadConfig() { return (await get(configKey))?.value ?? null; },
    async saveConfig(value) { await put(configKey, { value }); },
    async loadWorld() {
      const row = await get(worldKey);
      return typeof row?.json === 'string' ? JSON.parse(row.json) : null;
    },
    async saveWorld(checkpoint) {
      const json = JSON.stringify(checkpoint);
      if (typeof json !== 'string' || Buffer.byteLength(json) > 300 * 1024) {
        throw new Error('Anonymous world checkpoint exceeds its storage limit');
      }
      await put(worldKey, { json });
    },
  };
}
