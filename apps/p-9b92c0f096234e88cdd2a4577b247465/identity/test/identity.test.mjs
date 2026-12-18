import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { IdentityError } from '../domain.mjs';
import { StorageRace } from '../dynamo.mjs';
import { createIdentity } from '../index.mjs';

const origin = 'https://arena.identity.invalid';
const mail = 'pilot@example.invalid';
const alternate = 'different@example.invalid';
const ownerMailbox = 'owner@example.invalid';
const password = 'fixture password 1';
const replacement = 'fixture password 2';
const code = '012345';
const proper = { displayName: 'Alba North', paint: 'cobalt', decals: 'star', reduceMotion: true };
const second = { displayName: 'New Guest', paint: 'sand', decals: 'chevron', reduceMotion: false };
const sha = (x) => createHash('sha256').update(x).digest('hex');

class FixtureStore {
  rows = new Map();
  failFinalize = false;
  async get(pk) { return structuredClone(this.rows.get(pk) ?? null); }
  async transact(operations) {
    if (this.failFinalize && operations.some(({row}) => row?.pk.startsWith('E#') && !row.pending && this.rows.get(row.pk)?.pending)) {
      throw new Error('Synthetic DynamoDB outage during finalize');
    }
    for (const {action, row, pk, condition} of operations) {
      const key = action === 'put' ? row.pk : pk;
      const current = this.rows.get(key);
      if (condition.absent ? current : !current
        || condition.version !== undefined && condition.version !== current.version
        || condition.playerId !== undefined && condition.playerId !== current.playerId
        || condition.authEpoch !== undefined && condition.authEpoch !== current.authEpoch
        || condition.expiresAfter !== undefined && current.expiresAt <= condition.expiresAfter) throw new StorageRace();
    }
    for (const {action, row, pk} of operations) {
      if (action === 'put') this.rows.set(row.pk, structuredClone(row));
      if (action === 'delete') this.rows.delete(pk);
    }
  }
  async takeLimit(pk, limit, expiresAt) {
    const calls = (this.rows.get(pk)?.calls ?? 0) + 1;
    if (calls > limit) return false;
    this.rows.set(pk, {pk, calls, expiresAt});
    return true;
  }
}

async function fixture(t, { ownerEmailHash = sha(ownerMailbox) } = {}) {
  const store = new FixtureStore();
  let clock = 1_786_099_500;
  const now = () => clock;
  const records = new Map();
  const failures = [];
  const attempts = [];
  const controls = {};
  function confirmed(email, overrides = {}) { records.set(email, { password, sub: `sub-${email}`, confirmed: true, ...overrides }); }
  const provider = {
    async keyedHash(purpose, value) { return createHmac('sha256', 'fixture only').update(purpose + '\0' + value).digest('base64url'); },
    async signup(email, password) {
      attempts.push('signup');
      if (records.has(email)) return false;
      records.set(email, { password, sub: `sub-${email}`, confirmed: false });
      return true;
    },
    async confirm(email, value) {
      attempts.push('confirm');
      if (value !== code) throw new IdentityError(400, 'invalid_code', 'Invalid fixture confirmation');
      records.get(email).confirmed = true;
    },
    async resend() { attempts.push('resend'); },
    async authenticate(email, requested) {
      attempts.push('authenticate');
      const r = records.get(email);
      if (!r?.confirmed || requested !== r.password) throw new IdentityError(401, 'invalid_credentials', 'Invalid fixture credentials');
      return { issuer: 'https://verified-provider.identity.invalid', sub: r.sub, verifiedEmail: email, authAt: r.authAt ?? now(), proofExp: r.proofExp ?? now() + 180 };
    },
    async recovery() { attempts.push('recovery'); },
    async reset(email, entered, next) {
      attempts.push('reset');
      if (entered !== code || !records.get(email)?.confirmed) throw new IdentityError(400, 'invalid_code', 'Invalid fixture recovery');
      records.get(email).password = next;
      if (controls.ambiguousReset) throw new Error('Synthetic lost response after Cognito accepted reset');
    },
  };
  const identity = createIdentity({ origin, store, provider, now, adminEnabled:true, ownerSub: '', ownerEmailHash, trustALB: true, log: (data) => failures.push(data) });
  const server = createServer(async (req, res) => { if (!await identity.handle(req, res)) res.writeHead(404).end(); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); });
    assert.deepEqual(failures.map(({action}) => action), controls.expectedFailures ?? []);
  });
  const base = `http://127.0.0.1:${server.address().port}/api/identity/`;
  const newClient = (suppliedCookie = '') => {
    const jar = new Map(suppliedCookie.split('; ').filter(Boolean).map((row) => row.split('=', 2)));
    const header = () => [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
    const send = async (action, body, headers = {}, newIP = '192.0.2.32') => {
      const resp = await fetch(base + action, {method: body === undefined ? 'GET' : 'POST', headers: {
        Origin: origin, 'X-Forwarded-For': newIP, Cookie: header(), ...(body === undefined ? {} : {'Content-Type':'application/json'}), ...headers},
      ...(body === undefined ? {} : {body: JSON.stringify(body)})});
      const cookies = resp.headers.getSetCookie();
      for (const cookie of cookies) {
        const [pair,...flags] = cookie.split('; ');
        const [k,v] = pair.split('=',2);
        assert.ok(flags.includes('Secure') && flags.includes('HttpOnly') && flags.includes('SameSite=Lax') && flags.includes('Path=/'));
        if (flags.includes('Max-Age=0')) jar.delete(k); else jar.set(k,v);
      }
      return {status: resp.status, body: await resp.json(), cookies, cache: resp.headers.get('cache-control')};
    };
    return { send, header, read: () => identity.session({ headers: { cookie: header() } }) };
  };
  return { store, identity, confirmed, records, attempts, controls, newClient, step: (n) => { clock += n; }, now };
}

