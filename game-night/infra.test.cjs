'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdtempSync, readFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

const config = {
  ClientId: 'test123', LoginOrigin: 'https://login.example.test', Issuer: 'https://issuer.example.test/pool',
  CallbackUrl: 'https://game.example.test/auth/callback', LogoutUrl: 'https://game.example.test/',
};

for (const auth of [false, true]) {
  test(`generated handler cold-starts and enforces account mode: ${auth ? 'candidate' : 'preview'}`, async t => {
    const directory = mkdtempSync(join(tmpdir(), 'signal-infra-'));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    const build = 'a'.repeat(40);
    execFileSync(process.execPath, ['infra.cjs'], {
      cwd: __dirname,
      env: {
        DEPLOY_OUTPUT_DIR: directory, BUILD: build, DEPLOY_RUN: 'test', DEPLOY_AUTHOR: 'fixture',
        DEPLOY_BRANCH: 'test', DEPLOY_EXPIRES: '2026-12-21T00:00:00Z',
        PEROTTINO_PROJECT_AWS_TAGS: '{"factory:s":"test"}',
        DEPLOY_HOST_AUTH: String(auth), PEROTTINO_PROJECT_CUSTOMER_AUTH: JSON.stringify(config),
      },
    });
    const app = JSON.parse(readFileSync(join(directory, 'signal-stack-template.json'))).Resources.App.Properties;
    assert.equal(Object.hasOwn(app.Environment.Variables, 'CUSTOMER_AUTH'), auth);
    const seen = [];
    class PutItemCommand { constructor(input) { this.input = input; } }
    class UpdateItemCommand {}
    class DynamoDBClient {
      async send(command) { seen.push(command); return {}; }
    }
    const fixtureRequire = name => name === '@aws-sdk/client-dynamodb' ?
      { DynamoDBClient, PutItemCommand, UpdateItemCommand } : require(name);
    const exports = {};
    new Function('exports', 'require', 'process', app.Code.ZipFile)(
      exports, fixtureRequire, { env: { ...app.Environment.Variables, TABLE: 'test' } });
    const request = (rawPath, method = 'GET', extras) => exports.handler({
      rawPath, requestContext: { http: { method } }, ...extras,
    });
    const health = await request('/health');
    assert.equal(health.statusCode, 200);
    assert.equal(JSON.parse(health.body).build, build);
    assert.equal((await request('/auth/session')).statusCode, auth ? 401 : 404);
    const creation = await request('/api/create', 'POST', {
      headers: { origin: 'https://game.example.test', 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Fixture Host', secret: 'a'.repeat(32) }),
    });
    assert.equal(creation.statusCode, auth ? 401 : 200);
    assert.equal(seen.length, auth ? 0 : 2);
  });
}
