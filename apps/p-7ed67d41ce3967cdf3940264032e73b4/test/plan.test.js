'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { InvalidPlan, scorePlan } = require('../lib/plan');

const program = [
  { id: 'a', start: '09:00', end: '10:00', price: 20, venue: 'A' },
  { id: 'b', start: '09:20', end: '09:40', price: 35, venue: 'B' },
  { id: 'c', start: '10:00', end: '10:10', price: 0, venue: 'A' },
  { id: 'd', start: '10:00', end: '10:10', price: 30, venue: 'B' },
  { id: 'e', start: '10:10', end: '10:30', price: 10, venue: 'B' },
  { id: 'f', start: '10:15', end: '10:30', price: 5, venue: 'B' },
];
const plan = (ids, budget = 50) => scorePlan(program, { ids, budget, walk: false });

test('returns an empty plan with the entire budget remaining', () => {
  assert.deepEqual(plan([]), { total: 0, remaining: 50, conflicts: [] });
});

test('reports signed overage and nested overlap without double-counting selections', () => {
  assert.deepEqual(plan(['a', 'b', 'a']), {
    total: 55, remaining: -5, conflicts: [{ ids: ['a', 'b'], type: 'overlap' }],
  });
});

test('allows adjacent sessions at either venue and 10- and 15-minute inter-venue gaps', () => {
  for (const id of ['c', 'd', 'e', 'f']) assert.deepEqual(plan(['a', id]).conflicts, []);
  assert.equal(plan(['a', 'd']).remaining, 0);
});

test('reports simultaneous sessions and catches overlap in either selection order', () => {
  assert.equal(plan(['c', 'd']).conflicts.length, 1);
  assert.equal(plan(['b', 'a']).conflicts.length, 1);
});

test('rejects unknown selections and malformed budgets or walk flags', () => {
  assert.throws(() => plan(['missing']), InvalidPlan);
  assert.throws(() => plan(['a'], -1), InvalidPlan);
  assert.throws(() => plan(['a'], '50'), InvalidPlan);
  for (const walk of [null, 0, 'true']) {
    assert.throws(() => scorePlan(program, { ids: [], budget: 50, walk }), InvalidPlan);
  }
});
