# Flux Ridge peripheral panels

`createPanels(host, actions)` mounts one native modal drawer and returns `{open(section), close(), update(frame), blocked(), dispose()}`. HUD owns toolbar buttons and calls `open('account' | 'loadout' | 'settings' | 'admin')`. Keep dialog host beneath the inherited `--fr-*` UI color/font tokens. `update` accepts the ordinary HUD frame (`profile` and `session`); `blocked` is true iff the dialog is open. The dialog makes the arena inert only while open; Escape and Close immediately resume play and return focus to the caller when it is still present. No session lookup or dialog mount gates guest play. Only the agreed OAuth error/expired return flag opens Account on load; it is consumed without discarding unrelated query parameters or the hash.

## Integration

- **Account:** same-tab navigation to `GET /api/auth/login`, `/api/auth/signup`, and `/api/auth/recovery`. Hosted sign-in handles confirmation and resend. Account record uses the frame and refreshes from `GET /api/session` → `{session:null|{admin,profile}}`. A successful callback reloads the arena with the HttpOnly session; no SPA `signedIn` call is needed. `POST /api/auth/logout` `{}` clears the app session and returns `{logoutUrl}`. The client only follows the verified Cognito `/logout` destination (returning to this origin) or the local arena root, and invokes `signedOut()` to reconnect. If the logout URL is unusable after successful POST, the app remains in the arena and reports the hosted sign-out failure.
- **Loadout:** guest changes call `profileChanged(profile)` without HTTP writes. Guest labels match the server's ASCII/16-character guard; account names allow Unicode letters/numbers, dot, and up to 20 code points, as well as spaces, `_` and `-`. Both use the same six canonical paint choices with a live preview. Paint is cosmetic. Registered writes `POST /api/profile` with `{name,color}` → `{profile}` before calling `profileChanged(profile)` to reconnect.
- **Settings:** explicit Save applies both sound and shake via `preferencesChanged(preferences)`. Core persists guest settings locally. Account save posts `{preferences:{sound,shake}}` to `/api/profile`, then applies the returned preferences without reconnect. The partial writes prevent a settings save from rewriting a newer livery, and vice versa. No preference takes effect before the saved response. Profile saves keep the submitted draft on failure.
- **Arena control:** only for `frame.session.admin === true` (server still authorizes each request). Loads `GET /api/admin` on open and explicit refresh, showing health and roster as a point-in-time snapshot. `CONFIG_SPEC` supplies every visible control's label, bounds and step. `POST /api/config` sends exactly the complete numeric configuration, adopts the returned config, and treats ambiguous save failures as requiring a refresh before another write. Refresh pulls changed baseline fields without discarding edited controls. The API has no revision precondition; concurrent administrators can still overwrite the same control. Admin data is removed on close or loss of access.

## Browser regression tests

From the app root on the integrated source:

```sh
node --test client/ui/panels/test/panels.browser.test.mjs
```

Uses employee workspace `playwright-core` and headless Chromium by default. Override with `FR_PLAYWRIGHT` (module path) and `FR_CHROMIUM` (binary) elsewhere. On the panels-only branch, set `FR_SHARED_GAME` to the integrated simulation's absolute `shared/game.js` path. Tests use real DOM/CSS/browser focus and synthetic fixtures for the account/admin HTTP contracts. They do not establish that AWS, the real hosted login, or the public gameplay service works. Live-release testing must cover the public route in a fresh guest context and real account/admin sessions obtained through authorized flows.
