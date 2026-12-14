'use strict';

const html = require('./page');
const client = require('./client');
const key = { pk: { S: 'feasibility' } };

function memoryStore() {
  let players = [];
  return {
    read: async () => players,
    write: async (revision, next) => {
      if (players.length !== revision) return false;
      players = next;
      return true;
    }
  };
}

async function dynamoStore(table) {
  const { DynamoDBClient, GetItemCommand, PutItemCommand } = require('@aws-sdk/client-dynamodb');
  const db = new DynamoDBClient({});
  return {
    async read() {
      const res = await db.send(new GetItemCommand({ TableName: table, Key: key, ConsistentRead: true }));
      return res.Item ? JSON.parse(res.Item.players.S) : [];
    },
    async write(revision, players) {
      try {
        await db.send(new PutItemCommand({
          TableName: table,
          Item: { ...key, revision: { N: String(players.length) }, players: { S: JSON.stringify(players) } },
          ConditionExpression: revision ? '#rev = :prev' : 'attribute_not_exists(pk)',
          ...(revision ? { ExpressionAttributeNames: { '#rev': 'revision' }, ExpressionAttributeValues: { ':prev': { N: String(revision) } } } : {})
        }));
        return true;
      } catch (error) {
        if (error.name === 'ConditionalCheckFailedException') return false;
        throw error;
      }
    }
  };
}

function makeHandler({ store, token, expiresAt, now = Date.now }) {
  if (!/^[a-f0-9]{32}$/.test(token) || !Number.isFinite(expiresAt)) throw new Error('Invalid slice configuration');
  const json = (status, value) => response(status, 'application/json', JSON.stringify(value));
  const fail = (status, error) => json(status, { error });
  const roster = (players) => json(200, { names: players.map(({ name }) => name) });
  return async (event) => {
    const method = event.requestContext.http.method;
    if (now() >= expiresAt) return fail(410, 'This test room has expired.');
    const path = event.rawPath;
    if (path === `/r/${token}` && method === 'GET') return response(200, 'text/html', html);
    if (path === '/client.js' && method === 'GET') return response(200, 'text/javascript', client);
    if (path !== `/r/${token}/roster`) return fail(404, 'Invite not found.');
    try {
      if (method === 'GET') return roster(await store.read());
      if (method !== 'POST') return fail(405, 'Method not supported.');
      if (event.headers?.['content-type'] !== 'application/json') return fail(415, 'Use the join form.');
      if (event.isBase64Encoded || !event.body || event.body.length > 512) return fail(400, 'Invalid join request.');
      let payload;
      try { payload = JSON.parse(event.body); } catch { return fail(400, 'Invalid join request.'); }
      const id = payload?.id;
      const name = typeof payload?.name === 'string' ? payload.name.trim().normalize('NFC') : '';
      if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id) || !name || [...name].length > 24 || /[\p{Cc}\p{Cf}]/u.test(name)) {
        return fail(400, 'Enter a nickname of 1–24 characters without control characters.');
      }
      for (let attempt = 0; attempt < 8; attempt++) {
        const players = await store.read();
        if (players.some((player) => player.id === id)) return roster(players);
        if (players.length >= 6) return fail(409, 'This room is full.');
        const next = [...players, { id, name }];
        if (await store.write(players.length, next)) return roster(next);
      }
      return fail(503, 'Room is busy. Try again.');
    } catch {
      console.error('Roster storage request failed');
      return fail(503, 'Room is temporarily unavailable. Try again.');
    }
  };
}

function response(statusCode, type, body) {
  return { statusCode, headers: {
    'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
    'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
  }, body };
}

let deployed;
exports.handler = async (event) => {
  deployed ??= dynamoStore(process.env.TABLE).then((store) => makeHandler({
    store, token: process.env.ROOM_TOKEN, expiresAt: Number(process.env.EXPIRES_AT)
  }));
  return (await deployed)(event);
};
exports.makeHandler = makeHandler;
exports.memoryStore = memoryStore;
