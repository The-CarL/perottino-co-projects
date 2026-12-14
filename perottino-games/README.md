# Pass the Plot — private prototype backend

This branch starts with the room/session backend and a disposable curated-choice round. It does not yet provide the phone interface, QR/link entry, deployment, or finished game mechanics. Do not expose it independently of the approved staging setup.

## Local development

Requires Node 24 (uses built-in `node:sqlite`). From this directory, run `npm ci` and `npm test`. Tests generate throwaway invites and use loopback only. The 20-connection test is a functional smoke check, not a performance or staging capacity result.

For a manual local server, run `npm run build` and `npm start` with a distinct random 32-byte lowercase hex `PLOT_SESSION_KEY` and a comma-separated list of independent random 32-byte lowercase hex tokens in `PLOT_INVITES`. Use synthetic credentials locally; do not commit or include real credentials in links or logs. `PLOT_ORIGIN` defaults to the loopback origin on `PORT` (default 3000); non-loopback origins require HTTPS. The server binds to loopback. `PLOT_DB` defaults to `plot.sqlite`. In a future staging setup, place the database on persistent storage, terminate TLS at a trusted reverse proxy, and permit only Jules and Noor's separate invites until Jules approves additional recipients. Do not rotate a participant's invite or the session key during a playtest: the seat identity currently derives from those values.

## Protocol

- Same-origin `POST /session` with JSON `{ "token": "…" }` exchanges an allowlisted invite for an HTTP-only cookie; `GET /session` verifies the cookie. A room code cannot grant site access.
- Open `/live` with that cookie and the matching browser origin. Send `create` or `join` (`code`), then `start` (host only) or `choose` (numeric `round` ID and `choice` index). All commands are JSON objects with `type`; an optional `requestId` is echoed to the initiating connection when present. The server sends a personalized `state` snapshot to each socket in the room or an `error` with a stable code to the caller.
- Reconnect with the same invite session and send `join` with the existing room code. Seat and choice persist. Rooms allow up to eight players and require at least three to start; new seats are closed once the host starts. Only the player's own choice and the total response count are visible before reveal. The placeholder reveals aggregate totals on the last submission. `round.ts` is separate from room membership and transport so the rules can be replaced.

Next: mobile landing and room UI, share links and QR, client reconnect and resync, playtest device checks and deployment verification. Confirm staging hostname, AWS region and permissions, and current pricing against $13–20/month before provisioning; flag any overage first. No merge or public launch without approval.
