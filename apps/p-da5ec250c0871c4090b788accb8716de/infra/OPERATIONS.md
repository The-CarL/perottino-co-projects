# Flux Ridge release runbook

**Product** `p-da5ec250c0871c4090b788accb8716de` • **Origin** `https://game.apps.co.carloperottino.com` • **Region** `us-east-1` • **Operations** Inez Lin • **Identity** Noor Reed. These are the values in the owner handoff and the project contract. The optional legacy mapped-site label is not used: long-lived same-origin WSS is served by the product ALB. Do not run the site publisher, write Route 53 directly, change the shared certificate or create another zone. Read [COSTS.md](COSTS.md) before changing capacity.

## Placements and limits

A new tagged VPC, separate public subnets in two AZs and an explicit internet gateway/route table. The ALB allows inbound TCP 443 only, forwards HTTP/1.1 to an IP target group on 8080 and checks `GET /healthz`. The task IP is public for outbound HTTPS (ECR, CloudWatch, DynamoDB and public Cognito endpoints), with no direct ingress: only the ALB security group can reach 8080. The task SG permits outbound HTTPS; AmazonProvidedDNS is supplied by the VPC independently of security group egress. The existing issued wildcard ACM certificate terminates TLS at the HTTPS listener. HTTP port 80 is intentionally closed. ALB idle timeout 75 s vs server heartbeat 15 s. No NAT gateway or second app task.

Linux x86_64, 0.25 vCPU, 512 MiB and default 20 GiB storage; read-only root, numeric unprivileged uid/gid 1000. Execution and runtime roles are distinct platform-scoped ECS roles, `flux-ridge-exec` and `flux-ridge-runtime`. Use only the tagged identity table and verified public Cognito configuration; no Cognito IAM calls. Inject `FLUX_ADMIN_EMAIL` with ECS `secrets.valueFrom`, not plain environment fields, shell arguments or source. The secret must have `perottino:application=flux-ridge-exec`; the table `perottino:application=flux-ridge-runtime`. Don't log request bodies, OAuth values or environment. CloudWatch app logs `/ecs/${PEROTTINO_PROJECT_AWS_PREFIX}flux-ridge` retain 7 days.

**Single authoritative world, not HA.** For a revision change the release controller drains to desired count 0, checks the previous task and target have fully exited, then requests desired count 1 on the new revision. Do not deploy two concurrent match worlds. Expect a visible interruption (connections and current match state reset); signed-in profiles and persisted tuning should survive. No DNS write occurs on updates. First launch uses a separate record-only CloudFormation stack after pre-DNS origin verification.

## Prepare and ship the owner-reviewed `main` SHA

Use the enabled employee shell, check the inbox and confirm the deployment handoff. Consult `/app/reference/WORKSPACE.md`. All paths here are from the application directory. Keep private JSON files beneath workspace `checkpoint/`, not this checkout. Foundation already recorded? Use the existing verified deployment record. Never start an empty record for existing resources.

```sh
# Variables below are paths or public Git identifiers; no credential values.
# RECORD: private deployment record; REFS: verified identity references;
# AUTH_OUTPUT: verified pinned product-output.json; TOOLS: private tool dir.
git fetch origin main
node infra/tools.mjs "$TOOLS"
PYTHONDONTWRITEBYTECODE=1 python3 infra/foundation.py verify "$RECORD" "$FOUNDATION_SHA"
PYTHONDONTWRITEBYTECODE=1 python3 infra/release.py stage "$RECORD" "$RELEASE_SHA" \
  --refs "$REFS" --auth-output "$AUTH_OUTPUT" --tools "$TOOLS"
PYTHONDONTWRITEBYTECODE=1 python3 infra/release.py rollout "$RECORD" "$RELEASE_SHA"
# First deployment only, after checking pre-public game flow:
PYTHONDONTWRITEBYTECODE=1 python3 infra/release.py publish "$RECORD" "$RELEASE_SHA"
# Public unforced DNS path; npm ci is only needed for the WSS smoke helper.
node infra/https-check.mjs "$RELEASE_SHA"
node infra/wss-check.mjs
```

