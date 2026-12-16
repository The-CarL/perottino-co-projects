'use strict';
const { GetItemCommand, PutItemCommand, UpdateItemCommand } = require('@aws-sdk/client-dynamodb');

function authStore(db, table, admit) {
  const target = id => ({ TableName: table, Key: { pk: { S: id } } });
  const conditional = error => error.name === 'ConditionalCheckFailedException';
  const payload = item => item?.payload?.S ? JSON.parse(item.payload.S) : null;
  return {
    admit,
    async create(id, value, state) {
      try {
        await db.send(new PutItemCommand({ TableName: table, Item: { ...target(id).Key,
          payload: { S: JSON.stringify(value) }, expires: { N: String(value.expires) },
          ...(state ? { loginState: { S: state } } : {}) }, ConditionExpression: 'attribute_not_exists(pk)' }));
        return true;
      } catch (error) { if (conditional(error)) return false; throw error; }
    },
    async consume(id, state, time) {
      try {
        const result = await db.send(new UpdateItemCommand({ ...target(id), ReturnValues: 'ALL_OLD',
          UpdateExpression: 'REMOVE payload, loginState',
          ConditionExpression: 'loginState = :state AND expires > :now AND attribute_exists(payload)',
          ExpressionAttributeValues: { ':state': { S: state }, ':now': { N: String(time) } } }));
        return payload(result.Attributes);
      } catch (error) { if (conditional(error)) return null; throw error; }
    },
    async read(id) {
      const result = await db.send(new GetItemCommand({ ...target(id), ConsistentRead: true }));
      return payload(result.Item);
    },
    async revoke(id) {
      try {
        await db.send(new UpdateItemCommand({ ...target(id), UpdateExpression: 'REMOVE payload, loginState',
          ConditionExpression: 'attribute_exists(payload)' }));
      } catch (error) { if (!conditional(error)) throw error; }
    },
  };
}
module.exports = { authStore };
