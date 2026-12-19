# Iron Meridian release record

This record separates a reachable build from customer acceptance. The launch
origin is `https://game.apps.co.carloperottino.com`; an ALB-only test with
that host/SNI is preflight, not publication. `/healthz` names the app's running
revision, not its capability coverage.

The initial hardware-feedback build is labeled **Playable Preview** and
requests no search indexing. The URL is not private or access-restricted.
Verify infrastructure, session isolation and functioning gameplay before
sharing it privately with the founder; do not promote it as a finished
launch or waive the full acceptance gates below.

## Release gates

| Gate | Evidence required |
|---|---|
| Publish for acceptance | Reviewed source on `main`, immutable ECR digest and matching running task, exactly one healthy authority, exact host/TLS, two guests in one WSS state, origin and guest admin denial, and a live identity dependency probe returning the expected result. |
| Call guest play ready | From the public URL and exact revision, two independent browser contexts enter without a click or sign-in, see each other in the arena, and use independent controls. Test a two-human encounter, damage/KO and respawn, disconnect/re-entry, and report time to visible usable play. Distinguish emulated touch from a physical phone and simulated/loopback checks from public results. |
| Call accounts ready | Public live Cognito/DynamoDB test for sign-in, cosmetics, durable career and exact-device sign-out. Real signup and recovery email round trips need an authorized inbox; preconfirmed no-mail synthetics and fixture codes do not cover mail delivery or user recovery. |
| Call founder Live Ops ready | Founder enrolls and verifies their mailbox in the actual game; the operator pins the verified subject following the [Identity runbook](../identity/RUNBOOK.md). Test with the verified founder: change bot count, observe the change from existing game sessions, then restore the original setting. Verify ordinary users still cannot read or write admin. Positive fixture tests are not a live grant. |
| Maintain it | Record operating owner, rollback target/downtime, known gaps and current cost. Inspect task health, join/combat counts, tick budget and identity warning counts via the [operations runbook](ops.md). Pull checks are not automatic alerts. |

## Evidence before public acceptance

- The 2026-12-19 `0a270ac` pre-DNS build passed exact-host TLS/WSS and
  guest isolation checks through the project ALB. It was **not approved for
  public use**: the workload was denied `secretsmanager:GetSecretValue`, so
  login returned 503 instead of the expected invalid-credentials 401.
  At 02:12 UTC, the same source on the dedicated application workload role
  passed a fresh exact-host pre-DNS probe: expected login 401, guest
  admin and foreign Origin denied, two guests in one world, and successful
  guest reconnect. A separate no-mail test through the same pre-DNS hosted
  build then passed successful sign-in, customization and persisted play
  progress, a browser account-panel flow and exact-device sign-out. The
  operator verified cleanup of both temporary users and all seven tracked
  synthetic rows (`iron-meridian/identity-staged-full-0a270ac.log` v1).
  This does not cover public DNS, real confirmation or recovery mail, or
  the founder's account.
- On `0a270ac`, two own guest sessions with the normal eight bots on the
  ALB measured about 102 ms p95 input-to-authoritative-ack and 41 kB/s
  average decoded game snapshots per client during an 8-second sample.
  This is one nearby route, not a global, device, or concurrent-load SLO.
- The original spawns shared world state but generally did not share a
  camera view. The first-arrival correction (`2db503d`, `b834d4f`) has
  positive model coverage (320 sampled fresh pairs each with zero and eight
  bots; both projected views, clear ground line of sight). Independent QA
  used an ordinary WebSocket peer to witness the Chromium touch browser
  drive and shoot. In separate loopback tests, Creative verified a hit
  from each browser profile against a stationary guest
  (`iron-meridian/verification/peer-fire-fd2b335c.json` v1). A separate
  two-client protocol test passed damage, KO, respawn and subsequent
  movement. These results do not substitute for simultaneous browser
  combat. See [independent QA](qa.md) for the test matrix and partial
  results. Cold start on a constrained software renderer has been slow;
  receiving a snapshot does not imply usable rendered play.
- Identity fixtures passed recovery and session invalidation, and a live
  bot count change from zero to three on two existing connections. The
  production founder pin stays absent until verified enrollment. No
  founder login, real mailbox round trip, or production privileged config
  mutation is represented by those tests.

## Early operating costs and limits

Baseline is about **$36.39/month** for the single Fargate task, ALB hours
and three billed public IPv4 addresses at on-demand list rates (730 hours).
Add roughly $0.40 for the client secret, plus ALB LCUs, Internet transfer,
DNS queries, ECR, logs and metered identity/storage; this is not an AWS bill.
At the observed two-guest rate above, snapshots alone amount to roughly
0.15 GB per active player-hour (about 150 GB per 1,000 player-hours if the
rate holds). It is not an estimate for a full arena, where rate changes
with population and combat. Re-sample on each significant protocol or
population change; validate against AWS usage when billing reporting is
available, before a broad promotion. Do not extrapolate a free tier into
a cost guarantee.

The initial shard admits up to 24 simultaneous human game connections
(no more than four from a single source IP), plus the configured bots.
An exact `9c67b37` loopback benchmark with eight bots saw all guests in one
world at 8, 16 and 24 connections. At 24, the 10-second sample measured
96 ms p95 input-to-authoritative-ack and about 121 kB/s of decoded game data
per player, or about 0.44 GB per occupied player-hour at that snapshot rate
(`iron-meridian/qa/9c67b37-local-capacity.json` v1). This was not a deployed
Fargate load test or a production capacity guarantee; measure deployed tick
timing and AWS usage before increasing the cap or promoting broadly.

One Eastern US authoritative server favors everyone playing together over
local latency everywhere or seamless region failover. Replacement drops
the current session and resets the match; it does not intentionally erase
account progress or stored rules. Cognito's default mail channel is
limited-volume, not a campaign-ready sender. Ongoing owners and the
operational response are in [operations](ops.md) and the
[Identity runbook](../identity/RUNBOOK.md).
