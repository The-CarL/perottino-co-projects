# Lantern Relay: shared guest world

This directory is a separately deployable backend module. It does not replace, publish or modify the solo preview. Do not expose `/api/play/*` until the canonical host can forward those requests without caching the results. There is no fallback to process-local state in the release.

## HTTP contract

Mount `createPlayHandler({ store, origin })` from `api.cjs` on `/api/play/*` in a Lambda Function URL / HTTP payload v2 handler. Delegate the original event (including `rawPath`, `rawQueryString`, `requestContext.http.method`, `headers`, `cookies`, `body`, `isBase64Encoded`); return its v2 result unchanged, including the `cookies` array. Initialize a single handler and DynamoDB client outside the per-request function. Use the integration settings in [storage.md](storage.md).

```js
const { createPlayHandler } = require('./world/api.cjs');
const { createDynamoStore } = require('./world/dynamo.cjs');
const play = createPlayHandler({
  store: createDynamoStore({ tableName: process.env.LANTERN_WORLD_TABLE }),
  origin: process.env.LANTERN_PLAY_ORIGIN,
});
// Within the existing Lambda handler:
// if (event.rawPath.startsWith('/api/play/')) return play(event);
```

`LANTERN_PLAY_ORIGIN` is the exact canonical `https://host` with no trailing slash. For the browser, use relative paths and same-origin credentials. `POST` requires that exact `Origin`; `GET` permits an absent `Origin` or that exact value. If present, `Sec-Fetch-Site` must be `same-origin` or `none`. No CORS or preflights are supported. API responses (including errors) are `private, no-store, max-age=0`. Disable CDN caching and forward HTTP methods, cookies, Origin, Sec-Fetch-Site, content type, bodies, and query strings. Never share guest cookies between browsers, use request Host as an allowlist, or record cookies/headers/bodies in access or diagnostic logs.

| Route | Request |
|---|---|
| `POST /api/play/join` | Empty body or JSON `{}`. Sets `__Host-lantern-guest` with `Secure; HttpOnly; SameSite=Strict; Path=/` (no Domain; 1h Max-Age). A live cookie reuses the same player and does not extend hard expiry. New sessions initially only see themselves; other guests see them once state/input confirms cookie receipt. |
| `GET /api/play/state?since=<revision>` | Cookie required; optional nonnegative JS safe-integer `since`. Always returns a full snapshot, even at the same revision, because presence, refills and boost expiry use server time. `since` is accepted as a client cursor, not a delta request. |
| `POST /api/play/input` | Cookie and `application/json` required. Exact `{ "seq": 1, "dx": -1, "dy": 0 }`, positive JS safe-integer `seq` and finite numeric axes in `[-1,1]`. No additional keys. Axes longer than length 1 are normalized. The server chooses movement duration (elapsed since last accepted input, max 200 ms); clamped segment contacts determine pickup and bank. |

All successful calls return HTTP 200 with the same full JSON shape (example below). Values absent by design: credentials, account IDs, IP addresses, private timestamps, other players’ scores, other players’ input sequence numbers. `carryValue` is an integer `0`, `1` or `2`; slots are physical, so the `refillAt` array (index 0/1) is not sorted. Only the active patch has a future `boostUntil`; expired/ready timers are `null`. `events` contains up to 12 recent server-confirmed notices (last 15s, ascending revision). Joined events omit `patch`; bank events require `patch: "west" | "east"`, the newly boosted patch. Labels are server-generated. One event per event-producing revision in the current rule set; first input can admit a new keeper but is too far from a patch to bank. `self.id` is the corresponding opaque **public** actor ID, not the session credential.

```json
{
  "revision": 7,
  "serverTime": 1797410008123,
  "players": [
    {"id":"keeper_abfb162cb4d13ab123", "label":"Keeper 3AB123", "x":400, "y":260, "carryValue":0}
  ],
  "patches": [
    {"id":"west", "x":179, "y":230, "radius":32, "readySlots":2, "refillAt":[null,null], "boostUntil":null},
    {"id":"east", "x":621, "y":230, "radius":32, "readySlots":2, "refillAt":[null,null], "boostUntil":1797410015023}
  ],
  "self":{"id":"keeper_abfb162cb4d13ab123", "bankedLight":1, "lastSeq":5},
  "events":[
    {"revision":7, "type":"bank", "playerId":"keeper_abfb162cb4d13ab123", "label":"Keeper 3AB123", "at":1797410008023, "patch":"east"}
  ]
}
```

Keep one input in flight and use `self.lastSeq + 1` (~125–160 ms cadence while moving, poll state ~400 ms when idle; do not send idle inputs). Use local interpolation only for display. Apply snapshots monotonically by `(revision, serverTime)` within one live world. On a count/timer display, use `boostUntil - serverTime` at receipt and a local monotonic countdown until the next snapshot. On initial load/resume seed the event cursor without replaying old notices; subsequent notices deduplicate by event revision. Only `self.bankedLight` confirms the local player’s bank.

