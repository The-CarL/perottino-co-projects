import { parseArgs } from 'node:util';
import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { connect } from './socket.mjs';
import { clearSegment, contactPath, gap, vector } from './arena-geometry.mjs';
import { humanSafeError, parseTarget, reportFor, requireCheck, summarizeTrace, until, verifyRevision } from './support.mjs';

const { values } = parseArgs({ options: { origin: { type: 'string' }, revision: { type: 'string' },
  local: { type: 'boolean' }, evidence: { type: 'boolean' } } });

function lastStateFor(peer, id) { return peer.trace.latest?.players.find((p) => p.id === id); }

async function driveToContact(attacker, stationary) {
  for (const margin of [2, 1.55, 1.25]) {
    const map = attacker.trace.welcome.map;
    const path = contactPath(attacker.self, stationary.self, map, { margin });
    if (!path) continue;
    let stuck = false;
    for (const point of path) {
      const start = performance.now();
      while (gap(attacker.self, point) > 0.65 && performance.now() - start < 2_000) {
        const d = vector(attacker.self, point);
        const n = Math.max(1, Math.hypot(d.x, d.y));
        attacker.send({ mx: d.x / n, my: d.y / n });
        await delay(80);
      }
      if (gap(attacker.self, point) > 0.65) { stuck = true; break; }
    }
    // Stopping is an ordinary up event in this loopback client.
    await delay(75);
    attacker.send();
    await delay(120);
    if (!stuck && gap(attacker.self, stationary.self) < 16 && clearSegment(attacker.self, stationary.self, map.obstacles)) return;
  }
  requireCheck(false, 'Isolated participants could not reach an unobstructed fighting position');
}

async function combat(a, b) {
  const startHp = b.self.hp;
  const startKills = a.self.kills;
  const startDeaths = b.self.deaths;
  await driveToContact(a, b);
  const startedAt = performance.now();
  let sawDamage = false;
  let down;
  while (performance.now() - startedAt < 10_000) {
    const af = lastStateFor(a, b.id);
    const bf = b.self;
    requireCheck(af && bf, 'A participant disappeared instead of remaining in the arena');
    if (bf.hp < startHp && bf.alive) sawDamage = true;
    if (!af.alive && !bf.alive) { down = af; break; }
    const d = vector(a.self, af);
    a.send({ aim: Math.atan2(d.y, d.x), fire: true });
    await delay(80);
  }
  requireCheck(down && sawDamage && down.hp === 0 && Number.isFinite(down.respawnAt) && down.respawnAt > 0,
    'Both participants must see intermediate damage, lethal damage and a scheduled respawn');
  a.send();
  const dead = await until('authoritative kill and death update', () => a.self.kills === startKills + 1 && b.self.deaths === startDeaths + 1, 1_500);
  const downTick = b.trace.latest.tick;
  const downAt = performance.now();
  const respawn = await until('same human returns alive at full HP on both clients', () => {
    if (b.trace.latest.tick <= downTick) return;
    const local = b.self;
    const remote = lastStateFor(a, b.id);
    return local?.alive && remote?.alive && local.hp === local.maxHp && remote.hp === remote.maxHp && local.deaths === startDeaths + 1 && local;
  }, 14_000);
  const respawnMs = Math.round(performance.now() - downAt);
  let movedAfterRespawn = false;
  for (const [mx, my] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    for (let i = 0; i < 7; i++) {
      b.send({ mx, my });
      await delay(80);
    }
    b.send();
    const seen = lastStateFor(a, b.id);
    if (seen?.alive && gap(seen, respawn) > 0.75) { movedAfterRespawn = true; break; }
  }
  requireCheck(dead && movedAfterRespawn, 'Peer did not see movement again after respawn');
  return { intermediateDamage: sawDamage, sawDeathOnBoth: true, registeredKillAndDeath: true, sameIdRespawnFullHp: true,
    movedAfterRespawn, observedDownToRespawnMs: respawnMs };
}

async function run() {
  const target = parseTarget(values);
  requireCheck(values.local && new URL(target.origin).protocol === 'http:', 'Combat automation may run only on a dedicated loopback HTTP arena');
  const report = await reportFor(target, 'isolated-arena', values.evidence);
  let a, b;
  try {
    report.evidence.release = await report.check('target revision', () => verifyRevision(target));
    await report.check('two protocol clients in an isolated, zero-bot arena', async () => {
      a = connect(target.origin);
      b = connect(target.origin);
      await until('both humans and stable zero-bot configuration', () => {
        if (!a.id || !b.id || a.id === b.id || !a.self?.alive || !b.self?.alive) return;
        const count = (client) => client.trace.latest.config?.botCount ?? client.trace.welcome.config?.botCount;
        return count(a) === 0 && count(b) === 0
          && [a, b].every((client) => client.trace.latest.players.length === 2
            && [a, b].every((peer) => lastStateFor(client, peer.id)?.bot === false));
      }, 8_000);
      return { twoDistinctHumans: true, bots: 0 };
    });
    await report.check('PvP damage, death, score, respawn, and post-respawn control', () => combat(a, b));
    await report.check('local transport baseline', async () => {
      const baselineAt = performance.now();
      for (let i = 0; i < 30; i++) { a.send(); b.send(); await delay(80); }
      const first = summarizeTrace(a.trace, baselineAt);
      const second = summarizeTrace(b.trace, baselineAt);
      requireCheck(first.invalidFrames === 0 && second.invalidFrames === 0 && first.inputToObservedAck.samples >= 10 && second.inputToObservedAck.samples >= 10,
        'No stable local input acknowledgements from both players');
      return { first, second };
    });
  } catch (error) {
    process.stderr.write(`${humanSafeError(error)}\n`);
    process.exitCode = 1;
  } finally {
    a?.close(); b?.close();
    await report.finish();
  }
}

run().catch((error) => { process.stderr.write(`${humanSafeError(error)}\n`); process.exitCode = 1; });