async function ok(client, action, json) {
  const r = await client.send(action, json);
  assert.equal(r.status, 200);
  assert.equal(r.cache, 'private, no-store');
  return r.body;
}

const signIn = (client, email = mail, p = password, more = {}) => ok(client, 'signin', { email, password: p, ...more });

test('guest bootstraps a stable opaque session, controls preferences, and is isolated per client', async (t) => {
  const { newClient, store, identity, step } = await fixture(t);
  const tab = newClient();
  const initial = await ok(tab, 'session');
  assert.equal(initial.kind, 'guest');
  assert.equal(initial.isAdmin, false);
  assert.deepEqual(await ok(tab, 'session'), initial);
  const saved = await ok(tab, 'profile', proper);
  assert.deepEqual(saved.profile, proper);
  assert.notEqual((await ok(newClient(), 'session')).playerId, saved.playerId);
  const slot = await tab.read();
  assert.equal(await identity.isSessionActive(slot), true);
  assert.equal(await identity.isSessionActive({...slot}), false);
  const rawCookie = tab.header().split('=')[1];
  assert.equal(store.rows.has(`S#${sha(rawCookie)}`), true);
  assert.ok(!JSON.stringify([...store.rows.values()]).includes(rawCookie));
  step(30 * 86400 + 1);
  assert.equal(await identity.isSessionActive(slot), false);
});

test('signup confirmation only works in the browser whose signup was accepted', async (t) => {
  const {newClient, attempts} = await fixture(t);
  const first = newClient(), secondTab = newClient();
  const guest = await ok(first, 'session');
  await ok(first,'signup',{email:mail,password});
  await ok(secondTab,'signup',{email:mail,password:replacement});
  assert.equal((await secondTab.send('confirm',{email:mail,code})).body.error.code,'confirmation_browser');
  assert.equal((await secondTab.send('resend',{email:mail})).body.error.code,'confirmation_browser');
  assert.equal((await first.send('confirm',{email:alternate,code})).body.error.code,'confirmation_browser');
  assert.equal((await first.send('signin',{email:mail,password})).status,401);
  await ok(first,'resend',{email:mail});
  assert.equal((await first.send('confirm',{email:mail,code:'999999'})).body.error.code,'invalid_code');
  assert.equal(await first.read().then((s)=>s.playerId), guest.playerId);
  await ok(first,'confirm',{email:mail,code});
  assert.equal((await signIn(first)).kind,'account');
  assert.equal(attempts.filter((x)=>x==='confirm').length,2);
  assert.equal(attempts.filter((x)=>x==='resend').length,1);
});

