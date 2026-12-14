'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const { runInNewContext } = require('node:vm');
const { handler } = require('../index');

// Run the actual browser scripts and Lambda handler with minimal DOM/storage
// doubles. This covers state and request wiring, not rendering or keyboard QA.
const scripts = ['conflicts.js', 'app.js'].map(name => readFileSync(join(__dirname, '..', 'public', name), 'utf8'));
const key = 'field-day-plan-2027';
function openPlanner(storage) {
  const elements = new Map();
  const posts = [];
  const makeElement = () => ({
    text: '', textWrites: 0, value: '', checked: false, children: [], events: {},
    get textContent() { return this.text; },
    set textContent(value) { this.text = value; this.textWrites++; },
    get valueAsNumber() { return this.value === '' ? NaN : Number(this.value); },
    classList: { toggle() {}, remove() {}, add() {} },
    setAttribute() {},
    addEventListener(event, fn) { this.events[event] = fn; },
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; },
  });
  const $ = id => {
    if (!elements.has(id)) elements.set(id, makeElement());
    return elements.get(id);
  };
  const loaded = runInNewContext(scripts.join('\n'), {
    document: { getElementById: $, createElement: makeElement },
    localStorage: { getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v) },
    AbortController,
    Option: function Option(text, value) { Object.assign(this, { text, value }); },
    async fetch(rawPath, options = {}) {
      if (options.body) posts.push(JSON.parse(options.body));
      const result = await handler({ rawPath, body: options.body, requestContext: { http: { method: options.method ?? 'GET' } } });
      return { ok: result.statusCode === 200, json: async () => JSON.parse(result.body) };
    },
  });
  return { $, loaded, posts };
}

const settle = () => new Promise(resolve => setImmediate(resolve));
const setWalk = ($, checked) => { $('walk').checked = checked; $('walk').events.change(); };

test('legacy selections and edited budget survive walking toggles and reloads', async () => {
  const legacy = { ids: ['sound-map', 'ink-mix', 'fold-joint'], budget: 73 };
  const storage = new Map([[key, JSON.stringify(legacy)]]);
  const { $, loaded, posts } = openPlanner(storage);
  await loaded;
  await settle();
  assert.equal($('walk').checked, false);
  assert.equal($('budget').valueAsNumber, 73);
  assert.deepEqual(posts[0], { ...legacy, walk: false });
  assert.match($('conflicts').children[0].textContent, /overlap/);
  assert.equal($('conflicts').children.length, 1);
  const selections = $('selected').children;
  const remaining = $('remaining').textContent;
  const conflictWrites = $('conflict-status').textWrites;
  const budgetWrites = $('plan-status').textWrites;

  setWalk($, true);
  // Check warnings before the API response and without re-rendering selections.
  assert.match($('conflicts').children[0].textContent, /Two-Color Ink.*Sounds Around You.*no time to walk between venues/i);
  assert.match($('conflicts').children[1].textContent, /Two-Color Ink.*No-Glue Joint.*only 10 minutes between venues/i);
  assert.equal($('conflicts').children.length, 3);
  assert.match($('conflicts').children[2].textContent, /overlap/);
  assert.match($('conflict-status').textContent, /tight connections/);
  assert.equal($('conflict-status').textWrites, conflictWrites + 1);
  assert.equal($('selected').children, selections);
  assert.equal($('remaining').textContent, remaining);
  assert.equal($('budget').valueAsNumber, 73);
  assert.deepEqual(posts.at(-1), { ...legacy, walk: true });
  assert.deepEqual(JSON.parse(storage.get(key)), { ...legacy, walk: true });
  await settle();
  assert.equal($('remaining').textContent, remaining);
  assert.equal($('conflict-status').textWrites, conflictWrites + 1);
  assert.equal($('plan-status').textWrites, budgetWrites);

  const reloaded = openPlanner(storage);
  await reloaded.loaded;
  assert.equal(reloaded.$('walk').checked, true);
  assert.equal(reloaded.$('budget').valueAsNumber, 73);
  assert.deepEqual(reloaded.posts[0], { ...legacy, walk: true });
  assert.match(reloaded.$('conflicts').children[0].textContent, /no time to walk between venues/);
  setWalk(reloaded.$, false);
  assert.equal(reloaded.$('conflicts').children.length, 1);
  assert.match(reloaded.$('conflicts').children[0].textContent, /overlap/);
  assert.deepEqual(JSON.parse(storage.get(key)), { ...legacy, walk: false });
  assert.equal(openPlanner(storage).$('walk').checked, false);
});
