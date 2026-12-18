# Independent candidate 4aba79a: controls and offline recovery

On December 18 at 18:21–18:22 UTC, fetched `origin/iron-meridian/low-gpu-live-candidate` at exact `4aba79aef5b08b609904d75cb2e3d99472a4f4c8` into a clean detached worktree. Installed its locked dependencies and ran its unmodified, guest-only dev arena with a scrubbed environment, `DEV_BOTS=0`, a loopback bind, and `RELEASE_SHA` derived from that checkout. An independent HTTP request and both Chromium contexts confirmed the full SHA at `/version`. Chromium Headless Shell 150.0.7871.100, Playwright 1.57.0, Node 24.19.0. The phone was Chromium emulation, not a physical handset. No public or staging connection, cloud changes, authentication, PvP sign-off or deployment.

| Check | Independent result |
| --- | --- |
| Native keyboard | Tab advanced Account → arena → Scoreboard → Controls → Audio with visible outlines. Arena B opened the scoreboard; Escape restored the arena, then Tab still advanced. No forward trap. |
| Audio | Keyboard Space on the focused button worked, and the Chromium Web Audio context entered `running`. Arena M muted/unmuted, mute persisted through a reload, and pointer mute worked. UI and Web Audio state, not an acoustic test. |
| 320×568 | Fresh and unscrolled, with no horizontal overflow. Arena, HP/live/kill HUD and all three 64×64 px touch targets fit. **Full utility strip does not fit:** Scoreboard/Controls/Audio span y=561–605 and need a short scroll. At the extra 844×390 check, touch inputs still fit, but the bottoms of HP and kills remain clipped. |
| Shared desktop/touch control | Both guests entered and observed one another. Desktop movement, idle aim without drift, combined aim/drive and fire passed. On 390×844 at DPR 3, two overlapping moving contacts drove the tank and aimed/fired: the desktop observed 151 world units, a 1.57 rad aim change and 1.57 rad difference from the travel direction, plus one distinct projectile on the same life. |
| Compressed snapshots | Passive capture observed 75 desktop / 74 phone valid advancing gzip frames by the checkpoint, and gzip again after rejoin. The real clients reached live HUD and took inputs; zero uncaught page errors were seen. This is not a codec stress/boundary audit. |
| Native browser offline → online | Toggled only the original desktop Chromium context offline; it showed the Device offline notice, while the phone kept advancing. Restoring connectivity took 1.20 s to mutual shared state and 2.40 s to peer-confirmed movement (22 units), without clicking retry or navigating. The connection got a new guest actor. |

The default browser chose projected `canvas3d` (not WebGL). Two single-foreground-tab desktop comparisons used a 2 s RAF window per condition, zero bots and held D+F for the active window. Blank/idle/active p95 was **16.7/100.1/100.0 ms** and **16.8/83.4/83.4 ms**, respectively. In both active samples, 20 intervals exceeded 50 ms (20/47 and 20/51). The candidate clears the requested controls/recovery checks but the software renderer remains visibly uneven on this worker; this is not a hardware verdict or a controlled A/B improvement claim.

Machine evidence: [controls and recovery](2026-12-18-4aba79a-loopback-controls.json) · [keyboard, compact layout and RAF](2026-12-18-4aba79a-loopback-ui.json). These contain aggregate timings, geometry and outcome flags only. Reproduce via the exact-loopback controls flags in [README](../README.md).

Browser-inclusive QA harness: **14/14 checks passed**.
