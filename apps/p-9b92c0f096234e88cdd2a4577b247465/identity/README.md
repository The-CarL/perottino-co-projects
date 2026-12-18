# Iron Meridian identity and progress

## Server integration

Install these in the **application** package and its lockfile (Node 22+): `@aws-sdk/client-cognito-identity-provider`, `@aws-sdk/client-dynamodb`, `@aws-sdk/lib-dynamodb`, `@aws-sdk/client-secrets-manager`, `aws-jwt-verify`. The `identity/` directory is native ESM, and `public/account.{html,css,js}` are static assets. No browser SDK or public identity-service credentials are needed.

```js
import { createIdentity } from './identity/index.mjs';
const identity = createIdentity();
// First in the async HTTP handler (returns false outside /api/identity/):
if (await identity.handle(req, res)) return;
// HTTP request or same-origin WebSocket upgrade (no cookie creation here):
const active = await identity.session(req);
```

The shell should bootstrap `GET /api/identity/session` before opening a player socket, to receive a durable guest ID if needed. A session is `{kind, playerId, isAdmin, profile, career}`. `profile` has `displayName` (default empty: arena can use its own fallback label), `paint` (`olive`, `sand`, `slate`, `crimson`, `arctic`, `cobalt`), `decals` (`none`, `chevron`, `star`, `stripes`), and `reduceMotion` (boolean). Use the server profile for replicated visuals; render names as text, not HTML. `career` includes `matches`, `wins`, `kills`, `deaths`, `damage`, `score`, `seconds`, `rank`, and `achievements` (stable IDs). No email or provider token is serialized. All five achievements can be earned in the continuous arena via time played or kills; round counters only appear after a completed sortie or win is recorded. Either await `window.ironAccount.ready` after loading `account.js`, or fetch the endpoint; `iron:account` and `iron-meridian:session-changed` let an embedding page respond to updates.

Keep the **exact server object** from `session(req)` for WebSocket authority and test it periodically with `await identity.isSessionActive(active)`. A false result ends that session. Validate the exact configured origin before upgrade. A session without bootstrap may play with a transient identity, but only a bootstrapped or authenticated player receives durable career credit. The app cookie is rotated on sign-in and cleared/replaced with a clean guest on sign-out. Verified password reset rotates the account auth epoch, invalidating every previous app session; if signing in right after a successful reset, retry after the next clock second. Cognito bearer/refresh tokens are discarded, and native sign-in does not start a hosted Cognito browser session.

`await identity.recordMatch(admittedPlayerId, {matchId, kills, deaths, damage, score, seconds, matches, winner})` is **trusted-server only**. For continuous play, `matchId` is a stable server checkpoint ID; all provided numeric fields are nonnegative integer **deltas**, including `seconds`. Routine checkpoints default to no completed sortie and no win. Set `matches: 1` for a completed sortie; `winner: true` is allowed only for a completed sortie and implies `matches: 1` if omitted. Use one authoritative source per participant and checkpoint and retry with the same originally admitted ID and checkpoint ID (do not re-credit on a fresh socket). The durable ledger and claim redirect make retries idempotent for seven days; a checkpoint arriving for a claimed guest during that window is applied to the destination account. Do not replay checkpoints beyond that window. Prefer balanced checkpoints, e.g. every 30–60 seconds of active play plus a bounded final flush. Failed writes must not be marked delivered before the promise resolves.

`await identity.getGameConfig()` returns `{revision, config}`, initially `{revision:0,config:null}`. `await identity.putGameConfig(session, expectedRevision, config)` expects an exact adapter-minted session; it rechecks durable authorization/currentness and conditional revision in the transaction. It returns the saved object and throws with `status` 403 for denied, 409 for stale revision, 400 for invalid envelope, or an AWS error for backend failure. Keep all game-specific validation in the application before saving. The calling admin endpoint must enforce exact Origin, JSON, a bounded body, and authorization before revealing draft config. Do not accept browser `isAdmin` or `playerId` as proof.

## Account lifecycle

`GET /api/identity/session`; `POST /api/identity/{signup,confirm,resend,signin,recovery,reset,signout,profile}`. Mutations require `Content-Type: application/json` and the configured exact Origin. `signin`, `signout`, and `profile` return the current session; `signup`, `confirm`, `resend`, `recovery`, and `reset` return `{ok:true}` on successful/neutral flow. Errors are `{error:{code,message}}`, not Cognito messages. A registration's confirmation and resend must use the initiating browser, protected by an HttpOnly signed marker set only when Cognito actually accepted that signup. In particular another party cannot preregister someone's email then obtain a verified account just because the recipient tries to register and uses the unsolicited code. Confirmed-account recovery works in another browser. The app does not let users change account email.

