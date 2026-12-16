'use strict';

const { createHandler } = require('./dispatch.cjs');
const { createPlayHandler } = require('../world/api.cjs');
const { createDynamoStore } = require('../world/dynamo.cjs');

function createGuestApplication({ canonicalOrigin, assets, store, clock, sleep }) {
  const play = createPlayHandler({ origin: canonicalOrigin, store, clock, sleep });
  return createHandler({ canonicalOrigin, assets, play });
}

// The package entry point supplies its exact-match asset handler. Missing or
// invalid deployment settings fail initialization; there is no memory fallback.
function createDeployedGuestApplication({ assets, environment = process.env }) {
  return createGuestApplication({
    assets,
    canonicalOrigin: environment.LANTERN_PLAY_ORIGIN,
    store: createDynamoStore({ tableName: environment.LANTERN_WORLD_TABLE }),
  });
}

module.exports = { createGuestApplication, createDeployedGuestApplication };
