import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || '/app/node_modules/playwright-core');
const executablePath = process.env.CHROMIUM_PATH || '/usr/bin/chromium-headless-shell';
const mime = { js: 'text/javascript', css: 'text/css', woff2: 'font/woff2' };

// Contract fixture: a bright stand-in for the canvas. It exercises the production HUD,
// with a deliberately minimal panel spy. It does not stand in for integrated identity QA.
const fixture = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>Flux Ridge HUD test</title>
<link rel="stylesheet" href="/hud.css"><style>body{margin:0} #arena,#hud{position:absolute;inset:0} #arena{width:100%;height:100%;background:linear-gradient(151deg,#a8e8f0,#e2ded0 29%,#a65d32 34%,#e9b67f 60%,#4c8f84);touch-action:none} #hud{pointer-events:none}</style><canvas id="arena"></canvas><div id="hud"></div>
<script type="module">
import {createHud} from '/hud.js';
const map = {name:'Sunwell Junction',width:184,height:132,obstacles:[{x:116,y:28,w:22,h:12,type:'building'},{x:82,y:52,w:13,h:7,type:'tank'}]};
const pilot = {id:'me',name:'Arc Pilot',x:92,y:65,aim:-.25,hp:79,maxHp:100,kills:3,deaths:1,streak:2,shield:0,respawn:0};
const rival = {id:'rival',name:'<Scout & Co.>',x:134,y:74,hp:49,kills:4,deaths:1};
const bot = {id:'bot',name:'SUNDOG',x:38,y:30,hp:100,kills:1,deaths:4,bot:true};
const frame = {id:'me',profile:{name:pilot.name,preferences:{shake:true}},ping:32,players:[pilot,rival,bot],pickups:[{x:92,y:66,type:'flux'}],events:[]};
const hardware = {section:null};
const ui = createHud(document.querySelector('#hud'),{}, {map,attachPanels:()=>({open:section=>hardware.section=section,close:()=>hardware.section=null,update(){},blocked:()=>!!hardware.section,dispose(){hardware.section=null}})});
window.hud = {ui, hardware, frame, pilot};
</script>`;

function startFixture() {
  const server = createServer(async (req, res) => {
    if (req.url === '/') {
      res.setHeader('content-type', 'text/html; charset=utf-8');
      res.end(fixture);
      return;
    }
    if (!/^\/(?:[\w.-]+\.(?:js|css)|fonts\/[\w.-]+\.woff2)$/.test(req.url)) {
      res.writeHead(404).end();
      return;
    }
    try {
      const file = await readFile(new URL(`..${req.url}`, import.meta.url));
      res.setHeader('content-type', mime[req.url.split('.').at(-1)]);
      res.end(file);
    } catch {
      res.writeHead(404).end();
    }
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}

const overlaps = (a,b) => a.x < b.x+b.width && b.x < a.x+a.width && a.y < b.y+b.height && b.y < a.y+a.height;
const cases = [
  { name:'desktop', width:1440, height:900 },
  { name:'mobile portrait', width:390, height:844, touch:true },
  { name:'small mobile portrait', width:320, height:568, touch:true },
  { name:'mobile landscape', width:568, height:320, touch:true },
  { name:'wide mobile landscape', width:844, height:390, touch:true },
];

await test('Flux Ridge HUD in Chromium', async t => {
  const server = await startFixture();
  const browser = await chromium.launch({ executablePath, args: ['--no-sandbox'] });
  t.after(async () => { await browser.close(); await new Promise(resolve => server.close(resolve)); });
  const url = `http://127.0.0.1:${server.address().port}/`;
  for (const {name,width,height,touch} of cases) await t.test(name, async t => {
    const context = await browser.newContext({ viewport:{width,height}, isMobile:!!touch, hasTouch:!!touch, deviceScaleFactor:touch?2:1 });
    t.after(() => context.close());
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(url);
    await page.waitForFunction(() => !!window.hud);
    if (touch && width > height) {
      // Simulate extra hardware insets in headless Chromium (the CSS reads env() on devices).
      await page.locator('#hud').evaluate(root => {
        root.style.setProperty('--fr-left', '28px');
        root.style.setProperty('--fr-right', '24px');
      });
    }
    const initial = await page.evaluate(() => document.elementFromPoint(innerWidth/2,innerHeight/2).id);
    assert.equal(initial, 'arena');
    assert.equal(await page.evaluate(() => hud.ui.blocked()), false);
    assert.equal(await page.locator('.fr-link-status').textContent(), 'Linking');
    await page.evaluate(() => { hud.ui.status('online'); hud.ui.update(hud.frame); });
    await page.evaluate(() => document.fonts.ready);
    const rect = selector => page.locator(selector).boundingBox();
    const hints = await page.evaluate(() => {
      const visible = selector => !!document.querySelector(selector).getClientRects().length;
      const box = document.querySelector('.fr-hints').getBoundingClientRect().toJSON();
      return {box,desktop:visible('.fr-hints-desktop'),touch:visible('.fr-hints-touch')};
    });
    assert.equal(hints.desktop, !touch);
    assert.equal(hints.touch, !!touch);
    if (touch && width > height) {
      const rigCenter = {x:width/2-22, y:height/2-20, width:44, height:40};
      assert.ok(!overlaps(hints.box, rigCenter), 'first-use hints keep the camera-centered rig visible');
      const feedback = await page.evaluate(() => {
        hud.ui.update({...hud.frame,events:[{type:'pickup',id:'me',kind:'flux'}]});
        const blocks = ['.fr-hints','.fr-notice','.fr-brand','.fr-tools','.fr-link','.fr-rig','.fr-radar'];
        const boxes = blocks.map(selector => [selector,document.querySelector(selector).getBoundingClientRect().toJSON()]);
        hud.ui.status('connecting'); hud.ui.status('online'); hud.ui.update(hud.frame);
        return boxes;
      });
      for (const [panel,bounds] of feedback.slice(0,2)) {
        assert.ok(bounds.width && bounds.height, `${panel} remains visible`);
        assert.ok(!overlaps(bounds, rigCenter), `${panel} keeps the centered rig clear even when feedback and hints coexist`);
        for (const [header,headerBounds] of feedback.slice(2)) {
          assert.ok(!overlaps(bounds, headerBounds), `${panel} leaves the visible ${header} unobscured`);
        }
      }
    }
    assert.equal(await page.locator('.fr-link-status').textContent(), 'Live');
    assert.equal(await page.locator('[data-fr=ping]').textContent(), '32');
    assert.equal(await page.locator('[data-fr=pilotLabel]').textContent(), 'Pilots');
    assert.equal(await page.locator('[data-fr=droneLabel]').textContent(), 'Drone');
    assert.equal(await page.getByRole('meter', {name:'Rig integrity'}).getAttribute('aria-valuenow'), '79');
    assert.equal(await page.locator('[data-fr=tags]').textContent(), '3');
    assert.equal(await page.locator('[data-fr=downs]').textContent(), '1');
    assert.equal(await page.locator('[data-fr=streak]').textContent(), '2');
    assert.equal(await page.getByRole('button',{name:'Admin',exact:true}).count(), 0);
    assert.equal(await page.getByRole('button',{name:'Account',exact:true}).getAttribute('aria-description'), 'Guest');
    assert.equal(await page.locator('.fr-leader-name').first().textContent(), '<Scout & Co.>');
    const radarHasSelf = await page.locator('.fr-radar-canvas').evaluate(canvas => {
      const rgba = canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;
      for (let i=0;i<rgba.length;i+=4) if (rgba[i]===39&&rgba[i+1]===223&&rgba[i+2]===250) return true;
      return false;
    });
    assert.equal(radarHasSelf, true, 'north-up radar contains the local cyan reticle');

    const standButton = page.getByRole('button',{name:'Standings',exact:true});
    await standButton.click();
    assert.equal(await page.evaluate(() => hud.ui.blocked()), true);
    const dialog = page.getByRole('dialog',{name:'Live standings'});
    assert.equal(await dialog.isVisible(), true);
    assert.equal(await dialog.getByRole('row').count(), 4);
    assert.match(await dialog.locator('tr[data-self=true]').innerText(), /Arc Pilot · You/);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !hud.ui.blocked());
    assert.equal(await standButton.evaluate(button => button === document.activeElement), true);

    await page.getByRole('button',{name:'Loadout',exact:true}).click();
    assert.equal(await page.evaluate(() => [hud.hardware.section,hud.ui.blocked()].join()), 'loadout,true');
    await page.evaluate(() => { hud.hardware.section = null; });
    await page.evaluate(() => hud.ui.update({...hud.frame,session:{admin:true,profile:hud.frame.profile}}));
    assert.equal(await page.getByRole('button',{name:'Admin',exact:true}).isVisible(), true);
    assert.ok(!overlaps(await rect('.fr-brand'),await rect('.fr-tools')), 'full admin toolbar fits alongside the wordmark');
    assert.ok(!overlaps(await rect('.fr-link'),await rect('.fr-tools')), 'link readings do not intersect the toolbar');
    if (touch) {
      const nonTouch = await page.evaluate(() => [[.25,.7],[.75,.7],[.2,.9],[.8,.9]].map(([x,y])=>document.elementFromPoint(innerWidth*x,innerHeight*y).id));
      assert.deepEqual(nonTouch,['arena','arena','arena','arena']);
      for (const selector of ['.fr-tools','.fr-rig','.fr-radar','.fr-hints']) {
        const b = selector === '.fr-hints' ? hints.box : await rect(selector);
        assert.ok(b.y+b.height<=height*.6, `${selector} does not enter the mobile control area (bottom: ${b.y+b.height})`);
        assert.ok(b.x >= (width>height?28:10) && b.x+b.width <= width-(width>height?24:10), `${selector} remains inside the safe width`);
      }
    }
    await page.evaluate(() => {
      hud.ui.dismissHints();
      hud.ui.update({...hud.frame,players:[{...hud.pilot,hp:4},hud.frame.players[2]]});
    });
    assert.equal(await page.locator('[data-fr=hints]').isVisible(), false);
    assert.equal(await page.locator('[data-fr=pilotLabel]').textContent(), 'Pilot');
    assert.equal(await page.getByRole('meter', {name:'Rig integrity'}).getAttribute('aria-valuenow'), '4');
    const fillFraction = await page.locator('.fr-health-fill').evaluate(fill => fill.getBoundingClientRect().width / fill.parentNode.getBoundingClientRect().width);
    assert.ok(Math.abs(fillFraction-.04)<.002, `4% HP renders an actual 4% bar (measured ${fillFraction})`);
    if (touch && width === 390) {
      assert.ok((await rect('.fr-rig')).width <= 134, 'personal telemetry is compact at 390px');
      assert.ok((await rect('.fr-radar')).width <= 106, 'radar is compact at 390px');
    }
    await page.evaluate(() => hud.ui.update({...hud.frame, me:{...hud.pilot,hp:0,respawn:1500},events:[{type:'kill',killer:'rival',victim:'me'}]}));
    assert.equal(await page.locator('[data-fr=noticeTitle]').textContent(), 'Rig down');
    assert.equal(await page.locator('[data-fr=noticeCount]').textContent(), '2s');
    assert.equal(await page.locator('[data-fr=noticeDetail]').textContent(), 'Tagged by <Scout & Co.>');
    if (touch) {
      const notice = await rect('.fr-notice');
      assert.ok(notice.y+notice.height<=height*.6, 'respawn notice stays above the mobile controls');
      for (const selector of ['.fr-rig','.fr-radar']) {
        assert.ok(!overlaps(notice,await rect(selector)), `respawn notice does not obscure ${selector}`);
      }
    }
    await page.evaluate(() => hud.ui.update({...hud.frame,me:{...hud.pilot,hp:100,shield:1600},events:[{type:'spawn',id:'me'}]}));
    assert.equal(await page.locator('[data-fr=notice]').isVisible(), false);
    assert.equal(await page.locator('[data-fr=condition]').textContent(), 'Shielded');
    await page.evaluate(() => hud.ui.update({...hud.frame,events:[{type:'kill',killer:'me',victim:'rival',streak:3}]}));
    assert.equal(await page.locator('[data-fr=noticeTitle]').textContent(), '3 tag streak');
    await page.evaluate(() => hud.ui.status('reconnecting'));
    assert.equal(await page.locator('.fr-link-status').textContent(), 'Reconnecting');
    assert.equal(await page.locator('[data-fr=ping]').textContent(), '–');
    assert.equal(await page.locator('[data-fr=condition]').textContent(), 'Link lost');
    assert.equal(await page.locator('[data-fr=notice]').isVisible(), false);
    await page.evaluate(() => { hud.ui.status('full'); });
    assert.equal(await page.locator('.fr-link-status').textContent(), 'Arena full');
    await page.evaluate(() => { hud.ui.status('offline'); });
    assert.equal(await page.locator('.fr-link-status').textContent(), 'Offline');
    await page.evaluate(() => { hud.ui.status('online'); hud.ui.update(hud.frame); });
    assert.equal(await page.locator('.fr-link-status').textContent(), 'Live');
    assert.equal(await page.locator('[data-fr=condition]').textContent(), 'Online');
    if (process.env.SCREENSHOT_DIR) await page.screenshot({path:`${process.env.SCREENSHOT_DIR}/${name.replaceAll(' ','-')}.png`});
    assert.deepEqual(errors,[]);
    await page.evaluate(() => hud.ui.dispose());
    assert.equal(await page.locator('.fr-hud').count(), 0);
  });
});
