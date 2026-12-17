# Flux Ridge release QA

The smoke test drives **two separate anonymous browser contexts** against the built app, not mocks or a game API client. It waits for each guest to spawn without a click, uses normal browser keyboard, mouse and simultaneous touch inputs, and observes read-only `/live` server frames using [Protocol v1](../CONTRACT.md). There are no application test hooks or dependencies added to the app. Observing matching displacement and orb IDs verifies shared multiplayer replication; it is not proof of a human-vs-human elimination. Use [the independent playtest](./PLAYTEST.md) for the rest of the release challenge.

## Run on the candidate build

Use the app directory from the trusted integrated candidate checkout. Start a fresh local guest instance **with no AWS credentials, Cognito configuration, or account/session data**. Node 22.12+ and npm are required. The runner targets only the loopback build and expects no external redirects. The built server must be in development/guest mode for the explicit loopback host.

```sh
npm ci
npm run build
node --test qa/*.test.mjs
revision=$(git rev-parse HEAD)
# Terminal 1, with no production environment or credentials:
env -i PATH="$PATH" HOME=/tmp NODE_ENV=development PORT=8080 RELEASE_SHA="$revision" npm start
# Terminal 2, same checkout:
FLUX_QA_ARTIFACTS=$(mktemp -d /tmp/flux-qa.XXXXXX) node qa/smoke.mjs http://127.0.0.1:8080 "$(git rev-parse HEAD)"
```

If the candidate does not yet include `qa/`, run the QA scripts from a separate QA checkout, and pass the **candidate** full SHA, not the SHA of the checkout containing the QA script. The runner compares it with `/healthz` before admitting any player. Set `FLUX_QA_PLAYWRIGHT` to an absolute path to a local `playwright-core` ESM entry and `FLUX_QA_CHROMIUM` to the associated Chromium executable if outside the employee workspace (defaults: `/app/node_modules/playwright-core/index.mjs` and `/usr/bin/chromium-headless-shell`; tested with Playwright 1.57). Keep the executable matched to your browser installation. Stop the local game after each candidate run.

On a CPU-constrained lab host, `FLUX_QA_LIGHT=1` keeps the same mobile CSS sizes but uses DPR 1 and a 1024×680 desktop (defaults: DPR 2 mobile and 1440×900 desktop). Use `FLUX_QA_SKIP_SCREENSHOTS=1` to remove capture cost when diagnosing controls, and `FLUX_QA_FORCE_2D=1` to disable WebGL and explicitly exercise the fallback. Leave that switch off to verify automatic renderer selection. These switches and the observed renderer are recorded; the fallback is not a WebGL visual sign-off.

### Coverage and evidence

- Instant entry with visible full-screen canvas and live integrity telemetry, no horizontal overflow, independent guests and bots in the same world.
- WASD and arrows move the desktop player in snapshots seen by a peer. Mouse changes aim. Space and primary click each fire a new orb observed by both devices. Releasing controls stops movement and subsequent shots.
- Live standings can open via keyboard, suppress driving, close with Escape and restore focus to its opener.
- A 390×844 touch emulation uses two simultaneous touch contacts to move, aim and fire. Checks the 320×568 portrait fit and expects both inputs to work after resizing to 844×390. Desktop sees the same mobile movement and orbs. This is not a physical phone or mobile Safari check.
- One intentional desktop WebSocket interruption **only on literal loopback**: show Reconnecting, deny one or more retries, observe the mobile client unaffected, restore connectivity, and prove the desktop re-enters without reloading, displays Live, then moves again in the shared world without stuck controls.
- Uncaught exceptions, app asset failures, view crashes and unexpected wire shapes fail the suite. `report.json` states the checked revision and per-stage outcomes. The runner attempts CSS-scale synthetic screenshots on entry, in landscape, and on failure; capture timeouts are recorded separately from game assertions. Use a fresh private artifacts directory per run; keep generated files outside Git and do not include public customer screens. Browser scheduling measurements are lab medians and p95 for idle animation-frame intervals; they are not GPU render times or a performance guarantee. Software rendering, device emulation, and network observation can all affect them.

A fixture pass or a build pass is not a release pass. A failure can come from the harness or the app: capture screenshot/condition/expected SHA, try the same input without interception, then re-run the exact failed scenario after a fix. Displacement checks try multiple directions so blocked spawn positions do not accidentally fail otherwise functioning input. If bots eliminate the player in the no-input measurement window, the result calls that out rather than passing or attributing the death to controls.

### Signed profile + guest and live admin control (loopback fixture)

Run `node qa/identity-loopback.mjs` **after `npm run build`**, from the app directory in a workspace with Chromium and Playwright. The harness has no external target parameter. It drives the built client, real app WebSocket server, simulation, identity session code, profile controls, sign-out and live administrative tuning. Only the OAuth provider and store are stand-ins (a synthetic verified test claim and an in-memory store); the localhost API maps the origin after loopback CSRF validation. It checks the signed-in player appears on the second guest socket, loadout, preference and time persist into a fresh sign-in, and a speed change reaches the guest. Never count this as verification of an actual mailbox, customer credentials, production admin grant or durable AWS storage.

## Public cross-interaction smoke

After the verified owner deployment handoff and managed-browser entry check in [PLAYTEST.md](./PLAYTEST.md), run `node qa/public-smoke.mjs EXPECTED_DEPLOYED_SHA` once for the accepted release using the real DNS path. It is pinned to the one Flux Ridge origin, rejects a revision mismatch before opening guest sessions, and uses two fresh native browser contexts with normal keyboard/mouse and emulated touch. It verifies a movement and matching new orb across contexts in each direction, and rechecks the deployment SHA after play. It does **not** use packet injection, outages, capacity exercise, accounts, screenshots or customer-specific evidence. Do not run it on a timer or as a production load test.
