'use strict';
const { DynamoDBClient, GetItemCommand, PutItemCommand, UpdateItemCommand, TransactWriteItemsCommand } = require('@aws-sdk/client-dynamodb');
const db = new DynamoDBClient({ maxAttempts: 2 });
const base = () => ({ TableName: process.env.TABLE });
const key = id => ({ pk: { S: id } });
const conditional = e => e.name === 'ConditionalCheckFailedException';
const putParams = (room, rev) => ({ ...base(), Item: { ...key(room.id), room: { S: JSON.stringify(room) },
  revision: { N: String(room.rev) }, ...(room.expires == null ? {} : { expires: { N: String(room.expires) } }) },
  ...(rev == null ? { ConditionExpression: 'attribute_not_exists(pk)' } :
    { ConditionExpression: 'revision = :rev', ExpressionAttributeValues: { ':rev': { N: String(rev) } } }) });
const store = {
  async get(id) {
    const { Item } = await db.send(new GetItemCommand({ ...base(), Key: key(id), ConsistentRead: true }));
    return Item && JSON.parse(Item.room.S);
  },
  async put(room, rev) {
    try {
      await db.send(new PutItemCommand(putParams(room, rev)));
      return true;
    } catch (e) { if (conditional(e)) return false; throw e; }
  },
  async complete(room, roomRev, history, historyRev) {
    try {
      await db.send(new TransactWriteItemsCommand({ TransactItems: [
        { Put: putParams(room, roomRev) }, { Put: putParams(history, historyRev) },
      ] }));
      return true;
    } catch (e) {
      const codes = e.CancellationReasons?.map(reason => reason.Code).filter(code => code && code !== 'None');
      if (e.name === 'TransactionCanceledException' && codes?.length &&
        codes.every(code => ['ConditionalCheckFailed', 'TransactionConflict'].includes(code))) return false;
      throw e;
    }
  },
  async admit(op, time, limit) {
    const bucket = Math.floor(time/60);
    try {
      await db.send(new UpdateItemCommand({ ...base(), Key: key(`limit#${op}#${bucket}`),
        UpdateExpression: 'SET expires = :exp ADD used :one',
        ConditionExpression: 'attribute_not_exists(used) OR used < :max',
        ExpressionAttributeValues: { ':exp': { N: String((bucket+3)*60) }, ':one': { N: '1' }, ':max': { N: String(limit) } } }));
      return true;
    } catch (e) { if (conditional(e)) return false; throw e; }
  },
};
const authConfig = process.env.CUSTOMER_AUTH ? (() => {
  const { readAuthConfig } = loadAuth('./auth-flow.cjs');
  return readAuthConfig(JSON.parse(process.env.CUSTOMER_AUTH));
})() : null;
const runAuth = authConfig ? (() => {
  const { authService } = loadAuth('./auth-session.cjs');
  const { authStore } = loadAuth('./auth-store.cjs');
  return authService(authConfig, authStore(db, process.env.TABLE, store.admit));
})() : null;
const run = service(store, undefined, { requireHost: Boolean(runAuth) });
const headers = { 'cache-control':'no-store', 'x-content-type-options':'nosniff', 'referrer-policy':'no-referrer',
  'content-security-policy':"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'" };
const reply = (statusCode, type, body) => ({ statusCode, headers: {...headers, 'content-type':type+'; charset=utf-8'}, body });
const json = (status, data) => reply(status,'application/json',JSON.stringify(data));
exports.handler = async e => {
  const method = e.requestContext?.http?.method;
  if (runAuth && e.rawPath?.startsWith('/auth/')) return runAuth(e);
  const asset = Object.hasOwn(assets,e.rawPath) && assets[e.rawPath];
  if (asset && (method === 'GET' || method === 'HEAD')) {
    const body = authConfig && e.rawPath === '/' ? asset[1].replace('data-enabled="false"', 'data-enabled="true"') : asset[1];
    return reply(200,asset[0],method === 'HEAD' ? '' : body);
  }
  if (e.rawPath === '/health' && method === 'GET') return json(200,{ build: process.env.BUILD, slice:'private-room' });
  const match = /^\/api\/(create|join|state|host-rooms|host-history|start|clue|ballot|reveal|end|replay)$/.exec(e.rawPath);
  if (!match) return json(404,{error:'Not found.'});
  if (!runAuth && !['create', 'join', 'state'].includes(match[1])) return json(404,{error:'Not found.'});
  if (method !== 'POST') return json(405,{error:'POST required.'});
  if (authConfig && e.headers?.origin !== authConfig.appOrigin) return json(403,{error:'Use the game site to access rooms.'});
  if (!e.headers?.['content-type']?.match(/^application\/json(?:\s*;|$)/i)) return json(415,{error:'JSON required.'});
  if (e.isBase64Encoded || !e.body || Buffer.byteLength(e.body) > 1024) return json(400,{error:'Invalid request body.'});
  let input;
  try { input = JSON.parse(e.body); } catch { return json(400,{error:'Invalid JSON.'}); }
  if (!input || typeof input !== 'object' || Array.isArray(input)) return json(400,{error:'Invalid JSON.'});
  try {
    const {status,data} = await run(match[1], input, () => runAuth?.readIdentity(e));
    return json(status,data);
  } catch(e) {
    console.error('room storage operation failed', { operation:match[1], category: e.name });
    return json(503,{error:'Room service unavailable. Try again shortly.'});
  }
};
