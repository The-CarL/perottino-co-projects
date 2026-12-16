# Stormglass authoritative guest world

Internal guest-only candidate after Product's selection (`m-7d62b326ae6a79a0222774883ddd473105225fc0`).
Reuses the release dispatcher and guest transport, not the old patch, boost,
event or account rules. The archived Lantern Relay protocol still runs via
the default factory, and the public preview is not a test target.

## Run locally

```sh
node live2d/stormglass/local.mjs 8443 [path-to-matching-client-assets]
node --test live2d/stormglass/test/*.test.cjs live2d/release/test/*.test.cjs live2d/release/test/*.test.mjs live2d/world/test/*.test.cjs live2d/preview/test/*.test.mjs
node live2d/stormglass/test/browser-transport.cjs
```

Open `https://127.0.0.1:8443/` in a clean test context. The fixture binds only to
loopback, uses a disposable self-signed TLS certificate and resets its in-memory
room on restart. Without an asset directory the page is only a wire fixture;
with one it serves the same exact public-file allowlist as the bundle.
The project workspace supplies Python `cryptography` for generating the
certificate. Only the disposable loopback certificate should bypass local
test trust checks; deployed testing requires normal certificate verification.

## Wire contract

Use relative URLs, the same-origin cookie and JSON `{}` for
`POST /api/play/join`. `GET /api/play/state` accepts optional
`?since=<revision>`; it always returns a full snapshot. `POST /api/play/input`
accepts exactly `{seq,dx,dy}` or `{seq,action:"play_again"}`. `seq` is a
positive safe integer, beginning at 1, with one command in flight. Axes
are finite values in `[-1,1]`; the server normalizes diagonals, requires at
least 80 ms between accepted inputs, and caps a movement step at 200 ms at
245 world units/s. Idle clients poll state; do not send empty movement to
keep presence. The opaque guest cookie is `Secure`, `HttpOnly` and
`SameSite=Strict`; its credential is never returned in the response body.

```text
{
  revision, serverTime,
  players: [{id,label,x,y}],
  self: {
    id, carrying, personalSpark, litMastIds, bankedLight, lastSeq,
    peerOpportunity, lastAction
  }
  // POST input 200 only: inputResult: "committed" | "replay"
}
```

All times are epoch milliseconds. Apply the newest `(revision,serverTime)`,
and do not render expired opportunities even if the last snapshot still
contains one. `carrying` is boolean. `personalSpark` is a circle `{x,y,radius}`
or null while carrying or when the chart is complete. `litMastIds` is in
west/north/east order. `peerOpportunity` is `{mastId,expiresAt}` or null.
`lastAction` is null or the most recent committed meaningful action:
`{seq,type:"pickup"}`, `{seq,type:"bank",mastId,points}`, or
`{seq,type:"play_again"}`. A newer accepted movement without a meaningful
action advances `lastSeq` but does not replace `lastAction`. Dedupe feedback
by `lastAction.seq`. `inputResult:"replay"` means that sequence was already
accepted; it does not acknowledge the current request body.

Errors keep the shared contract: `400 invalid_body|invalid_query`,
`401 session_required|session_ended`, `403 origin_forbidden`,
`409 sequence_gap` with `lastSeq`, `429 input_rate_limited` with `retryInMs`
or `join_rate_limited`, and `503 room_busy|room_full|temporarily_unavailable`.
`409 chart_incomplete` rejects an early reset without burning the sequence.
For a lost or ambiguous write response, clear input and reconcile by GET
with the same cookie; never resend the uncertain command. An unchanged
strong read can precede the late commit of an in-flight write. If fresh
intent races that late write on the same sequence, only one candidate can
win; the `replay` result and the latest snapshot are authoritative. Offer
explicit re-entry only when the server confirms the session is no longer
available, not on a generic network failure.

The 600×540 world starts at (300,385) and clamps the center to
x=32–568, y=36–504. Mast circles have radius 33: west (146,344),
north (300,107), east (458,359). Spark circles have radius 31:
(300,239), (200,195), (420,224) in order. A carried spark banks only
at a dark mast; revisiting a lit mast preserves cargo. A dark mast
banks +1, or +2 if a matching private peer opportunity is live at contact.
Each bank chooses one visible, admitted guest with a dark mast (most
recently seen first, then stable public ID for ties). It offers their first
dark mast in clockwise order beginning just after the banked mast, wrapping
if necessary. The recipient's own movement must reach that mast carrying a
spark. The offer expires 25 seconds after the committing server transition's
timestamp and replaces the old offer. Banking another mast leaves it alone;
banking the offered mast, expiry, or a successful chart reset clears it. It
never modifies the recipient's score, cargo, or chart automatically.
`play_again` requires all three masts, resets the chart and position, and
preserves cumulative light, the same guest, and the sequence stream.

Presence is proved by receipt of the cookie. A lost initial join response
does not leave a visible ghost. Other admitted guests fall off public
snapshots after 15 seconds without contact, but a session can recover for
five minutes of inactivity, capped by one hour from creation. State updates
the heartbeat no more often than every five seconds; revision need not change
for time-driven disappearance or an expired offer.

## Packaging and storage

```sh
node live2d/release/zip-guest.mjs --from-git FULL_SHA NEW.zip stormglass
```

Use the exact combined client/backend revision with its matching client
files committed under `live2d/client/public/`. The asset-directory ZIP mode
is strictly for local fixtures. The artifact serves the
build SHA, `mode:"shared-guest"` and `world:"stormglass"` on `/healthz`.
That is build identity, not proof of storage permission. For deployment the
artifact must be privately version-pinned via the release process; the
existing inline stack generator remains the archived rules path. Do not
deploy or repoint the preview from this branch. Verify the assigned role can
use only `dynamodb:GetItem` and `dynamodb:PutItem` on the owned room table
with `dynamodb:LeadingKeys` restricted to **`stormglass-v1`**. The old
`lantern-relay-v1` grant does not cover this key; do not reuse or overwrite
that item, repurpose an existing grant, or broaden a policy to bypass the
check. Stormglass persists schema 2 and rejects other schemas.

Reads are strong. Writes create only when the item is absent or replace it
only at the exact expected revision. A sequence, chart/movement update, bank
and peer offer commit in the same item CAS. The transport retries at most two
definitive conditional misses after the first try, not timeouts or unknown
writes. The room is capped at 16 guests and 12 KiB serialized; no account code
or AWS memory fallback is exposed. Local tests and fake DynamoDB wire
assertions do not verify the actual owned-table grant, throughput, customer
edge, browser UI, or physical devices.
