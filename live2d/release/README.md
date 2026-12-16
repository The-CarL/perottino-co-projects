# Lantern Relay release integration

This directory contains a Lambda Function URL v2 dispatcher, the shared-world
composition, a loopback transport fixture, and guest-only packaging and
infrastructure definitions. The existing `../preview` remains the separate,
solo preview. A bundle built with fixture assets is not a release candidate.

```sh
node --test live2d/release/test/*.test.cjs live2d/release/test/*.test.mjs live2d/world/test/*.test.cjs live2d/preview/test/*.test.mjs
```

Wire an exact-match asset handler and the authoritative world handler into
`createHandler({ canonicalOrigin, assets, play })`. `guest-app.cjs` wires the
real world handler to this dispatcher. Use `createDeployedGuestApplication({ assets })`
with the exact client asset handler, canonical HTTPS origin and DynamoDB
settings from [the world storage spec](../world/storage.md). The deployed
entry point does not fall back to memory. Delegates receive the original v2
event and return a Lambda response envelope. The dispatcher forwards
`GET /api/play/state` and `POST /api/play/join|input` only, rejects writes from
other origins before world mutation, enforces a 2 KiB JSON write envelope, and
applies no-store to every response. The world handler still owns request
schema, opaque cookie validation, guest state, idempotency, capacity and score.
Issue cookies only via the top-level response `cookies` array. The `assets`
handler must use an exact file map rather than path-derived file reads. Account
and authorization handlers are deliberately not exposed in this dispatcher.

## Packaging and rollout

Use the same reviewed Git revision for the shared-client assets and backend.
`bundle.mjs` allowlists `index.html`, `style.css`, and the `client`, `input`,
`scene`, and `transport` `.mjs` modules. Update the map explicitly if the
selected design changes its public files. Run
`node live2d/release/bundle.mjs <full-sha> <shared-client-asset-dir> <new-output.cjs>`
to reproduce the inline entry point. It includes only the reviewed public
files, the exact guest/server module graph, and no account code. It uses the
Lambda runtime's DynamoDB SDK. `/healthz` identifies the code build only;
successful joins and state operations establish actual storage readiness.

Use the S3-backed code path when the inline CloudFormation template exceeds
51,200 bytes. From the repository root, run
`node live2d/release/zip-guest.mjs --from-git <reviewed-full-sha> <new-output.zip>`.
Both server modules and public assets come from that commit's Git objects,
not the index or worktree. The archive contains one `index.js` entry and the
builder prints its SHA-256 digest. The reviewed commit must have the allowlisted
client files under `live2d/client/public/`. The older asset-directory invocation
is only for local fixtures; never publish its output. For the inline path,
generate the template from a clean checkout of the exact approved handoff
SHA and verify the embedded build and asset bytes. Either way, confirm that
the protected branch accepted the reviewed release content before deployment.
The ZIP builder requires Python 3, makes no network calls, and does not
upload or deploy. Before an authorized upload, verify a release-owned bucket in the reserved bucket
namespace and the Lambda's Region. Require full ownership/provenance tags,
versioning, encryption, all public-access blocks, and no broader public or
cross-account access. Use `lantern-relay/guest/<full-sha>.zip` and verify the
exact returned object version and stored checksum (or hash of readback).
Pass `s3Artifact: { bucket, key, version }` and the configured `bucketPrefix`
to `guestOriginTemplate` instead of `assetDir`. The object version is the
deployment pin; use neither `latest` nor an unversioned object. Do not grant
runtime S3 reads merely to fetch the Lambda deployment package. Verify
deployment permissions independently. Retain the pinned version needed for
rollback; remove only verified unreferenced project artifacts.

`guest-table.json` defines the separate protected on-demand world table. Supply
the exact project-scoped table name and all ownership and provenance tags at
stack creation, then verify that the resulting table has them. The template
does not grant runtime access. Verify the exact DynamoDB role and partition-key
policy from [the storage spec](../world/storage.md) before enabling traffic.

`guestOriginTemplate` in `guest-origin.mjs` preserves the preview stack's URL
target and invoke permissions. It needs the scoped table, verified execution
role, canonical HTTPS origin, complete resource tags, exact build, and matching
shared-client files or a pinned ZIP. Review the actual stack change set (or equivalent template
and resource diff if IAM restricts the provider's change-set operation);
do not replace the mapped function, URL, DNS record, or distribution. Retrieving
and verifying the previous preview stack template, configuration and exact build
is required before changing the origin. To roll back, reapply that preview
template and its original execution-role settings, keep the separate world table,
and verify the old SHA and disabled account/play routes at both origins.

## Local composition and acceptance

For local composition, `listenLoopback(handler, port = 0)` binds only to
`127.0.0.1` and simulates the v2 event shape. Use only synthetic credentials
and game state. Local transport tests do not prove managed CDN behavior.

Run `node live2d/release/test/browser-transport.cjs` for a synthetic two-context
fixture against the composed dispatcher on loopback HTTPS. It requires the
workspace Chromium/Playwright and Python `cryptography`. It proves browser
cookie isolation, mid-play admission, the original server rules' reciprocal
`+2` effect, Origin/query handling, resuming the same guest after an offline
interval, and duplicate-safe reconciliation of a committed bank. It uses a
self-signed certificate and an in-memory store, and is not a visual/control
comparison, DynamoDB proof, or test of either deployed ingress. See
[revised-gates.md](revised-gates.md) for the required customer-path evidence.

Prior to any guest release:

- Build from the reviewed, exact integrated revision; confirm the preview is
  recoverable independently of the state store.
- At both the mapped Function URL and the exact customer hostname, test
  correct and incorrect Origin, method restrictions, authorized cookie
  continuity, no personalized cache or cookie replay, and no account routes.
- At the customer hostname use separate browser contexts for two fresh joins,
  both directions of gameplay impact, a connection interruption and recovery
  of the same guest without double-counting a deposit. Verify the exact build
  after deployment and hand it to independent technical and usability
  reviewers.
