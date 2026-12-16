import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { bundleGuest } from '../bundle.mjs';
import { guestOriginTemplate } from '../guest-origin.mjs';
import { template as previewTemplate } from '../../preview/build.mjs';

const origin = 'https://game.example.test';
const build = 'a'.repeat(40);
const publicFiles = ['index.html', 'style.css', 'client.mjs', 'input.mjs', 'scene.mjs', 'transport.mjs'];
const event = (rawPath, method = 'GET', extra) => ({
  version: '2.0', rawPath, headers: {},
  requestContext: { http: { method } }, ...extra,
});

test('guest origin preserves mapped URL identity and the invoke restrictions of the preview', t => {
  const assetDir = mkdtempSync(join(tmpdir(), 'lantern-template-'));
  t.after(() => rmSync(assetDir, { recursive: true, force: true }));
  for (const name of publicFiles) writeFileSync(join(assetDir, name), name);
  const common = { build, name: 'owned-game', role: 'arn:aws:iam::000000000000:role/owned-runtime',
    tags: { 'factory:project-id': 'test' } };
  const preview = previewTemplate(common);
  const guest = guestOriginTemplate({ ...common, assetDir, canonicalOrigin: origin, tableName: 'owned-lantern-world-game' });
  assert.deepEqual(Object.keys(preview.Resources), Object.keys(guest.Resources));
  for (const name of ['PreviewLogs', 'PublicUrl', 'AllowPublicUrl', 'AllowViaUrlOnly']) {
    assert.deepEqual(guest.Resources[name], preview.Resources[name]);
  }
  assert.deepEqual(guest.Outputs, preview.Outputs);
  assert.equal(guest.Resources.Page.Properties.FunctionName, preview.Resources.Page.Properties.FunctionName);
  assert.equal(guest.Resources.Page.Properties.Timeout, 8);
  assert.equal(guest.Resources.Page.Properties.ReservedConcurrentExecutions, 8);
  assert.deepEqual(guest.Resources.Page.Properties.Environment.Variables, {
    LANTERN_PLAY_ORIGIN: origin, LANTERN_WORLD_TABLE: 'owned-lantern-world-game',
  });
  assert.ok(Buffer.byteLength(JSON.stringify(guest)) < 51_200);
});

test('single-file guest artifact serves the exact build and wires the real world to DynamoDB', async t => {
  const assetDir = mkdtempSync(join(tmpdir(), 'lantern-bundle-'));
  t.after(() => rmSync(assetDir, { recursive: true, force: true }));
  for (const name of [...publicFiles, 'game.js', 'local-only.txt']) {
    writeFileSync(join(assetDir, name), `fixture:${name}`);
  }
  const artifact = bundleGuest({ build, assetDir });
  assert.equal(bundleGuest({ build, assetDir }), artifact, 'deterministic artifact');
  assert.throws(() => bundleGuest({ build: 'short', assetDir }), /full Git SHA/);
  const exports = {};
  const nodeRequire = createRequire(import.meta.url);
  const tableName = 'lantern-test';
  let item;
  const calls = [];
  class GetItemCommand { constructor(input) { this.input = input; } }
  class PutItemCommand { constructor(input) { this.input = input; } }
  class DynamoDBClient {
    async send(command) {
      assert.equal(command.input.TableName, tableName);
      calls.push(command.constructor.name);
      if (command instanceof GetItemCommand) {
        assert.equal(command.input.ConsistentRead, true);
        assert.equal(command.input.Key.roomKey.S, 'lantern-relay-v1');
        return item ? { Item: item } : {};
      }
      assert.equal(command.input.Item.roomKey.S, 'lantern-relay-v1');
      assert.equal(command.input.ConditionExpression, 'attribute_not_exists(#key)');
      item = command.input.Item;
      return {};
    }
  }
  const globals = {
    exports, require: id => id === '@aws-sdk/client-dynamodb'
      ? { DynamoDBClient, GetItemCommand, PutItemCommand } : nodeRequire(id),
    Buffer, URL, URLSearchParams, AbortController, setTimeout, clearTimeout,
  };
  assert.throws(() => runInNewContext(artifact, { ...globals, process: { env: {} } }), /table name/);
  runInNewContext(artifact, {
    ...globals, process: { env: { LANTERN_PLAY_ORIGIN: origin, LANTERN_WORLD_TABLE: tableName } },
  });
  const { handler } = exports;
  assert.deepEqual(JSON.parse((await handler(event('/healthz'))).body), { status: 'ok', mode: 'shared-guest', build });
  for (const name of publicFiles) {
    const path = name === 'index.html' ? '/' : `/${name}`;
    const response = await handler(event(path));
    assert.equal(response.body, `fixture:${name}`);
    if (name.endsWith('.mjs')) assert.equal(response.headers['content-type'], 'text/javascript; charset=utf-8');
    assert.equal(response.headers['cache-control'], 'private, no-store');
    assert.equal(response.headers['x-game-build'], build);
    assert.equal((await handler(event(path, 'HEAD'))).body, '');
  }
  for (const path of ['/account', '/auth/callback', '/game.js', '/local-only.txt']) {
    assert.equal((await handler(event(path))).statusCode, 404);
  }
  assert.equal((await handler(event('/api/play/join', 'POST'))).statusCode, 403);
  assert.deepEqual(calls, []);
  const joinResponse = await handler(event('/api/play/join', 'POST', { headers: { origin } }));
  assert.equal(joinResponse.statusCode, 200);
  assert.match(joinResponse.cookies[0], /Secure; HttpOnly; SameSite=/);
  assert.deepEqual(calls, ['GetItemCommand', 'PutItemCommand']);
});

