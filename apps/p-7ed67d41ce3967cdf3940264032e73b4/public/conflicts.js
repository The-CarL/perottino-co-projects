'use strict';

// Shared by the API and the planner so warnings can update without a round trip.
const fieldDayConflicts = (() => {
  const walkingMinutes = 15;
  const minutes = time => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));

  function findConflicts(selected, walk) {
    const conflicts = [];
    for (let i = 0; i < selected.length; i++) {
      const a = selected[i];
      for (let j = i + 1; j < selected.length; j++) {
        const b = selected[j];
        // Zero-padded, same-day times and half-open intervals.
        if (a.start < b.end && b.start < a.end) {
          conflicts.push({ ids: [a.id, b.id], type: 'overlap' });
        } else if (walk && a.venue !== b.venue) {
          const [first, second] = a.end <= b.start ? [a, b] : [b, a];
          const gapMinutes = minutes(second.start) - minutes(first.end);
          if (gapMinutes < walkingMinutes) {
            conflicts.push({ ids: [first.id, second.id], type: 'walking', gapMinutes });
          }
        }
      }
    }
    return conflicts;
  }

  return { findConflicts, walkingMinutes };
})();

if (typeof module !== 'undefined') module.exports = fieldDayConflicts;
