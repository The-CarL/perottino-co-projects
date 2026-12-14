# Pass the Plot — private prototype

This branch has a mobile lobby, link/QR/code entry, and one disposable curated-choice round with an automatic aggregate reveal. It is not deployed, and the placeholder round is not the finished game. Do not expose it independently of the approved staging setup.

## Local development

Requires Node 24 (uses built-in `node:sqlite`). From this directory, run `npm ci` and `npm test`. Tests generate throwaway invites and use loopback only. The 20-connection test is a functional smoke check, not a performance or staging capacity result.

For a manual local server, run `npm run build` and `npm start` with a distinct random 32-byte lowercase hex `PLOT_SESSION_KEY` and a comma-separated list of independent random 32-byte lowercase hex tokens in `PLOT_INVITES`. Use synthetic credentials locally; do not commit or include real credentials in links or logs. `PLOT_ORIGIN` defaults to the loopback origin on `PORT` (default 3000); non-loopback origins require HTTPS. The server binds to loopback. `PLOT_DB` defaults to `plot.sqlite`. In a future staging setup, place the database on persistent storage, terminate TLS at a trusted reverse proxy, and permit only Jules and Noor's separate invites until Jules approves additional recipients. Do not rotate a participant's invite or the session key during a playtest: the seat identity currently derives from those values.

### Play a local test round

1. Open the configured origin in three browser profiles and enter a different synthetic invite in each. Use separate profiles, not tabs, because each cookie identifies one seat.
2. Create a room in one profile. Join via the shared room link in another and the eight-character code in the third. The QR encodes the same room link and contains no invite. Use a handset-reachable HTTPS staging origin to test camera scanning on physical devices; loopback on a desktop is not reachable from a phone.
3. Start the round as host. Make a choice, then refresh or briefly take a participant offline and bring them back. Their original seat and submitted choice should reappear. After all players choose, check that everyone sees the same aggregate totals.

The static invite-entry shell is unauthenticated and contains no player, room, or game data. The QR, session check, and WebSocket require a valid session. Room links identify a room, not a player. A refresh, foreground return, or socket interruption reconnects and requests a fresh personalized snapshot; the client does not resend unconfirmed create, start, or choice commands. Back to room entry does not remove a seat or transfer host ownership in this prototype.

### Automated browser smoke

On a supported Playwright host, run these from this directory. Install the browser OS dependencies if needed (on supported Linux, add `--with-deps` to the install command if you have permission to install system packages).

```sh
npm ci
npm run build
npm ci --prefix test/browser
(cd test/browser && npx --no-install playwright-core install chromium webkit)
npm run smoke --prefix test/browser -- chromium
npm run smoke --prefix test/browser -- webkit
```

Each run starts a disposable loopback server with synthetic invites and uses three independent, phone-sized browser contexts. It checks QR rendering, rejection of a room code in place of an invite, link and manual-code joins, choice privacy before reveal, choice and seat recovery after reload and simulated offline/online, and the shared reveal. It does not exercise a phone camera, OS backgrounding, real mobile network transitions, or staging TLS. Run those separately on physical iPhone Safari and Android Chrome before reporting device coverage.

### Physical device acceptance (after staging and invites are approved)

- On both physical iPhone Safari and Android Chrome, start each entry check with no existing session (clear staging site data or use a fresh browser context). Open the HTTPS room link from a messaging app, scan the room QR with the system camera, and enter the eight-character code manually from the staging home page in separate checks. For each route, verify the code or link alone is insufficient and an approved invite is required. After sign-in, confirm the intended room code and time the join against the 60-second target.
- In a 4–6-person placeholder round on each platform, submit a choice and wait to see **Your choice** before interrupting the browser. Have another player hold their submission so the round stays open. Separately test refresh, switching away from the browser and back, and going offline and back online. Each time, confirm the room code, round ID (from the personalized state snapshot, if collecting protocol evidence), displayed choice, and seat count are unchanged; don't submit again. Verify no other player's choice is visible.
- Repeat a disconnect after a confirmed choice, but let the remaining players submit while the device is offline. On return, verify it rejoins without taking another seat and shows the same reveal totals as the host; those totals should include the returning player's choice exactly once. Run this on both platforms.
- Record the candidate SHA, devices, browser and OS versions, join times, and pass/fail for each flow. Keep invite values and session cookies out of notes and screenshots.

### Host recovery if a player does not return

A disconnect does not free a seat. If the player already submitted, their choice still counts; let the other players submit normally. If the player did not submit, the prototype waits indefinitely. There is no kick, timeout, force-reveal, or same-room reset while choosing.

1. Give the player a chance to reconnect with the same invite and original room link. If they are gone for good, tell the group that the unfinished round is abandoned and its choices will not carry over.
2. Choose **Back to room entry → Create a room**. If the host is the one who left, any remaining approved participant can create the replacement room and become its host.
3. Share the **new** room link, QR, or code with the remaining approved players only. They reuse their existing invites. Start a fresh round when at least three active players have joined; if fewer remain, end the session. The old room remains stored, so don't redistribute its code.

During device acceptance, rehearse this with one non-submitting player dropping out. Confirm the old room still waits, then verify the replacement room starts and reveals with the remaining group. Record the interrupted round separately; do not count the restart as a completed original round.

## Protocol

- Same-origin `POST /session` with JSON `{ "token": "…" }` exchanges an allowlisted invite for an HTTP-only cookie; `GET /session` verifies the cookie. A room code cannot grant site access.
- Open `/live` with that cookie and the matching browser origin. Send `create` or `join` (`code`), then `start` (host only) or `choose` (numeric `round` ID and `choice` index). All commands are JSON objects with `type`; an optional `requestId` is echoed to the initiating connection when present. The server sends a personalized `state` snapshot to each socket in the room or an `error` with a stable code to the caller.
- Reconnect with the same invite session and send `join` with the existing room code. Seat and choice persist. Rooms allow up to eight players and require at least three to start; new seats are closed once the host starts. Only the player's own choice and the total response count are visible before reveal. The placeholder reveals aggregate totals on the last submission. `round.ts` is separate from room membership and transport so the rules can be replaced.

See the [private staging runbook](docs/private-staging.md) for deployment, rollback, scoped provisioning permissions, and the us-east-1 estimate. Jules owns hostname selection and provisioning coordination; staging remains undeployed and limited to Jules and Noor after approval until Jules confirms the tester roster. No merge or public launch without approval.
