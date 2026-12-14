'use strict';

const {DynamoDBClient} = require('@aws-sdk/client-dynamodb');
const {makeDynamoStore} = require('./dynamo');
const {makeRooms} = require('./rooms');
const {page} = require('./ui');

const api = makeRooms({
  store: makeDynamoStore({client: new DynamoDBClient({maxAttempts: 2}), table: process.env.GAME_NIGHT_TABLE}),
  createKey: process.env.GAME_NIGHT_PILOT_KEY,
});

// Both asset and API routes use the same promise-based Lambda response contract.
exports.handler = async event => event.rawPath === '/api/rooms' || event.rawPath.startsWith('/api/rooms/') ? api(event) : page(event, process.env.GAME_NIGHT_BUILD);
