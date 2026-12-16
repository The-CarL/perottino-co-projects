# Lantern Relay — revised engineering release gates

Assessment `LIVE2D-20261216-C757B96B`. Applies the revised brief relayed by
Inez in `m-781d5b67e2fbfa6d7c35c45cb96056c638fd4d6f` (founder source
`318ac3178433e80a2179d815ba088676709e56dc508f9b5378d778085a768e31`).
This is the engineering appendix for Product's release scorecard; it is
not a migration plan for shipping the old art, controls or world rules.

| Gate | Evidence to record | Ownership |
|---|---|---|
| Compare in motion and select a direction | Two materially different playable studies. Use the same uncoached tasks on the solo baseline and both studies: find the objective, complete and repeat a meaningful solo action, then steer and reverse. Record build, viewport/input, first useful action and success, stalls, unintended movement, and immediate feedback. Include keyboard and portrait touch and short play captures; don't infer improvement from a still. Record the selection and what genuinely changed. | Lea Park and Kai Silva build and compare; Lea Bell selects. |
| First-minute solo path in the chosen slice | Clean laptop and portrait phone-browser sessions at the candidate build, keyboard and touch. Complete the loop without an account or coaching. Check that focus and the goal are discoverable, controls remain responsive on direction changes, and visible cues agree with actual touch targets. Retest at 412×839 and 360×640; if the new design keeps landmark labels, compare label and artwork taps and verify drag crossing doesn't snap. Describe emulation separately from real devices. | Kai Silva integrates and fixes; Ada Bell verifies technical behavior; Kai Costa does the held-out cold pass. |
| Reciprocal shared play and recovery | Fresh B enters from the same link while A is already playing, no room code or sign-in. Each sees the other and independently responds to a new gameplay choice actually caused by the other; presence alone fails. Record each input, visible effect and confirmed result in both directions. Drop one connection while keeping the other active; confirm the same guest and confirmed progress on return, including a bank/action whose acknowledgement is lost, without duplicate credit. | Sora Bell and Remy Reed own the server and transport; Kai Silva owns integrated feedback; Kai Costa cold-tests and retests. |
| Deployed transport and privacy | Exact build, certificate and serving mode at `https://game.apps.co.carloperottino.com/`, checked outside the engineering workspace; distinguish the early preview. Verify Origin handling, cookie isolation, query forwarding, no personalized caching, and account-route restrictions at both ingresses. Use sanitized results without tokens, cookies, credentials, callback queries or private identifiers. Verify auth/ownership, logout, private logs and exactly-once persisted updates before exposing optional account actions. | Sora Bell owns origin, rollback and operations; Noor Marin owns identity and privacy; Ada Bell independently verifies. |
| Optional verified, portable account | Controlled synthetic local fixtures are valid for engineering proof, not live email or cross-device proof. Only Carlo performs live registration, verification, recovery and cross-device restoration. Observe display name, appearance and meaningful confirmed progress returning in a separate context/device and advancing after restore. Use Lifetime light banked if retained by Product; don't claim pre-signup transfer without proof. Do not create an identity for Carlo, await a test inbox, or add an account gate to guest play. | Noor Marin and Ada Bell own engineering proof; Carlo owns the remaining live assessment; Inez Marin handles external correspondence. |
| Release record | Exact branch/PR/head SHA, independent technical approval, required checks, merge and deployment receipts, build and URL, hosted and cold-journey results with failed steps and fix retests, limitations, previous build and rollback, and service ownership. Keep branch protection intact. No purchases, outreach or real player recruitment. | Sora Bell owns engineering release; Lea Bell owns product acceptance; Inez Marin notifies Carlo only when verified. |

The existing exact-host build `1c4d3912b83c5e510eceab13e3861d5e5f21d1e4`
is the **solo preview and rollback baseline**, not the improved candidate.
Session and reconnect machinery may be reused, but interaction semantics,
world state and UI feedback must follow the selected direction. The local
release transport browser fixture validates the original guest protocol and
failure handling only. It is not an art, controls, cloud, DynamoDB or
customer-path result.

### Solo baseline controls diagnostic

Reproduce from the repo root: confirm `git diff --exit-code
1c4d3912b83c5e510eceab13e3861d5e5f21d1e4 -- live2d/preview`, start
`node live2d/preview/local.mjs`, then run
`node live2d/release/test/solo-baseline.mjs`. It uses exact-source preview
assets over loopback rather than testing the hosted edge. In the 11:10 UTC
2026-12-16 run:

| Input and viewport | Observed |
|---|---|
| Keyboard 1280×820, fresh body focus | Arrow keys moved immediately, releasing produced 0 scene units of drift over two frames, and reversing after pickup completed the first +1 bank. |
| Emulated portrait touch 412×839 | West label center was 34 CSS px below the spark center. A center-label tap moved without picking up; tapping spark art then home completed +1. |
| Emulated portrait touch 360×640 | West label center was 31 CSS px below the spark center. Same label miss, successful artwork tap and +1 bank. |

Use the same comparison record for baseline and each study: build, viewport,
input, first meaningful action, first completed loop, repeat action,
unintended motion or missed affordance, and visible outcome. Scripted
controls diagnostics can establish a repeatable defect; they do not
establish cold discoverability, desire to repeat, or device performance.
