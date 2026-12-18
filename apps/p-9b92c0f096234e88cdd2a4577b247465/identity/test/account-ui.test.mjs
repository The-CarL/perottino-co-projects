// Browser tests against loopback only. Install Playwright locally or set
// IRON_ACCOUNT_PLAYWRIGHT to playwright-core and IRON_ACCOUNT_CHROMIUM to a Chromium executable.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {test} from 'node:test';

const require = createRequire(import.meta.url);
let chromium;
if (process.env.IRON_ACCOUNT_PLAYWRIGHT) ({chromium} = require(process.env.IRON_ACCOUNT_PLAYWRIGHT));
else {
  try { ({chromium} = require('playwright')); }
  catch (error) { if (error.code !== 'MODULE_NOT_FOUND') throw error; }
}
const skip = !chromium && 'Install Playwright or provide IRON_ACCOUNT_PLAYWRIGHT and IRON_ACCOUNT_CHROMIUM';
const assets = Object.fromEntries(await Promise.all(['account.js', 'account.css', 'account.html'].map(async (file) => [
  `/${file}`, await readFile(new URL(`../../public/${file}`, import.meta.url)),
])));
const profile = {displayName: 'Field Guest', paint: 'olive', decals: 'none', reduceMotion: false};
const emptyCareer = {matches: 0, wins: 0, kills: 0, deaths: 0, damage: 0, score: 0, seconds: 0, rank: 'recruit', achievements: []};
const guest = (career = {}, id = 'guest-a') => ({
  kind: 'guest', playerId: id, isAdmin: false, profile: {...profile}, career: {...emptyCareer, ...career},
});
const account = (career = {}) => ({...guest(career, 'account-a'), kind: 'account', profile: {
  displayName: 'Bulwark', paint: 'cobalt', decals: 'star', reduceMotion: true,
}});
const denial = (code, status, headers) => ({status, headers, data: {error: {code, message: 'RAW_SERVER_DETAIL'}}});

