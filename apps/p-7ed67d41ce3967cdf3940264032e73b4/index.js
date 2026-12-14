'use strict';

const { readFile } = require('node:fs/promises');
const { join } = require('node:path');
const { createApi } = require('./lib/api');

// Map public URLs explicitly: request paths are never used as filesystem paths.
const assets = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/index.html', ['index.html', 'text/html; charset=utf-8']],
  ['/conflicts.js', ['conflicts.js', 'text/javascript; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
]);

const text = (statusCode, body, headers = {}) => ({
  statusCode,
  headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', ...headers },
  body,
});

function createHandler({ release, sessions, readAsset = name => readFile(join(__dirname, 'public', name), 'utf8') }) {
  const routeApi = createApi({ release, sessions });
  return async function handle(event) {
    const apiResponse = routeApi(event);
    if (apiResponse) return apiResponse;

    const method = event.requestContext?.http?.method;
    const asset = assets.get(event.rawPath);
    if (!asset) return text(404, method === 'HEAD' ? '' : 'Not found.');
    if (method !== 'GET' && method !== 'HEAD') return text(405, 'Method not allowed.', { allow: 'GET, HEAD' });
    const [name, contentType] = asset;
    const body = await readAsset(name);
    return {
      statusCode: 200,
      headers: {
        'content-type': contentType,
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      },
      body: method === 'HEAD' ? '' : body,
    };
  };
}

let handler;
exports.handler = async event => {
  if (!handler) {
    const { sessions } = require('./program.json');
    handler = createHandler({ release: process.env.RELEASE_SHA || 'local', sessions });
  }
  return handler(event);
};
exports.createHandler = createHandler;
