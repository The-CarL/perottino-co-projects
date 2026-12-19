import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
function playwright() {
  try { return require('playwright-core'); }
  catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND') throw error;
    return require('/app/node_modules/playwright-core');
  }
}
async function launch() {
  // The UI smoke and the real game socket are independent. On a CPU-only worker,
  // software-WebGL frames can starve the browser actionability/keyboard clock.
  const graphics = process.env.IRON_IDENTITY_BROWSER_GRAPHICS === '1';
  return playwright().chromium.launch({ executablePath: process.env.IRON_CHROMIUM_PATH ?? '/usr/bin/chromium-headless-shell',
    headless: true, args: ['--no-sandbox', ...(graphics ? [] : ['--disable-gpu', '--disable-software-rasterizer'])] });
}
function accessible(page) {
  const dialog = page.getByRole('dialog');
  const button = (name) => dialog.getByRole('button', { name, exact: true });
  const field = (name) => dialog.getByLabel(name, { exact: true });
  const heading = (name) => dialog.getByRole('heading', { name, exact: true }).waitFor();
  const open = () => page.locator('#account-button').click();
  return { dialog, button, field, heading, open };
}
async function login(form, email, password) {
  await form.heading('Sign in');
  await form.field('Email address').fill(email);
  await form.field('Password').fill(password);
  await form.button('Sign in').click();
}
const digest = (token) => createHash('sha256').update(token).digest('hex');

