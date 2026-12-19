# Iron Meridian operations

Owner: Platform Reliability (Jules Finch). Delivery owner: Noor. Only public origin:
`https://game.apps.co.carloperottino.com`. Source: `The-CarL/perottino-co-projects`,
this app directory. The infrastructure is in `infra/`; provision and release
are direct AWS task-role calls, not changes to platform resources.

## Topology and ownership

In `us-east-1`, `${PEROTTINO_PROJECT_AWS_PREFIX}iron-v1` names the ECR repository,
ECS cluster/service/task family and `/ecs/<name>` log group. The isolated
`10.80.0.0/16` VPC has two AZs, an IGW and explicit public routes (no NAT). The
ALB and target group are `${PEROTTINO_PROJECT_BALANCER_PREFIX}iron-v1`. The
shared issued ACM wildcard is attached, not managed by this app. The ALB
accepts only 443 and sends HTTP to a private IPv4 target on 8080; no direct task
inbound from the Internet. A public task IPv4 is for egress to regional AWS APIs
and ECR, not an entry point. ALB XFF append, client-port off, invalid header
drop, 180-second idle timeout. `/healthz` uses HTTP 200, 15-second checks; only
one ECS authority (`desired=1, min=0%, max=100%`). No autoscaling. Deployment
circuit breaker stops bad rollout attempts, but ECS automatic rollback is off:
we stop the old authority before starting another. Task: Linux x86-64 Fargate,
0.25 vCPU / 512 MiB, unprivileged Node 22, 20-second TERM budget.

`checkpoint/iron-infra.json` is the live, non-secret deployment ledger in the
operator workspace, including IDs, exact tag-verified dependencies, active and
previous release task ARNs, commit/image mapping, and any owned DNS changes.
Back it up as a workspace file or in the private project repo after each
verified release; it references AWS IDs, not credentials. The runbook scripts
require that exact inventory and project environment. Do not create a new
inventory to recover from a missing one. Restore the last recorded copy and
compare exact ARNs/tags/attachments and current service/DNS before writing.
Use one writer across operators; the file lock protects one local inventory,
not two copies running in different workspaces. If a mutating API timed out,
reconcile its exact effects from AWS first. Never claim an untagged resource
or touch any DNS name besides the exact game CNAME. Separate Cognito/DynamoDB/
Secrets Manager assets belong to the Identity lead and must survive rollbacks.

## Provision, stage and deploy

From the app directory in a trusted project task shell (Bash, AWS CLI v2,
Git, Python 3 without `-O`, Node 22+, npm 10+), with project env and the
backed-up authoritative ledger, set `inventory` and `identity_config` to
absolute paths outside the repo. `identity_config` is a JSON object with
**only identifiers**, sourced from the Identity lead:
`IRON_IDENTITY_POOL_ID`, `IRON_IDENTITY_CLIENT_ID`,
`IRON_IDENTITY_CLIENT_SECRET_ARN`, `IRON_IDENTITY_TABLE`,
`IRON_IDENTITY_TRUST_ALB` (string `"1"`). Never store the client secret here or
in any build, command line, inventory or log. Application fetches it by ARN
with the ECS task role. `IRON_IDENTITY_ADMIN_SUB` is deliberately not set for
launch; no user is granted founder privileges by deployment. The release
script checks the owned Identity dependencies and enables `IRON_TRUST_ALB=1`
only after verifying the private ingress and XFF settings.

When the supplied ECS task role cannot access an already verified, owned
Iron Meridian secret, `register --use-owned-identity-role` explicitly creates
or reuses this app's separate ECS workload role. It uses the project's IAM
path, boundary, managed runtime policy and `perottino:application=iron-meridian`
tag, with ECS-only trust restricted to the source account and region. It does
not change the supplied role, the secret or the user directory. On every
deployment verify the exact IAM role ID, trust, tags, boundary and policies
against the ledger; run the same dependency probe on the newly launched task.
Once verified, keep this flag on registrations intended to use the same role.
After a partial create or attach, reconcile AWS against the saved role ID
before retrying. Do not delete the role while any task or rollback needs it.

If the Identity lead later hands off a verified founder-to-Cognito subject
binding (not a match on email, browser input, or display name), keep it in a
0600 file outside the repo with `pool_id`, `owner_subject` and
`verified_handoff` (the internal handoff reference). The on-call operator
must confirm the genuine handoff and exact pool before offering this file to
`register --verified-admin-grant`. The script validates shape and pool only;
it cannot establish the human's identity. Register/deploy a new task
revision and verify a normal account still cannot use admin. Do not print,
share or persist the subject in release logs/ledger. For revocation,
register without the flag and do not roll back onto an outdated admin grant.