Progress claim occurs only **after** a successful, signature-verified Cognito sign-in, and only for the guest cookie supplied by that browser. Claim, account progress merge, pin (when applicable), and session rotation are atomic. Guest career merges once; previously saved account appearance wins, otherwise the guest appearance transfers if customized. A claimed guest credential cannot read the account. A returning same-browser guest stays stable for up to 30 days prior to sign-in; guest data is not a cross-device backup. Signing out starts a fresh guest without deleting the previous account or its history.

## Deployment and operations

| Setting | Value/requirement |
| --- | --- |
| `IRON_ORIGIN` | `https://game.apps.co.carloperottino.com` (exact origin, no suffix or trailing slash) |
| `AWS_REGION` | `us-east-1` |
| `IRON_COGNITO_POOL_ID` | `us-east-1_rGFWToZEU` |
| `IRON_COGNITO_CLIENT_ID` | `5487mtat6ee17gg80amusfi9e5` |
| `IRON_COGNITO_SECRET_ID` | `arn:aws:secretsmanager:us-east-1:417193622473:secret:/factory/6d6d0493-6c58-4d00-b712-6c5bfc59b42e-dev/projects/iron-meridian-cognito-v1-yk3Nxw` (identifier, not value) |
| `IRON_DDB_TABLE` | `factory-6d6d0493-6c58-4d00-b712-6c5bfc59b42e-dev-r-work-iron-identity-v1` |
| `IRON_TRUST_ALB` | Optional `1` only with task security group limited to the verified project's ALB, append mode, no XFF port preservation. Otherwise use direct socket address. |
| `IRON_ADMIN_ENABLED` | Optional `0` to suspend admin enforcement on the next deployment, including existing owner session authority. Does not delete the immutable pin. |
| `IRON_ADMIN_EMAIL_SHA256` | Supply the privately configured SHA-256 digest of normalized (trim + lowercase) owner email. Admin is default-deny when omitted. Do not place the real address in source or release output. |
| `IRON_ADMIN_SUB` | Normally unset. Optional known Cognito subject restriction (with required owner address verification); it does not replace an existing durable pin. |

The ECS task role must have DynamoDB `GetItem`, `UpdateItem`, `PutItem`, `DeleteItem`, and `ConditionCheckItem` for this table (DynamoDB authorizes transaction suboperations on their resource), and Secrets Manager `GetSecretValue` on the exact ARN. Native public Cognito SDK requests use the confidential client hash; no Cognito administrative rights are needed in the task. Only authorized operators ever use directory administration. The secret is read at runtime, not put in the image, task environment or browser. No shared customer pool/client is involved.

The only admin allowlist is the exact normalized mailbox digest configured privately, with Cognito-verified mailbox proof in an ID token whose signature/issuer/audience/token use/lifetime are verified. First verified sign-in conditionally records the immutable subject-derived key; a later subject with the same address never overtakes an existing pin. No owner mailbox actions are performed by engineering. For launch evidence, the owner completes ordinary signup/confirmation/sign-in in their own browser and opens the live admin view; a harmless write/reset is only needed when explicitly authorized. Do not test this by administering or forging an owner account. For an emergency lock set `IRON_ADMIN_ENABLED=0` and redeploy; handle any owner succession or pin repair as a separately verified owner decision, not by silently deleting the pin.

DynamoDB is on-demand with deletion protection, point-in-time recovery and TTL on `expiresAt`. Session tokens are opaque random 256-bit values with only SHA-256 hashes durable; app accounts are keyed by a digest of verified issuer and subject. Account rows, the owner pin, config, recent merge redirects and recent checkpoint ledgers survive task restarts. Redirects and ledger records expire after seven days; no activity payload is retained in the ledger. Do not delete or restore over an active table/pool. Revert application images against these same identifiers. For a restore, use a newly tagged isolated table and verify against recovery criteria before a coordinated switch; guard against rolling session/auth-epoch or admin pins backwards. Keep the original directory, secret and data during rollbacks and record all IDs before retirement. A Cognito confidential-client rotation must be coordinated; a new client secret or signing key can invalidate in-flight registration browser markers and throttling keys.

Idle identity services have no compute fee: Secrets Manager is roughly $0.40/month plus API calls; DynamoDB charges request/storage/PITR volume; Cognito Essentials has a free 10k MAU tier subject to AWS eligibility and then scales with MAU. Default Cognito email delivery has a low pool quota (normally 50 messages/day); use monitored, project-authorized SES sending before increasing public registration volume beyond that. No shared email service or DNS modifications were made by this component.