/** Call only with suppressed, already verified synthetic credentials held by the live operator process. */
export async function verifyBrowserAccount({ origin, user, issuedKeys }) {
  const browser = await launch();
  const context = await browser.newContext({ viewport: { width: 390, height: 700 }, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  let step = 'open game account panel';
  page.setDefaultTimeout(8500);
  const hostname = new URL(origin).hostname;
  const sessionCookies = async () => (await context.cookies())
    .filter((entry) => entry.name === '__Host-iron-session' && entry.domain === hostname);
  async function rememberSession({ required = false } = {}) {
    const cookies = await sessionCookies();
    for (const entry of cookies) {
      issuedKeys.add(`SESSION#${digest(entry.value)}`);
      assert.equal(entry.httpOnly && entry.secure && entry.sameSite === 'Strict' && entry.path === '/', true);
    }
    if (required) assert.equal(cookies.length, 1, 'Expected one private browser session cookie');
  }
  try {
    await page.addInitScript(() => {
      window.__testIdentityTransitions = 0;
      window.addEventListener('identitychange', () => { window.__testIdentityTransitions++; });
    });
    const response = await page.goto(`${origin}/`, { waitUntil: 'domcontentloaded' });
    assert.equal(response.status(), 200);
    const form = accessible(page);
    await form.open();
    step = 'recover from invalid credentials';
    await login(form, user.email, `Wrong-${randomUUID()}`);
    await form.dialog.getByRole('alert').getByText(/could not sign in/i).waitFor();
    step = 'sign in and verify the private cookie';
    await login(form, user.email, user.password);
    await form.heading('Your account');
    await rememberSession({ required: true });
    assert.equal(await form.button('Live operations').count(), 0);
    await form.dialog.getByRole('heading', { name: 'Career rank', exact: true }).waitFor();
    step = 'customize and recycle the game session';
    await form.field('Operator skin').selectOption('ember');
    await form.field('Display name').fill('Browser Test Pilot');
    await form.button('Save profile').click();
    await form.dialog.getByRole('status').getByText(/^Profile saved\.$/).waitFor();
    assert.ok(await page.evaluate(() => window.__testIdentityTransitions >= 2));
    assert.ok(await form.dialog.evaluate((node) => node.scrollWidth <= node.clientWidth + 1));
    step = 'reload after saving customization';
    await page.reload({ waitUntil: 'domcontentloaded' });
    await form.open();
    await form.heading('Your account');
    assert.equal(await form.field('Operator skin').inputValue(), 'ember');
    assert.equal(await form.field('Display name').inputValue(), 'Browser Test Pilot');
    step = 'sign out and clear the browser cookie';
    await form.button('Sign out').click();
    await form.heading('Sign in');
    assert.equal((await sessionCookies()).length, 0);
    assert.ok(await page.evaluate(() => window.__testIdentityTransitions >= 1));
  } catch (error) {
    // Keep the browser runner from echoing locator action detail (which can include credential inputs).
    throw Object.assign(new Error('Browser account smoke failed'), { name: error.name, browserStep: step });
  } finally {
    try { await rememberSession(); } finally { await browser.close(); }
  }
}

async function verifyFixtureBrowser() {
  const { createFixture, startIdentityFixture } = await import('./identity-fixture.mjs');
  const fixture = createFixture();
  const { origin, identity, close } = await startIdentityFixture(fixture);
  let browser, stage = 'launch';
  try {
    browser = await launch();
    const context = await browser.newContext({ viewport: { width: 320, height: 480 }, isMobile: true, hasTouch: true });
    const page = await context.newPage();
    page.setDefaultTimeout(6000);
    await page.goto(origin);
    const form = accessible(page), email = 'browser@fixture.invalid';
    const initial = `Test-${randomUUID()}`, after = `Test-${randomUUID()}`;
    stage = 'signup, confirm, login';
    await form.open();
    await form.heading('Sign in');
    await form.button('Create an account').click();
    await form.field('Display name').fill('Fixture Pilot');
    await form.field('Email address').fill(email);
    await form.field('Password').fill(initial);
    await form.button('Create account').click();
    await form.heading('Confirm your email');
    await form.field('Code').fill(fixture.code(email));
    await form.button('Confirm email').click();
    await login(form, email, initial);
    await form.heading('Your account');
    assert.equal(await form.field('Display name').inputValue(), 'Fixture Pilot');
    assert.equal(await form.button('Live operations').count(), 0);
    assert.ok(await form.dialog.evaluate((node) => node.scrollWidth <= node.clientWidth + 1));
    stage = 'career rank and next milestone';
    const career = form.dialog.getByRole('region', { name: 'Career rank', exact: true });
    await career.getByText('Cadet', { exact: true }).waitFor();
    assert.equal(await career.getByRole('progressbar', { name: 'Career points toward Field Pilot' }).getAttribute('value'), '0');
    const id = await page.evaluate(async () => (await (await fetch('/api/account')).json()).account.id);
    await identity.onStats(id, { kills: 6 });
    await form.button('Refresh account').click();
    await career.getByText('Field Pilot', { exact: true }).waitFor();
    await career.getByText('30 / 120 career points · Next rank: Vanguard').waitFor();
    await form.button('Sign out').click();
    await form.heading('Sign in');
    stage = 'password recovery and re-entry';
    await form.button('Forgot password?').click();
    await form.field('Email address').fill(email);
    await form.button('Request recovery code').click();
    await form.heading('Reset your password');
    await form.field('Code').fill(fixture.code(email));
    await form.field('New password').fill(after);
    await form.button('Reset password').click();
    await login(form, email, after);
    await form.heading('Your account');
    await career.getByText('Field Pilot', { exact: true }).waitFor();
    await form.button('Sign out').click();
    stage = 'owner-only Live Ops in fixture';
    const ownerSecret = `Test-${randomUUID()}`;
    fixture.seed(fixture.ownerEmail, ownerSecret, { id: fixture.adminSub });
    await login(form, fixture.ownerEmail, ownerSecret);
    await form.heading('Your account');
    await form.button('Live operations').click();
    await form.heading('Live operations');
    await form.field('AI combatants').fill('9');
    await form.button('Apply live config').click();
    await form.dialog.getByRole('status').getByText(/^Live configuration applied\.$/).waitFor();
    assert.equal(await form.field('AI combatants').inputValue(), '9');
    console.log(JSON.stringify({ result: 'pass', transport: 'Chromium mobile loopback fixture', stages: ['signup', 'confirmation', 'login', 'career rank and next milestone', 'recovery', 're-entry', 'non-admin denial', 'synthetic-owner live config'], viewport: '320x480' }));
  } catch (error) {
    console.error(JSON.stringify({ result: 'failed', stage, class: error.name }));
    process.exitCode = 1;
  } finally { if (browser) await browser.close(); await close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await verifyFixtureBrowser();
