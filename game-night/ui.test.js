'use strict';

const assert = require('node:assert/strict');
const http = require('node:http');
const test = require('node:test');
const {chromium} = require('playwright-core');
const {makeRooms} = require('./rooms');
const {page} = require('./ui');

const build = 'a'.repeat(40);
const pilot = 'b'.repeat(64);
test('four mobile browser contexts share one turn; member refresh, privacy, permissions and score', {timeout: 45000}, async t => {
  const records = new Map();
  const api = makeRooms({createKey: pilot, store: {
    async read(id) { return structuredClone(records.get(id)); },
    async replace(room, revision) {
      if ((records.get(room.id)?.revision ?? null) !== revision) return false;
      records.set(room.id, structuredClone(room)); return true;
    },
  }});
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const event = {rawPath: new URL(req.url, 'http://localhost').pathname, headers: req.headers,
      body: Buffer.concat(chunks).toString(), requestContext: {http: {method: req.method}}};
    const out = event.rawPath.startsWith('/api/rooms') ? await api(event) : page(event, build);
    res.writeHead(out.statusCode, out.headers); res.end(out.body);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.close(); });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({executablePath: '/usr/bin/chromium-headless-shell', args: ['--no-sandbox']});
  t.after(() => browser.close());
  const pages = await Promise.all([320, 360, 390, 414].map(async width =>
    (await browser.newContext({viewport: {width, height: 640}, isMobile: true, hasTouch: true})).newPage()));
  const [host, ...guests] = pages;
  const shot = async (p, name) => {
    if (process.env.SECRET_PICK_SCREENSHOTS) await p.screenshot({path: `${process.env.SECRET_PICK_SCREENSHOTS}/${name}.png`});
  };
  await host.goto(origin);
  await host.getByLabel('Pilot host key').fill(pilot);
  await host.getByRole('button', {name: 'Create room'}).click();
  await host.waitForURL(/#room=[a-f0-9]{24}$/);
  const copy = host.getByRole('button', {name: 'Copy invite link'});
  assert.equal(await host.locator('#actions > :first-child').textContent(), 'Copy invite link');
  assert.ok(await host.getByRole('button', {name: 'Start turn'}).isDisabled());
  await host.context().grantPermissions(['clipboard-read', 'clipboard-write'], {origin});
  await copy.click();
  await host.getByText(/Invite link copied/).waitFor();
  const invite = await host.evaluate(() => navigator.clipboard.readText());
  assert.match(invite, /#room=[a-f0-9]{24}$/);
  assert.equal(invite, host.url());
  await host.evaluate(() => {
    navigator.clipboard.writeText = async () => { throw new DOMException('Denied', 'NotAllowedError'); };
  });
  await copy.click();
  await host.getByText(/Copy the selected link/).waitFor();
  const isSelected = () => host.getByLabel('Room link').evaluate(input =>
    document.activeElement === input && input.selectionStart === 0 && input.selectionEnd === input.value.length);
  assert.ok(await isSelected());
  await shot(host, '01-host-lobby');
  await Promise.all(guests.map(async p => {
    await p.goto(invite); await p.getByRole('button', {name: 'Join room'}).click();
    await p.getByRole('heading', {name: 'You’re in'}).waitFor();
    assert.equal(await p.locator('#hint').textContent(), 'The host starts when all four have joined.');
    assert.equal(await p.getByRole('button', {name: 'Copy invite link'}).count(), 0);
  }));
  await host.getByText('4 of 4 joined', {exact: true}).waitFor();
  await host.getByText('All four are here. Start the turn.').waitFor();
  assert.ok(await isSelected());
  const route = `${origin}/api/rooms/${invite.split('=').at(-1)}`;
  const auth = token => ({Authorization: `Bearer ${token}`});
  const tokenFor = p => p.evaluate(() => localStorage.getItem(`secret-pick:${location.hash.split('=')[1]}`));
  assert.equal((await fetch(route)).status, 401);
  assert.equal((await fetch(route, {headers: auth('0'.repeat(64))})).status, 403);
  const guestToken = await tokenFor(guests[0]);
  assert.equal((await fetch(`${route}/start`, {method: 'POST', headers: {...auth(guestToken), 'Content-Type': 'application/json'}, body: '{}'})).status, 403);
  await host.getByRole('button', {name: 'Start turn'}).click();
  await host.getByRole('heading', {name: 'Make your secret pick'}).waitFor();
  await guests[0].getByRole('heading', {name: 'Predict Player 1’s pick'}).waitFor();
  assert.equal(await host.locator('#hint').textContent(), 'What would you choose for a night with friends? Tap once to lock it in.');
  assert.equal(await guests[0].locator('#hint').textContent(), 'Which option do you think the host will choose? Tap once to lock it in.');
  await shot(host, '02-secret-pick');
  await shot(guests[0], '03-prediction');
  await host.getByRole('button', {name: 'Board game night'}).click();
  await host.getByRole('heading', {name: 'Locked in'}).waitFor();
  assert.match(await host.locator('#hint').textContent(), /Waiting for 3 players.*Reveal unlocks when everyone is locked in/);
  assert.ok(await host.getByRole('button', {name: 'Reveal and score'}).isDisabled());
  await shot(host, '04-locked-in');
  await Promise.all(guests.slice(0, 2).map((p, i) => p.getByRole('button', {name: i === 0 ? 'Board game night' : 'Late-night diner'}).click()));
  await guests[0].getByText(/Waiting for 1 player\. Choices stay hidden until the reveal\. No action needed\./).waitFor();
  await guests[2].getByRole('button', {name: 'Late-night diner'}).click();
  await guests[0].getByRole('heading', {name: 'Locked in'}).waitFor();
  await guests[0].reload();
  await guests[0].getByRole('heading', {name: 'Locked in'}).waitFor();
  assert.equal(await tokenFor(guests[0]), guestToken);
  await Promise.all(pages.map(async p => {
    const response = await fetch(route, {headers: auth(await tokenFor(p))});
    const state = await response.json();
    assert.equal(state.stage, 'picking');
    assert.ok(state.players.every(member => !Object.hasOwn(member, 'pick')));
    assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  }));
  await host.getByRole('button', {name: 'Reveal and score'}).click();
  const outcomes = await Promise.all(pages.map(async p => {
    await p.getByRole('heading', {name: 'The reveal'}).waitFor();
    assert.equal(await p.locator('#hint').textContent(), 'Player 1 picked: Board game night');
    assert.equal(await p.locator('#build').textContent(), `Build ${build}`);
    return p.getByRole('listitem').allTextContents();
  }));
  outcomes.forEach(result => assert.deepEqual(result, outcomes[0]));
  assert.equal(outcomes[0].filter(line => line.endsWith('1 point')).length, 1);
});
