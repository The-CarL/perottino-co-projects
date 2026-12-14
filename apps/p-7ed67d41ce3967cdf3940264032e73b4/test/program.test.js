'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { handler } = require('../index');

const release = '0123456789abcdef0123456789abcdef01234567';
process.env.RELEASE_SHA = release;
const request = (method, rawPath, input) => handler({
  rawPath, requestContext: { http: { method } },
  body: input === undefined ? undefined : JSON.stringify(input),
});

async function plan(ids, settings = { walk: false }) {
  const response = await request('POST', '/api/plan', { ids, budget: 50, ...settings });
  assert.equal(response.statusCode, 200);
  return JSON.parse(response.body);
}

test('serves the handoff program with stable IDs and a release SHA', async () => {
  const response = await request('GET', '/api/program');
  assert.equal(response.statusCode, 200);
  const data = JSON.parse(response.body);
  assert.equal(data.release, release);
  assert.deepEqual(data.sessions.map(s => s.id), [
    'stamp-lab', 'ink-mix', 'pocket-radio', 'sound-map', 'fold-joint', 'patch-denim',
    'zine-swap', 'desk-synth', 'paper-relief', 'stool-jig', 'light-score', 'repair-clinic',
  ]);
  assert.equal(new Set(data.sessions.map(s => s.venue)).size, 3);
  assert.equal(new Set(data.sessions.map(s => s.theme)).size, 3);
  for (const session of data.sessions) {
    assert.deepEqual(Object.keys(session).sort(), ['end', 'id', 'price', 'start', 'theme', 'title', 'venue']);
    for (const time of [session.start, session.end]) assert.match(time, /^([01]\d|2[0-3]):[0-5]\d$/);
    assert.ok(session.start < session.end);
    assert.ok(Number.isSafeInteger(session.price) && session.price >= 0);
  }
});

for (const [label, ids] of [
  ['first overlap', ['ink-mix', 'pocket-radio']],
  ['second overlap', ['patch-denim', 'zine-swap']],
]) {
  test(`reports ${label} in the actual program`, async () => {
    assert.deepEqual((await plan(ids)).conflicts, [{ ids, type: 'overlap' }]);
  });
}

for (const [label, ids] of [
  ['same-venue adjacency', ['stamp-lab', 'ink-mix']],
  ['cross-venue adjacency in the morning', ['ink-mix', 'sound-map']],
  ['cross-venue adjacency in the afternoon', ['desk-synth', 'paper-relief']],
  ['10-minute cross-venue gap', ['ink-mix', 'fold-joint']],
  ['15-minute cross-venue gap', ['zine-swap', 'desk-synth']],
]) {
  test(`allows ${label} in the actual program`, async () => {
    assert.deepEqual((await plan(ids)).conflicts, []);
  });
}

for (const [label, ids, expected] of [
  ['same-venue adjacency', ['stamp-lab', 'ink-mix'], []],
  ['cross-venue adjacency', ['ink-mix', 'sound-map'], [{ ids: ['ink-mix', 'sound-map'], type: 'walking', gapMinutes: 0 }]],
  ['10-minute cross-venue gap in reverse selection order', ['fold-joint', 'ink-mix'], [{ ids: ['ink-mix', 'fold-joint'], type: 'walking', gapMinutes: 10 }]],
  ['15-minute cross-venue gap', ['zine-swap', 'desk-synth'], []],
  ['overlap', ['ink-mix', 'pocket-radio'], [{ ids: ['ink-mix', 'pocket-radio'], type: 'overlap' }]],
]) {
  test(`POST /api/plan handles ${label} with omitted, false, and true walk`, async () => {
    const off = await plan(ids);
    assert.deepEqual(await plan(ids, {}), off);
    assert.deepEqual(await plan(ids, { walk: true }), { ...off, conflicts: expected });
  });
}

test('scores the real free, exact-budget, and over-budget itineraries', async () => {
  const exact = ['stamp-lab', 'desk-synth', 'paper-relief'];
  assert.deepEqual(await plan(['stamp-lab']), { total: 0, remaining: 50, conflicts: [] });
  assert.deepEqual(await plan(exact), { total: 50, remaining: 0, conflicts: [] });
  assert.deepEqual(await plan([...exact, 'light-score']), { total: 70, remaining: -20, conflicts: [] });
});

test('serves the real HTML, stylesheet and browser script from the packaged asset paths', async () => {
  for (const [path, contentType, marker] of [
    ['/', 'text/html', /Field<br>Day/],
    ['/styles.css', 'text/css', /\.poster h1/],
    ['/conflicts.js', 'text/javascript', /function findConflicts/],
    ['/app.js', 'text/javascript', /fetch\('\/api\/plan'/],
  ]) {
    const response = await request('GET', path);
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers['content-type'], `${contentType}; charset=utf-8`);
    assert.match(response.body, marker);
  }
});
