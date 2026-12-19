import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { reportFor, requireCheck } from './support.mjs';

const { values } = parseArgs({ options: {
  app: { type: 'string' },
  revision: { type: 'string' },
  evidence: { type: 'boolean' },
} });
requireCheck(values.app, 'Supply --app with the directory of a committed local app');
requireCheck(/^[a-f0-9]{40}$/.test(values.revision ?? ''), 'Supply the full candidate --revision');
const app = realpathSync(values.app);
const git = (...args) => execFileSync('git', ['-C', app, ...args], { encoding: 'utf8' }).trim();
requireCheck(git('rev-parse', 'HEAD') === values.revision, 'Worktree revision differs from handoff');
const inputs = ['config.mjs', 'server'];
const tracked = git('ls-files', '--', ...inputs).split('\n');
requireCheck(tracked.includes('config.mjs') && tracked.includes('server/world.mjs')
  && !git('status', '--porcelain', '--untracked-files=all', '--', ...inputs),
  'The candidate config and simulation files must be tracked and clean');

const { Battlefield, TICK_RATE, parseInput } = await import(pathToFileURL(join(app, 'server/world.mjs')));
const seeds = 48;
const warmup = 6;
const pairGap = 0.4;
const samples = [0, 5, 10, 12.5, 17.5, 24, 42];
const separation = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const counts = Object.fromEntries(samples.map((seconds) => [seconds, {
  noDeaths: 0, bothAlive: 0, anyDeath: 0, bothDied: 0, pairedWithin13: 0, gapOver28: 0,
}]));
const ticks = (seconds) => Math.round(seconds * TICK_RATE);
const laterSamples = new Map(samples.slice(1).map((seconds) => [ticks(seconds), counts[seconds]]));

function openPair(seed) {
  let state = seed;
  const random = () => ((state = (Math.imul(1664525, state) + 1013904223) >>> 0) / 2 ** 32);
  const world = new Battlefield({ random, epoch: 0 });
  requireCheck(world.botCount === 8, 'Expected the shipped eight-bot configuration');
  for (let i = 0; i < ticks(warmup); i++) world.step();
  const a = world.add('guest-a');
  for (let i = 0; i < ticks(pairGap); i++) world.step();
  const b = world.add('guest-b');
  requireCheck(a && b, 'Unable to create both guest participants');
  return { world, a, b };
}

function send(world, player, seq, { fire = false, aim = player.aim } = {}) {
  const input = parseInput({ type: 'input', seq, mx: 0, my: 0, aim, fire });
  requireCheck(input && world.input(player.id, input), 'The world rejected a normal guest input');
}

function sample(table, a, b) {
  const gap = separation(a, b);
  table.noDeaths += Number(!a.deaths && !b.deaths);
  table.bothAlive += Number(a.alive && b.alive);
  table.anyDeath += Number(Boolean(a.deaths || b.deaths));
  table.bothDied += Number(Boolean(a.deaths && b.deaths));
  table.pairedWithin13 += Number(a.alive && b.alive && gap <= 13);
  table.gapOver28 += Number(gap > 28);
}

const report = await reportFor({
  origin: null, mode: 'local deterministic simulation; no HTTP, renderer, AWS or physical devices', revision: values.revision,
}, 'quiet-pair', values.evidence);
async function check(name, condition, failure) {
  try {
    await report.check(name, () => requireCheck(condition, failure));
  } catch {
    process.exitCode = 1;
  }
}
try {
  let humanHitSeeds = 0;
  let humanPvPCount = 0;
  for (let seed = 1; seed <= seeds; seed++) {
    const { world, a, b } = openPair(seed);
    sample(counts[0], a, b);
    for (let elapsed = 1; elapsed <= ticks(samples.at(-1)); elapsed++) {
      // Exercise normal neutral input, not merely clients that never send any input.
      if (elapsed % ticks(0.2) === 1) {
        send(world, a, elapsed);
        send(world, b, elapsed);
      }
      world.step();
      if (laterSamples.has(elapsed)) sample(laterSamples.get(elapsed), a, b);
    }

    const { world: arena, a: attacker, b: target } = openPair(seed);
    if (!attacker.alive || !target.alive || separation(attacker, target) > 13) continue;
    humanPvPCount++;
    // The ordinary 1.1s spawn shield has expired; the idle target never acts.
    for (let elapsed = 0; elapsed < ticks(2.4); elapsed++) {
      if (elapsed >= ticks(1.2) && elapsed % ticks(0.2) === 0) {
        send(arena, attacker, elapsed + 1, { fire: true, aim: Math.atan2(target.y - attacker.y, target.x - attacker.x) });
      }
      arena.step();
    }
    if (arena.snapshot().events.some((event) => event.kind === 'hit'
      && event.actor === attacker.id && event.target === target.id)) humanHitSeeds++;
  }
  report.evidence.observations = {
    seeds, botCount: 8, preArrivalArenaSeconds: warmup, secondArrivalGapSeconds: pairGap,
    elapsedSecondsAfterPair: counts, humanHitsIdlePeerAfterNormalShield: { humanHitSeeds, humanPvPCount },
  };
  await check('all fresh pairs start near one another with stock bots',
    counts[0].pairedWithin13 === seeds, 'One or more seeds did not establish the initial pair');
  await check('neutral idle pairs still alive and nearby at +17.5 server seconds',
    counts[17.5].noDeaths === seeds && counts[17.5].pairedWithin13 === seeds,
    'Ambient play interrupted at least one quiet pair before the bounded entry window ended');
  await check('human damage remains possible while the target is idle',
    humanHitSeeds === humanPvPCount && humanPvPCount === seeds,
    'Normal human fire did not hit the idle paired guest in every clear initial encounter');
  await check('ambient combat can resume after the entry window',
    counts[42].anyDeath > 0, 'No death was seen after the entry window in this sample');
} finally {
  await report.finish();
}
