// Chromium tests. External identity and persistence are intentionally stubbed;
// launch the integrated release separately to verify those systems.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.FR_PLAYWRIGHT || '/app/node_modules/playwright-core');
const shared = process.env.FR_SHARED_GAME ? pathToFileURL(process.env.FR_SHARED_GAME) : new URL('../../../../shared/game.js', import.meta.url);
const { CONFIG_SPEC, DEFAULT_CONFIG } = await import(shared.href);
const code = (await readFile(new URL('../index.js', import.meta.url), 'utf8')).replace("import './panels.css';", '');
const css = await readFile(new URL('../panels.css', import.meta.url));
const sharedSource = await readFile(shared);
const collect = async req => {
  let data = '';
  for await (const part of req) data += part;
  return data ? JSON.parse(data) : undefined;
};
const initial = { name: 'Rider 2014', color: '#27dffa', preferences: { sound: true, shake: true } };
const account = {
  ...initial, name: 'Canyon.7',
  progression: { kills: 16, deaths: 5, bestStreak: 4, seconds: 135 },
  achievements: ['first-tag', 'ten-tags'],
};
let browser, origin;
const fixture = {
  session: null,
  config: { ...DEFAULT_CONFIG },
  error: null,
  hold: null,
  logoutUrl: '/',
  requests: [],
};
const html = `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Panel fixture</title><link rel="stylesheet" href="/panels.css"><style>
body { margin: 0; background: #091c24; color: white; font: 14px system-ui; } #host { position: fixed; inset: 0; pointer-events: none; --fr-ink: #f0fafb; --fr-muted: #a6bac4; --fr-panel: #0a151c; --fr-cyan: #27dffa; --fr-amber: #ffc466; --fr-line: #314852; --fr-font: system-ui, sans-serif; --fr-display: system-ui, sans-serif; } #toolbar { display:flex; gap: 4px; padding: 4px; } #toolbar button, #arena { min-height: 44px; } #arena { margin: 4px; }</style></head><body><nav id="toolbar" aria-label="Arena panels">
<button data-panel="account">Account</button><button data-panel="loadout">Loadout</button><button data-panel="settings">Settings</button><button data-panel="admin" hidden>Arena control</button></nav>
<button id="arena">Drive</button><div id="host"></div><script type="module" src="/fixture.js"></script></body></html>`;
const glue = `import { createPanels } from '/client/ui/panels/index.js';
const base = ${JSON.stringify(initial)};
const get = () => JSON.parse(localStorage.getItem('ridge.guest') || 'null') || base;
const save = p => localStorage.setItem('ridge.guest', JSON.stringify(p));
const api = async (path, body) => {
  const response = await fetch(path, body === undefined ? {} : {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body)});
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(data.error || 'Failed'), {status: response.status});
  return data;
};
const state = window.FR = { plays: 0, profiles: [], preferences: [], signouts: 0, ready: false, calls: [] };
let session = null, profile = get();
const emit = () => {
  document.querySelector('[data-panel=admin]').hidden = !session?.admin;
  state.panels.update({ session, profile });
};
const sync = async () => {
  ({ session } = await api('/api/session'));
  profile = session?.profile || get();
  emit();
};
state.setSession = sync;
state.emit = emit;
state.panels = createPanels(document.querySelector('#host'), {
  api(path, body) { state.calls.push(path); return api(path, body); },
  profileChanged(next) { state.profiles.push(next); if (!session) save(next); },
  preferencesChanged(next) { state.preferences.push(next); if (!session) save({ ...get(), preferences: next }); },
  signedOut() { state.signouts++; void sync(); }
});
for (const button of document.querySelectorAll('[data-panel]')) button.onclick = () => state.panels.open(button.dataset.panel);
document.querySelector('#arena').onclick = () => { if (!state.panels.blocked()) state.plays++; };
await sync();
state.ready = true;`;

