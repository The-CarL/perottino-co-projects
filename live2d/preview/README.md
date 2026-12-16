# Lantern Relay: solo preview

This is a read-only public preview with local browser gameplay only. It does not implement a shared world, reconnect, web accounts or portable progress. There are no external client dependencies or account data. Controls are shown in the game. `/healthz` reports `solo-preview` and the exact source SHA of the deployed build.

## Test

From this directory, run `node --test test/*.test.mjs` using Node 22 or newer. For a local journey, run `node local.mjs` and open `http://127.0.0.1:4371/`. Local mode deliberately reports an all-zero build marker.

## Publish the early preview

Use only the reserved `game` mapping and the documented project permissions. The preview stack name equals the exactly mapped Lambda function name. The stack defines a seven-day log group, bounded-concurrency function, and Function URL invocation permissions restricted to requests via the URL. No application persistence is provisioned. `deploy.mjs` guards against adopting an unowned resource and preserves creation tags on updates. It does not publish DNS. Never make direct DNS changes. The preview expiry tag is a lifecycle marker, not an automatic removal guarantee.

1. From a clean committed `live2d/...` checkout of the authorized HTTPS repository, run the tests above. Run `node deploy.mjs plan "$TURN_ID"` with the current invocation's stable turn identifier. Inspect the commit, account and region mapping and stack state. Check `node /app/scripts/publish-site.mjs status game` before any write.
2. To create the first stack use `node deploy.mjs create "$TURN_ID"`. Confirm `CREATE_COMPLETE`; inspect stack events on failure before retrying. For an already matching, owned and healthy preview stack use `update` explicitly and verify `UPDATE_COMPLETE`. Do not use the preview deployer to replace a newer release stack or other resource. State is rechecked immediately before the write. Verify the exact expected SHA at the resulting direct Function URL `/healthz`.
3. Use only the configured publisher: `node /app/scripts/publish-site.mjs publish game`. Inspect status and the DNS-only stack; if the helper indicates DNS creation is in progress, wait for completion before continuing. Inspect status until the mapped distribution is deployed and DNS matches. Check TLS, the expected SHA, preview label, gameplay and negative routes from outside the development workspace. Compare the exact host and direct-origin results. Provide the commit and URL to the independent reviewer.

## Rollback and withdrawal

For a regression between previews, recover the previous tested commit from Git on a `live2d/` branch and use `plan`, then `update` after verifying the stack still owns the same preview resources. Recheck `/healthz` at both entry points after convergence. For the first preview or when the host must stop serving, use the supported publisher `disable game` and confirm public unavailability after propagation. That action does not remove the DNS record or Function URL. For full withdrawal, verify ownership, the current deployment record, dependencies and tagged stack identity, then delete just the owned preview origin stack and confirm the former URL is no longer usable. Clean up the separate record-only stack only with the dedicated DNS role, after operator coordination; do not touch the shared zone or distribution configuration directly.

After propagation, `node smoke.mjs https://game.apps.co.carloperottino.com "$BUILD_SHA"` validates TLS, the preview label, assets and fail-closed API/account routes. Run the same check against the Function URL; neither replaces an independent browser journey.

To reproduce the scripted desktop keyboard and 390 px touch-emulated journeys, start `local.mjs` and run `node test/browser.mjs`. It uses the workspace Chromium and Playwright paths by default; other environments can set `CHROMIUM_PATH` and `PLAYWRIGHT_CORE`. For an already published preview pass its exact URL as the only argument.
