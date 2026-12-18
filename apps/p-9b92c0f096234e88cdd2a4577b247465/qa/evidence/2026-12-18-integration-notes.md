# Independent integration review — 2026-12-18 UTC

**Targets:** combined guest-only loopback runners `2fa4e54951f8a7d72a97908644d870443f3904f0` and successor `1df1af73dc71c803e481b215f89cdcf960c7eb2c`. Node 24, Chromium headless shell 150.0.7871.100, Playwright 1.57.0. Separate 1440×900 desktop and 390×844 touch/DPR 3 browser contexts; both over loopback with zero bots for controlled interactions. Real keyboard, mouse and concurrent CDP touch contacts. Passive observation of browser-received snapshots only (negotiated gzip observed). This is **not** evidence of the public release, hardware phone/GPU, or live account/mail.

## What the successor actually demonstrated

See the [machine journey](2026-12-18-1df1af7-loopback.json). Both pages loaded the exact SHA and showed a live guest arena and each other's guest, without account action. The default browser selected the product's **projected-3D canvas** fallback on both, not forced WebGL-off or the old flat 2D renderer.

- Desktop translated, aimed without drift (1.74 rad, 0 world units), then translated 108 units while turning its turret 2.81 rad. Mouse fire produced a peer-observed projectile.
- Phone drove 129 units, turned 2.14 rad and fired a peer-observed projectile in a two-contact Drive + Aim/fire gesture. This was touch emulation, not a mouse event on a mobile-sized viewport.
- Isolated desktop transport drop produced the visible retry indication; the other guest kept receiving advancing ticks. Desktop recovered without a navigation and could again move in the phone's view. It received a fresh actor. Drop to verified movement was 11.4 seconds in this worker.
- Guest `/api/admin` GET returned 401. This is not positive admin or account authorization evidence. The dev runner deliberately omits identity.
- That run did **not** prove browser combat damage/respawn. Its scripted choreography reached a target lookup timeout; this is not proof that product combat fails.

A [repeat run](2026-12-18-1df1af7-loopback-repeat.json) again verified entry, combined desktop aim/drive, click-fire and phone touch. It did not reliably reproduce the short initial desktop movement or post-reconnect movement assertions under the worker's choppy rendering. This is a reliability gap, not a full gameplay or reconnect pass across runs. No user-facing combat regression is established by the target lookup failures.

After focusing the canvas before normal WASD and using a longer held input, the [controlled repeat](2026-12-18-1df1af7-repeat-with-focus.json) again passed initial/combined desktop control, phone touch and visible reconnect with resumed play. A [default-bot run](2026-12-18-1df1af7-default-bots.json) separately passed bot-credited guest death witnessed by the independent phone, HP/new life on both and resumed desktop control after death. The brief respawn notice was not seen. This is real integrated combat with the product's normal bots, **not** guest-to-guest kill evidence. Several short input assertions under fire failed in that run with changing lives and severe frame stalls; the controlled inputs are not equivalent to a reliably playable fight in this worker.

## Observed usability and risk

1. **Forward keyboard traversal failed on `2fa4e54`.** Fresh desktop page: Tab focuses Account; Tab focuses the arena; Tab opens Scoreboard; Escape restores arena focus; Tab opens Scoreboard again indefinitely. Controls and Audio cannot be reached in ordinary forward order. The programmatic focus state agreed with the active user action. The Creative lead reported a separate fix (`d2ccc3e`); verify on the exact later candidate, not by assuming it was merged.
2. **Product frame cadence was materially choppy on this low-GPU worker even alone.** At `1df1af7`, default `canvas3d`, one foreground 1440×900 tab, no bots, 2-second sample windows:

   | Condition | Intervals | p50 | p95 | >50 ms |
   |---|---:|---:|---:|---:|
   | Same browser/tab blank control | 118 | 16.7 ms | 16.8 ms | 1 |
   | Arena idle | 12 | 200.0 ms | 300.0 ms | 11 |
   | Holding drive and fire | 14 | 100.1 ms | 300.0 ms | 13 |

   The separate two-context run measured p95 683.3 ms desktop / 300 ms phone. The `*-frame-pacing` machine statuses mean the **samples were captured**, not that the experienced pacing passed. These intervals are rAF, not a GPU benchmark or a hardware phone verdict. Reproduce with `ui-review.mjs --compare-pacing --origin http://127.0.0.1:18182 --expect-sha ...`; use one browser and no parallel captures for the comparison.
