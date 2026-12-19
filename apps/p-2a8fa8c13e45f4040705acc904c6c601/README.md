# Iron Meridian

A real-time 3D multiplayer tank arena. Share the battlefield URL, not a lobby code. Guests and signed-in pilots use the same server-authoritative world; accounts save identity, cosmetics and career rather than confer combat advantages.

Production target: <https://game.apps.co.carloperottino.com>. The live revision is served by `GET /healthz` (no player data). See [protocol and component boundaries](CONTRACT.md), the [release record](docs/release.md), [operating steps](docs/ops.md), [independent QA](docs/qa.md), and the [account runbook](identity/RUNBOOK.md).

The browser's pinned Three.js WebGL modules are distributed under the MIT license; the complete notice is available at `/vendor/three-license.txt`.

## Run from this directory

Install Node.js 22 or later. `npm ci` installs pinned modules and `npm test` runs the Node test suite. `npm audit --omit=dev` checks the production dependency tree. Run `npm start` with the identity settings supplied by the identity runbook. By default development binds `127.0.0.1` and the browser origin is `http://localhost:8080`; open precisely that URL, or explicitly set `PUBLIC_ORIGIN=http://127.0.0.1:8080` to use the numeric host. No third-party CDN is required for client code. Always use a separate browser context when verifying two identities.

Production process settings: `NODE_ENV=production`, `PORT=8080`, `PUBLIC_ORIGIN=https://game.apps.co.carloperottino.com`, and full Git `RELEASE_SHA`. Only the owned load balancer should be able to reach the process. Do not expose the task networking directly. Additional data-service environment settings come from the identity runbook. Keep credentials, identity tokens and authentication codes out of source and operation evidence.

### Measure normal play on loopback

With the full application running, use `node scripts/bench-local.mjs http://localhost:8080 4 8` for four clients over eight seconds. To measure a larger local fleet, use Linux and the numeric loopback origin for both server and benchmark (`http://127.0.0.1:8080 16 8`); the clients use multiple loopback sources to exercise normal per-source limits. The tool reports input-to-authoritative-ack time, snapshot cadence and decoded bytes, and asserts all clients shared one world. The results include simulation/snapshot waiting time and the local process load, not Internet latency, browser GPU performance or WAN capacity.

## Release checks

1. Build from a reviewed clean revision. Validate dependencies, simulation, authentication/permissions, and infrastructure deterministically. Confirm the exact source SHA, image digest, task revision and one-active-server policy.
2. Exercise the deployed TLS/WSS path from two independent browser contexts, a widescreen desktop and a mobile touch context. No lobby or required sign-in. Confirm both pilots see each other, independent aim, movement, hits, a death with respawn, and reconnect. Record platform/viewport and distinguish emulation from hardware.
3. Verify live persistence, denied cross-account/admin access and sign-out. Verify confirmation and recovery with an authorized controlled test mailbox if available. A synthetic confirmed account is not evidence of email delivery. Do not test with the founder’s address. Test bot count effects and restore the original configuration. Grant the founder role only after authentic verified registration and pinning to the verified subject through the documented grant procedure.
4. Review performance, visuals, operational health, current recurring cost and limitations. Keep an independently reviewed evidence summary and a known good rollback reference. The operator should be able to roll back the app without erasing profiles or stats.

A one-region authoritative process provides co-presence, not uniform worldwide latency or high availability. A process replacement resets the in-progress battle; persisted accounts and live configuration must survive it. Do not add replicas to the realtime service without a plan for shared authority and routing.
