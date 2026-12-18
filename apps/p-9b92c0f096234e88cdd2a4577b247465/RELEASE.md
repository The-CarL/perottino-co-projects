# Iron Meridian — first public release

- **Play:** <https://game.apps.co.carloperottino.com>
- **First public revision (2026-12-18):** `62f042d2ee83931ca7efb61468bd80593ee6ebb8`
- **Immutable image:** `sha256:53066b8dcc46ffad31f81f11c1f2a7b988de5321a6654b65cd4f42c09ca911da`

Cinder Relay is a shared, continuous tank arena. A fresh browser deploys a guest directly into the arena with no lobby or sign-in. Use WASD and the pointer on desktop, or the Drive and Aim/Fire controls on touch. The Account panel opens over the arena for cosmetic preferences, reduced motion, career and achievements. Signed-in players and guests use the same authoritative battlefield.

## What was verified

| Scope | Evidence |
| --- | --- |
| Public deployment | The canonical name resolves normally to the owned ALB. HTTPS `/healthz` and `/version` returned 200 with the pinned source revision, and TLS 1.3 worked in Chromium. The single healthy ECS target uses the pinned image. Canonical WebSocket upgrades delivered welcome, snapshot and pong with and without a guest cookie; missing and foreign Origins were rejected. |
| Actual public play | Two fresh desktop and touch-emulated Chromium contexts saw each other on the public arena and moved, aimed and fired using normal controls. The desktop moved 71.7 world units and turned 2.46 radians while firing; touch moved 56.7 units and turned 1.55 radians during overlapping Drive and Aim/Fire contacts. Guest operations access returned 401; opening and dismissing the guest Account panel did not reconnect the tank. |
| Combat and accessibility | Independent exact-revision integration review observed active bot combat, credited shots/deaths and rearming, and verified that the fixed Tab traversal and short-portrait touch controls are reachable. A separate controlled, bots-off **loopback** browser run observed a credited guest-vs-guest kill, the victim's respawn and resumed control after a visible socket interruption. One standalone desktop-fire snapshot assertion did not pass in that run; the credited duel and public peer-observed shots are separate evidence. |
| Durable accounts | Compact-portrait Chromium testing through the canonical TLS stage exercised real Cognito and DynamoDB: guest preference and career claim, in-arena cosmetics, returning sign-in with saved progress, isolation in another browser, sign-out and regular-account admin denial. The sanitized synthetic test profile was removed. This is not proof of real confirmation/reset mail or the owner's admin enrollment. |
| Automated regression | 46 exact-runtime tests passed, including Chromium fixture account journeys, cross-origin and authorization checks, durable config semantics and authoritative simulation. A separate local browser exercise changed live bots from six to three and retained three after a restart using auth/storage fixtures. Neither test granted a real owner session. |

The gameplay [independent review](qa/evidence/2026-12-18-integration-notes.md) records the tests' environments, repeatability limits, and defects. `/version` is the source of truth for the currently served release. See the [release runbook](infra/RUNBOOK.md) for the build, protected DNS, health checks, recovery and rollback.

## Limits and operations

- This is a first public release, not a hardware performance or worldwide latency claim. The arena is in US East with a 24-player default cap. Replacing its one authoritative task resets the transient fight; clients reconnect and durable accounts, career and controls remain external. No previous public game revision existed at first launch; the probe is never a public rollback target.
- The software-only projected 3D renderer was materially choppy on constrained headless Chromium, especially with two tabs. Hardware phone/GPU performance has not been independently established. Compact portrait control placement and keyboard focus improved before launch; landscape telemetry still needs scroll on some short screens.
- Real email confirmation/recovery delivery and the owner's first admin write need their own verification. The owner enrolls privately through the normal Account flow and confirms in the originating browser; verified mailbox plus subject pinning authorizes the server-side operations interface.
- The baseline is approximately **$36.39/month** for a small always-on Fargate task, ALB hours and three public IPv4 addresses at US East list prices. That excludes traffic, LCUs, Cognito, DynamoDB, logs, metrics, registry and secret storage. The [runbook](infra/RUNBOOK.md#monitoring-and-cost) includes a sustained-traffic scenario, not a bill. Account-wide billing and some AWS-native monitoring reads were not available; the project uses scoped application/ALB checks and a private operational report as the fallback.
- Exact-revision task logs are emitting real one-minute health, joins, kills, connected-player, tick and persistence counters. The initial small-traffic verification sample had six bots and recent average simulation tick work of 0.14–0.16 ms with no persistence errors in that sample. It is not a scale/load test or audience engagement estimate; joins include test traffic and kills include bots.
- Follow-up priorities: benchmark and reduce software raster cost, test real hardware phones and high-RTT play, use real play sessions to tune the opening bot pressure, and verify recipient mail and project-scoped alerting. Browser and server verification measure different things: good server tick times do not prove smooth rendering.