async function fixture(t, handle, {header = true, viewport = {width: 1100, height: 800}} = {}) {
  const calls = [];
  const errors = [];
  const listener = createServer(async (req, res) => {
    try {
      if (req.url === '/') {
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Arena stub</title>
          <link rel="stylesheet" href="/account.css"><script>
            window.sessions = []; window.identities = []; window.gameKeys = 0;
            window.addEventListener('iron:account', (event) => { window.sessions.push(event.detail); });
            window.addEventListener('iron-meridian:session-changed', (event) => { window.identities.push(event.detail); });
            window.addEventListener('keydown', () => window.gameKeys++);
          </script><script src="/account.js" defer></script>
          ${header ? '<header><button type="button" data-account-open><span>Open personnel</span></button></header>' : ''}<main><button id="game">Play arena</button></main></html>`);
      } else if (assets[req.url]) {
        res.setHeader('Content-Type', req.url.endsWith('.css') ? 'text/css' : req.url.endsWith('.html') ? 'text/html' : 'application/javascript');
        res.end(assets[req.url]);
      } else if (req.url.startsWith('/api/identity/')) {
        let json = '';
        for await (const chunk of req) json += chunk;
        const action = req.url.slice('/api/identity/'.length);
        const call = {action, body: json ? JSON.parse(json) : null};
        calls.push(call);
        assert.equal(req.method, action === 'session' ? 'GET' : 'POST');
        if (json) assert.equal(req.headers['content-type'], 'application/json');
        const {status = 200, data, headers = {}} = await handle(call, req);
        res.writeHead(status, {'Content-Type': 'application/json', ...headers});
        res.end(JSON.stringify(data));
      } else { res.writeHead(404); res.end(); }
    } catch (error) {
      errors.push(error);
      res.writeHead(500, {'Content-Type': 'application/json'});
      res.end('{}');
    }
  });
  await new Promise((resolve) => listener.listen(0, '127.0.0.1', resolve));
  let browser;
  t.after(async () => {
    try { await browser?.close(); }
    finally {
      await new Promise((resolve) => { listener.close(resolve); listener.closeAllConnections(); });
      assert.deepEqual(errors, []);
    }
  });
  browser = await chromium.launch({executablePath: process.env.IRON_ACCOUNT_CHROMIUM, args: ['--no-sandbox']});
  const page = await browser.newPage({viewport});
  page.setDefaultTimeout(5000);
  page.on('pageerror', (error) => errors.push(error));
  await page.goto(`http://127.0.0.1:${listener.address().port}/`);
  const ui = page.getByRole('dialog');
  const click = (name) => ui.getByRole('button', {name, exact: true}).click();
  const shown = (text) => ui.getByText(text, {exact: typeof text === 'string'}).and(ui.locator(':visible')).first().waitFor({state: 'visible'});
  const heading = (name) => ui.getByRole('heading', {name, exact: true}).waitFor({state: 'visible'});
  return {page, calls, ui, click, shown, heading};
}

test('guest recovery, responsive keyboard dialog, and time-or-sortie achievement refresh', {skip}, async (t) => {
  let offline = true;
  let current = guest({seconds: 59, rank: 'field-recruit'});
  const {page, ui, click, shown, heading} = await fixture(t, () => offline
    ? denial('unavailable', 503) : {data: current}, {header: false, viewport: {width: 320, height: 480}});
  assert.equal(await page.evaluate(() => window.ironAccount.ready), null);
  const opener = page.getByRole('button', {name: 'Account', exact: true});
  await opener.focus();
  await opener.press('Enter');
  await heading('Personnel dossier');
  await shown(/Account service is unavailable/);
  assert.equal(await ui.getByRole('button', {name: 'Career'}).count(), 0);
  assert.equal(await page.evaluate(() => window.sessions.length), 0);
  offline = false;
  await click('Retry connection');
  await shown('Playing as a guest');
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Personnel dossier');
  await click('Career');
  await heading('Career record');
  await shown('Field Recruit');
  await shown('59s');
  const first = ui.locator('[data-im-medal="first-sortie"]');
  const veteran = ui.locator('[data-im-medal="veteran"]');
  assert.match(await first.innerText(), /59s \/ 1m.*0 \/ 1 sortie/s);
  assert.match(await first.innerText(), /Locked/);
  assert.match(await veteran.innerText(), /Play for 1 hour or complete 25 sorties/);
  assert.equal(await ui.locator('[data-im-stat="matches"]').innerText(), '0');
  assert.equal(await ui.locator('[data-im-stat="wins"]').innerText(), '0');
  current = guest({seconds: 3661, achievements: ['first-sortie', 'veteran']});
  assert.deepEqual(await page.evaluate(() => window.ironAccount.refresh()), current);
  assert.match(await first.innerText(), /Unlocked/);
  assert.match(await veteran.innerText(), /Unlocked/);
  await shown('1h 1m 1s');
  current = guest({seconds: 12, matches: 25, wins: 1, kills: 10, achievements: ['first-sortie', 'first-knockout', 'ace', 'veteran']});
  await page.evaluate(() => window.ironAccount.refresh());
  assert.match(await veteran.innerText(), /12s \/ 1h.*25 \/ 25 sorties.*Unlocked/s);
  await shown('4 / 5 unlocked');
  await page.evaluate(() => window.ironAccount.refresh());
  assert.equal(await page.evaluate(() => window.sessions.length), 3);
  assert.equal(await page.evaluate(() => window.identities.length), 1);
  assert.equal(await ui.evaluate((el) => el.scrollWidth <= el.clientWidth && el.scrollHeight > el.clientHeight), true);
  const gameKeys = await page.evaluate(() => window.gameKeys);
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.id === 'game'), false);
  await page.keyboard.press('w');
  assert.equal(await page.evaluate(() => window.gameKeys), gameKeys);
  await page.keyboard.press('Escape');
  await ui.waitFor({state: 'hidden'});
  assert.equal(await opener.evaluate((el) => el === document.activeElement), true);
});

test('signup, same-browser confirmation and resend, reset, signin, settings, and fresh guest signout', {skip}, async (t) => {
  const fakeEmail = 'pilot@example.test';
  const fakePassword = 'fake-example-1';
  const fakeNew = 'fake-example-2';
  let current = guest({matches: 1, seconds: 290, achievements: ['first-sortie']});
  let recovered = false;
  let confirmed = false;
  let resendAllowed = false;
  const {page, ui, calls, click, shown, heading} = await fixture(t, ({action, body}, req) => {
    if (action === 'session') return {data: current};
    if (action === 'signup') {
      assert.deepEqual(body, {email: fakeEmail, password: fakePassword});
      return {headers: {'Set-Cookie': 'mock_signup=started; HttpOnly; SameSite=Strict; Path=/api/identity'}, data: {ok: true}};
    }
    if (action === 'resend' || action === 'confirm') {
      assert.match(req.headers.cookie, /mock_signup=started/);
      if (action === 'resend') {
        assert.deepEqual(body, {email: fakeEmail});
        if (!resendAllowed) return denial('confirmation_browser', 400);
      } else {
        assert.deepEqual(body, {email: fakeEmail, code: '123456'});
        confirmed = true;
      }
      return {data: {ok: true}};
    }
    if (action === 'recovery') {
      assert.deepEqual(body, {email: fakeEmail});
      if (!recovered) { recovered = true; return denial('too_many_requests', 429); }
      return {data: {ok: true}};
    }
    if (action === 'reset') {
      assert.equal(body.email, fakeEmail);
      assert.equal(body.password, fakeNew);
      if (body.code !== '234567') return denial('expired_code', 400);
      return {data: {ok: true}};
    }
    if (action === 'signin') {
      if (body.password !== fakeNew) return denial('user_not_found', 401);
      assert.equal(body.email, fakeEmail);
      assert.equal(confirmed, true);
      current = account(current.career);
      return {data: current};
    }
    if (action === 'profile') {
      assert.deepEqual(body, {displayName: 'Bulwark II', paint: 'arctic', decals: 'stripes', reduceMotion: false});
      current = {...current, profile: body};
      return {data: current};
    }
    assert.equal(action, 'signout');
    assert.deepEqual(body, {});
    current = guest({}, 'guest-fresh');
    return {data: current};
  });
  await page.evaluate(() => window.ironAccount.ready);
  assert.equal(await page.locator('[data-account-open]').count(), 1);
  await page.getByText('Open personnel').click();
  await click('Create account');
  const activeForm = ui.locator('form:visible');
  const email = () => activeForm.getByLabel('Email address', {exact: true});
  const password = (label = 'Password') => activeForm.getByLabel(label, {exact: true});
  await email().fill(fakeEmail);
  await password().fill(fakePassword);
  await password().press('Enter');
  await heading('Confirm email');
  await shown(/Use the same browser you used to sign up/);
  assert.equal(await email().inputValue(), fakeEmail);
  assert.equal(await page.locator('[data-im-form="signup"] input[type="password"]').inputValue(), '');
  await click('Resend code');
  await shown(/Use the browser where you started signup/);
  resendAllowed = true;
  await click('Resend code');
  await shown(/If a confirmation code can be sent/);
  await ui.getByLabel('Confirmation code').fill('123456');
  await click('Confirm email');
  await heading('Sign in');
  await shown('Email confirmed. Sign in to continue.');
  assert.equal(calls.some(({action}) => action === 'signin'), false);
  assert.equal(await email().inputValue(), fakeEmail);
  await click('Forgot password?');
  await click('Send reset code');
  await shown(/Too many attempts/);
  await click('Send reset code');
  await heading('Reset password');
  await shown(/If a reset code can be sent/);
  await ui.getByLabel('Reset code').fill('000000');
  await password('New password').fill(fakeNew);
  await click('Set new password');
  await shown(/The reset code expired/);
  assert.equal(await ui.getByLabel('Reset code').inputValue(), '');
  assert.equal(await password('New password').inputValue(), '');
  await ui.getByLabel('Reset code').fill('234567');
  await password('New password').fill(fakeNew);
  await click('Set new password');
  await heading('Sign in');
  await shown(/Password updated/);
  assert.equal(await email().inputValue(), fakeEmail);
  await password().fill(fakePassword);
  await click('Sign in');
  await shown(/Could not sign in/);
  assert.equal(await password().inputValue(), '');
  assert.equal(await ui.getByText('RAW_SERVER_DETAIL').count(), 0);
  await password().fill(fakeNew);
  await click('Sign in');
  await shown('Signed in');
  await shown('Bulwark');
  await click('Career');
  assert.equal(await ui.locator('[data-im-stat="matches"]').innerText(), '1');
  await click('Appearance');
  assert.equal(await ui.getByLabel('Paint').inputValue(), 'cobalt');
  assert.equal(await ui.getByLabel('Reduce motion').isChecked(), true);
  await ui.getByLabel('Display name').fill('Bulwark II');
  await ui.getByLabel('Paint').selectOption('arctic');
  await ui.getByLabel('Decal').selectOption('stripes');
  await ui.getByLabel('Reduce motion').uncheck();
  await click('Save preferences');
  await shown('Preferences saved.');
  await click('Overview');
  await shown('Bulwark II');
  await click('Sign out');
  await shown(/fresh guest session/);
  await click('Career');
  await shown('0 / 5 unlocked');
  assert.equal(await ui.locator('[data-im-stat="seconds"]').innerText(), '0s');
  assert.deepEqual(await page.evaluate(() => window.sessions.map(({playerId}) => playerId)), ['guest-a', 'account-a', 'account-a', 'guest-fresh']);
  assert.deepEqual(await page.evaluate(() => window.identities.map(({playerId}) => playerId)), ['guest-a', 'account-a', 'guest-fresh']);
  const sensitive = await page.locator('form input[name="password"], form input[name="code"], form input[name="email"]').evaluateAll((fields) => fields.every((field) => !field.value));
  assert.equal(sensitive, true);
});

test('standalone route mounts immediately with logo, native return link, and no fallback', {skip}, async (t) => {
  const {page} = await fixture(t, () => ({data: guest()}), {viewport: {width: 320, height: 550}});
  await page.goto(new URL('/account.html', page.url()).href);
  await page.evaluate(() => window.ironAccount.ready);
  await page.getByRole('main').getByRole('heading', {name: 'Personnel dossier', level: 1}).waitFor();
  await page.getByText('PERSONNEL TERMINAL', {exact: true}).waitFor();
  assert.equal(await page.locator('[data-account-open]').count(), 0);
  assert.equal(await page.getByRole('dialog').count(), 0);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.getByRole('button', {name: 'Career', exact: true}).click();
  await page.getByRole('heading', {name: 'Career record', level: 1}).waitFor();
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Career record');
  await page.getByRole('link', {name: 'Return to arena', exact: true}).click();
  await page.getByRole('button', {name: 'Play arena'}).waitFor();
});

test('progress refresh leaves draft intact; full save preserves newer untouched preferences', {skip}, async (t) => {
  let enteredRead, releaseRead;
  const reading = new Promise((resolve) => { enteredRead = resolve; });
  const canRead = new Promise((resolve) => { releaseRead = resolve; });
  let reads = 0;
  let current = account({seconds: 60, achievements: ['first-sortie']});
  const {page, ui, calls, click, shown} = await fixture(t, async ({action, body}) => {
    if (action === 'session') {
      if (++reads === 2) { enteredRead(); await canRead; }
      return {data: current};
    }
    assert.equal(action, 'profile');
    assert.deepEqual(body, {...current.profile, displayName: 'Typed draft'});
    current = {...current, profile: body};
    return {data: current};
  });
  const initial = await page.evaluate(() => window.ironAccount.ready);
  assert.equal(initial.profile.displayName, 'Bulwark');
  await page.getByText('Open personnel').click();
  await click('Appearance');
  await ui.getByLabel('Display name').fill('Typed draft');
  current = {...current, profile: {...current.profile, paint: 'future-paint'}, career: {...current.career, seconds: 75}};
  await page.evaluate(() => { window.pendingRead = window.ironAccount.refresh(); });
  await reading;
  try {
    assert.equal(await ui.getByLabel('Display name').inputValue(), 'Typed draft');
    await click('Save preferences');
    await shown(/Saving preferences/);
    assert.equal(calls.at(-1).action, 'session');
  } finally { releaseRead(); }
  await shown('Preferences saved.');
  assert.equal(await ui.getByLabel('Paint').inputValue(), 'future-paint');
  assert.equal(await ui.getByLabel('Display name').inputValue(), 'Typed draft');
  assert.deepEqual(await page.evaluate(() => window.sessions.map(({career, profile}) => [career.seconds, profile.displayName])), [[60, 'Bulwark'], [75, 'Bulwark'], [75, 'Typed draft']]);
});
