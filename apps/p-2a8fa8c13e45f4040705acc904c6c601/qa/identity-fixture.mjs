// In-memory substitute for storage and identity provider; real application router,
// session handling and game are loaded from a separate local worktree.
import { createHmac, randomBytes, randomInt, randomUUID } from 'node:crypto';

export function memoryStore() {
  const rows = new Map();
  const get = (key) => structuredClone(rows.get(key));
  const insert = (key, value) => {
    if (rows.has(key)) return false;
    rows.set(key, structuredClone(value));
    return true;
  };
  return {
    get, insert,
    remove: (key) => rows.delete(key),
    rate(key, limit) {
      const count = rows.get(key) ?? 0;
      if (count >= limit) return false;
      rows.set(key, count + 1);
      return true;
    },
    bumpEpoch(key) { rows.set(key, { epoch: (rows.get(key)?.epoch ?? 0) + 1 }); },
    beginRecovery(key, attemptId, now) {
      const previous = rows.get(key) ?? {};
      if (previous.recoveryId && previous.recoveryUntil >= now) return null;
      rows.set(key, { ...previous, recoveryId: attemptId, recoveryUntil: now + 30 });
      return { inherited: Boolean(previous.recoveryId) };
    },
    endRecovery(key, attemptId, changed) {
      const row = rows.get(key);
      if (row?.recoveryId !== attemptId) return changed ? row?.completedRecoveryId === attemptId : !row?.recoveryId;
      delete row.recoveryId;
      delete row.recoveryUntil;
      if (changed) {
        row.completedRecoveryId = attemptId;
        row.epoch = (row.epoch ?? 0) + 1;
      }
      return true;
    },
    setProfile(key, value) {
      if (!rows.has(key)) throw Error('Missing account');
      rows.set(key, { ...rows.get(key), ...structuredClone(value) });
      return get(key);
    },
    stats(key, deltas) {
      const row = rows.get(key);
      if (!row) throw Error('Missing account');
      for (const [field, n] of Object.entries(deltas)) row[`stat_${field}`] = (row[`stat_${field}`] ?? 0) + n;
    },
    writeConfig(key, expectedRevision, config) {
      const revision = rows.get(key)?.revision ?? 0;
      if (revision !== expectedRevision) return false;
      rows.set(key, { revision: revision + 1, config: structuredClone(config), updatedAt: new Date().toISOString() });
      return true;
    },
  };
}

export function memoryProvider() {
  const accounts = new Map();
  const key = randomBytes(32);
  const code = () => String(randomInt(100000, 1000000));
  const reject = (name) => { throw Object.assign(new Error(), { name }); };
  const account = (email) => accounts.get(email) ?? reject('UserNotFoundException');
  return {
    prepare(email) {
      const row = { id: randomUUID() };
      accounts.set(email, row);
      return row.id;
    },
    fixtureCode(email) { return account(email).code; },
    emailKey(email) { return createHmac('sha256', key).update(email).digest('hex'); },
    signup(email, password) {
      const row = accounts.get(email) ?? { id: randomUUID() };
      if (row.password) reject('UsernameExistsException');
      Object.assign(row, { password, code: code(), purpose: 'confirm' });
      accounts.set(email, row);
      return row.id;
    },
    confirm(email, value) {
      const row = account(email);
      if (row.purpose !== 'confirm' || row.code !== value) reject('CodeMismatchException');
      Object.assign(row, { verified: true, code: null, purpose: null });
    },
    resend(email) {
      const row = account(email);
      if (row.verified) reject('NotAuthorizedException');
      Object.assign(row, { code: code(), purpose: 'confirm' });
    },
    login(email, password) {
      const row = account(email);
      if (row.password !== password || !row.verified) reject('NotAuthorizedException');
      return { id: row.id, email, verified: true };
    },
    forgot(email) {
      const row = account(email);
      if (!row.verified) reject('NotAuthorizedException');
      Object.assign(row, { code: code(), purpose: 'reset' });
    },
    reset(email, value, password) {
      const row = account(email);
      if (row.purpose !== 'reset' || row.code !== value) reject('CodeMismatchException');
      Object.assign(row, { password, code: null, purpose: null });
    },
  };
}