const server = createServer(async (req, res) => {
  const path = new URL(req.url, origin).pathname;
  const send = (status, type, body) => {
    res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
    res.end(body);
  };
  const json = (status, body) => send(status, 'application/json', JSON.stringify(body));
  if (path === '/') return send(200, 'text/html', html);
  if (path === '/panels.css') return send(200, 'text/css', css);
  if (path === '/fixture.js') return send(200, 'text/javascript', glue);
  if (path === '/client/ui/panels/index.js') return send(200, 'text/javascript', code);
  if (path === '/shared/game.js') return send(200, 'text/javascript', sharedSource);
  const body = await collect(req);
  fixture.requests.push({ path, body, method: req.method });
  if (fixture.hold?.path === path) await fixture.hold.promise;
  if (fixture.error?.path === path) return json(fixture.error.status, { error: 'Fixture write refused' });
  if (path === '/api/session') return json(200, { session: fixture.session });
  if (path === '/api/profile' && fixture.session) {
    fixture.session.profile = { ...fixture.session.profile, ...body };
    return json(200, { profile: fixture.session.profile });
  }
  if (path === '/api/auth/logout') {
    fixture.session = null;
    return json(200, { logoutUrl: fixture.logoutUrl });
  }
  if (path === '/api/admin' && fixture.session?.admin) return json(200, {
    config: fixture.config,
    health: { humans: 2, bots: 8, tickMs: 1.45, connections: 2, uptime: 118, version: '0123456789abcdef' },
    players: [{ id: 'fixture', name: '<script>unsafe</script>', ping: 45, kills: 2, deaths: 9, bot: false }],
  });
  if (path === '/api/config' && fixture.session?.admin) {
    fixture.config = { ...body };
    return json(200, { config: fixture.config });
  }
  return json(path === '/api/admin' || path === '/api/config' ? 403 : 404, {});
});

before(async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ executablePath: process.env.FR_CHROMIUM || '/usr/bin/chromium-headless-shell' });
});
after(async () => {
  await browser?.close();
  if (server.listening) await new Promise(resolve => server.close(resolve));
});

async function pageFor(t, options = {}, session = null, pathname = '/') {
  Object.assign(fixture, { session, config: { ...DEFAULT_CONFIG }, error: null, hold: null, logoutUrl: '/', requests: [] });
  const context = await browser.newContext(options);
  const page = await context.newPage();
  page.setDefaultTimeout(3500);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  t.after(async () => {
    await context.close();
    assert.deepEqual(errors, []);
  });
  await page.goto(origin + pathname);
  await page.waitForFunction(() => window.FR?.ready);
  return page;
}
const tool = (page, section) => page.getByRole('navigation').getByRole('button', { name: section });
const panel = (page, section) => page.getByRole('dialog', { name: section });
const notice = (page, text) => page.waitForFunction(value => document.querySelector('.frp-notice')?.textContent.includes(value), text);
const payloads = path => fixture.requests.filter(req => req.path === path);
const member = admin => ({ admin, profile: structuredClone(account) });

function hold(path) {
  let release;
  const promise = new Promise(resolve => { release = resolve; });
  fixture.hold = { path, promise };
  return () => { fixture.hold = null; release(); };
}

test('instant guest drive, account entry links, modal keyboard loop and focus restore', async t => {
  const page = await pageFor(t);
  assert.equal(await page.getByRole('dialog').count(), 0);
  await page.getByRole('button', { name: 'Drive' }).click();
  assert.equal(await page.evaluate(() => FR.plays), 1);
  await tool(page, 'Account').focus();
  await page.keyboard.press('Enter');
  const account = panel(page, 'Account');
  assert.equal(await account.isVisible(), true);
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Account');
  assert.equal(await page.evaluate(() => FR.panels.blocked()), true);
  for (const [label, slug] of [['Sign in', 'login'], ['Create account', 'signup'], ['Recover password', 'recovery']]) {
    const link = account.getByRole('link', { name: label, exact: true });
    assert.equal(await link.getAttribute('href'), `/api/auth/${slug}`);
    assert.notEqual(await link.getAttribute('target'), '_blank');
  }
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), 'Close panel');
  await page.keyboard.press('Shift+Tab');
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Recover password');
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), 'Close panel');
  await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(() => document.activeElement.dataset.panel), 'account');
  assert.equal(await page.evaluate(() => FR.panels.blocked()), false);
  await page.getByRole('button', { name: 'Drive' }).click();
  assert.equal(await page.evaluate(() => FR.plays), 2);
});

