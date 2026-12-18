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
node journey.mjs --adapter ./wire.mjs --expect-sha EXPECTED_FULL_40_HEX_SHA --out artifacts/live.json
```

On a worker with Playwright and Chromium preinstalled, set `QA_PLAYWRIGHT_MODULE=/app/node_modules/playwright-core QA_CHROMIUM=/usr/bin/chromium-headless-shell`. Supply the expected SHA independently from the release handoff, not from the `/version` response being tested. With no adapter/SHA the runner only checks navigation/layout and leaves gameplay blocked. It exits 1 if an automated check fails, 2 if no check fails but automated checks are blocked, or 0 if all automated checks pass. Manual gates are always marked blocked in this automated output until separately evidenced. Using `--mode integration --origin http://127.0.0.1:8080` or a verified integration HTTPS origin records integration, not live evidence. `--mode fixture` restricts the browser target to loopback and marks synthetic evidence separately. Do not run against a busy public match when a controlled test window is needed; no load testing.

The optional Chromium fixture tests check that a wrong revision or empty canvas cannot be mistaken for a game and verify the isolated reconnect instrumentation against a loopback WebSocket. Their movement/reconnect outcomes validate the runner, not Iron Meridian.

## What the browser cases prove

| Case | Positive evidence required |
|---|---|
| Public entry | Valid browser TLS for the exact origin, successful navigation in both contexts, actual mobile layout viewport/touch, `/healthz` success, exact independently supplied SHA from `/version` in both. |
| Instant live arena | Visible arena surface and advancing accepted world snapshots in both fresh contexts **before** any account or join action. Check visually that it is the rendered world, not just a hidden or ornamental canvas. |
| Guest coexistence | Different guest identities in independent contexts, each seeing the other's live actor. A static arena map key is not proof of shared presence. |
| Desktop | Phone observes desktop translation; independently rotated idle turret without drift; turret rotation combined with translation; and a projectile attributed to that actor. Inputs are browser keyboard/mouse. |
| Phone | Desktop observes phone translation, aim rotation and an attributed shot after a real overlapping Chromium touch gesture, not a desktop click simulation. |
| Combat | Observe synthetic guest B down while the server attributes the kill to synthetic guest A, then B alive with health on both clients. Confirm actionable control and combat readability manually. |
| Reconnect | One extra desktop guest connection transparently forwarded, then only that client's socket cut and restored while the phone keeps receiving world ticks. The desktop reconnects without a document navigation, receives fresh shared state, and can again move in the phone's view. Report whether the same guest actor survives and whether the disconnect notice was checked. The wire-only adapter can detect transport state, not a visible reconnect message. |
| Frame pacing | 2s foreground `requestAnimationFrame` samples on each viewport. Report p50/p95/worst interval and >50ms hitches; cadence is diagnostic, not a GPU benchmark or a verdict. |
| Anonymous admin boundary | Fresh guest `/api/admin` read gets explicit 401/403; no config data printed, no mutation. This does not verify user/admin authorization or write protection. |

`wire.mjs` follows integration contract commit `3c847bb`: it observes only client-received `/ws` frames, strips names, and keeps transient normalization in memory. It implements the read-only cases. Input bindings/coordinates and the duel plan must be mapped to the **actual** client when delivered, then run and reviewed; missing mappings produce `blocked`, never implicit passes. To add mappings, export a new adapter spreading `wire.mjs` and implementing:

- `surface` (strict locator, if more than one canvas); `driveDesktop(page)`, `aimDesktop(page)`, `driveAimDesktop(page)`, `fireDesktop(page)` via Playwright keyboard/mouse. Release pressed controls in `finally` and make movement safe from the nearest border/obstacle. Send the drive/aim inputs while both are active, not sequential taps.
- `driveAimFireTouch(page, send)` via `send(type, [{id,x,y}, …])` with CSS viewport coordinates. Move at least two overlapping contact IDs during the action; use an optional third if fire requires a separate button. Don't change the product's state via DOM dispatch, hidden game hooks, or socket sends.
- `duel(desktop, phone)`: stage both **test** guests in line of sight via normal actions. Shoot only at the phone test guest; use a controlled integration world for spatial setup or stop on public-world interference. Verify recognition of the expected victim, not an unrelated player's death.
- Optional `reconnecting(page)` uses an actual visible user-facing state; `moveMin`, `stillMax`, `aimMin` can be calibrated in world units and radians with justification. If a mapping is invalid on a revision, label it an adapter issue or block, not evidence of a product regression until manually reproduced.

See [release rubric](RELEASE-RUBRIC.md) for manual gates that make the overall recommendation. A fixture validates the tester, not the product. A localhost pass validates that build, not production. The initial public record in `evidence/` was taken before the release signal: DNS did not resolve, so no feature was verified.