Do not queue motion during a drop. After an ambiguous input response, fetch state with the same cookie; `lastSeq` greater than or equal to the sent `seq` means it was applied and must not be retried. Use the next sequence for fresh intent. A deliberate repeat of the last accepted input sequence or an older sequence is a safe HTTP 200 no-op; if the server never received that sequence, a resend could still move/bank, so don't resend stale motion after a drop. Show a retryable loss separately from an ended guest. New join is explicit; do not automatically replace a missing/ended cookie until the UI allows it.

| Status | `{ "error": ... }`, other fields and recovery |
|---|---|
| 400 | `invalid_body` (malformed, extra keys, wrong content type, or >256 decoded bytes), `invalid_query` (only state accepts `since`). Fix the request. |
| 401 | `session_required` (cookie absent), `session_ended` (no live matching session or invalid/duplicate cookie). Offer guest join. |
| 403 | `origin_forbidden`. Use the canonical page origin. |
| 404/405 | `not_found`, `method_not_allowed` (has `Allow`). |
| 409 | `sequence_gap`, integer `lastSeq`. Reconcile via state, then send fresh intent. |
| 429 | `input_rate_limited`, integer `retryInMs` (does not consume sequence); `join_rate_limited`, `Retry-After: 1`. Back off, don't add new in-flight work. |
| 503 | `room_full` (`Retry-After: 5`), `room_busy` or `temporarily_unavailable` (`Retry-After: 1`). Back off with jitter. Reconcile ambiguous inputs with state; never show an unconfirmed bank. |

## Rules and operational bounds

- Arena 800×460; bounds x 18–782/y 24–444; spawn (400,328); west (179,230) and east (621,230) radius 32; lantern (400,230), radius 39. Speed 245 units/s. Server clock and conditional writes, not client position or elapsed time, govern movement and all shared effects.
- Two slots per patch, independently refilled in 1,000 ms from pickup. A keeper can carry one spark. A successful bank awards its fixed pickup value, and replaces (never stacks with) the current boost with 7,000 ms on the opposite patch. A boosted pickup remains worth 2 even after a later flip or expiry.
- 16 total retained guest records in one room, including resumable invisible guests. Three newly minted sessions per rolling second per room. An orphaned unconfirmed join is invisible and reclaimable after 15s. Confirmed guests hide at 15s since last persisted activity, can resume for five minutes idle, and expire one hour after join. Accepted input is rate-limited to one per 80 ms; state/join on a live cookie writes at most every five seconds unless admitting the keeper. Time-based expiry and refill need no timers/background writes.
- One read per normal poll; joins, heartbeats and accepted inputs write with a revision CAS. At most three CAS attempts with small jitter only on a known conditional miss; never retry ambiguous failures inside the handler. Validate projected throughput with 2–4 active guests before increasing the room cap. A 16-guest retention ceiling is not a load-tested concurrency promise. Caller backoff, Lambda reserved concurrency and table throughput cap are needed for public protection. This API is not a per-IP rate limit: a live credential can poll and unauthenticated clients can try to join; put additional rate limiting at a supported edge, if available, and monitor throttles.

## Private account deposit handoff (not enabled by this module)

Guest play neither sends nor migrates account progress. `move()` returns the server-determined banked value (`1`/`2`, or `null`) to the caller inside the candidate transition; it is not an HTTP field or a deposit API. The integration must derive an account principal from the verified server-side account session on the accepted request, never from a guest ID, cookie payload, client-supplied user ID, score, timestamp or reward. A bank without such a principal remains guest-only.

The account writer must consume a private `{depositId, issuer, subject, amount}` (or the equivalent account-internal signature). Generate a fresh idempotency key for the candidate bank and commit the event together with its exact world mutation; failed CAS candidates must never credit anyone. A same-region DynamoDB transaction can condition the world revision and atomically apply an account update plus a conditional unique receipt. An alternative requires a persistent bounded outbox written by the world CAS, a real drain/retry trigger, and an idempotent account consumer that atomically couples the receipt and account increment. Do not perform an unguarded account write before CAS or rely on best-effort delivery after CAS. Duplicate acknowledgments must not increment again; conflicting reuse of an idempotency key must fail rather than credit the wrong account. Never include account identifiers or the idempotency key in a public snapshot. Keep portable progress off until the integrated verified-account journey and ambiguous-write recovery pass.

## Verify

From the repository root on Node.js 22+: `node --test live2d/world/test/*.test.cjs`. The default tests do not provision AWS resources. Evidence from the pure transition code, fake DynamoDB command tests and HTTP handler tests is not a deployed-world, device or real-customer result. After integration use two isolated browsers to verify cross-player state, a dropped connection and cookie-backed resume, health SHA, and protected routes at the canonical TLS hostname. Respect the original preview rollback plan; never replace another project's resources.

Optional browser-only transport check: `node live2d/world/test/browser-smoke.cjs`. Requires Python 3 with `cryptography` plus workspace Chromium and Playwright (`CHROMIUM_PATH` and `PLAYWRIGHT_CORE` can override paths). It uses a throwaway loopback-only HTTPS certificate and two isolated contexts to exercise real `fetch`, cookie flags and outage/reconnect. It does not use deployed services, customer identities or the game UI.
