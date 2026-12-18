# Iron Meridian — independent release checks

This directory contains QA only. The browser runner opens the real URL in two fresh, isolated Chromium contexts (1440×900 desktop, 390×844 at DPR 3 with touch), checks the release and anonymous access, and can test the same shared arena via normal inputs. It records statuses, allowlisted reason codes, coarse timings, and selected numeric/boolean measurements. It does not record HARs, traces, screenshots, console messages, actor IDs/names, socket payloads, credentials, or browser storage. Headless Chromium does not establish real phone/GPU performance.

## Reproduce

Requires Node 22+ and Chromium. Run from this directory:

```sh
npm ci
npx playwright-core install chromium
npm test
QA_TEST_BROWSER=1 npm test
mkdir -p artifacts
node journey.mjs --adapter ./cinder-relay.mjs --expect-sha EXPECTED_FULL_40_HEX_SHA --out artifacts/live.json
node ui-review.mjs --expect-sha EXPECTED_FULL_40_HEX_SHA
```

On a worker with Playwright and Chromium preinstalled, set `QA_PLAYWRIGHT_MODULE=/app/node_modules/playwright-core QA_CHROMIUM=/usr/bin/chromium-headless-shell`. Supply the expected SHA independently from the release handoff, not from the `/version` response being tested. With no adapter/SHA the runner only checks navigation/layout and leaves gameplay blocked. It exits 1 if an automated check fails, 2 if no check fails but automated checks are blocked, or 0 if all automated checks pass. Manual gates are always marked blocked in this automated output until separately evidenced. Using `--mode integration --origin http://127.0.0.1:8080` or a verified integration HTTPS origin records integration, not live evidence. `--mode fixture` restricts the browser target to loopback and marks synthetic evidence separately. Do not run against a busy public match when a controlled test window is needed; no load testing.

The optional Chromium fixture tests check that a wrong revision or empty canvas cannot be mistaken for a game and verify the isolated reconnect instrumentation against a loopback WebSocket. Their movement/reconnect outcomes validate the runner, not Iron Meridian.

For a repeatable guest duel, start the exact integration checkout with `PORT=18182 DEV_BOTS=0 RELEASE_SHA=EXPECTED_FULL_40_HEX_SHA npm run dev` and run the journey with `--mode integration --origin http://127.0.0.1:18182`. Repeat with normal bots and `--bot-combat` for loopback bot-credited guest death, respawn and post-respawn control; this deliberately leaves the PvP gate blocked. `--controlled-duel` authorizes the scripted duel in a coordinated quiet public window only; the adapter stands down when external players are present. `--force-fallback` is diagnostic only, explicitly disables browser WebGL and labels evidence. `QA_PROGRESS=1` prints sanitized per-case status to stderr without exposing page/network payloads.

Before public DNS, an operations-verified ALB IPv4 can be used with `--mode integration --stage-ip VERIFIED_STAGE_IP --expect-sha EXPECTED_FULL_40_HEX_SHA` at the canonical origin. `ui-review.mjs` also accepts `--stage-ip VERIFIED_STAGE_IP`. This changes Chromium resolution for that host only; TLS remains enforced, including in-browser `/version` and `/healthz` fetches. It is staging evidence, not a public DNS pass. Do not guess the address or mutate infrastructure or admin settings.

### Exact loopback controls and offline retest

With the independently pinned checkout running guest-only on loopback with `DEV_BOTS=0` and `RELEASE_SHA` set to its actual Git revision:

```sh
node journey.mjs --mode integration --origin http://127.0.0.1:18186 --expect-sha EXPECTED_FULL_40_HEX_SHA \
  --adapter ./cinder-relay.mjs --controls-retest --out artifacts/controls.json
node ui-review.mjs --origin http://127.0.0.1:18186 --expect-sha EXPECTED_FULL_40_HEX_SHA \
  --controls-retest --compare-pacing
```

The journey skips the duel and checks actual gzip snapshots on both clients. It uses two native Chromium contacts on the touch pads, aiming across the drive direction, and requires the desktop peer to see displacement, changed aim at least 1 radian off the movement direction and an attributed shot on the same life. It then toggles Chromium's network offline state for the original desktop context (not a proxy or injected app event), requires the visible offline notice and continued phone ticks, restores the context, and checks for gzip, shared state and movement without navigation. The UI retest checks native keyboard traversal, scoreboard/focus, reachable Audio activation and an active Web Audio context, mute preference on reload, and a fresh unscrolled 320×568 touch layout. It gates on arena, HUD and gameplay touch targets fitting, and reports the utility row fit separately. It does not establish audible output or physical handset behavior. Sequence these commands instead of running them in parallel when collecting RAF data.

## First-minute Cinder Relay review

With the exact guest-only build running on loopback at the default six bots:

```sh
node first-minute.mjs --origin http://127.0.0.1:18184 --expect-sha EXPECTED_FULL_40_HEX_SHA
```

