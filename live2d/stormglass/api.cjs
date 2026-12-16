'use strict';

const { createPlayHandler } = require('../world/api.cjs');
const world = require('./world.cjs');

const ROOM_KEY = 'stormglass-v1';

function createStormglassHandler(options) {
  return createPlayHandler({ ...options, world });
}

module.exports = { ROOM_KEY, createStormglassHandler };
