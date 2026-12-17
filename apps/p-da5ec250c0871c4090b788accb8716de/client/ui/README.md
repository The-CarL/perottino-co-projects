# Flux Ridge interface

`createUI(root, actions)` mounts the overlay directly over the arena. Nothing
opens on guest entry. `update(frame)` consumes the render contract (events are
one-shot; `ping` is milliseconds). `status()` presents link state; `blocked()`
pauses controls only while a player-opened dialog is active. The shell delegates
Account, Loadout, Settings, and Admin to `createPanels` in `panels/`.

- **Desktop:** Arena link/RTT in the top band, four leading pilots and recent
  tags on the right, local integrity and tags/downs/streak on the bottom left,
  and a north-up arena scan on the bottom right.
- **Touch:** Compact telemetry and control hints stay above the lower 40% of the
  viewport in phone layouts. The full standings table stays one tap away.
- **Feedback:** Local tags and streaks, critical integrity, down/respawn countdown,
  shield, repair, and overdrive. A dropped link clears the RTT and moving radar
  marks and marks personal telemetry as stale; the game client owns reconnect.
- **Map:** Shared obstacle footprints, drones as amber squares, other pilots as
  light diamonds, local pilot as cyan heading arrow, plus marks for repair,
  purple rings for flux. This is north-up; it does not rotate with the camera.
- **Menus:** Stable accessible buttons: Standings, Loadout, Settings, Account,
  and Admin (visible only for an admin session). Standings is a native modal so
  Escape closes it and returns focus. The panel module owns focus in its drawer.

Type is self-hosted Space Grotesk (variable) and Barlow Condensed 700 Latin
WOFF2 from Google Fonts; SIL OFL 1.1 licenses are in `fonts/`. No third-party
runtime font or icon requests. The custom ridge mark and interface icons are SVG.

## Verify

From the app directory, run `node --test client/ui/tests/hud.browser.mjs` in the
project workspace. On another host set `PLAYWRIGHT_MODULE` and `CHROMIUM_PATH` to
its `playwright-core` installation and Chromium executable. Set `SCREENSHOT_DIR`
to capture the fixture views. The loopback fixture exercises the real HUD DOM
and canvas with representative snapshots and a panel spy, not a launched game
or identity backend. It covers desktop, 390px and 320px portrait phones, and a
568×320 landscape phone, input hit-testing, standings/focus, radar, event feedback,
admin visibility, and link loss/recovery. Verify guest play, two real clients,
account persistence/auth, and production release separately against the full app.
