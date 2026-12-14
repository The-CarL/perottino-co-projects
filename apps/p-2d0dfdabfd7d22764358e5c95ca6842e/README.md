# Party Room HTTPS feasibility slice

Open one shared invite, enter a nickname, and see a common roster. This is **not a playable round or a release candidate**. The single six-seat room expires at a fixed timestamp and cannot be recycled. Only use synthetic nicknames. The unguessable invite is a bearer link; the test is anonymous, not listed publicly, and is not ready for external invitations.

## Local validation

Run `node --test slice.test.js` in this directory (Node 22+, Playwright and Chromium for the browser test; set `PLAYWRIGHT_MODULE` and `CHROMIUM` to override workspace defaults). Tests cover concurrent joins and retry deduplication in memory, full roster handling, invalid or expired invites, and roster convergence between two independent mobile-sized Chromium contexts. This doesn't verify live DynamoDB or physical phones.

`node build-stack.js > /tmp/party-room-feasibility.json` generates a CloudFormation template and parses the inline handler. This uses a Node 22 Lambda Function URL and the runtime SDK, on-demand DynamoDB with strongly consistent reads and compare-and-swap writes, and a 2-second foreground polling interval. No DNS or existing resources change. Polling keeps the implementation simple and offers a measurable convergence target; it is a hypothesis for the game, not an architecture commitment.

## Authorized deployment and rollback

1. Confirm test spend, scope, and test window before deploying. Check the exact regional stack/function/table names and ownership. Use the documented project prefix and full base plus project/source/commit/author/run stack tags. Use the existing execution role, never create IAM infrastructure.
2. Supply `RoleArn`, `RoomToken` (fresh 16 random bytes in lowercase hex), and `ExpiresAtMs` (short window, e.g. 30 minutes from deployment). Keep the token out of Git, stack outputs, logs, and durable evidence. Assemble CLI parameters in a private temporary file and remove it afterward. Check stack events and reconcile actual state before retrying.
3. Use the stack URL with `/r/<token>` in two separate managed browser sessions. Check that two nicknames converge without login, the wrong invite returns 404, and both clients see the same order. Record UTC time, region, stack, exact deployed SHA, and results. Do not share the invite outside internal verification.
4. Live-service owner: Sora Lin. No traffic migration or permanent data in this slice. To withdraw the test, delete this exact verified project stack and wait for `stack-delete-complete`. Check the generated log group by exact project name and remove it if permitted and evidence retention is satisfied; report an orphan if permissions prevent cleanup. Expiry stops roster access but is **not** a cost cap or substitute for deleting the stack. On release, use a separately reviewed rollback and retention plan.

## Preliminary cost model (validate against deployment region)

A 10-minute six-player session at one read every 2s makes up to 1,800 polls; 20 such sessions make 36,000. At illustrative US rates, 36k invocations at $0.20/M are $0.0072; 128 MiB for 200 ms per invocation totals 900 GB-seconds at $0.000016667/GB-second (~$0.015). For a roster below 4 KiB, 36k strong reads at $0.125/M are ~$0.0045; join writes and retries add little at this scale. With sparse logs and small same-origin payloads, budget **under $0.10** for normal test traffic before free tiers. Idle compute and request charges are approximately zero with no traffic; small storage/log retention can persist until cleanup. Actual rates, duration, egress, logging, abuse and error retries can change this estimate. The proposed $1 allowance is not an enforced cap, and the public endpoint can be invoked without the invite. Limit exposure time, monitor normal function metrics if allowed, and delete the stack promptly after verification.
