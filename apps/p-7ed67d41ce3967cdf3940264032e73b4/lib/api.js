'use strict';

const { InvalidPlan, scorePlan } = require('./plan');

const json = (statusCode, payload, headers = {}) => ({
  statusCode,
  headers: {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...headers,
  },
  body: JSON.stringify(payload),
});

// Uses the Lambda Function URL v2 event shape. Return null for non-API paths
// so the entry point can serve the planner and its assets from the same origin.
function createApi({ release, sessions }) {
  const program = sessions.map(({ id, title, venue, theme, start, end, price }) =>
    ({ id, title, venue, theme, start, end, price }));

  return function routeApi(event) {
    const path = event.rawPath;
    if (path !== '/api' && !path?.startsWith('/api/')) return null;
    const method = event.requestContext?.http?.method;
    if (path === '/api/program') {
      if (method !== 'GET') return json(405, { error: 'Method not allowed.' }, { allow: 'GET' });
      return json(200, { release, sessions: program });
    }
    if (path !== '/api/plan') return json(404, { error: 'Not found.' });
    if (method !== 'POST') return json(405, { error: 'Method not allowed.' }, { allow: 'POST' });

    const body = event.body ?? '';
    if (Buffer.byteLength(body) > 32 * 1024) return json(413, { error: 'Plan request is too large.' });
    let input;
    try {
      input = JSON.parse(event.isBase64Encoded ? Buffer.from(body, 'base64').toString('utf8') : body);
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      return json(400, { error: 'Expected a JSON plan.' });
    }
    try {
      return json(200, scorePlan(program, input));
    } catch (error) {
      if (!(error instanceof InvalidPlan)) throw error;
      return json(400, { error: error.message });
    }
  };
}

module.exports = { createApi };
