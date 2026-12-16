# Lantern Relay release integration

This directory contains a Lambda Function URL v2 dispatcher, the shared-world
composition, and a loopback transport fixture. It is not a standalone build or a deployed release. The
existing `../preview` remains the separate, solo preview.

```sh
node --test live2d/release/test/*.test.cjs live2d/world/test/*.test.cjs live2d/preview/test/*.test.mjs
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

For local composition, `listenLoopback(handler, port = 0)` binds only to
`127.0.0.1` and simulates the v2 event shape. Use only synthetic credentials
and game state. Local transport tests do not prove managed CDN behavior.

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