```bash
# Provision once or reconcile drift against the recorded IDs; no DNS write.
./infra/provision.py "$inventory"

# Reviewed integrated source from main; no working-tree content enters image.
git fetch origin main
sha=$(git rev-parse refs/remotes/origin/main)
repo="${PEROTTINO_PROJECT_AWS_PREFIX}iron-v1"
image=$(./infra/build-image.sh "$sha" "$repo")
registration=$(./infra/release.py "$inventory" register "$sha" "$image" \
  --mode production --config "$identity_config" --use-owned-identity-role)
revision=$(printf '%s\n' "$registration" | sed -n 's/^task_definition=//p')
test -n "$revision"
./infra/release.py "$inventory" deploy "$revision"
# Before initial DNS: run real integrated flow with exact host/SNI through ALB,
# including Identity dependency readiness, then publish only on green preflight.
./infra/release.py "$inventory" publish "$revision"
./infra/probe.py "$sha"
```

The builder pins `crane` to a verified release checksum and the Node base to a
registry digest; installs lockfile production deps without lifecycle scripts;
reads the specified Git object, not local changes; uses a private temporary
ECR login deleted on exit; and publishes immutable commit tags. Smoke uses
`--smoke` with the committed `infra/smoke.mjs` and `--mode smoke`. It lacks a task
role and intentionally returns 503 at `/`. Never publish smoke, apply it to an
existing public DNS name, or treat it as evidence that the game works.

`deploy` compares the service, ECR and actual running task digest, waits for
exactly one healthy registered target, then probes TLS, `/`, `/healthz`, wrong
Origin rejection, two clients sharing the same authoritative state, input ACK,
and reconnect. Before DNS it uses the ALB only for connect resolution; public
hostname and SNI are still verified. It also checks guest/admin account
boundaries and a deliberately invalid synthetic sign-in (DynamoDB rate-limit
write and Secrets Manager read before Cognito rejects). This is not a
successful account login, verification email or password recovery test.
`publish` rechecks live state and uses
Route 53 `CREATE` for the exact unused CNAME; it waits for INSYNC, DNS
resolution, and another full public probe. Confirm actual browser play and
account journeys independently (including sign-out, recovery and saved
progress). Record what ran vs. what is blocked; a healthy ALB is not evidence of
identity, combat, browser rendering or mobile usability.

## Rollback and containment

Record the current verified full task-definition ARN and image digest before
any change. On regression, investigate the exact ECS deployment events,
CloudWatch logs, and ALB target state. Roll back **only** to a previously
verified real production task with compatible Identity/schema/config, not to a
Git ref, mutable tag, or the smoke artifact:

```bash
./infra/release.py "$inventory" deploy "$known_good_task_definition_arn"
./infra/probe.py "$known_good_full_sha"
```

This scales to 0, waits until the old authority is STOPPED and the target group
empty, then starts 1 from the recorded full ARN. Plan for a maintenance
interval of several minutes: HTTPS may return 503, WebSockets disconnect,
and replacement starts a fresh in-memory match. Account
profiles/stats/config that were successfully persisted are preserved; live
positions and match-local score are not durable, and abrupt loss can lose
unflushed deltas. Monitor app TERM logs and reverify persistence and reconnect.
No DNS changes needed for application rollback. A failed `deploy` can leave
that revision serving or absent; inspect AWS rather than assuming rollback.
At launch there is no known-good previous game: `./infra/release.py
"$inventory" quiesce` scales to 0 without deleting user data or DNS; restore a
verified production image when safe. Retained revisions/ECR images are needed
for rollback; the worker does not have task-deregistration access.

For approved retirement, confirm the ledger and exact ownership/attachments,
scale to 0, and (only if authorized) delete the exact owned CNAME using its
verified current data; wait INSYNC. Retire only this named ECS service, listener,
target group, ALB, ECR, logs and isolated network after checking dependencies.
Preserve Identity data or follow a separately approved retention plan. Never
delete the delegated zone, wildcard cert, other records, platform roles or
unrelated resources. Scaling to zero alone still incurs ALB and public IPv4
charges.

## Monitoring and cost