test('authoritative checkpoints are idempotent and racing claim preserves guest progress exactly once', async (t) => {
  const { identity, newClient, confirmed } = await fixture(t);
  confirmed(mail);
  const client = newClient();
  const guest = await ok(client,'session');
  await ok(client,'profile',proper);
  const oldClient = newClient(client.header());
  await Promise.all([
    identity.recordMatch(guest.playerId,{matchId:'server-1',kills:10,seconds:65,score:2200}),
    identity.recordMatch(guest.playerId,{matchId:'server-1',kills:10,seconds:65,score:2200}),
    identity.recordMatch(guest.playerId,{matchId:'server-2',damage:90}),
    signIn(client),
  ]);
  const account = await ok(client,'session');
  assert.deepEqual(account.profile,proper);
  assert.equal(account.career.kills,10);
  assert.equal(account.career.seconds,65);
  assert.equal(account.career.damage,90);
  assert.equal(account.career.rank,'Vanguard');
  assert.deepEqual(account.career.achievements,['first-sortie','first-knockout','ace']);
  assert.equal(await oldClient.read(),null);
  assert.equal((await oldClient.send('profile',second)).status,401);
  await identity.recordMatch(guest.playerId,{matchId:'server-3',deaths:1});
  assert.equal((await ok(client,'session')).career.deaths,1);
  assert.equal(await identity.recordMatch('transient',{matchId:'server-4',kills:999}),null);
  await assert.rejects(identity.recordMatch(account.playerId,{matchId:'server-4',kills:-1}),{status:400});
});

test('sessions rotate at sign-in/out and saved account cosmetics take priority over a returning guest', async (t) => {
  const {newClient, identity, confirmed} = await fixture(t);
  confirmed(mail); confirmed(alternate);
  const client = newClient();
  const account = await signIn(client);
  const stale = await client.read();
  const staleBrowser = newClient(client.header());
  await ok(client,'profile',proper);
  assert.equal((await client.send('signin',{email:alternate,password})).status,409);
  const guest = await ok(client,'signout',{});
  assert.equal(guest.kind,'guest');
  assert.equal(guest.profile.displayName,'');
  assert.equal(await identity.isSessionActive(stale),false);
  assert.equal((await staleBrowser.send('profile',second)).status,401);
  await ok(client,'profile',second);
  const restore = await signIn(client);
  assert.equal(restore.playerId,account.playerId);
  assert.deepEqual(restore.profile,proper);
  assert.equal((await signIn(newClient(),alternate)).profile.displayName,'');
});

test('confirmed password recovery invalidates prior account sessions while failed recovery does not', async (t) => {
  const {newClient, identity, confirmed, step, records, now} = await fixture(t);
  confirmed(mail);
  const browser = newClient(), other = newClient(), recovery = newClient();
  await signIn(browser); await signIn(other);
  await ok(browser,'profile',proper);
  const original = await browser.read(), secondSession = await other.read();
  await ok(recovery,'recovery',{email:mail});
  assert.equal((await recovery.send('reset',{email:mail,code:'999999',password:replacement})).status,400);
  assert.equal(await identity.isSessionActive(original),true);
  await ok(recovery,'reset',{email:mail,code,password:replacement});
  assert.equal(await identity.isSessionActive(original),false);
  assert.equal(await identity.isSessionActive(secondSession),false);
  assert.equal((await browser.send('signin',{email:mail,password})).status,401);
  records.get(mail).authAt = now(); // Auth completed no later than the reset boundary.
  assert.equal((await browser.send('signin',{email:mail,password:replacement})).status,401);
  delete records.get(mail).authAt;
  step(1);
  assert.deepEqual((await signIn(browser,mail,replacement)).profile,proper);
});

test('an ambiguous provider response leaves old sessions unusable and allows fresh login after the bounded lock', async (t) => {
  const {newClient, confirmed, step, controls} = await fixture(t);
  confirmed(mail);
  controls.ambiguousReset = true;
  controls.expectedFailures = ['reset_provider_unconfirmed'];
  const old = newClient(), recovery = newClient();
  await signIn(old);
  const reply = await recovery.send('reset',{email:mail,code,password:replacement});
  assert.equal(reply.status,503);
  assert.equal(reply.body.error.code,'reset_signin_required');
  assert.equal((await old.send('session')).body.error.code,'recovery_in_progress');
  assert.equal((await recovery.send('signin',{email:mail,password:replacement})).status,503);
  step(26);
  assert.equal(await old.read(),null);
  assert.equal((await recovery.send('signin',{email:mail,password})).status,401);
  assert.equal((await signIn(recovery,mail,replacement)).kind,'account');
});

