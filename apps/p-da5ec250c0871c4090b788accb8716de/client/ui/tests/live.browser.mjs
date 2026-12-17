// Exercising the built app, not the isolated HUD fixture. Start the app on loopback first.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { setTimeout as sleep } from 'node:timers/promises';
import { inflateRawSync } from 'node:zlib';
import { test } from 'node:test';

const origin = new URL(process.env.APP_ORIGIN || 'http://127.0.0.1:8080');
if (origin.hostname !== '127.0.0.1' || origin.protocol !== 'http:') throw Error('Run this smoke only against the trusted local build');
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || '/app/node_modules/playwright-core');
const executablePath = process.env.CHROMIUM_PATH || '/usr/bin/chromium-headless-shell';
const timeout = 15_000;
async function until(fn, context) {
  const stop = performance.now() + timeout;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (performance.now() >= stop) throw Error(context);
    await sleep(40);
  }
}

function watch(page) {
  const state = { id: null, welcomes: 0, players: [], sent: [], errors: [], mode: null };
  page.on('pageerror', error => state.errors.push(error.message));
  page.on('websocket', ws => {
    if (!ws.url().endsWith('/live')) return;
    ws.on('framereceived', ({ payload }) => {
      if (typeof payload === 'string') {
        const packet = JSON.parse(payload);
        if (packet.type === 'welcome') { state.id = packet.id; state.welcomes++; }
      } else {
        state.players = JSON.parse(inflateRawSync(payload)).players;
      }
    });
    ws.on('framesent', ({ payload }) => {
      if (typeof payload !== 'string') return;
      const packet = JSON.parse(payload);
      if (packet.type === 'ping' && packet.mode) state.mode = packet.mode;
      if (packet.type !== 'input') return;
      state.sent.push({ x: packet.x, y: packet.y, fire: packet.fire });
      if (state.sent.length > 600) state.sent.shift();
    });
  });
  return state;
}

