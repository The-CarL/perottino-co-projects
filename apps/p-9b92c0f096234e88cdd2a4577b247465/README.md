# Iron Meridian

A real-time browser tank arena set in a stranded industrial relay outpost. Open the arena URL to play as a guest; accounts are optional. All clients in this deployment see the same authoritative battlefield. This repository contains the engineering and deployment sources, not generated secrets or user data.

[Play Iron Meridian](https://game.apps.co.carloperottino.com) · [First-release verification and limits](./RELEASE.md) · [Operations runbook](./infra/RUNBOOK.md)

## Play

- Desktop: move with **WASD** or arrow keys; aim with the pointer and fire with the primary button.
- Touch: use the left control to move and the right control to aim/fire independently.
- After destruction, wait for respawn and re-enter from your new position. Guests and registered players share the same rules; account customization is cosmetic.

## Develop and verify

Install **Node 22+**. Within this app directory:

```sh
npm ci
npm test
```

The [integration contract](./CONTRACT.md) documents the authoritative simulation, compatible protocol, and launch acceptance gates. See the identity and infrastructure guides for running the fully integrated stack in its intended environment. Set `PUBLIC_ORIGIN` to the exact browser origin, including local port when developing. The browser rejects mixed content; production needs HTTPS plus working WSS, not HTTP polling. `/version` reports the live revision and `/healthz` reports whether the task accepts traffic.

## Operations

`/admin` is the operations console. The browser UI itself is public; the API requires an authorized, verified session. Gameplay changes are validated, conditional on the most recently read ruleset revision, durably saved, and applied to the current world without deploying. A stale form never silently overwrites a newer settings write. The arena sends aggregate telemetry, not account names or player IPs.

The single arena model deliberately favors one shared world over split rooms. Keep one authoritative task until persistent state transfer or explicit sharding is designed. A deployment/replacement interrupts the live simulation; clients reconnect and durable accounts/settings are separate from transient combat state. Treat increasing instance count as a design change, not a scaling knob. Keep the previous image digest and task definition for rollback. Competitive play over long intercontinental distances, high-concurrency capacity, and fleet-wide failover require separate validation and improvements.

For fast rendering/gameplay work without touching real accounts, `npm run dev` serves a **guest-only** instance on `http://127.0.0.1:8080`; use exactly that origin. With Playwright and Chromium available, `node tools/arena-account-ui-check.mjs` exercises the embedded account terminal with a fixture response on that live loopback arena. `node tools/admin-ui-check.mjs` exercises the actual admin UI, rules engine and live WebSocket bot count using isolated loopback auth/storage fixtures. Neither proves a live account or owner enrollment. To include the browser account tests in `npm test` on the employee worker, set `IRON_ACCOUNT_PLAYWRIGHT=/app/node_modules/playwright-core` and `IRON_ACCOUNT_CHROMIUM=/usr/bin/chromium-headless-shell`. `node tools/local-capacity.mjs 24 8` samples a synthetic loopback load; it is not a load test against production. `node test/public-smoke.mjs FULL_RELEASE_SHA` verifies the live release and two anonymous WSS clients.

For a bounded applied-snapshot freshness comparison, `node tools/snapshot-age.mjs FULL_RELEASE_SHA [ORIGIN] [SECONDS]` accepts only the game origin or a loopback fixture, launches a fresh foreground Chromium tab, and uses ordinary movement/fire inputs. Install `playwright-core` and Chromium (or supply `QA_PLAYWRIGHT_MODULE` and `QA_CHROMIUM`). Run against the authorized project only and do not run this along with frame-pacing tests in the same worker. It appends a read-only observer to the client module **in that browser**, verifies `/version`, and reports server snapshot broadcast to accepted client buffer age separately from animation-frame cadence. This wall-clock measure includes transit/scheduling and assumes clocks do not materially skew; it is neither network RTT nor input-to-photon latency. Compare like-for-like viewport, renderer, activity and time windows. Run the uninstrumented guest and reconnect checks separately.
