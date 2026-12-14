'use strict';

const { findConflicts } = require('../public/conflicts');

class InvalidPlan extends Error {}

function scorePlan(program, input) {
  if (!input || !Array.isArray(input.ids) || (input.walk !== undefined && typeof input.walk !== 'boolean') ||
      !Number.isSafeInteger(input.budget) || input.budget < 0) {
    throw new InvalidPlan('Expected session IDs, a nonnegative whole-dollar budget, and an optional boolean walk flag.');
  }

  const sessionsById = new Map(program.map(session => [session.id, session]));
  const selected = [];
  for (const id of new Set(input.ids)) {
    const session = sessionsById.get(id);
    if (!session) throw new InvalidPlan('Unknown session ID.');
    selected.push(session);
  }

  const total = selected.reduce((sum, session) => sum + session.price, 0);
  return { total, remaining: input.budget - total, conflicts: findConflicts(selected, input.walk) };
}

module.exports = { InvalidPlan, scorePlan };