3. **Phone layout on `2fa4e54`:** all three portrait controls and HP fit without scroll or horizontal overflow at 390×844. The pads measured 78 px, Fire 64 px, HP text about 11.7 px. Rotating the equivalent viewport to 844×390 left all controls fully on screen (67 px pads, 54 px Fire), but HP and kill count bottom edges extended below the viewport and command buttons required scrolling. System reduced-motion preference was reflected in the live arena root on both sizes; this is not a screen-reader or WCAG audit.

Independent targeting made the core interaction more promising than a simple steer-and-fire game. In particular, being able to traverse while turning the turret on both layouts feels like meaningful control. That is separate from a fun/retention conclusion: the controlled loop had no bots, and the pauses in the low-GPU renderer made precise visual tracking difficult. No broad claim about replay value, hardware readability, or an ordinary public match follows from these runs.

## Accessibility and pacing fix retest

The [independent exact-candidate UI retest](2026-12-18-62f042d-ui-review.json) on `62f042d2ee83931ca7efb61468bd80593ee6ebb8` verified that Tab reaches all five expected controls, B opens the Scoreboard, Escape restores canvas focus, and Tab resumes forward traversal. Drive, Aim and Fire were fully within 320×568, 390×844 and 844×390, with a smallest control dimension of 54 CSS pixels. Landscape HUD still clips the HP and kill count rectangle margins at the bottom until the page is scrolled. Low-GPU cadence was still materially problematic on the same exact candidate: blank p95 16.8 ms, arena idle 200 ms and drive+fire 300 ms, all in a single 1440×900 foreground tab.

## Cinder Relay first minute — normal bot settings

[Refined repeat](2026-12-18-62f042d-first-minute.json), same exact `62f042d` build. One Chromium headless context at a time, one guest plus six default bots, real WASD/pointer/keyboard fire on desktop and Drive/Aim pad contacts on touch. Both used the default projected-3D fallback; negotiated gzip was observed and decoded on both. From the tester's live-HUD-ready point (a conservative checkpoint that includes revision and renderer checks):

| Layout | First in-frame bot tag | First drive confirmed | First shot | First HP loss | Deaths within minute |
|---|---:|---:|---:|---:|---:|
| 1440×900 desktop | Already present, 2.2 s before checkpoint | 1.8 s | 1.8 s | 1.6 s | 8 |
| 390×844 emulated touch | 4.4 s | 1.0 s | 5.8 s | 6.5 s | 7 |

- Desktop moved and got a shot off on the opening life, but the first downed snapshot followed about 0.1 s later. Touch registered a kill about 6.0 s after the checkpoint and survived about 10.7 s from its first live snapshot. Both showed the rearm notice.
- All 15 ended lives in the repeat included server-confirmed movement before death. Three ended without a recorded shot. In an earlier, more coarsely instrumented pilot on the same build, both first lives ended without a shot, but both could move. The pilot sampled tags only between gestures, so its tag-versus-damage ordering is not reliable. These runs show a short response window in this setup, not an unavoidable spawn kill. The script's preparation and slow renderer also consume part of the opening life; do not attribute that time to spawn geometry.
- The fixed-heading repeat saw seven low-displacement attempts on desktop and five on touch (33 attempts per layout); both recovered movement on another heading. No fully stuck exit was reproduced. The trial did not reliably distinguish intended cover contacts, world edges and render/input delay. A rendered tag can be drawn over cover or omitted at screen edges or at distance on touch; this trial does not establish cover readability or exact sight time.

The opening is busy rather than empty in these bot matches. Before tuning spawn locations or shield timing from this evidence, repeat with a human on a hardware phone and watch the first in-frame opponent silhouette/tracer and cover edge, especially when the touch label is absent.
