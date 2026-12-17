// Opt-in cloud check. Uses only random QA-prefixed rows in the recorded table.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { DynamoDBClient, DescribeTableCommand, ListTagsOfResourceCommand } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, DeleteCommand } from '@aws-sdk/lib-dynamodb';
import { createStore } from '../server/identity/store.js';
import { createOAuth, digest, secret } from '../server/identity/oauth.js';
import { ORIGIN, PRODUCT_ID } from '../server/identity/product.js';
import { presentProfile } from '../server/identity/profile.js';

const recordPath = process.env.FLUX_IDENTITY_LIVE_RECORD;

test('live tagged DynamoDB persists independent edits, concurrent progression, session deletion and world/config', { skip: !recordPath }, async () => {
  const record = JSON.parse(readFileSync(recordPath, 'utf8'));
  const { tableArn, tableName, tags } = record;
  assert.equal(record.id, PRODUCT_ID);
  assert.equal(record.origin, ORIGIN);
  assert.equal(record.region, process.env.AWS_REGION);
  assert.equal(tableName, `${process.env.PEROTTINO_PROJECT_AWS_PREFIX}flux-identity`);
  const ddb = new DynamoDBClient({ region: record.region, maxAttempts: 3 });
  const { Table } = await ddb.send(new DescribeTableCommand({ TableName: tableName }));
  assert.equal(Table.TableArn, tableArn);
  assert.equal(Table.TableStatus, 'ACTIVE');
  const ownership = JSON.parse(process.env.PEROTTINO_PROJECT_AWS_TAGS || 'null');
  assert.ok(ownership?.['factory:project-id']);
  const actual = Object.fromEntries((await ddb.send(new ListTagsOfResourceCommand({ ResourceArn: tableArn }))).Tags.map(t => [t.Key, t.Value]));
  for (const [k, v] of Object.entries({ ...tags, ...ownership })) assert.equal(actual[k], v);

  const touched = new Set();
  const prefix = `qa#${secret()}#`;
  const client = DynamoDBDocumentClient.from(ddb);
  const key = item => {
    item.pk = prefix + item.pk;
    touched.add(item.pk);
  };
  function instance() {
    return createStore(tableName, { send(command, opts) {
      if (command.input.Item) key(command.input.Item);
      else if (command.input.Key) key(command.input.Key);
      else if (command.input.TransactItems) command.input.TransactItems.forEach(({ Update, Put }) => key(Update ? Update.Key : Put.Item));
      else throw new Error('Unexpected DynamoDB test command');
      return client.send(command, opts);
    } });
  }
  try {
    const a = instance(), b = instance();
    const pa = digest('pilot-a'), pb = digest('pilot-b');
    const x = `profile#${pa}`, y = `profile#${pb}`;
    const ids = Array.from({ length: 8 }, () => randomUUID());
    await Promise.all([
      a.updateProfile(x, { name: 'Testrider', preferences: { sound: false, shake: true } }),
      b.updateProfile(x, { color: '#db87ff' }),
      b.updateProfile(y, { name: 'Testguest' }),
      ...ids.map((id, i) => (i % 2 ? a : b).record(x, { kills: 2, deaths: 1, bestStreak: i, seconds: 90 }, id)),
    ]);
    const c = instance();
    await Promise.all(ids.map((id, i) => (i % 2 ? a : c).record(x, { kills: 2, deaths: 1, bestStreak: i, seconds: 90 }, id)));
    assert.deepEqual(presentProfile(await c.get(x), pa), {
      name: 'Testrider', color: '#db87ff', preferences: { sound: false, shake: true },
      progression: { kills: 16, deaths: 8, bestStreak: 7, seconds: 720 },
      achievements: ['first-tag', 'ten-tags', 'hot-streak', 'canyon-regular'],
    });
    // Same op ID on a different profile must not be treated as a duplicate.
    await a.record(y, { deaths: 1 }, ids[0]);
    assert.equal(presentProfile(await c.get(y), pb).progression.deaths, 1);
    assert.equal(presentProfile(await c.get(y), pb).progression.kills, 0);
    const simultaneous = randomUUID();
    await Promise.all([a, b, c].map(store => store.record(y, { deaths: 1 }, simultaneous)));
    assert.equal(presentProfile(await c.get(y), pb).progression.deaths, 2);
    const ephemeral = `session#${digest(secret())}`;
    await a.put(ephemeral, { sub: pa, ttl: Math.floor(Date.now() / 1000) + 60 });
    const consumers = await Promise.all([a.remove(ephemeral), b.remove(ephemeral)]);
    assert.equal(consumers.filter(Boolean).length, 1);
    assert.equal(await c.get(ephemeral), undefined);
    const config = { botCount: 4, speed: 100 };
    const world = { time: 442, bots: [{ x: 1, y: 50, health: 32 }] };
    await Promise.all([a.saveConfig(config), b.saveWorld(world)]);
    assert.deepEqual(await instance().loadConfig(), config);
    assert.deepEqual(await instance().loadWorld(), world);
    await assert.rejects(a.saveWorld({ bots: 'q'.repeat(310 * 1024) }), /storage limit/);
    assert.deepEqual(await instance().loadWorld(), world);
  } finally {
    await Promise.all([...touched].map(pk => client.send(new DeleteCommand({ TableName: tableName, Key: { pk } }))));
    ddb.destroy();
  }
});

test('live Cognito pinned client exposes hosted sign-in, signup, recovery and exact logout return', { skip: !process.env.FLUX_LIVE_COGNITO }, async () => {
  const { customerAuth: auth } = JSON.parse(readFileSync(new URL('../identity-ops/product-output.json', import.meta.url)));
  const oauth = createOAuth(auth);
  for (const [action, pathname, title] of [
    ['login', '/login', 'Sign-in'], ['signup', '/signup', 'Sign up'], ['recovery', '/forgotPassword', 'Forgot your password?'],
  ]) {
    const url = oauth.start(action, { state: secret(), nonce: secret(), verifier: secret() });
    const response = await fetch(url, { signal: AbortSignal.timeout(8000) });
    assert.equal(response.status, 200);
    assert.equal(new URL(response.url).origin, auth.LoginOrigin);
    assert.equal(new URL(response.url).pathname, pathname);
    const page = await response.text();
    assert.ok(page.includes(`<title>${title}</title>`));
    assert.ok(/<form\b/i.test(page));
  }
  const log = await fetch(oauth.logoutUrl(), { signal: AbortSignal.timeout(8000), redirect: 'manual' });
  assert.ok([302, 303].includes(log.status));
  assert.equal(log.headers.get('location'), auth.LogoutUrl);
});