The deployed read-only fallback is `./infra/observe.py "$inventory" --minutes
10`, together with the HTTPS/WSS probe. It reports desired/running/pending,
target health, digest, latest scrubbed telemetry, window peaks and counts of
identity critical markers and dependency warnings (never raw log lines). The
query uses the current task stream, not previous revisions or diagnostic
tasks. No telemetry samples during smoke are expected. After production
rollout, missing samples can also mean ingestion lag or process failure;
investigate alongside service/target state.

`infra/monitor.sh create` accepts exact ALB, target group and optional ECS
cluster/service ARNs, plus the verified release SHA. It checks their ownership
and creates uniquely tagged alarms for no healthy targets, ALB and target 5xx,
and sustained ECS CPU. `status` is read-only. Add only a verified owned SNS
topic with a confirmed subscriber if active paging is needed. **Not currently
provisioned:** `cloudwatch:DescribeAlarms` was denied for the direct WorkerRole
caller in us-east-1, including the exact generated no-healthy-targets
MetricAlarm name (`...-mon-app-de0029b6cbac-iron-v1-1748c5d17391bd83-no-healthy-targets`).
`cloudwatch:GetMetricStatistics` and `cloudwatch:GetMetricData` were also
denied for exact ALB/TG HealthyHostCount reads. Do not create unverified
alarms, claim paging or assume a data point was zero. No alternate role was
assumed; direct logs, service/target and public probe work as a fallback.
Use `/ecs/<name>`
(14-day retention) for redacted `iron-health` entries: aggregate humans/bots,
capacity, tick duration/p95, missed ticks, joins/messages, combat kills, stats/
server errors and p95 event-loop delay. Observe Fargate CPU/memory and ALB
HealthyHostCount, ActiveConnectionCount, ProcessedBytes and ConsumedLCUs.
During investigation capture a bounded window and distinguish idle/load traces,
fixture vs. public, and missing samples vs. true zero. Never forward access or
account secrets in evidence.

Indicative idle cost (us-east-1 public on-demand rates, 730 hours/month, before
free tiers/credits): task ~$9.01; ALB hours ~$16.43; two ALB and one task public
IPv4 ~$10.95 = **~$36.39/month baseline**. Four standard alarms would add
~$0.40/month if enabled. Add
measured ALB LCUs (~$0.008/LCU-hour), ECR storage, logs, data transfer, DNS
queries and the Identity lead's usage charges. This is not a bill or a measured
load estimate. No NAT, multi-task or dedicated host cost in this topology.

## Infrastructure proof (not a customer release)

2026-12-19 UTC: role-less smoke revision `:1`, source
`3da600819a6d2c03c9c7a7cd53719ce86310e614`, image digest
`sha256:c4009e0f1e72b40ad1cda90e72b9fdf235e81b8a708494811f2fd1b30cca22b6`.
An immutable re-build produced the same digest. ECS reported 1 running
task, 0 pending, matching digest and 1 healthy ALB target. Verified Amazon
certificate via owned ALB with exact game hostname and SNI; `/healthz`
returned smoke revision and `/` returned explicit 503. No public game DNS
record was created for smoke.

Pre-DNS pause/resume rehearsal 01:38:50–01:45:18 UTC: scaled to zero, verified
the original task STOPPED and target group empty, confirmed exact-host TLS
503, then restarted the same pinned ARN into a different task and rechecked
one healthy target and the expected digest. The end-to-end operator run was
6m28s; it was not a measured customer outage. The public launch has no
earlier playable revision to roll back to.

Staged Identity dependency correction, 2026-12-19 02:12:56 UTC:
`0a270acee303f69fd6d9007ad6c74291f332d157`, digest
`sha256:b11cdff18aade1aee7426f51c64ccb90de30b283ab65c5ea5a3e3d3371ceca9d`.
The first production task definition (`:2`) used the supplied ECS workload
role. Exact same-role, one-off diagnostics passed DynamoDB `GetItem` and
reached the deliberately impossible condition on `UpdateItem` (no write),
but received `AccessDeniedException` on the owned secret. With the separate
tagged role, the same image on `:3` was healthy (one target, running task
ending `e3ef`) and the synthetic invalid login returned Cognito's expected
401 instead of 503. Exact-host TLS, shared guest state, input ACK, reconnect,
origin rejection and guest admin denial also passed. No pool, secret or user
change. This was pre-DNS; it does not verify a positive account journey,
real mail or browser rendering. No game DNS record was created by this test.
