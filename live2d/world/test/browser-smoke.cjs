'use strict';

// Optional loopback HTTPS smoke for the actual browser cookie/fetch mechanism.
// Uses a disposable self-signed certificate; does not verify public TLS or a UI.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdtemp, readFile, rm } = require('node:fs/promises');
const { createServer } = require('node:https');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { createPlayHandler } = require('../api.cjs');
const { createMemoryStore } = require('../store.cjs');

async function main() {
  const { chromium } = require(process.env.PLAYWRIGHT_CORE ?? '/app/node_modules/playwright-core');
  const directory = await mkdtemp(join(tmpdir(), 'lantern-play-https-'));
  let browser;
  let server;
  let now = 1_700_000_000_000;
  try {
    execFileSync('python3', ['-c', `
import datetime, ipaddress, sys
from pathlib import Path
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import NameOID
base = Path(sys.argv[1])
key = ec.generate_private_key(ec.SECP256R1())
subject = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "127.0.0.1")])
now = datetime.datetime.now(datetime.timezone.utc)
cert = (x509.CertificateBuilder().subject_name(subject).issuer_name(subject)
    .public_key(key.public_key()).serial_number(x509.random_serial_number())
    .not_valid_before(now - datetime.timedelta(minutes=1))
    .not_valid_after(now + datetime.timedelta(hours=1))
    .add_extension(x509.SubjectAlternativeName([x509.IPAddress(ipaddress.ip_address("127.0.0.1"))]), critical=False)
    .sign(key, hashes.SHA256()))
(base / "local.key").write_bytes(key.private_bytes(serialization.Encoding.PEM,
    serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))
(base / "local.crt").write_bytes(cert.public_bytes(serialization.Encoding.PEM))
`, directory], { stdio: ['ignore', 'ignore', 'inherit'] });
    let play;
    server = createServer({
      key: await readFile(join(directory, 'local.key')), cert: await readFile(join(directory, 'local.crt')),
    }, async (req, res) => {
      if (req.url === '/') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end('<!doctype html><title>Lantern Relay API smoke</title>');
        return;
      }
      let body = '';
      for await (const chunk of req) body += chunk;
      const [rawPath, rawQueryString] = req.url.split('?');
      const output = await play({ rawPath, rawQueryString, body, headers: req.headers,
        requestContext: { http: { method: req.method } } });
      res.writeHead(output.statusCode, { ...output.headers, ...(output.cookies ? { 'set-cookie': output.cookies } : {}) });
      res.end(output.body);
    });
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const origin = `https://127.0.0.1:${server.address().port}`;
    const store = createMemoryStore();
    const newHandler = () => createPlayHandler({ origin, store, clock: () => now });
    play = newHandler();
    browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? '/usr/bin/chromium-headless-shell' });
    const contexts = await Promise.all(Array.from({ length: 2 }, () => browser.newContext({ ignoreHTTPSErrors: true })));
    const pages = await Promise.all(contexts.map(async (context) => {
      const tab = await context.newPage();
      await tab.goto(origin);
      return tab;
    }));
    const call = (tab, route, data) => tab.evaluate(async ({ route, data }) => {
      const response = await fetch(`/api/play/${route}`, data === undefined ? { cache: 'no-store' } : {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data),
      });
      return { status: response.status, data: await response.json() };
    }, { route, data });
    const [a, b] = await Promise.all(pages.map((tab) => call(tab, 'join', {})));
    assert.equal(a.status, 200);
    assert.equal(b.status, 200);
    assert.notEqual(a.data.self.id, b.data.self.id);
    for (const [i, ctx] of contexts.entries()) {
      const flags = (await ctx.cookies()).filter((cookie) => cookie.name === '__Host-lantern-guest')
        .map(({ httpOnly, secure, sameSite }) => ({ httpOnly, secure, sameSite }));
      assert.deepEqual(flags, [{ httpOnly: true, secure: true, sameSite: 'Strict' }]);
      assert.equal(await pages[i].evaluate(() => document.cookie.includes('__Host-lantern-guest')), false);
      assert.equal((await call(pages[i], 'state')).status, 200);
    }
    const first = (await call(pages[0], 'state?since=0')).data;
    assert.equal(first.players.length, 2);
    assert.equal(first.self.id, a.data.self.id);
    assert.equal(first.events.filter((event) => event.type === 'join').length, 2);
    now += 125;
    const moving = await call(pages[0], 'input', { seq: 1, dx: -1, dy: 0 });
    assert.equal(moving.status, 200);
    const advanced = moving.data.players.find((player) => player.id === first.self.id);
    assert.ok(advanced.x < first.players.find((player) => player.id === first.self.id).x);
    await contexts[0].setOffline(true);
    await assert.rejects(call(pages[0], 'state'));
    now += 16_000;
    assert.equal((await call(pages[1], 'state')).data.players.length, 1);
    play = newHandler(); // new request handler; same store, just as with another Lambda instance
    await contexts[0].setOffline(false);
    await pages[0].close();
    const replacement = await contexts[0].newPage();
    await replacement.goto(origin);
    const resumed = await call(replacement, 'state');
    assert.equal(resumed.status, 200);
    assert.equal(resumed.data.self.id, a.data.self.id);
    assert.equal(resumed.data.self.lastSeq, 1);
    assert.deepEqual(resumed.data.players.find((p) => p.id === a.data.self.id), advanced);
    assert.equal(resumed.data.events.filter((event) => event.type === 'join').length, 0);
    assert.equal((await call(pages[1], 'state')).data.players.length, 2);
    console.log('PASS: two Chromium contexts on loopback HTTPS; secure private cookies, peer presence, offline/return, same public ID/position/sequence in a replacement tab.');
  } finally {
    if (browser) await browser.close();
    if (server?.listening) await new Promise((resolve) => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
