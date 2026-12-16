'use strict';
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { readFileSync } = require('node:fs');
const { createServer } = require('node:http');
const { test } = require('node:test');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const { service } = require('./room.cjs');

test('phone-width isolated sessions play, reconcile a lost clue response, replay and see only their own history', async t => {
  const rows = new Map();
  const run = service({
    admit: async () => true,
    get: async id => structuredClone(rows.get(id)),
    put: async (row, rev) => {
      if (rows.get(row.id)?.rev !== rev) return false;
      rows.set(row.id, structuredClone(row));
      return true;
    },
    complete: async (room, rev, history, historyRev) => {
      if (rows.get(room.id)?.rev !== rev || rows.get(history.id)?.rev !== historyRev) return false;
      rows.set(room.id, structuredClone(room));
      rows.set(history.id, structuredClone(history));
      return true;
    },
  }, () => 1200, { requireHost: true });
  const assets = { '/': ['index.html', 'text/html'], '/client.js': ['client.js', 'text/javascript'], '/style.css': ['style.css', 'text/css'] };
  const clueEvents = [];
  let loseClue = false, failRead = false;
  const server = createServer(async (req, res) => {
    const path = new URL(req.url, 'http://localhost').pathname;
    const subject = /^fixture=(alpha|beta)$/.exec(req.headers.cookie || '')?.[1];
    if (path === '/auth/session') return res.writeHead(subject ? 204 : 401).end();
    if (assets[path]) {
      const [file, type] = assets[path];
      return res.writeHead(200, { 'content-type': type, 'content-security-policy':
        "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; form-action 'none'" }).end(readFileSync(`${__dirname}/${file}`, 'utf8')
        .replace('data-enabled="false"', 'data-enabled="true"'));
    }
    if (!path.startsWith('/api/') || req.method !== 'POST') return res.writeHead(404).end();
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const op = path.slice(5);
    if (op === 'state') clueEvents.push('state');
    if (op === 'state' && failRead) return res.writeHead(503).end('{}');
    const result = await run(op, JSON.parse(Buffer.concat(chunks)), async () => subject && { issuer: 'fixture', subject });
    if (op === 'clue') clueEvents.push('clue');
    if (op === 'clue' && loseClue && result.status === 200) {
      // The commit happened. Model a lost body without Chromium transparently
      // replaying a request on a stale keep-alive socket.
      loseClue = false;
      return res.writeHead(200, { 'content-type': 'application/json' }).end('{');
    }
    res.writeHead(result.status, { 'content-type': 'application/json' }).end(JSON.stringify(result.data));
  });
  server.listen(0, '127.0.0.1');
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ executablePath: '/usr/bin/chromium-headless-shell' });
  t.after(() => browser.close());
  const page = async (subject, path = origin) => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    if (subject) await context.addCookies([{ name: 'fixture', value: subject, url: origin }]);
    const p = await context.newPage();
    p.setDefaultTimeout(5000);
    await p.goto(path);
    return p;
  };
  const button = (p, name) => p.getByRole('button', { name, exact: true });
  const heading = (p, name) => p.getByRole('heading', { name, exact: true }).waitFor();
  async function join(p, name, label = 'Join room') {
    await p.getByLabel('Your display name').fill(name);
    await button(p, label).click();
  }
  async function refresh(p, title) {
    const response = p.waitForResponse(r => r.url() === `${origin}/api/state`);
    await button(p, 'Refresh room / reconnect').click();
    assert.equal((await response).status(), 200);
    await heading(p, title);
  }
  const host = await page('alpha');
  await join(host, 'Host A', 'Create room');
  const invite = await host.getByLabel('Private invite link').inputValue();
  const guest1 = await page(null, invite), guest2 = await page(null, invite);
  await join(guest1, 'Guest One'); await heading(guest1, 'Room lobby');
  await join(guest2, 'Guest Two'); await heading(guest2, 'Room lobby');
  await refresh(host, 'Room lobby');
  await button(host, 'Start round').click();
  await heading(host, 'Write a clue');
  const late = await page(null, invite);
  await join(late, 'Late Guest'); await heading(late, 'Wait for the next lobby');
  assert.equal(await late.locator('#players li').count(), 0);
  assert.equal(await late.getByText('Your private position', { exact: false }).count(), 0);
  await refresh(guest1, 'Write a clue'); await refresh(guest2, 'Write a clue');
  await guest1.getByLabel('Your clue (1–60 characters)').fill('Clue one');
  await guest1.reload(); await heading(guest1, 'Write a clue');
  assert.equal(await guest1.getByLabel('Your clue (1–60 characters)').inputValue(), 'Clue one');
  assert.equal(await guest2.getByLabel('Your clue (1–60 characters)').inputValue(), '');
  const before = clueEvents.length;
  loseClue = failRead = true;
  await button(guest1, 'Lock clue').click();
  await guest1.getByText('Could not confirm that action.', { exact: false }).waitFor();
  assert.equal(await button(guest1, 'Lock clue').isDisabled(), true);
  assert.deepEqual(clueEvents.slice(before), ['clue', 'state']);
  failRead = false;
  await refresh(guest1, 'Write a clue');
  await guest1.getByText('Your clue is locked.', { exact: false }).waitFor();
  assert.deepEqual(clueEvents.slice(before), ['clue', 'state', 'state']);
  for (const [p, clue] of [[host, 'Clue host'], [guest2, 'Clue two']]) {
    await p.getByLabel('Your clue (1–60 characters)').fill(clue);
    await button(p, 'Lock clue').click();
    if (p === host) await p.getByText('Your clue is locked.', { exact: false }).waitFor();
  }
  await heading(guest2, 'Order the clues');
  const list = guest2.locator('#round ol li span');
  const beforeMove = await list.allTextContents();
  await button(guest2, `Move ${beforeMove[0]} down`).tap();
  const swapped = [beforeMove[1], beforeMove[0], beforeMove[2]];
  assert.deepEqual(await list.allTextContents(), swapped);
  await guest2.reload(); await heading(guest2, 'Order the clues');
  assert.deepEqual(await list.allTextContents(), swapped);
  for (const p of [host, guest1, guest2]) {
    if (p !== guest2) await refresh(p, 'Order the clues');
    await button(p, 'Lock order').click();
    if (p !== guest2) await p.getByText('Your order is locked.', { exact: false }).waitFor();
  }
  await heading(guest2, 'Round result');
  await refresh(host, 'Round result');
  assert.match(await host.locator('#round').innerText(), /of 9 pairs correct/);
  const original = host.url();
  const hostAgain = await page('alpha');
  await button(hostAgain, 'Find my active rooms').click();
  await hostAgain.getByRole('link', { name: /^Resume as Host A/ }).click();
  await heading(hostAgain, 'Round result');
  assert.equal(hostAgain.url(), original);
  await button(hostAgain, 'Replay — return to lobby').click();
  await heading(hostAgain, 'Room lobby');
  await button(late, 'Check again').click();
  await heading(late, 'Room lobby');
  await refresh(hostAgain, 'Room lobby');
  await button(hostAgain, 'Start round').click();
  await heading(hostAgain, 'Write a clue');
  assert.equal(await hostAgain.getByLabel('Your clue (1–60 characters)').inputValue(), '');
  hostAgain.once('dialog', dialog => dialog.accept());
  await button(hostAgain, 'End without a score').click();
  await heading(hostAgain, 'Round ended');
  await button(hostAgain, 'Show my round history').click();
  await hostAgain.locator('#history-list li').filter({ hasText: 'Ended without a score' }).waitFor();
  assert.equal(await hostAgain.locator('#history-list li').count(), 2);
  const other = await page('beta', original);
  await heading(other, 'Room unavailable');
  await button(other, 'Show my round history').click();
  await other.getByText('No completed rounds yet.', { exact: true }).waitFor();
  assert.equal(await guest1.getByRole('button', { name: 'Show my round history' }).count(), 0);
});
