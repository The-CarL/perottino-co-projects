# Lantern Relay DynamoDB integration

This is a configuration specification, not a provisioning step. Use a dedicated, private table in the Lambda's AWS Region, separate from the solo preview, account data, and other environments. Resolve the reserved prefix, ownership tags, and approved provenance from deployment configuration; do not use a fallback namespace or publish the actual values here. Set `LANTERN_WORLD_TABLE` to the exact resolved table name and `LANTERN_PLAY_ORIGIN` to the canonical HTTPS origin. Keep the route disabled until the table, execution-role policy, capacity settings, and uncached same-origin forwarding are in place. There is no production memory fallback.

## Table configuration

| Setting | Value |
|---|---|
| Table name | `${PEROTTINO_PROJECT_AWS_PREFIX}lantern-world-<environment>` (expand the reserved prefix and substitute the deployment environment) |
| Partition key | `roomKey`, DynamoDB String (`S`); no sort key |
| Only application key | `lantern-relay-v1` |
| Stored attributes | `revision` (`N`, nonnegative safe integer stored as decimal text), `roomJson` (`S`, complete room JSON, at most 12,288 UTF-8 bytes) |
| Billing and initial throughput caps | `BillingMode: PAY_PER_REQUEST`; `OnDemandThroughput: { "MaxReadRequestUnits": 240, "MaxWriteRequestUnits": 600 }` |
| Other settings | Single-Region table, default DynamoDB-owned encryption key, deletion protection enabled; no secondary indexes, Streams, replicas, or TTL |
| Tags | Apply every key/value pair from `PEROTTINO_PROJECT_AWS_TAGS` plus the approved provenance tags. Extra tags are optional and must not override required tags. |

Do not seed the item. A strong `GetItem` returns no room when the item is absent; the first successful join creates it with conditional `PutItem` (`attribute_not_exists(roomKey)`). Replacements condition on equality of the stored numeric revision and the expected revision. The next revision must increase, and the revision inside the payload must match the stored revision. Malformed or oversized items fail closed, not as missing data. Do not edit or delete the live item to recover a session: doing so can reset the revision and invalidate guest sessions.

## Scoped Lambda access

Grant the Lambda execution role only the following **additional** table permission. Resolve the placeholders in infrastructure configuration, not in this repository. The resource must be the exact ARN of the table named in `LANTERN_WORLD_TABLE`, and the condition must allow only `lantern-relay-v1`. Do not grant wildcard tables, `Scan`, `Query`, `DeleteItem`, transaction, tagging, or provisioning privileges to this adapter.

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": ["dynamodb:GetItem", "dynamodb:PutItem"],
      "Resource": "arn:<partition>:dynamodb:<region>:<account>:table/${PEROTTINO_PROJECT_AWS_PREFIX}lantern-world-<environment>",
      "Condition": {
        "ForAllValues:StringEquals": {
          "dynamodb:LeadingKeys": ["lantern-relay-v1"]
        },
        "Null": { "dynamodb:LeadingKeys": "false" }
      }
    }
  ]
}
```

The room includes private guest-session data. Do not log the item, serialized room, guest cookies, or request bodies. Use service metrics and sanitized errors for diagnosis.

## Time and cost bounds

- Use a supported Lambda Node.js runtime (Node.js 22 or 24). Instantiate the handler and store once per execution environment. The adapter lazily loads the runtime-provided AWS SDK v3 low-level client. It sends one command per operation with `maxAttempts: 1`, a 250 ms connection timeout, and a 750 ms HTTP request-timeout setting (the runtime SDK may treat this setting as a warning). The adapter itself enforces a 1,000 ms deadline with an abort signal. A supplied client must likewise disable retries and honor the abort signal; an injected client and command constructors allow offline tests without AWS credentials.
- A normal poll uses one SDK operation. The API may perform up to **six SDK operations at one second each** (three read/conditional-write pairs, with jitter only after a definite conditional miss). Configure the Lambda timeout to **at least eight seconds**, with the upstream timeout above it. A timeout or transport error does not prove that a write failed; the adapter does not resend it. Clients reconcile ambiguous input by rereading state and checking `self.lastSeq`.
- With the default key and attributes at the JSON limit, budget up to four read request units (RRUs) per strong `GetItem` and 13 write request units (WRUs) per `PutItem`, including attribute overhead. A failed condition can still consume capacity. At that maximum size, the initial table settings correspond to about 60 strong reads/s and 46 write attempts/s before throttling. Contention multiplies attempts, and the 16-guest retention limit is not a performance guarantee. Verify read/write consumption, conditional failures, throttling, latency and HTTP 503s with 2–4 active guests before changing the caps.
- The on-demand settings are table-level throughput targets, not a guaranteed hard spend ceiling: DynamoDB can burst above them. Pair them with an initial reserved concurrency of eight for a **dedicated** play Lambda and an edge request-rate limit where supported. If the existing Lambda serves unrelated routes, assess their capacity or isolate play before applying that concurrency limit. Set budget alerts for DynamoDB and Lambda; use backoff with jitter on the client and monitor before raising any cap.

## Validation and retirement

First validate the candidate against a disposable, isolated table created with the same key, policy and resource-ownership rules. Use two isolated browser sessions to join and bank; observe a committed bank and same-cookie resume across a cold handler or new Lambda revision. Confirm failures are sanitized and use DynamoDB metrics to confirm that the configured table received operations. Leave the table in place for an ordinary Lambda rollback so an API-compatible revision can resume live guests. For retirement, first remove consumer routes/invocations and their extra table access. Verify the exact table ARN, ownership tags, deployment record and absence of other consumers; only then disable deletion protection on that table, delete it and confirm its removal. Never delete account storage or touch shared routing resources as part of guest-room cleanup.