test('only failure callbacks autoopen, consume parameter, and return to guest play', async t => {
  const page = await pageFor(t, {}, null, '/?account=expired&via=demo#arena');
  assert.equal(await panel(page, 'Account').isVisible(), true);
  await notice(page, 'That sign-in link has expired');
  assert.equal(new URL(page.url()).search, '?via=demo');
  assert.equal(new URL(page.url()).hash, '#arena');
  await page.getByRole('button', { name: 'Close panel' }).click();
  await page.reload();
  await page.waitForFunction(() => FR.ready);
  assert.equal(await page.getByRole('dialog').count(), 0);
  await page.goto(origin + '/?account=error');
  await notice(page, 'Sign-in could not finish');
  await page.goto(origin + '/?account=ok');
  await page.waitForFunction(() => FR.ready);
  assert.equal(await page.getByRole('dialog').count(), 0);
});

test('guest paint preview, validation and local persistence on small touch screen', async t => {
  const page = await pageFor(t, { viewport: { width: 320, height: 568 }, isMobile: true, hasTouch: true });
  await tool(page, 'Loadout').tap();
  const loadout = panel(page, 'Loadout');
  const name = loadout.getByRole('textbox', { name: 'Pilot name' });
  await name.fill('Rider.9');
  await loadout.getByRole('button', { name: 'Save loadout' }).tap();
  assert.equal(await name.evaluate(node => node.validity.customError), true);
  assert.equal(await page.evaluate(() => FR.profiles.length), 0);
  await name.fill('Rider 9');
  await loadout.getByText('Arc violet', { exact: true }).tap();
  assert.equal(await loadout.getByRole('radio', { name: 'Arc violet' }).isChecked(), true);
  assert.equal(await page.locator('.frp-preview-mark').evaluate(node => getComputedStyle(node).color), 'rgb(219, 135, 255)');
  const layout = await loadout.evaluate(node => {
    const drawer = node.getBoundingClientRect();
    const body = node.querySelector('.frp-body');
    const targets = [...node.querySelectorAll('.frp-action, .frp-tone')].map(el => el.getBoundingClientRect());
    return { x: drawer.x, right: drawer.right, verticalScroll: body.scrollHeight > body.clientHeight,
      fits: body.scrollWidth <= body.clientWidth, touchTargets: targets.every(box => box.height >= 44 && box.width >= 44) };
  });
  assert.ok(layout.x >= 0 && layout.right <= 320 && layout.fits && layout.touchTargets && layout.verticalScroll);
  await loadout.getByRole('button', { name: 'Save loadout' }).tap();
  await notice(page, 'Loadout saved.');
  await loadout.getByRole('button', { name: 'Close panel' }).tap();
  await tool(page, 'Settings').tap();
  const prefs = panel(page, 'Settings');
  await prefs.getByText('Arena sound', { exact: true }).tap();
  await prefs.getByText('Screen shake', { exact: true }).tap();
  await prefs.getByRole('button', { name: 'Save preferences' }).tap();
  await notice(page, 'Preferences saved.');
  assert.deepEqual(await page.evaluate(() => FR.preferences), [{ sound: false, shake: false }]);
  assert.deepEqual(payloads('/api/profile'), []);
  await page.reload();
  await page.waitForFunction(() => FR.ready);
  await tool(page, 'Settings').tap();
  assert.equal(await prefs.getByRole('checkbox', { name: 'Arena sound' }).isChecked(), false);
  assert.equal(await prefs.getByRole('checkbox', { name: 'Screen shake' }).isChecked(), false);
  await prefs.getByRole('button', { name: 'Close panel' }).tap();
  await tool(page, 'Loadout').tap();
  assert.equal(await name.inputValue(), 'Rider 9');
  assert.equal(await loadout.getByRole('radio', { name: 'Arc violet' }).isChecked(), true);
});

