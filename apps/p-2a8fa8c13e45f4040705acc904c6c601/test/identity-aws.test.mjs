import assert from 'node:assert/strict';
import test from 'node:test';
import { Readable } from 'node:stream';
import { createDynamoStore } from '../identity/aws.mjs';

test('workload authorization diagnostics report only the denied AWS API operation', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  let fault = 'AccessDeniedException';
  const store = createDynamoStore('fixture-table', {
    region: 'us-east-1', maxAttempts: 1,
    credentials: { accessKeyId: 'fixture-key', secretAccessKey: 'fixture-signing-material' },
    requestHandler: {
      metadata: { handlerProtocol: 'http/1.1' },
      async handle() {
        return { response: { statusCode: 400, headers: {},
          body: Readable.from([Buffer.from(JSON.stringify({ __type: fault, message: 'private diagnostic canary' }))]) } };
      },
    },
  });
  await assert.rejects(store.get('fixture-private-row'), { name: 'AccessDeniedException' });
  await assert.rejects(store.rate('fixture-private-rate', 1, 2), { name: 'AccessDeniedException' });
  await assert.rejects(store.stats('fixture-private-row', { kills: 1 }), { name: 'AccessDeniedException' });
  fault = 'ConditionalCheckFailedException';
  assert.equal(await store.rate('fixture-private-rate', 1, 2), false);
  assert.deepEqual(warn.mock.calls.map(({ arguments: args }) => args), [
    ['[identity] workload access denied: dynamodb:GetItem'],
    ['[identity] workload access denied: dynamodb:UpdateItem'],
    ['[identity] workload access denied: dynamodb:UpdateItem'],
  ]);
});
