# Flux Ridge simulation · Sunwell Junction

## Arena and first encounter

Sunwell Junction is a 184 × 132 arcade-unit, free-for-all arena. Coordinates are map-plane `x` east, `y` south; angles turn clockwise from +x. `shared/game.js` is the source of truth for obstacle centers, planar footprints, elevation hints, trim and signage. Rendering treats decorative terrain and signage as non-solid; a visually solid arena object should have a matching footprint in `MAP.obstacles`.

- **Central yard:** offset low condensers and baffles interrupt long lines through the center but allow several ways to cut across. The single Flux pad is in the exposed center, not tucked behind a wall.
- **Flanks:** West Cargo / East Cargo, Relay 04 / Pump 07, plus rim lanes and staggered crates. Four repair pads serve separate approaches. Center, flank, spawn and pickup locations connect via routes padded for tank clearance.
- **Entry:** a fresh rider takes a central approach that has space and a visible nearby opponent when available. Subsequent lives favor distance and cover. If every authored spawn is camped, a clear point on the nav grid prevents stacking (tested at 48 concurrent entrants).

## Default tuning

| Mechanic | Default and intent |
| --- | --- |
| Arena fill | 10 total riders when possible. Humans replace bots one-for-one; no human is evicted. `botCount: 0` disables bots. |
| Driving | Analog 16.5 units/s. Independent hull and turret heading; no acceleration wait. Diagonals are normalized and tanks slide along cover. |
| Orbs | 50 units/s with a 62-unit range, 560 ms cooldown, 34 damage against 100 HP (3 direct tags). First intersection wins; world cover and shield both consume the orb. |
| Respawn | 2.6 s downtime, then 2 s protection. A rider forfeits protection by firing. An in-flight orb can earn a trade after its owner's death but does not extend a dead streak. |
| Repair | Up to 46 HP, only when damaged. Reappears after 9 s. |
| Flux | 7.5 s of +24% speed and 30% shorter shot cooldown; no damage increase. Reappears after 13 s. |
| Bot difficulty | 2 of 5. Bots look for nearby opponents with line of sight, aim and lead imperfectly, and strafe or route around cover. Difficulty controls reaction, aim error, leading, drive pace, damage and cadence. Damaged bots sometimes break off for repair. |
| Bot rotation | A bot with at least 10 eliminations is replaced by a fresh callsign on its next respawn. The slot is stable, but the new run does not inherit kills, deaths, or streaks. |

## Server contract

`World` runs in one Node process at 30 Hz. `step(dt)` takes seconds. `snapshot()` returns public plain data and drains transient events; all clock/timer values in snapshots/config are milliseconds. The client shares static movement/collision code for responsive movement prediction; dynamic tank separation, all damage, scoring, pickup claims and spawn choices are server authoritative. A client must refresh held inputs faster than 750 ms, otherwise they revert to neutral. Projectiles use swept collisions, not authoritative client-reported hits.

Snapshots match `CONTRACT.md`. Additional player fields: `boost` (remaining milliseconds) and `bestStreak` (best of current run). Shots use string IDs, `angle`, `owner` and `color`. `kill` events carry the killer's authoritative `streak`. Other one-shot events include `impact` (`shield` flag), `pickup` (`kind`: `repair` or `flux`) and `spawn`. Only currently available pickups appear in the snapshot; the art/UI can draw static unavailable-pad markers from `MAP.pickups` if desired.

`world.checkpoint()` returns JSON-safe `{v:1,time,bots,pickups}`. Saves include bot positions, run scores, respawn/shield/boost/cooldown timers and pickup availability, but **no human session/score/position, controls, bot target/path, orbs or events**. Call `restore(saved)` before any human joins. The simulation clock pauses across downtime; restore uses configured fill, skips invalid bot rows, and defaults invalid pad data. This is a continuation of arena state, not a byte-for-byte replay of an interrupted fight. Config and signed-in lifetime stats are owned by server/identity persistence, not this checkpoint.

## Verify

`node --test test/sim.test.js` covers route clearance, swept wall and tank hits, crowded spawns, stale input recovery, respawns and shield rules, score and posthumous trades, pickup timing, live bots, bot rotation and checkpoint replacement. For the wire path, the integrated service test exercises real loopback WebSockets, concurrent guest/member visibility, movement and firing, and disconnect/rejoin.

Local tuning evidence (headless simulation, not a public deployment): 20 seeded joins at varied warm-lobby ages, 20/20 with a visible bot and 3–6 visible bots per opening within 32 arcade units. In 60 seconds of unattended default play, the sampled 10-bot arena had 26 eliminations, without scripting bot paths or injecting results. These figures describe the sampled build, not guarantees for every random lobby or camera framing.
