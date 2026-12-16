'use strict';

const { createHandler } = require('./dispatch.cjs');
const { createPlayHandler } = require('../world/api.cjs');
const { createDynamoStore } = require('../world/dynamo.cjs');

function gameServer(game) {
  if (game === 'lantern-relay') return { create: createPlayHandler };
  if (game === 'stormglass') {
    const { createStormglassHandler, ROOM_KEY } = require('../stormglass/api.cjs');
    return { create: createStormglassHandler, key: ROOM_KEY };
  }
  throw new TypeError('Expected lantern-relay or stormglass game');
}

function createGuestApplication({ canonicalOrigin, assets, store, clock, sleep, game = 'lantern-relay' }) {
  const play = gameServer(game).create({ origin: canonicalOrigin, store, clock, sleep });
  return createHandler({ canonicalOrigin, assets, play });
}

// The package entry point supplies its exact-match asset handler. Missing or
// invalid deployment settings fail initialization; there is no memory fallback.
function createDeployedGuestApplication({ assets, environment = process.env, game = 'lantern-relay' }) {
  return createGuestApplication({
    assets, game,
    canonicalOrigin: environment.LANTERN_PLAY_ORIGIN,
    store: createDynamoStore({ tableName: environment.LANTERN_WORLD_TABLE, key: gameServer(game).key }),
  });
}

module.exports = { createGuestApplication, createDeployedGuestApplication };
