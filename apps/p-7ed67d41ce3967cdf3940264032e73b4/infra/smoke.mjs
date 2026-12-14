import assert from 'node:assert/strict';

const [origin, sha] = process.argv.slice(2);
assert(origin && /^[0-9a-f]{40}$/.test(sha ?? ''), 'Usage: node infra/smoke.mjs URL FULL_GIT_SHA');
const base = new URL(origin);
assert(['https:', 'http:'].includes(base.protocol), 'Expected an HTTP(S) URL');

async function request(path, type, options) {
  const response = await fetch(new URL(path, base), {
    ...options,
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
  });
  assert.equal(response.status, 200, `${path}: HTTP ${response.status}`);
  assert(response.headers.get('content-type')?.includes(type), `${path}: expected ${type}`);
  return response;
}

const home = await request('/', 'text/html');
assert.match(await home.text(), /Field(?:\s|<br\s*\/?\s*>)+Day/i);
await request('/styles.css', 'text/css');
await request('/app.js', 'text/javascript');
const program = await (await request('/api/program', 'application/json')).json();
assert.equal(program.release, sha, 'Public URL serves a different release');
assert(Array.isArray(program.sessions) && program.sessions.length >= 12);
async function plan(ids) {
  return (await request('/api/plan', 'application/json', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ids, budget: 50, walk: false }),
  })).json();
}
assert.deepEqual(await plan([]), { total: 0, remaining: 50, conflicts: [] });
const exact = ['stamp-lab', 'desk-synth', 'paper-relief'];
assert.deepEqual(await plan(exact), { total: 50, remaining: 0, conflicts: [] });
assert.deepEqual(await plan([...exact, 'light-score']), { total: 70, remaining: -20, conflicts: [] });
const overlap = ['ink-mix', 'pocket-radio'];
assert.deepEqual((await plan(overlap)).conflicts, [{ ids: overlap, type: 'overlap' }]);
console.log(`Smoke checks passed for ${sha}: homepage, assets, program, budget and overlap.`);