test('registered retry preserves loadout draft; settings commit only after a successful save', async t => {
  const page = await pageFor(t, {}, member(false));
  await tool(page, 'Loadout').click();
  const loadout = panel(page, 'Loadout');
  const name = loadout.getByRole('textbox', { name: 'Pilot name' });
  await name.fill('E\u0301clat.9');
  await loadout.getByRole('radio', { name: 'Signal gold' }).check();
  fixture.error = { path: '/api/profile', status: 503 };
  await loadout.getByRole('button', { name: 'Save loadout' }).click();
  await notice(page, 'Your draft is still here');
  assert.equal(await name.inputValue(), 'E\u0301clat.9');
  assert.equal(await page.evaluate(() => FR.profiles.length), 0);
  fixture.error = null;
  await loadout.getByRole('button', { name: 'Save loadout' }).click();
  await notice(page, 'Loadout saved.');
  assert.deepEqual(payloads('/api/profile').at(-1).body, { name: 'Éclat.9', color: '#ffd35c' });
  await page.keyboard.press('Escape');
  await tool(page, 'Settings').click();
  const prefs = panel(page, 'Settings');
  await prefs.getByRole('checkbox', { name: 'Arena sound' }).uncheck();
  const release = hold('/api/profile');
  try {
    await prefs.getByRole('button', { name: 'Save preferences' }).click();
    await notice(page, 'Saving to your pilot record');
    await page.keyboard.press('Enter');
    assert.equal(await prefs.getByRole('button', { name: 'Save preferences' }).getAttribute('aria-disabled'), 'true');
    assert.equal(await page.evaluate(() => FR.preferences.length), 0);
  } finally { release(); }
  await notice(page, 'Preferences saved.');
  assert.deepEqual(await page.evaluate(() => FR.preferences), [{ sound: false, shake: true }]);
  assert.equal(payloads('/api/profile').length, 3);
  assert.deepEqual(payloads('/api/profile').at(-1).body, {
    preferences: { sound: false, shake: true },
  });
  await page.reload();
  await page.waitForFunction(() => FR.ready);
  await tool(page, 'Settings').click();
  assert.equal(await prefs.getByRole('checkbox', { name: 'Arena sound' }).isChecked(), false);
});

test('account reads recent record, handles failed sign-out and invalid external redirects', async t => {
  const page = await pageFor(t, {}, member(false));
  await tool(page, 'Account').click();
  const accountPanel = panel(page, 'Account');
  await accountPanel.getByText('2m 15s', { exact: true }).waitFor();
  assert.equal(await accountPanel.getByText('Earned', { exact: true }).count(), 2);
  assert.equal(await accountPanel.getByText('Not yet', { exact: true }).count(), 2);
  fixture.session.profile.progression.seconds = 3650;
  fixture.session.profile.achievements.push('canyon-regular');
  await accountPanel.getByRole('button', { name: 'Refresh pilot record' }).click();
  await notice(page, 'Pilot record refreshed.');
  assert.equal(await accountPanel.getByText('1h 0m', { exact: true }).isVisible(), true);
  assert.equal(await accountPanel.getByText('Earned', { exact: true }).count(), 3);
  fixture.error = { path: '/api/auth/logout', status: 503 };
  await accountPanel.getByRole('button', { name: 'Sign out' }).click();
  await notice(page, 'Could not confirm sign-out');
  assert.equal(await page.evaluate(() => FR.signouts), 0);
  fixture.error = null;
  fixture.logoutUrl = 'https://example.invalid/logout';
  await accountPanel.getByRole('button', { name: 'Sign out' }).click();
  await notice(page, 'Game session ended');
  assert.equal(await page.evaluate(() => FR.signouts), 1);
  assert.equal(new URL(page.url()).origin, origin);
  assert.equal(await accountPanel.getByRole('link', { name: 'Sign in' }).isVisible(), true);
  assert.deepEqual(payloads('/api/auth/logout').at(-1).body, {});
});

