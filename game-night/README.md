# Game Night: Secret Pick connectivity check

This is a read-only milestone ahead of the four-phone slice. It provides GET/HEAD `/` over AWS-managed HTTPS and returns the exact deployed source revision. There are no rooms, credentials, game data or player actions yet. Do not advertise it as playable.

## Reproduce and verify

Run `node --test index.test.js` and `python3 render.py > /tmp/game-night-template.json` from this directory. Use the employee workspace guide for CloudFormation in `us-east-1`. The intended new stack/function name is `${PEROTTINO_PROJECT_AWS_PREFIX}gnpick`. Check exact resource names before creation; describe the stack, function and log group. Stop on unexpected ownership or an inconclusive permissions error; do not adopt existing resources. Pass the full required ownership tag map plus creation/release provenance, the scoped Lambda `RoleArn` and the exact pushed `Build` SHA. The stack owns the function, function URL, URL-only public grants and 7-day log group. The template caps function concurrency at two and does not provision storage or DNS.

Read the URL from the completed stack. Without signing in or sending credentials, check GET `/` for 200 and the expected SHA, HEAD `/` for 200 without a body, GET `/rooms/test` for 404, and POST `/` for 405. Ask Product to check the root from a phone off the workspace network. That checks HTTPS reachability, not gameplay or launch readiness.

## Recovery and teardown

There is no prior playable version. For this disposable read-only probe, shut down by deleting the exact owned CloudFormation stack after confirming tags and creation record. Wait for `stack-delete-complete`, verify the function no longer exists and the exact log group is gone, and check that the former URL no longer serves the page from an independent connection. Do not modify unrelated infrastructure. Inspect stack events and named resources before retrying an incomplete deletion. Do not use this teardown as rollback for a later stateful deployment; document data retention, rollback revision and controlled traffic separately before adding room state.

## Local room API draft (not part of the deployed probe)

`node --test *.test.js` checks the probe plus the room state machine against an isolated, atomic in-memory store. `rooms.js` is not yet routed by the deployed handler. The first slice is exactly four seats and one turn: the host creates a room using a separate pilot key, invites three people using the random room link, starts when full, and reveals only after everyone has locked a pick. A room link grants the ability to claim an open seat, not the ability to impersonate that seat or the host. Avoid posting pilot room links publicly. No accounts or names are needed.

The client will generate each seat's bearer credential with Web Crypto and keep it locally for refresh recovery. Keep credentials and the pilot key out of URLs and telemetry. The API stores credential hashes and exposes neither hashes nor pick values before reveal. Room reads are read-only, writes compare revisions, and rooms are inaccessible after two hours even before storage TTL deletion. A lost join response can be recovered with the same credential. A lost create response currently leaves the room to expire; do not automatically retry creation on an ambiguous response.

Before publishing: add a DynamoDB adapter using consistent item reads and conditional writes, configure TTL and scoped storage access, add a mobile UI with bounded polling and retry behavior, and test four separate browser contexts. Exercise the deployed path on phones before presenting it as a playable slice. Record exact release and storage identifiers, rollback to the read-only probe, and room-data disposal steps. The pilot key gates creation but is not a traffic or spend cap; verify operational limits before opening the pilot.

## Local DynamoDB pilot packaging (not deployed)

`NODE_PATH=/app/node_modules node --test *.test.js` uses the employee workspace SDK for the DynamoDB adapter tests. `python3 render.py --pilot` emits a separate stack, intended as `${PEROTTINO_PROJECT_AWS_PREFIX}gnpilot`; do not update the read-only `gnpick` stack with this template. The Lambda Node.js runtime provides the v3 DynamoDB client. Pass the pilot key privately (`NoEcho` masks it in CloudFormation descriptions but not from authorized Lambda configuration readers); do not commit it, put it in a URL, log it or echo it.

The pilot table has a fixed initial throughput of 3 reads and 3 writes per second (not an end-to-end spend cap). Client polling must be staggered with backoff and stop when hidden or finished. Load and measure four devices before widening usage. The template now serves the mobile UI. Do not circulate it as a verified slice until scoped runtime access and the deployed HTTPS user flow have been checked.

### Private smoke, publication and rollback

Live-service owner: Kai Finch. Confirm account, `us-east-1`, exact stack/table names and ownership before any change. Use the founder-approved supplied project-prefix role; it is not restricted to the pilot table. Confirm the function's table binding and exercise both operations against the exact owned pilot table. Successful invocation does not prove policy scope.

1. Create the separate pilot stack with `PublishPilot=false`, the exact tested `Build`, and required ownership and provenance tags. This omits the function URL and both public grants. Check the completed stack resources and verify the absence of a function URL and anonymous invoke grants. Do not treat a permissions error as proof of absence.
2. Using authorized, authenticated Lambda invocation (not a function URL), send function-URL-shaped events to the pilot function. Check `GET /` for 200, HTML with the expected build marker, and `GET /game.css` and `GET /game.js` for 200 with the expected content types and nonempty bodies. Lambda invocation status 200 with a `null` handler response fails the gate. Create a synthetic room via `POST /api/rooms` with the host key and a synthetic seat token; expect 201. Read the returned room as its host via `GET /api/rooms/<id>`; expect 200 and the persisted lobby state. Verify unauthenticated and nonmember reads are rejected. Check both Lambda invocation status and handler status; record sanitized results and deployed revision, not keys, tokens, links or complete payloads. Keep the pilot unpublished if any private check fails.
3. Only after the private gate passes, review the stack change to `PublishPilot=true`. Keep the exact smoke-tested code, role and table. Verify managed HTTPS and exact build externally, then test host/member/nonmember access and one complete turn. Share the verified URL only with designated testers. Record the stack, function, table, URL, revision, verification results and owner.
4. For a privacy, authorization or serious reliability failure, set `PublishPilot=false` on the exact owned stack. Verify the public grants and URL are gone and the prior URL no longer serves the pilot from outside the workspace. Capture stack events and reconcile before retrying any failed or uncertain update. Do not republish before a fix and retest. The read-only probe is not a playable fallback and cannot recover rooms.
5. At retirement, confirm stack ownership and tags, delete only the pilot stack, wait for completion, and verify function, URL, table and log group removal. No room archive is needed for these synthetic tests.

## Mobile UI and local smoke test

Run `NODE_PATH=/app/node_modules node --test *.test.js` in the employee workspace. The UI test uses four independent, touch-enabled Chromium contexts and an in-memory store. It covers copying the actual invite from the clipboard, manual selection when clipboard writes are denied (including while the lobby count changes), guest join, host-only start, member refresh, pre-reveal response privacy and consistent reveal and score. On physical phones, verify both pasting the copied invite into a message and selecting/copying the visible link manually. To capture synthetic UX review screens, set `SECRET_PICK_SCREENSHOTS` to a local output directory. The screenshots are not evidence of live DynamoDB, physical-phone behavior, or cellular connectivity.

This one-turn slice uses one prompt and three options bundled in the client. There are no in-game model calls or model credentials. Employee-agent inference and hosting charges are separate.
