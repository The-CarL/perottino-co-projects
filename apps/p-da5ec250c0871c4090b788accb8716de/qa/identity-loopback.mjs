// Browser regression for session/guest/admin integration. No real credentials are used.
// Stub only OAuth and persistence on an isolated loopback listener; never exported or bundled.
const { chromium } = await import(
  process.env.FLUX_QA_PLAYWRIGHT ||
    "/app/node_modules/playwright-core/index.mjs"
);
import { once } from "node:events";
import { inflateRawSync } from "node:zlib";
import { createRequire } from "node:module";
import assert from "node:assert/strict";
const app = process.cwd();
const { createIdentityService } = await import(
  `${app}/server/identity/index.js`
);
const { createService } = await import(`${app}/server/service.js`);
const { nextProgression } = await import(`${app}/server/identity/profile.js`);
const { ORIGIN } = await import(`${app}/server/identity/product.js`);
const { WebSocket } = createRequire(`${app}/server/index.js`)("ws");
const db = new Map();
let latest,
  config = null;
const store = {
  async loadConfig() {
    return config;
  },
  async saveConfig(c) {
    config = c;
  },
  async loadWorld() {},
  async saveWorld() {},
  async get(k) {
    return db.get(k);
  },
  async put(k, v) {
    db.set(k, v);
  },
  async remove(k) {
    const old = db.get(k);
    db.delete(k);
    return old;
  },
  async updateProfile(k, p) {
    const row = { ...db.get(k), ...p };
    db.set(k, row);
    return row;
  },
  async record(k, d) {
    const row = db.get(k);
    db.set(k, { ...row, progression: nextProgression(row?.progression, d) });
  },
};
const adminEmail = "test-player@example.invalid";
const oauth = {
  issuer: "https://fixture.invalid",
  start(action, { nonce, state }) {
    latest = nonce;
    return `/auth/callback?state=${state}&code=fixture`;
  },
  async exchange() {
    return {
      iss: this.issuer,
      email: adminEmail,
      sub: "unit-verified-admin",
      email_verified: true,
      nonce: latest,
    };
  },
  logoutUrl() {
    return "/";
  },
};
const identity = createIdentityService({ store, oauth, adminEmail });
const original = identity.request;
// Loopback: HTTP checked the localhost Origin. Exercise identity's second origin check as expected by production.
identity.request = (req, res, body) =>
  original(
    {
      ...req,
      url: req.url,
      method: req.method,
      headers: { ...req.headers, origin: ORIGIN },
    },
    res,
    body,
  );
const svc = await createService({ folder: `${app}/dist/public`, identity });
svc.server.listen(0, "127.0.0.1");
await once(svc.server, "listening");
const origin = `http://127.0.0.1:${svc.server.address().port}`;
const browser = await chromium.launch({
  executablePath:
    process.env.FLUX_QA_CHROMIUM || "/usr/bin/chromium-headless-shell",
  args: ["--disable-gpu"],
});
const guest = new WebSocket(origin.replace("http://", "ws://") + "/live", {
  origin,
});
let shared = false,
  change = false;
guest.on("message", (data, binary) => {
  const packet = JSON.parse((binary ? inflateRawSync(data) : data).toString());
  if (
    binary &&
    packet.players.filter((p) => !p.bot).length === 2 &&
    packet.players.some((p) => p.name === "Cobalt")
  )
    shared = true;
  if (packet.type === "config" && packet.config.speed === 12) change = true;
});
try {
  await once(guest, "open");
  guest.send(JSON.stringify({ type: "join" }));
  const page = await browser.newPage({ viewport: { width: 980, height: 650 } });
  page.setDefaultTimeout(40000);
  page.on("pageerror", (e) => console.log("Page exception:", e.name));
  const menu = (section) => page.locator(`[data-fr-open=${section}]`);
  const action = (name) =>
    page.getByRole("button", { name, exact: true }).click();
  async function close() {
    if (await page.locator("dialog[open]").count())
      await page.keyboard.press("Escape");
  }
  async function login() {
    await page.goto(origin + "/api/auth/login");
    await menu("admin").waitFor();
    console.log("Fixture OAuth callback and verified admin menu visible");
  }
  await login();
  await menu("loadout").click();
  await page.getByRole("textbox", { name: "Pilot name" }).fill("Cobalt");
  await page.getByText("Arc violet", { exact: true }).click();
  await action("Save loadout");
  await page.waitForFunction(
    () => document.querySelector("[data-fr=rigName]")?.textContent === "Cobalt",
  );
  await close();
  await menu("settings").click();
  await page.getByText("Arena sound", { exact: true }).click();
  await action("Save preferences");
  await page.waitForFunction(
    async () =>
      !(await (await fetch("/api/session")).json()).session.profile.preferences
        .sound,
  );
  await close();
  console.log(
    "Loadout + preference saved, reconnect shared with guest:",
    shared,
  );
  assert(shared);
  await menu("admin").click();
  const speed = page.locator("input[name=speed]");
  await speed.fill("12");
  await action("Apply arena tuning");
  await page.waitForFunction(
    async () => (await (await fetch("/api/admin")).json()).config.speed === 12,
  );
  await close();
  assert(change);
  console.log("Speed changes saved and broadcast to guest");
  await menu("account").click();
  await action("Sign out");
  await page.waitForFunction(
    async () => !(await (await fetch("/api/session")).json()).session,
  );
  console.log("Logout revoked session");
  await page.waitForLoadState("networkidle");
  await login();
  const state = await page.evaluate(async () => {
    const p = (await (await fetch("/api/session")).json()).session.profile;
    return [
      p.name,
      p.color,
      p.preferences.sound,
      p.progression.seconds > 0,
      (await (await fetch("/api/admin")).json()).config.speed,
    ];
  });
  console.log("Fresh login", state);
  assert.deepEqual(state, ["Cobalt", "#db87ff", false, true, 12]);
} finally {
  guest.terminate();
  await browser.close();
  await svc.shutdown();
}
