'use strict';

// Only for local tests. The public handler has no in-memory fallback for persistence.
function createMemoryStore(initialRoom = null) {
  let room = structuredClone(initialRoom);
  return {
    async read() { return structuredClone(room); },
    async compareAndSet(expectedRevision, next) {
      if ((room?.revision ?? null) !== expectedRevision) return false;
      room = structuredClone(next);
      return true;
    },
  };
}

module.exports = { createMemoryStore };