test('Stormglass guest artifact selects its own room key and only serves the guest API', async t => {
  const assetDir = mkdtempSync(join(tmpdir(), 'stormglass-bundle-'));
  t.after(() => rmSync(assetDir, { recursive: true, force: true }));
  for (const name of publicFiles) writeFileSync(join(assetDir, name), `fixture:${name}`);
  assert.throws(() => bundleGuest({ build, assetDir, game: 'invalid' }), /Expected lantern-relay or stormglass/);
  const artifact = bundleGuest({ build, assetDir, game: 'stormglass' });
  const exports = {};
  const nodeRequire = createRequire(import.meta.url);
  const tableName = 'owned-world-test';
  let item;
  const calls = [];
  class GetItemCommand { constructor(input) { this.input = input; } }
  class PutItemCommand { constructor(input) { this.input = input; } }
  class DynamoDBClient {
    async send(command) {
      const input = command.input;
      assert.equal(input.TableName, tableName);
      calls.push(command.constructor.name);
      if (command instanceof GetItemCommand) {
        assert.equal(input.ConsistentRead, true);
        assert.equal(input.Key.roomKey.S, 'stormglass-v1');
        return item ? { Item: item } : {};
      }
      assert.equal(input.Item.roomKey.S, 'stormglass-v1');
      assert.equal(input.ConditionExpression, item ? '#revision = :expected' : 'attribute_not_exists(#key)');
      if (item) assert.equal(input.ExpressionAttributeValues[':expected'].N, item.revision.N);
      item = input.Item;
      assert.equal(JSON.parse(item.roomJson.S).schema, 2);
      return {};
    }
  }
  runInNewContext(artifact, {
    exports, require: id => id === '@aws-sdk/client-dynamodb'
      ? { DynamoDBClient, GetItemCommand, PutItemCommand } : nodeRequire(id),
    Buffer, URL, URLSearchParams, AbortController, setTimeout, clearTimeout,
    process: { env: { LANTERN_PLAY_ORIGIN: origin, LANTERN_WORLD_TABLE: tableName } },
  });
  const { handler } = exports;
  assert.deepEqual(JSON.parse((await handler(event('/healthz'))).body), {
    status: 'ok', mode: 'shared-guest', build, world: 'stormglass',
  });
  for (const path of ['/account', '/auth/callback', '/game.js']) {
    assert.equal((await handler(event(path))).statusCode, 404);
  }
  assert.deepEqual(calls, []);
  const joined = await handler(event('/api/play/join', 'POST', { headers: { origin } }));
  assert.equal(joined.statusCode, 200);
  const state = await handler(event('/api/play/state', 'GET', { cookies: [joined.cookies[0].split(';')[0]] }));
  assert.equal(state.statusCode, 200);
  const snapshot = JSON.parse(state.body);
  assert.deepEqual(snapshot.self.personalSpark, { x: 300, y: 239, radius: 31 });
  assert.equal(snapshot.self.id, JSON.parse(joined.body).self.id);
  assert.deepEqual(calls, ['GetItemCommand', 'PutItemCommand', 'GetItemCommand', 'PutItemCommand']);
});