This takes one 60-second run per layout, timing from the live HUD becoming ready. It uses keyboard/mouse and touch controls, tries fixed drive headings (including obstructions), and fires only after detecting an in-frame bot name tag. It records cues, server-confirmed movement, shots, HP losses, deaths and re-entry. A tag can be clipped, omitted or drawn over cover; it is not proof that the corresponding tank or cover is easy to read. A movement stall is a prompt to inspect the route, not proof of a bug or its cause. This scripted check is limited to a private loopback arena; it does not replace representative playtesting or public verification.

## What the browser cases prove

| Case | Positive evidence required |
|---|---|
| Public entry | Valid browser TLS for the exact origin, successful navigation in both contexts, actual mobile layout viewport/touch, `/healthz` success, exact independently supplied SHA from `/version` in both. |
| Instant live arena | Visible arena surface and advancing accepted world snapshots in both fresh contexts **before** any account or join action. Check visually that it is the rendered world, not just a hidden or ornamental canvas. |
| Guest coexistence | Different guest identities in independent contexts, each seeing the other's live actor. A static arena map key is not proof of shared presence. |
| Desktop | Phone observes desktop translation; independently rotated idle turret without drift; turret rotation combined with translation; and a projectile attributed to that actor. Inputs are browser keyboard/mouse. |
| Phone | Desktop observes phone translation, aim rotation and an attributed shot after a real overlapping Chromium touch gesture, not a desktop click simulation. A separate one-contact drive case can verify basic touch movement without firing in a busy arena. |
| Combat | Observe synthetic guest B down while the server attributes the kill to synthetic guest A, then B alive with health on both clients. The separate bot-only case distinguishes credited death and respawn from whether movement was confirmed in the next life. Confirm combat readability manually. |
| Reconnect | One extra desktop guest connection transparently forwarded, then only that client's socket cut and restored while the phone keeps receiving world ticks. Report fresh shared state without navigation separately from once-again-confirmed movement in the phone's view. Also report whether the same guest actor survives and whether the disconnect notice was checked. The wire-only adapter can detect transport state, not a visible reconnect message. |
| Frame pacing | 2s foreground `requestAnimationFrame` samples on each viewport. Report p50/p95/worst interval and >50ms hitches; cadence is diagnostic, not a GPU benchmark or a verdict. |
| Anonymous admin boundary | Fresh guest `/api/admin` read gets explicit 401/403; no config data printed, no mutation. This does not verify user/admin authorization or write protection. |

`wire.mjs` follows the integration contract: it observes only client-received `/ws` frames (including actual client-negotiated gzip snapshots), strips names, and keeps transient normalization in memory. `cinder-relay.mjs` maps the shipped WASD and pointer bindings, actual touch pads, and visible connection states. In a controlled duel it approaches only the test peer via WASD and aims at the peer's visible callsign or its estimated on-screen ground projection, letting the server adjudicate all gameplay. `ui-review.mjs` checks keyboard traversal and measures the actual portrait/landscape controls and HUD. `--compare-pacing` compares a blank tab, idle and held movement in a single foreground context; only loopback adds sustained fire. A short sample keeps the observed interval count and reason instead of inventing a percentile. A new life interrupting a movement observation is reported separately from zero motion during a full live observation. Missing mappings produce `blocked`, never implicit passes. To update mappings, export a new adapter spreading `wire.mjs` and implementing:

- `surface` (strict locator, if more than one canvas); `driveDesktop(page)`, `aimDesktop(page)`, `driveAimDesktop(page)`, `fireDesktop(page)` via Playwright keyboard/mouse. Release pressed controls in `finally` and make movement safe from the nearest border/obstacle. Send the drive/aim inputs while both are active, not sequential taps.
- `driveAimFireTouch(page, send)` via `send(type, [{id,x,y}, …])` with CSS viewport coordinates. Move at least two overlapping contact IDs during the action; use an optional third if fire requires a separate button. Don't change the product's state via DOM dispatch, hidden game hooks, or socket sends.
- `driveTouch(page, send)` to test one-contact translation and avoid any automatic turret fire when other participants are present.
- `duel(desktop, phone)`: stage both **test** guests in line of sight via normal actions. Shoot only at the phone test guest; use a controlled integration world for spatial setup or stop on public-world interference. Verify recognition of the expected victim, not an unrelated player's death.
- Optional `reconnecting(page)` uses an actual visible user-facing state; `moveMin`, `stillMax`, `aimMin` can be calibrated in world units and radians with justification. If a mapping is invalid on a revision, label it an adapter issue or block, not evidence of a product regression until manually reproduced.

See the [release rubric](RELEASE-RUBRIC.md) for manual gates that make the overall recommendation and the [62f042d public](evidence/2026-12-18-62f042d-public-notes.md) and [TLS stage](evidence/2026-12-18-62f042d-stage-notes.md) notes for the launch evidence. A fixture validates the tester, not the product. A localhost pass validates that build, not production. The initial public record in `evidence/` was taken before the release signal: DNS did not resolve, so no feature was verified then.