test('expired session aborts the write, reconnects, and exposes sign-in recovery', async t => {
  const page = await pageFor(t, {}, member(false));
  await tool(page, 'Settings').click();
  fixture.session = null;
  fixture.error = { path: '/api/profile', status: 401 };
  await page.getByRole('checkbox', { name: 'Arena sound' }).uncheck();
  await page.getByRole('button', { name: 'Save preferences' }).click();
  await notice(page, 'Your game session has ended');
  assert.equal(await panel(page, 'Account').getByRole('link', { name: 'Sign in' }).isVisible(), true);
  assert.equal(await page.evaluate(() => FR.signouts), 1);
  assert.deepEqual(await page.evaluate(() => FR.preferences), []);
  await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(() => document.activeElement.dataset.panel), 'settings');
});

test('admin authorization and server validation contract; recover config after ambiguous write', async t => {
  const page = await pageFor(t, {}, member(true));
  await tool(page, 'Arena control').click();
  const ops = panel(page, 'Arena control');
  await notice(page, 'Arena snapshot refreshed.');
  assert.equal(await ops.getByRole('table').isVisible(), true);
  assert.equal(await ops.getByText('<script>unsafe</script>', { exact: true }).isVisible(), true);
  assert.equal(await ops.getByText('0123456789ab', { exact: true }).isVisible(), true);
  const drive = ops.getByRole('spinbutton', { name: CONFIG_SPEC.speed.label, exact: true });
  const bots = ops.getByRole('spinbutton', { name: CONFIG_SPEC.botCount.label, exact: true });
  await drive.fill(String(CONFIG_SPEC.speed.min - 1));
  await ops.getByRole('button', { name: 'Apply arena tuning' }).click();
  assert.equal(await drive.evaluate(node => node.validity.rangeUnderflow), true);
  assert.deepEqual(payloads('/api/config'), []);
  await drive.fill(String(CONFIG_SPEC.speed.min));
  fixture.error = { path: '/api/config', status: 503 };
  await ops.getByRole('button', { name: 'Apply arena tuning' }).click();
  await notice(page, 'Refresh the snapshot before retrying.');
  assert.equal(await ops.getByRole('button', { name: 'Apply arena tuning' }).getAttribute('aria-disabled'), 'true');
  fixture.error = null;
  fixture.config.botCount = CONFIG_SPEC.botCount.max;
  await ops.getByRole('button', { name: 'Refresh snapshot' }).click();
  await notice(page, 'Your tuning draft has been kept');
  assert.equal(await drive.inputValue(), String(CONFIG_SPEC.speed.min));
  assert.equal(await bots.inputValue(), String(CONFIG_SPEC.botCount.max));
  await ops.getByRole('button', { name: 'Apply arena tuning' }).click();
  await notice(page, 'Arena tuning applied.');
  assert.deepEqual(payloads('/api/config').at(-1).body, { ...DEFAULT_CONFIG, speed: CONFIG_SPEC.speed.min, botCount: CONFIG_SPEC.botCount.max });
  fixture.session = member(false);
  await ops.getByRole('button', { name: 'Refresh snapshot' }).click();
  await notice(page, 'does not have permission');
  assert.equal(await ops.locator('form').isVisible(), false);
  assert.equal(await ops.getByRole('table').count(), 0);
  await page.evaluate(() => FR.setSession());
  assert.equal(await ops.count(), 0);
  await page.evaluate(() => FR.panels.open('admin'));
  assert.equal(await ops.count(), 0);
});
