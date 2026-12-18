# Iron Meridian | Launch and operations

**Customer entry:** `https://game.apps.co.carloperottino.com` · **Project:** `p-9b92c0f096234e88cdd2a4577b247465` · **Region:** `us-east-1` · **Operator:** Live Operations and Release Engineering Lead.

## Topology and security

A dedicated IPv4 VPC contains two public subnets in different AZs, an internet gateway, an explicit public route table, and two security groups. The ALB listens only on HTTPS 443, using the installation wildcard ACM certificate and an exact `game.apps.co.carloperottino.com` host rule; other hosts get 404. The ALB forwards HTTP/1.1 and WebSocket upgrades to the single Fargate task on 8080. Task ingress accepts only the ALB security group; public task IPv4 is for outbound AWS HTTPS and pulls, never client access. TLS validates in both browser and release smoke. The AWS-provided execution role is unchanged; the application uses the installation task role or the verified per-project work role in inventory. The app runs as UID/GID 1000 on a read-only root filesystem. Arena state is transient; existing accounts and durable progress remain in the same project Cognito/DynamoDB resources on every revision. Secret **values** are retrieved by application code from the project secret, not passed to ECS or builds.

Desired count 1 and recreate deployment limits 0/100 avoid a rolling split into independent arenas. An update or task replacement drops connections and causes a brief period without an arena: retry/reconnect, rejoin, load durable account progress. Do not claim an uninterrupted deployment or preservation of the transient round. ALB idle timeout is 75 seconds, deregistration delay is 10 seconds. Keep WebSocket application heartbeat safely below the idle timeout. The deployment circuit breaker can restore the last successfully completed ECS deployment; check the exact active revision and targets, not just the API return value. Do not scale above one without redesigning arena ownership and fencing.

## Rebuild and publish

Run from a trusted employee workspace checkout. All cloud commands use the current task role; check `aws sts get-caller-identity`, region, delegated zone and checkout. Do not run the mutating commands concurrently. Recover the private, non-secret `checkpoint/iron-inventory.json` before editing anything; do not adopt existing resources by name or re-tag them. Use current AWS CLI, Git, Python 3.11+, GNU tar/gzip and x86-64 Linux. Pin `crane` to version `0.20.6`: GitHub release asset `google/go-containerregistry` / `go-containerregistry_Linux_x86_64.tar.gz`, SHA-256 `c1d593d01551f2c9a3df5ca0a0be4385a839bd9b86d4a76e18d7b17d16559127`. Verify this checksum before extracting `crane`; `CRANE_BIN` may supply its absolute path.

```bash
OPS="$PWD/apps/p-9b92c0f096234e88cdd2a4577b247465/infra"
# Use a durable private path, not inside the Git checkout.
I=/absolute/path/to/checkpoint/iron-inventory.json
C=/absolute/private/path/iron-production-config.json
run() { python3 "$OPS/ironops.py" --inventory "$I" "$@"; }
run provision                  # new foundation; reconciles inventory-owned resources
run report --output /absolute/private/path/iron-ops.html   # worker-role fallback
# run monitor requires separately authorized CloudWatch dashboard/alarms access

git fetch origin               # select the reviewed full 40-char integrated SHA, not a moving ref
# Use the trusted release handoff to set RELEASE_SHA before these commands.
"$OPS/publish.sh" "$I" "$RELEASE_SHA"
run deploy --mode production --sha "$RELEASE_SHA" --config "$C"
run smoke                      # direct ALB with actual TLS SNI and Host (no public DNS required)
run verify-runtime             # isolated same-image/role Secrets Manager read, never logs the value
PRE=/absolute/private/path/iron-pre-dns.json
LIVE=/absolute/private/path/iron-public.json
node "$OPS/browser-smoke.mjs" "$RELEASE_SHA" pre-dns "$I" >"$PRE"
# Stop and review errors; never publish DNS to a probe or failed release.
run publish-dns --browser-evidence "$PRE"    # first launch only; CREATE exact CNAME, wait INSYNC
run smoke --public             # normal public DNS/TLS path
node "$OPS/browser-smoke.mjs" "$RELEASE_SHA" public "$I" restart >"$LIVE"
run accept-release --browser-evidence "$LIVE"
```

