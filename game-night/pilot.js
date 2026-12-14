'use strict';

const {DynamoDBClient} = require('@aws-sdk/client-dynamodb');
const {makeDynamoStore} = require('./dynamo');
const {makeRooms} = require('./rooms');
const probe = require('./index');

const api = makeRooms({
  store: makeDynamoStore({client: new DynamoDBClient({maxAttempts: 2}), table: process.env.GAME_NIGHT_TABLE}),
  createKey: process.env.GAME_NIGHT_PILOT_KEY,
});

exports.handler = event => event.rawPath === '/api/rooms' || event.rawPath.startsWith('/api/rooms/') ? api(event) : probe.handler(event);