await test('Built game: two anonymous pilots, paused controls, mobile touch and link recovery', async t => {
  const health = await fetch(new URL('/healthz', origin));
  assert.equal(health.status, 200);
  const revision = await health.json();
  assert.equal(revision.ok, true);
  if (process.env.EXPECTED_REVISION) assert.equal(revision.version, process.env.EXPECTED_REVISION);
  const browser = await chromium.launch({ executablePath, args:['--no-sandbox','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader'] });
  t.after(() => browser.close());
  const context1 = await browser.newContext({ viewport:{width:1440,height:900} });
  const context2 = await browser.newContext({ viewport:{width:390,height:844}, isMobile:true, hasTouch:true });
  const [desktop, phone] = await Promise.all([context1.newPage(), context2.newPage()]);
  desktop.setDefaultTimeout(timeout); phone.setDefaultTimeout(timeout);
  const deskState = watch(desktop), phoneState = watch(phone);
  let localSide, serverSide;
  await desktop.routeWebSocket('**/live', ws => { localSide = ws; serverSide = ws.connectToServer(); });
  await Promise.all([desktop.goto(origin.href), phone.goto(origin.href)]);
  const live = page => page.locator('.fr-link[data-link=online]');
  await Promise.all([live(desktop).waitFor(), live(phone).waitFor()]);
  await until(() => deskState.players.some(x=>x.id === phoneState.id) && phoneState.players.some(x=>x.id === deskState.id), 'Both connections must observe each other in authoritative snapshots');
  await Promise.all([desktop.locator('[data-fr=humans]').filter({hasText:'2'}).waitFor(), phone.locator('[data-fr=humans]').filter({hasText:'2'}).waitFor()]);
  assert.equal(await desktop.getByRole('dialog').count(), 0);
  assert.equal(await phone.getByRole('button',{name:'Admin',exact:true}).count(), 0);
  await until(() => deskState.sent.length && phoneState.sent.length, 'Both render/input loops started');
  const start = deskState.players.find(p => p.id === deskState.id);
  await desktop.keyboard.down('d');
  try {
    await until(() => deskState.sent.some(p => p.x > 0), 'Desktop movement sent');
    await until(() => {
      const now = phoneState.players.find(p => p.id === deskState.id);
      return now && !now.respawn && now.x > start.x + .8;
    }, 'Desktop pilot movement reaches the other player');
  } finally { await desktop.keyboard.up('d'); }

  const standings = desktop.getByRole('button',{name:'Standings',exact:true});
  await standings.click();
  const dialog = desktop.getByRole('dialog',{name:'Live standings'});
  assert.equal(await dialog.isVisible(), true);
  assert.ok(await dialog.getByRole('row').count() >= 3);
  deskState.sent.length = 0;
  await desktop.keyboard.down('d');
  await desktop.keyboard.down('Space');
  try {
    await until(() => deskState.sent.length >= 5, 'Connected game continues receiving neutral input during the open dialog');
    assert.ok(deskState.sent.every(p => p.x === 0 && p.y === 0 && !p.fire));
  } finally { await desktop.keyboard.up('d'); await desktop.keyboard.up('Space'); }
  await desktop.keyboard.press('Escape');
  await dialog.waitFor({state:'hidden'});
  await until(() => standings.evaluate(el => el === document.activeElement), 'Escape restores standings toolbar focus');

  const touch = await context2.newCDPSession(phone);
  const send = (type, points) => touch.send('Input.dispatchTouchEvent', { type, touchPoints:points });
  phoneState.sent.length = 0;
  await send('touchStart', [{ x:84, y:653, id:1 }]);
  await send('touchMove', [{ x:122, y:653, id:1 }]);
  await until(() => phoneState.sent.some(p => p.x > .6), 'A lower-left mobile drag sends drive');
  await send('touchStart', [{ x:122, y:653, id:1 }, { x:276, y:652, id:2 }]);
  await send('touchMove', [{ x:122, y:653, id:1 }, { x:306, y:637, id:2 }]);
  await until(() => phoneState.sent.some(p => p.x > .6 && p.fire), 'The lower-right stick fires while the left remains active');
  await send('touchEnd', []);

  const oldId = deskState.id;
  await Promise.all([localSide.close({code:1012,reason:'UI smoke reconnect'}), serverSide.close({code:1012})]);
  await desktop.locator('.fr-link[data-link=reconnecting]').waitFor();
  await live(desktop).waitFor();
  await until(() => deskState.welcomes > 1 && deskState.id !== oldId && phoneState.players.some(p => p.id === deskState.id), 'Reconnect rejoins and is visible on the other client');

  const guestId = phoneState.id;
  const loadout = phone.getByRole('button',{name:'Loadout',exact:true});
  await loadout.tap();
  const loadoutDrawer = phone.getByRole('dialog',{name:'Loadout'});
  await loadoutDrawer.getByRole('textbox',{name:'Pilot name'}).fill('Pulse Test');
  await loadoutDrawer.getByText('Arc violet',{exact:true}).tap();
  await loadoutDrawer.getByRole('button',{name:'Save loadout'}).tap();
  await loadoutDrawer.getByRole('status').filter({hasText:'Loadout saved.'}).waitFor();
  await loadoutDrawer.getByRole('button',{name:'Close panel'}).tap();
  await until(() => phoneState.id !== guestId && deskState.players.some(p => p.id === phoneState.id && p.name === 'Pulse Test' && p.color === '#db87ff'), 'Guest loadout is visible to the other player after rejoin');
  assert.equal(await loadout.evaluate(el => el === document.activeElement), true);

  const settings = phone.getByRole('button',{name:'Settings',exact:true});
  const preferences = phone.getByRole('dialog',{name:'Settings'});
  await settings.tap();
  await preferences.getByRole('checkbox',{name:'Screen shake'}).uncheck();
  await preferences.getByRole('button',{name:'Save preferences'}).tap();
  await preferences.getByRole('status').filter({hasText:'Preferences saved.'}).waitFor();
  await preferences.getByRole('button',{name:'Close panel'}).tap();
  await phone.reload();
  await live(phone).waitFor();
  await phone.locator('[data-fr=rigName]').filter({hasText:'Pulse Test'}).waitFor();
  await settings.tap();
  assert.equal(await preferences.getByRole('checkbox',{name:'Screen shake'}).isChecked(), false);
  await preferences.getByRole('button',{name:'Close panel'}).tap();

  if (process.env.SCREENSHOT_DIR) {
    await Promise.all([desktop.screenshot({path:`${process.env.SCREENSHOT_DIR}/desktop.png`}), phone.screenshot({path:`${process.env.SCREENSHOT_DIR}/mobile.png`})]);
  }
  assert.deepEqual(deskState.errors, []);
  assert.deepEqual(phoneState.errors, []);
  t.diagnostic(`Local health revision ${revision.version}; renderer telemetry desktop=${deskState.mode ?? 'not yet sampled'}, mobile=${phoneState.mode ?? 'not yet sampled'}`);
});
