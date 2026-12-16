import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

// Review the runtime graph and public file map explicitly. Don't pack test
// fixtures, source maps, new files by glob, or the disabled account module.
const graph = {
  'guest-app': ['live2d/release/guest-app.cjs', {
    './dispatch.cjs': 'dispatch', '../world/api.cjs': 'api', '../world/dynamo.cjs': 'dynamo',
  }],
  dispatch: ['live2d/release/dispatch.cjs', {}],
  api: ['live2d/world/api.cjs', {
    './world.cjs': 'world', 'node:crypto': 'node:crypto', 'node:timers/promises': 'node:timers/promises',
  }],
  world: ['live2d/world/world.cjs', {}],
  dynamo: ['live2d/world/dynamo.cjs', { '@aws-sdk/client-dynamodb': '@aws-sdk/client-dynamodb' }],
};
const repoBase = new URL('../../', import.meta.url);
const stormglassGraph = {
  'guest-app': [graph['guest-app'][0], { ...graph['guest-app'][1], '../stormglass/api.cjs': 'stormglass-api' }],
  'stormglass-api': ['live2d/stormglass/api.cjs', { '../world/api.cjs': 'api', './world.cjs': 'stormglass-world' }],
  'stormglass-world': ['live2d/stormglass/world.cjs', {}],
};

export const publicAssets = [
  ['/', 'text/html; charset=utf-8', 'index.html'],
  ['/style.css', 'text/css; charset=utf-8', 'style.css'],
  ...['client', 'input', 'scene', 'transport'].map(name =>
    [`/${name}.mjs`, 'text/javascript; charset=utf-8', `${name}.mjs`]),
];

export function bundleGuest({ build, assetDir, readPinnedFile, game = 'lantern-relay' }) {
  if (!/^[a-f0-9]{40}$/.test(build ?? '')) throw new TypeError('Expected full Git SHA');
  if (readPinnedFile !== undefined && (typeof readPinnedFile !== 'function' || assetDir !== undefined)) {
    throw new TypeError('Expected exactly one source: pinned file reader or client asset directory');
  }
  if (!readPinnedFile && !assetDir) throw new TypeError('Expected the shared client asset directory');
  if (!['lantern-relay', 'stormglass'].includes(game)) throw new TypeError('Expected lantern-relay or stormglass game');
  const modules = game === 'stormglass' ? { ...graph, ...stormglassGraph } : graph;
  const defs = Object.entries(modules).map(([key, [source, deps]]) => {
    const body = readPinnedFile
      ? readPinnedFile(source)
      : readFileSync(new URL(source, repoBase), 'utf8');
    return `${JSON.stringify(key)}: [${JSON.stringify(deps)}, function(module, exports, require) {\n${body}\n}]`;
  });
  const assets = publicAssets.map(([path, mime, filename]) =>
    [path, [mime, readPinnedFile
      ? readPinnedFile(`live2d/client/public/${filename}`)
      : readFileSync(resolve(assetDir, filename), 'utf8')]]);
  const compressed = gzipSync(JSON.stringify(assets)).toString('base64');
  return `'use strict';
const definitions = {${defs.join(',\n')}};
const bundled = new Map();
function load(id) {
  if (bundled.has(id)) return bundled.get(id).exports;
  if (!Object.hasOwn(definitions, id)) return require(id);
  const [deps, init] = definitions[id];
  const mod = { exports: {} };
  bundled.set(id, mod);
  try {
    init(mod, mod.exports, specifier => {
      if (!Object.hasOwn(deps, specifier)) throw new Error('Unknown bundle dependency');
      return load(deps[specifier]);
    });
  } catch (error) {
    bundled.delete(id);
    throw error;
  }
  return mod.exports;
}
const build = ${JSON.stringify(build)};
const game = ${JSON.stringify(game)};
const assets = new Map(JSON.parse(require('node:zlib').gunzipSync(
  Buffer.from(${JSON.stringify(compressed)}, 'base64'),
).toString('utf8')));
exports.handler = load('guest-app').createDeployedGuestApplication({
  game,
  assets: async event => {
    const path = event.rawPath;
    if (path === '/healthz') return {
      statusCode: 200,
      headers: { 'content-type': 'application/json; charset=utf-8', 'x-game-build': build },
      body: JSON.stringify({ status: 'ok', mode: 'shared-guest', build,
        ...(game === 'stormglass' ? { world: game } : {}) }),
    };
    if (!assets.has(path)) return {
      statusCode: 404,
      headers: { 'content-type': 'text/plain; charset=utf-8' },
      body: 'Not found\\n',
    };
    const [type, body] = assets.get(path);
    return { statusCode: 200, headers: { 'content-type': type, 'x-game-build': build }, body };
  },
});
`;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [build, assetDir, output, game, ...extra] = process.argv.slice(2);
  if (!output || extra.length) throw new Error('Usage: node bundle.mjs <full-sha> <shared-client-asset-dir> <output.cjs> [stormglass]');
  writeFileSync(output, bundleGuest({ build, assetDir, game }), { flag: 'wx' });
}
