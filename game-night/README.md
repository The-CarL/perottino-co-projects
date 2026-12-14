# Game Night: Secret Pick connectivity check

This is a read-only milestone ahead of the four-phone slice. It provides GET/HEAD `/` over AWS-managed HTTPS and returns the exact deployed source revision. There are no rooms, credentials, game data or player actions yet. Do not advertise it as playable.

## Reproduce and verify

Run `node --test index.test.js` and `python3 render.py > /tmp/game-night-template.json` from this directory. Use the employee workspace guide for CloudFormation in `us-east-1`. The intended new stack/function name is `${PEROTTINO_PROJECT_AWS_PREFIX}gnpick`. Check exact resource names before creation; describe the stack, function and log group. Stop on unexpected ownership or an inconclusive permissions error; do not adopt existing resources. Pass the full required ownership tag map plus creation/release provenance, the scoped Lambda `RoleArn` and the exact pushed `Build` SHA. The stack owns the function, function URL, URL-only public grants and 7-day log group. The template caps function concurrency at two and does not provision storage or DNS.

Read the URL from the completed stack. Without signing in or sending credentials, check GET `/` for 200 and the expected SHA, HEAD `/` for 200 without a body, GET `/rooms/test` for 404, and POST `/` for 405. Ask Product to check the root from a phone off the workspace network. That checks HTTPS reachability, not gameplay or launch readiness.

## Recovery and teardown

There is no prior playable version. For this disposable read-only probe, shut down by deleting the exact owned CloudFormation stack after confirming tags and creation record. Wait for `stack-delete-complete`, verify the function no longer exists and the exact log group is gone, and check that the former URL no longer serves the page from an independent connection. Do not modify unrelated infrastructure. Inspect stack events and named resources before retrying an incomplete deletion. Do not use this teardown as rollback for a later stateful deployment; document data retention, rollback revision and controlled traffic separately before adding room state.
