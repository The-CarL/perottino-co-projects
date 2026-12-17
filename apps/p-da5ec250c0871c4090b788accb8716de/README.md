# Flux Ridge

An original, drop-in multiplayer arcade game at **https://game.apps.co.carloperottino.com**. Drive a tread rig around Sunwell Junction, tag other pilots with energy orbs, and top the live standings. No sign-in or menu required.

## Playing

- **Desktop:** Drive with WASD or arrows. Aim with the pointer; hold click or Space to fire.
- **Touch:** Start anywhere left of center and drag to drive. Drag on the right to aim and fire. Release to stop. Use both thumbs at once.
- Break line of sight with the cargo and industrial cover. Repair on the green pads, or risk the central junction to collect an overdrive boost. After a short automatic rebuild, firing ends your spawn shield early. Bot runs rotate so new pilots can challenge the standings.
- **Loadout** changes your callsign and paint. **Settings** controls sound and motion effects. Guest choices stay in this browser. **Account** offers registration, sign-in, verification and recovery via Amazon Cognito; a verified account also saves lifetime performance and milestones. Opening menus stops local input, not the world. One active rig per account. Three idle minutes release a slot; tap to resume.
- Hardware WebGL2 uses the Three.js canyon; software-only devices have an illustrated Canvas2D view of the same live world. `?graphics=2d` explicitly requests the lightweight view, `?graphics=3d` attempts Three.js even on software GPUs. No install, music, third-party tracking scripts or externally hosted assets.

## Run and test

Node 22.12+ and npm, from this directory:

```sh
npm ci
npm test
npm run build
npm start                 # http://127.0.0.1:8080 in local guest mode
node tools/soak.mjs 12 15 # separate ephemeral loopback-only world
```

`npm run build` generates a single self-contained Node runtime in `dist/` and hashed static content under `dist/public/`. Run the packaged server, not a standalone static preview. Release jobs build an exact Git tree. Local guest mode is not a production auth bypass: production refuses to start without the identity bindings. Do not put secrets in source, screenshots, test logs, task command arguments or the browser. No fixture or QA identity is compiled into the game.

## Ownership and architecture

- **Kai Marin · integration and release.** One server-authoritative process, 30 Hz fixed-step world, 15 Hz raw-deflate WSS snapshots, origin-checked JSON commands. Browser prediction and interpolation do not award hits, scores or progression. See [interfaces](CONTRACT.md). Current limit is 48 players, 12 sockets per network address (shared networks may reach this limit); `4013` when full, with jittered retries. No sharding, waitlists or silent overflow into a second simulated world.
- **Kai Finch · gameplay.** [Simulation, configuration, world persistence and tuning](SIMULATION.md). Live arena state saves every 30 seconds and during orderly shutdown; human positions, in-flight orbs and run standings are transient. Account stats flush on disconnect or every 15 seconds; UUID receipts deduplicate retries. After three failed persistence attempts the failed batch is logged as an error, not replayed further. Unexpected stoppage may lose the most recent changes. Deployment has a reconnection interval, not zero downtime.
- **Jules Lin · 3D art; Jules Park · product interface.** [HUD and visual tests](client/ui/README.md) and [accounts and settings](client/ui/panels/README.md). Direction and simulation use the shared map; controls, effects and server snapshots are common to both renderers.
- **Noor Reed · accounts and persistence.** [Cognito client, DynamoDB, permissions and verification](identity-ops/README.md). Administration is server-authorized from a verified claim with the exact configured email; the admin sees a separate toolbar control. GET health/roster and save bot fill, difficulty, speed, cooldown, orb motion and damage, and rebuild interval without redeployment. Values are range/step-validated and written before broadcast. No client-provided role.
- **Inez Lin · production.** [Deploy, verify, monitor, roll back and retire](infra/OPERATIONS.md), [cost model](infra/COSTS.md). One isolated Fargate task behind TLS ALB in us-east-1. Check `/healthz` for the SHA. Minute logs give cumulative joins, signed-in joins, disconnects, simulation timing, aggregate client render performance, errors, throttling, dropped frames and outbound snapshot bytes. Compare counter deltas within a task lifetime against ALB traffic, DNS, logs, storage and identity charges. No payloads or emails in telemetry. Watch saturation before changing capacity; adding a second task would split the world. Users far from Virginia will see higher latency.
- **Sora Costa · independent release QA.** [Repeatable journey checks](qa/README.md) and [playtest rubric](qa/PLAYTEST.md). Validate two independent browsers, reconnect, desktop and touch, and verify release SHA at the real origin. Treat hosted login-page checks, synthetic session fixtures, actual authenticated gameplay and mailbox delivery as distinct evidence.
