import { createHash, randomInt, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createIdentityWithAdapters } from '../identity/index.mjs';
import { defaults } from '../config.mjs';

const sha = (value) => createHash('sha256').update(value).digest('hex');
const fail = (name) => { throw Object.assign(new Error(), { name }); };
const devOwner = 'owner@fixture.invalid';
export function createFixture() {
  const accounts = new Map(), mail = new Map(), rows = new Map();
  const store = {
    async get(key) { return structuredClone(rows.get(key)); },
    async insert(key, value) { if (rows.has(key)) return false; rows.set(key, structuredClone(value)); return true; },
    async remove(key) { rows.delete(key); },
    async rate(key, limit, ttl) {
      const count = rows.get(key)?.n ?? 0;
      if (count >= limit) return false;
      rows.set(key, { n: count + 1, ttl });
      return true;
    },
    async setProfile(key, profile) {
      if (!rows.has(key)) throw Error('Missing profile');
      rows.set(key, { ...rows.get(key), ...structuredClone(profile) });
      return structuredClone(rows.get(key));
    },
    async beginRecovery(key, recoveryId, now) {
      const row = rows.get(key);
      if (row?.recoveryId && row.recoveryUntil >= now) return null;
      rows.set(key, { ...row, recoveryId, recoveryUntil: now + 30 });
      return { inherited: !!row?.recoveryId };
    },
    async endRecovery(key, attemptId, changed) {
      const row = rows.get(key);
      if (row?.recoveryId !== attemptId) return changed ? row?.completedRecoveryId === attemptId : !row?.recoveryId;
      delete row.recoveryId;
      delete row.recoveryUntil;
      if (changed) {
        row.epoch = (row.epoch ?? 0) + 1;
        row.completedRecoveryId = attemptId;
      }
      return true;
    },
    async stats(key, stats) {
      const user = rows.get(key);
      if (!user) throw Error('Missing profile');
      for (const [k, v] of Object.entries(stats)) user[`stat_${k}`] = (user[`stat_${k}`] || 0) + v;
    },
    async writeConfig(key, revision, config) {
      if ((rows.get(key)?.revision ?? 0) !== revision) return false;
      rows.set(key, { revision: revision + 1, config: structuredClone(config) });
      return true;
    },
  };
  const adminSub = randomUUID();
  function issue(email, kind) {
    const code = String(randomInt(100000, 1000000));
    mail.set(email, { kind, code });
  }
  function redeem(email, kind, code) {
    const sent = mail.get(email);
    if (sent?.kind !== kind || code !== sent.code) fail('CodeMismatchException');
    mail.delete(email);
  }
  function seed(email, password, { id = randomUUID(), verified = true } = {}) {
    accounts.set(email, { id, password, verified });
    return id;
  }
  const provider = {
    async emailKey(email) { return sha(email); },
    async signup(email, password) {
      if (accounts.has(email)) fail('UsernameExistsException');
      const id = seed(email, password, { id: email === devOwner ? adminSub : undefined, verified: false });
      issue(email, 'confirm');
      return id;
    },
    async resend(email) {
      if (!accounts.has(email)) fail('UserNotFoundException');
      if (accounts.get(email).verified) fail('InvalidParameterException');
      issue(email, 'confirm');
    },
    async confirm(email, code) { redeem(email, 'confirm', code); accounts.get(email).verified = true; },
    async forgot(email) { if (accounts.get(email)?.verified) issue(email, 'reset'); else fail('UserNotFoundException'); },
    async reset(email, code, password) { redeem(email, 'reset', code); accounts.get(email).password = password; },
    async login(email, password) {
      const match = accounts.get(email);
      if (!match || match.password !== password) fail('NotAuthorizedException');
      if (!match.verified) fail('UserNotConfirmedException');
      return { id: match.id, verified: match.verified, email };
    },
  };
  return { store, provider, seed, rows, ownerEmail: devOwner, adminSub, ownerEmailHash: sha(devOwner), code: (email) => mail.get(email)?.code };
}

const fixtureMarkup = `<!doctype html><html lang="en"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Iron Meridian • identity test fixture</title><link rel="stylesheet" href="/account.css"><button id="account-button" type="button">Account</button><div id="account-root"></div><script type="module" src="/account.mjs"></script></html>`;
export async function startIdentityFixture(fixture, options = {}) {
  let identity;
  const server = createServer(async (req, res) => {
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; style-src-attr 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'");
    if (await identity?.handle(req, res)) return;
    if (req.url === '/') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end(fixtureMarkup); return;
    }
    if (req.url === '/account.mjs' || req.url === '/account.css') {
      res.setHeader('Content-Type', req.url.endsWith('.mjs') ? 'text/javascript; charset=utf-8' : 'text/css; charset=utf-8');
      res.end(await readFile(new URL(`../web${req.url}`, import.meta.url))); return;
    }
    res.writeHead(404).end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  identity = await createIdentityWithAdapters({ origin, defaults, status: () => ({ humanCount: 4, botCount: 8, tickRate: 30, revision: 'development', players: [{ name: 'private' }], note: 'private' }), refreshMs: 0, ...fixture, ...options });
  return { origin, identity, async close() { identity.close(); await new Promise((resolve) => server.close(resolve)); } };
}