`$C` is an exact JSON object containing only the verified resource IDs `IRON_DDB_TABLE`, `IRON_COGNITO_POOL_ID`, `IRON_COGNITO_CLIENT_ID`, `IRON_COGNITO_SECRET_ID` (ARN), optionally `IRON_ADMIN_EMAIL_SHA256` only after verified private owner identity handoff (no email, selector, or secret in source, logs, or checkpoint). Origin, trust flags, release SHA and EMF namespace are set by infrastructure. Never put passwords, session cookies, codes, private keys, actual secret values or registry credentials in this file. Keep the same pool/table across releases and rollbacks; check compatibility before a data schema migration. A verified separately provisioned identity configuration may differ; review the contract, do not loosen the ownership checks.

### When the installation task role cannot read the identity secret

`verify-runtime` runs a one-shot task with the candidate image, task role and network. It
logs only the checked AWS action and a limited result code; never print AWS response data
or the task definition. In the initial pre-DNS rehearsal the installation task role passed
`dynamodb:GetItem` but was denied `secretsmanager:GetSecretValue` on the owned secret.
Do not modify or assume the installation role, or inject the secret into ECS.

```bash
run provision-work-role
run deploy --mode production --sha "$RELEASE_SHA" --config "$C" --use-work-role --preflight-only
# Verify the scoped dependency proof. This check does not replace the serving task.
run deploy --mode production --sha "$RELEASE_SHA" --config "$C" --use-work-role
run smoke
```

The fallback role has the project path/prefix, ownership and application tags, installation
permissions boundary and only the prescribed managed application policy attached. It trusts
ECS tasks restricted to this account and region. The owned secret carries the matching
application tag. Releases verify the original role ID, trust, policy and boundary before
using it. A role-only change registers a new ECS revision with the same image and identity
bindings; subsequent deployments retain the verified role. When the
preflight fails or returns an uncertain receipt, keep DNS off and reconcile the exact
recorded task or role name before retrying. Browser and independent account checks must be
repeated on the new serving revision.

The immutable ECR tag is the full source SHA. The build only exports `server.mjs`, `package.json`, `package-lock.json`, `server/`, `game/`, `public/`, and `identity/` from that Git object. It runs `npm ci --omit=dev --ignore-scripts` in a credential-free environment with the Node/npm binaries from the digest-pinned Node 24 Debian base. No host `node_modules` or untracked files are included. Sorted tar entries, fixed timestamps/owners and a gzip header without timestamp produce a repeatable layer for the same lockfile and base. The task definition uses the image digest, not the tag. For OS dependency patches publish an intentional reviewed revision; never overwrite an immutable tag and do not silently delete a rollback image. Registry login is scoped to a temporary configuration cleaned by the publisher. Record the reviewed SHA, image digest, task definition ARN, running task ARN, CNAME change ID, and check results.

For prelaunch plumbing only, use `publish.sh "$I" probe`, then `run deploy --mode probe --sha "$(git rev-parse HEAD)"` and `run smoke`. The probe serves labeled health/version, returns 404 at `/`, and sends a fixed labeled WSS frame for the canonical origin. Its revision cannot satisfy `publish-dns`. Do not deploy it while the game CNAME exists. When preserving a temporary prelaunch deployment beyond its active test window, check cost and scale probe tasks to zero if needed; reverify before launch.

### Exact-revision staging once production is live

`candidate.py` provisions a separate temporary ECS service, ALB, target group and paired security groups without changing the existing service, ALB, or DNS. It reuses only already-verified project VPC/subnets, ECS cluster, ECR, logs, scoped application role and identity binding, and registers the one digest-pinned task revision to use in **both** temporary and live services. Before starting the stage, it launches a one-shot table/secret read under the exact role and image. There is no new public DNS record. The stage ALB uses the same canonical host rule and valid TLS certificate; override name resolution in one fresh test browser only. Never alter system DNS or mix a production browser profile or real account into stage. Only synthetic accounts or separate guest sessions are appropriate when the existing pool and progress table are shared.