For new infrastructure only, obtain roles via `employee application.role` (`operation=ensure`, `service=ecs`, the exact role names above, and reviewed `main` provenance) and preserve returned role ARNs/IDs in `record.roles.exec` and `record.roles.runtime`. Run `foundation.py apply` once using a reviewed foundation SHA. Native APIs are not a transaction. Each created resource ID is saved immediately. On an inconsistent result, inspect AWS and the operation receipt before resuming; no tagging to claim an unknown object. `stage` verifies nonsecret identity JSON `{tableArn,adminSecretArn}` and public output, archives exactly the integrated Git tree, runs `npm ci`, tests and build on pinned Node 22, packs just `/app` using a pinned Node base digest and pinned `crane`, and verifies the immutable SHA tag and ECR digest. The temp build sees no deployment credentials. Keep current and last known good image digests available for rollback.

During first rollout the generated ELB hostname does **not** match the certificate. Use `node infra/https-check.mjs "$RELEASE_SHA" "$OWNED_ALB_DNS"` and `node infra/wss-check.mjs "$OWNED_ALB_DNS"` (connect to that ALB but validate the production hostname and SNI). `publish` requires a healthy verified revision, public NXDOMAIN from two resolvers, and no previous DNS stack. It creates only the exact CNAME; it never updates DNS. Allow for cached NXDOMAIN after the first publish. Use public unforced DNS in a fresh browser for acceptance.

## Verify, monitor and recover

- `release.py verify` checks service scope, exact task revision, running image digest, exactly one running/healthy target at its ENI address, and HTTPS SHA, trusted TLS, landing HTML and a JS asset; unauthenticated admin access must be rejected. The WSS check exercises wrong-origin rejection, two active guests in a single arena with bots, ping/pong, input observed by a second client, disconnect and rejoin. After DNS acceptance, open the public link in two fresh browser contexts, move/fire and observe the other player, then drop and restore network. Record browser visual proof and identity acceptance separately. A healthy target alone is not a release.
- Inspect `aws ecs describe-services --cluster "$NAME" --services "$NAME"` and `aws elbv2 describe-target-health --target-group-arn "$TG"`. For startup failures inspect stopped-task reasons scoped to this service, and `aws logs tail "/ecs/$NAME" --since 10m` (never forward sensitive logs). Confirm healthy boot, no restart loop, stable task count, low server tick/RSS and any application errors. Check ALB CloudWatch `HealthyHostCount`, `HTTPCode_ELB_5XX_Count`, `HTTPCode_Target_5XX_Count`, `ProcessedBytes`, `NewConnectionCount`, `ActiveConnectionCount` and `ConsumedLCUs` scoped to the recorded ALB/TG. Do not equate active connections to players. No paid continuous insights or alarm notification infrastructure is assumed; the launch check is scoped observation, not 24/7 alerting.
- Keep the full current and previous verified SHAs, immutable image digest, task definition, `serviceArn`, `lastHealthyTaskArn`, CNAME stack, verification time and browser evidence in the private deployment record; never store secrets in it. On rollback run `release.py rollout "$RECORD" "$PREVIOUS_VERIFIED_SHA"`, then verify unforced public HTTPS, WSS and customer flow again. If no prior verified release exists, don't invent a fallback: isolate the owned service and remove the exact owned DNS stack if publication must be withdrawn. No customer data reset on rollback. For an intentional recovery drill or secret rotation, `rollout "$RECORD" "$CURRENT_SHA" --restart` drains and replaces the exact deployed revision. Only do this when an interruption is acceptable; record the changed running task ARN and rejoin/reconnect evidence.
- If employee says `submitted`, confirm the service was changed before retrying, including records at `lastEcsRequest` / `lastEcsReceipt`. If provisioning times out, inspect exact tags and placement; a missing/unknown receipt is not proof of failure. If a register or image push was interrupted after AWS committed, reconcile that exact revision/tag against the original build, do not overwrite it or trust an arbitrary digest.
- Retirement with authorization: verify ownership and exact deployment record; withdraw only the specific record-only stack with the exact DNS role, then drain and remove the owned service and empty cluster. Delete listener/ALB before target group and VPC attachments, then owned subnets, routes, SGs, gateway and VPC after the task/ALB ENIs are gone. Close known project log group and image repo according to retention plans; retire the two scoped roles only after all consumers. Leave identity deletion to its owner and don't touch the wildcard, zone, legacy mapping or another product. Use native AWS reads after deletion to confirm no billable stragglers.
