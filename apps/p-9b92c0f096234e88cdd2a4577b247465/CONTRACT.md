# Iron Meridian — integration and release gates

Instant drop-in. One map, one real-time authority, no menu between opening the URL and taking control. Setting: an abandoned industrial relay junction in a desert basin. Readability during motion and touch handling matter more than ornamental density. Combat is arcade fiction. Guests and accounts use the same mechanics and battlefield.

## Runtime

Entry point `node server.mjs`, Node ≥22; `npm ci` first. `PORT` defaults to 8080. Production uses `PUBLIC_ORIGIN=https://game.apps.co.carloperottino.com`, `TRUST_ALB=1` **only** behind the project's ALB security group, `NODE_ENV=production` and `RELEASE_SHA`. Service endpoints `/healthz`, `/version`, `/ws`; static client in `public/`. `/admin` is the operations surface. Only server-authenticated verified admin sessions may inspect/modify protected APIs. No code or credential mechanism should be required to join as guest.

## Game simulation

`game/arena.mjs` exports `createArena()` returning `{world,config,addPlayer(id,profile),removePlayer(id),setProfile(id,profile),input(id,input),step(dtSeconds),snapshot(),configure(patch),drainEvents()}`. IDs strings, profile `{name,skin}`. World `{width,height,obstacles:[{x,y,w,h,type}],...}`. World positions use a top-left origin with obstacle positions at their centers, radians 0=east, π/2=south. Snapshot `{tick,tanks:[{id,name,skin,x,y,body,aim,hp,maxHp,kills,deaths,bot,respawn}],shots:[{id,x,y,angle,owner}],...}`; `respawn` means seconds left (zero alive). Events include `{type:'kill',killer,victim}`. The simulation director coordinates additional fields with the creative director.

## Wire protocol

Same-origin WebSocket `/ws`. Server starts with `{t:'welcome',id,world,profile,simHz}`, then sends `{t:'snapshot', ts, ...snapshot, events}` at about 15–20 Hz. Reconnect with bounded backoff and treat a new `welcome` as authoritative. Client sends `{t:'input',seq,mx,my,aim,fire}`; integer increasing seq, normalized move axes [-1,1], absolute aim radians, boolean fire. Only intentions are accepted; all game state adjudicated server-side. Optional `{t:'ping',ts}` is echoed as `{t:'pong',ts}`. Session/account changes should reconnect via the client-side hook; the server also rechecks active account socket permissions.

## Release acceptance

- Open the exact HTTPS URL simultaneously on two devices/contexts. Without sign-in, a single arena is active, each player can see the other move, aim and fire, damage/death/respawn are authoritative, and disconnect/reconnect is dealt with clearly.
- Desktop and touch play are not token adaptations. Assess frame pacing, legibility under fire, control, environmental readability, and whether the core loop is enjoyable. Independent QA can block release on concrete evidence.
- Verify account signup/confirmation, sign-in/out, recovery, saved appearance/preferences, progress and another user's isolation, with authorized test mail only. Separately label flows exercised with fixtures and flows actually exercised in production.
- Verify an authorized admin changes a live bot count, change survives a restart, and guests/users and requests from other origins cannot read or write the control plane. Preserve secure owner verification.
- Verify public TLS, `/version` equals the release, health, reconnect, operating/engagement telemetry, rollback/recovery and idle cost. Publish only attributable evidence, excluding customer data, passwords, tokens and internal secrets.

Optional transport negotiation: a client that can decode gzip may set `binaryType` to `arraybuffer` and send `{t:'features',gzipSnapshots:true}` immediately after opening. Its snapshots then arrive as gzip-compressed JSON in binary frames, keeping the same fields; welcome and pong remain JSON text. Decode asynchronously and discard snapshots from stale sockets or ticks. Unnegotiated clients keep JSON text (with standard WS compression if negotiated by the browser). In the loopback capacity probe, one shared gzip pack per snapshot kept pacing under synthetic busy load without one compression task per peer. The initial deployed player cap remains conservative; loopback pacing does not establish production capacity.