```bash
QA=/absolute/private/path/iron-qa-inventory.json
QA_PRE=/absolute/private/path/iron-qa-browser.json
qa() { python3 "$OPS/candidate.py" --prod "$I" --qa "$QA" "$@"; }
# RELEASE_SHA is the reviewed successor; BASELINE_SHA is the currently accepted public SHA.
"$OPS/publish.sh" "$I" "$RELEASE_SHA"
qa stage --sha "$RELEASE_SHA" --baseline "$BASELINE_SHA" --config "$C"
node "$OPS/browser-smoke.mjs" "$RELEASE_SHA" pre-dns "$QA" >"$QA_PRE"
# First wait for independent QA and like-for-like baseline/candidate real-user evidence.
qa promote --sha "$RELEASE_SHA" --baseline "$BASELINE_SHA" --browser-evidence "$QA_PRE"
# Independently verify sustained movement/fire, and test a client-only network interruption.
# Do not force another ECS restart
# unless a new recovery drill is explicitly necessary.
node "$OPS/browser-smoke.mjs" "$RELEASE_SHA" public "$I" client-reconnect >"$LIVE"
run accept-release --browser-evidence "$LIVE"
qa retire
```

The extra ALB, Fargate task and public IPv4 addresses cost approximately $0.04984/hour before metering; remove the temporary resources after QA rather than keeping the lane warm. Stage and public tasks emit the same metrics schema and use distinct log streams; scope telemetry comparisons to the exact running task's log stream. If any update or retirement result is uncertain, inspect the exact service deployment, task and resource state before retrying. `promote` is deliberately guarded by the current accepted live baseline so it cannot replay the same update. Last accepted public baseline remains the rollback target until the successor passes public play and reconnect. Retain the private QA inventory as evidence; use a new inventory only after confirming the old lane has been fully retired.

## Public acceptance, recovery, and rollback

1. Check Route 53 CNAME via the delegated zone and public hostname resolution. `smoke --public` requires the exact stable revision, actual running task digest and IP matching the single healthy ALB target, valid TLS, `/healthz`, exact `/version`, actual game HTML, unrelated Host rejection and rejection of both absent and wrong WSS Origin. With the exact Origin, both a fresh anonymous upgrade (no cookies) and a guest-session upgrade must get a welcome, an authoritative snapshot containing their tank, and an app-level pong. This is not a browser, visual, combat, or registered identity test.
2. Use a fresh browser at the canonical origin. `node "$OPS/browser-smoke.mjs" "$RELEASE_SHA" public "$I"` exercises dual guest contexts in Chromium; `pre-dns` overrides DNS only inside this browser (TLS is still validated), and is not public verification. The smoke requires the UI to bootstrap a non-admin session via a same-origin GET, store the host-only Secure HttpOnly cookie, and join the same authoritative match in both contexts without sign-in or manual start. Verify rendering/HUD, input and visible changes. With authorized test accounts, verify sign-in, logout, recovery, persistence and isolation; never capture tokens or personal data in evidence. Verify reconnect with the canonical URL after an interruption. Record tested steps and omissions separately.
3. Before inviting users, exercise `run restart` with a live client watching (`browser-smoke.mjs` accepts the optional fourth `restart` argument to coordinate this). It force-replaces one task without changing the revision, requires a new ECS deployment ID and task ARN, and reruns the exact-revision smoke. First `accept-release` requires browser evidence of rejoin after the replacement. Coordinate a registered-account observer separately to verify durable profile and progress; the guest smoke does not prove this. For live traffic, schedule an actual recovery drill only when necessary; it interrupts the arena.
4. For a broken later release, `run rollback` restores the last different production revision explicitly accepted with exact public transport smoke and recent browser evidence; repeat the real user flow before saying rollback worked. To diagnose: scoped ECS service events, stopped reasons, target health, dashboard, and sanitized application logs. If an API response is uncertain, read actual state before retrying. Verify target ownership and exact known-good ARN first. For the first release there is no previous game release: never route the public hostname to the probe. If the first release is unsafe, scale the verified owned service to zero while preserving DNS, data and accounts, then publish the fix. This is an outage explicitly, not a successful rollback. ECS task definition revisions remain registered (worker cannot deregister); these don't run or incur compute by themselves.
5. If retiring infrastructure, prove no traffic or dependencies remain before user-visible DNS changes; delete only the exact owned CNAME value from inventory. Preserve account and progress data unless separately authorized. Drain/scale down, then remove the owned ECS service, host rule/listener/ALB/target group, network and finally logs/registry/monitoring as approved. Subnet associations and service ENIs must be released before network deletion. Leave the certificate, roles, delegation, validation records, other projects and reserved records untouched.

