'use strict';

class InvalidPlan extends Error {}

function scorePlan(program, input) {
  if (!input || !Array.isArray(input.ids) || input.walk !== false ||
      !Number.isSafeInteger(input.budget) || input.budget < 0) {
    throw new InvalidPlan('Expected session IDs, a nonnegative whole-dollar budget, and walk: false.');
  }

  const sessionsById = new Map(program.map(session => [session.id, session]));
  const selected = [];
  for (const id of new Set(input.ids)) {
    const session = sessionsById.get(id);
    if (!session) throw new InvalidPlan('Unknown session ID.');
    selected.push(session);
  }

  const total = selected.reduce((sum, session) => sum + session.price, 0);
  const conflicts = [];
  // HH:MM is zero-padded and all sessions are on the same festival day.
  // Half-open intervals allow one session to end exactly when another begins.
  for (let i = 0; i < selected.length; i++) {
    const a = selected[i];
    for (let j = i + 1; j < selected.length; j++) {
      const b = selected[j];
      if (a.start < b.end && b.start < a.end) {
        conflicts.push({ ids: [a.id, b.id], type: 'overlap' });
      }
    }
  }
  return { total, remaining: input.budget - total, conflicts };
}

module.exports = { InvalidPlan, scorePlan };
