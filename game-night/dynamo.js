'use strict';

const {GetItemCommand, PutItemCommand} = require('@aws-sdk/client-dynamodb');

exports.makeDynamoStore = ({client, table}) => ({
  async read(id) {
    const {Item} = await client.send(new GetItemCommand({
      TableName: table, Key: {id: {S: id}}, ConsistentRead: true,
    }));
    return Item ? JSON.parse(Item.room.S) : null;
  },
  async replace(room, previous) {
    try {
      await client.send(new PutItemCommand({
        TableName: table,
        Item: {id: {S: room.id}, revision: {N: String(room.revision)},
          expiresAt: {N: String(room.expiresAt)}, room: {S: JSON.stringify(room)}},
        ...(previous === null ? {ConditionExpression: 'attribute_not_exists(id)'} : {
          ConditionExpression: 'revision = :previous',
          ExpressionAttributeValues: {':previous': {N: String(previous)}},
        }),
      }));
      return true;
    } catch (error) {
      if (error.name === 'ConditionalCheckFailedException') return false;
      throw error;
    }
  },
});