## Monitoring and cost

AWS-native dashboard definition (not provisioned with current worker access): `${PEROTTINO_PROJECT_AWS_PREFIX}ironmer` in `us-east-1` (private AWS console). App EMF namespace is exactly the same string, with no dimensions. Panels: one healthy target, ELB/origin 5xx, HTTP requests, concurrent and registered players, bots, joins, kills, rejected upgrades, tick timing and dropped ticks, persistence errors, Fargate utilization, processed/snapshot/log bytes, measured ALB LCUs and projected variable LCU cost. Alarms detect no healthy target, elevated ALB 5xx, progress errors, tick lag and elevated LCUs. If authorized and provisioned, view alarm state and history and correlate with release evidence; console alarms do not page anyone unless an owned notification route is explicitly configured and tested. Review CPU/memory and tick times before adding capacity, not by adding arena replicas. App logs have 14-day retention. No PII, session data or secrets in telemetry.

US East 1 Linux/x86 on-demand estimate, 730h/month, excluding free tiers: Fargate 0.25 vCPU at $0.04048/vCPU-h + 0.5 GiB at $0.004445/GiB-h = **$9.01/mo**; ALB base $0.0225/h = **$16.43/mo**; three public IPv4 at $0.005/IP-h = **$10.95/mo**. **$36.39/mo ($0.04984/h) always-on baseline**. Extra load is $0.008 per LCU-hour, plus CloudWatch logs/metrics/alarms/dashboard/ECR storage, data transfer, DynamoDB, Cognito and Secrets Manager; hardware/IP scale and billing credits can change actual charges. At first-tier list prices and no free-tier offsets, 12 metrics ~$3.60, five standard alarms ~$0.50 and one dashboard ~$3.00 monthly if all billed (roughly $43.49/month before metered extras). Use observed LCU/log volume and task runtime for projections, not a zero assumed from a missing metric. [Fargate](https://aws.amazon.com/fargate/pricing/) · [ALB](https://aws.amazon.com/elasticloadbalancing/pricing/) · [IPv4](https://aws.amazon.com/vpc/pricing/) · [CloudWatch](https://aws.amazon.com/cloudwatch/pricing/).

Current worker denials: `cloudwatch:GetDashboard` and `cloudwatch:PutDashboard` on the exact project dashboard ARN; `cloudwatch:DescribeAlarms` and `cloudwatch:ListTagsForResource` on named project alarms; `cloudwatch:GetMetricData` and `cloudwatch:GetMetricStatistics`. `ListDashboards` worked and confirmed no pre-existing project dashboard. No managed dashboard or alarms are claimed. `run report --output /absolute/private/path/iron-ops.html` uses owned ECS and ALB state and sanitized, one-hour aggregate CloudWatch Logs samples. Refresh on demand; it neither sends alerts nor shows billed amounts or observed LCUs.

`ce:GetCostAndUsage` was denied for the employee task role in `us-east-1` for the project-tag-filtered query; the list-price baseline and CloudWatch usage are estimates, not incurred charges. Request an authorized billing report for the exact project or approved cost-allocation tag, not account-wide access. Update records with measured usage and billed costs when available. Avoid leaving unused publicly addressed tasks or load balancers running without an active need.

Internet egress can outweigh the idle baseline. In a short **loopback** sample
with 24 synthetic players, 16 bots and negotiated compression, the server sent
about 40.6 KiB/s per player. If that specific load and rate ran continuously
for 730 hours, outbound gameplay alone would be about 2.6 TB (decimal), or
about **$236/month** at an illustrative $0.09/GB before free allowances. The
same outbound bytes would represent about **$21/month** of additional
byte-driven ALB LCU usage at $0.008/GB if bytes were the binding dimension;
ingress, HTTP, TLS and other LCU dimensions can increase that figure. This is
a traffic scenario, not a forecast or a production capacity result. Watch
processed bytes, concurrent players and tick lag as usage grows; do not raise
the player cap before checking both server headroom and the cost trend.