test('DynamoDB finalization failure after accepted reset does not resuscitate old sessions', async (t) => {
  const {newClient, confirmed, step, store, controls} = await fixture(t);
  confirmed(mail);
  const old = newClient(), recovery = newClient();
  await signIn(old);
  store.failFinalize = true;
  controls.expectedFailures = ['reset_finalize_failed'];
  const reply = await recovery.send('reset',{email:mail,code,password:replacement});
  assert.equal(reply.status,503);
  assert.equal(reply.body.error.code,'reset_signin_required');
  store.failFinalize = false;
  step(26);
  assert.equal(await old.read(),null);
  assert.equal((await signIn(recovery,mail,replacement)).kind,'account');
});

test('authority is provider-verified, pinned to first exact subject, and never browser asserted', async (t) => {
  const {newClient, identity, confirmed, records, store} = await fixture(t);
  confirmed(mail); confirmed(ownerMailbox,{confirmed:false});
  const ordinary = newClient();
  await signIn(ordinary,mail,password,{isAdmin:true,verifiedEmail:ownerMailbox,kind:'account'});
  assert.equal((await ordinary.read()).isAdmin,false);
  assert.equal((await newClient().send('signin',{email:ownerMailbox,password,isAdmin:true})).status,401);
  assert.equal(store.rows.has('ADMIN#owner'),false);
  confirmed(ownerMailbox);
  const owner = newClient(); await signIn(owner,ownerMailbox);
  const signed = await owner.read();
  assert.equal(signed.isAdmin,true);
  await assert.rejects(identity.putGameConfig({...signed},0,{mode:'copied'}),{status:403});
  await assert.rejects(identity.putGameConfig(await ordinary.read(),0,{mode:'forged'}),{status:403});
  assert.deepEqual(await identity.getGameConfig(),{revision:0,config:null});
  assert.deepEqual(await identity.putGameConfig(signed,0,{mode:'owner'}),{revision:1,config:{mode:'owner'}});
  assert.deepEqual(await identity.getGameConfig(),{revision:1,config:{mode:'owner'}});
  await assert.rejects(identity.putGameConfig(signed,0,{mode:'stale'}),{status:409});
  const next = await Promise.allSettled([identity.putGameConfig(signed,1,{mode:'first'}),identity.putGameConfig(signed,1,{mode:'second'})]);
  assert.equal(next.filter((r)=>r.status==='fulfilled').length,1);
  assert.equal(next.find((r)=>r.status==='rejected').reason.status,409);
  records.get(ownerMailbox).sub='new-sub-with-reused-owner-address';
  assert.equal((await signIn(newClient(),ownerMailbox)).isAdmin,false);
  await ok(owner,'signout',{});
  await assert.rejects(identity.putGameConfig(signed,2,{mode:'revoked'}),{status:403});
});

test('owner enrolment is default-deny without the configured verified-mailbox digest', async (t) => {
  const {newClient, confirmed, store} = await fixture(t, {ownerEmailHash: ''});
  confirmed(ownerMailbox);
  assert.equal((await signIn(newClient(),ownerMailbox)).isAdmin,false);
  assert.equal(store.rows.has('ADMIN#owner'),false);
});

test('foreign origin, unapproved methods, invalid input, over-limit bodies and throttling are rejected', async (t) => {
  const {newClient, attempts} = await fixture(t);
  const tab = newClient();
  await ok(tab,'session');
  assert.equal((await tab.send('profile',proper,{Origin:'https://other.identity.invalid'})).status,403);
  assert.equal((await tab.send('profile',proper,{'Content-Type':'text/plain'})).status,415);
  assert.equal((await tab.send('profile',{...proper,displayName:'a'.repeat(6000)})).status,413);
  assert.equal((await tab.send('profile',{...proper,displayName:'<p>Hello</p>'})).status,400);
  assert.equal((await tab.send('profile')).status,405);
  assert.equal((await tab.send('session',undefined,{'Sec-Fetch-Site':'cross-site','Sec-Fetch-Mode':'cors'})).status,403);
  for (let i=0;i<10;i++) assert.equal((await tab.send('signin',{email:mail,password}, {},`192.0.2.${i+1}`)).status,401);
  assert.equal((await tab.send('signin',{email:mail,password}, {},'192.0.2.88')).status,429);
  assert.equal(attempts.filter((x)=>x==='authenticate').length,10);
});
