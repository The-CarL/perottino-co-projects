import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAP, CONFIG_SPEC, DEFAULT_CONFIG, PHYSICS, TANK_RADIUS, ORB_RADIUS,
  canOccupy, clearLine, move, normalizeInput, sanitizeConfig, segmentBoxTime,
} from '../shared/game.js';
import { World } from '../server/world.js';

const DT = 1 / 30;
const drive = (x = 0, y = 0, aim = 0, fire = false) => ({ x, y, aim, fire });
const len = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const seeded = seed => () => ((seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 2 ** 32);
const empty = config => new World({ botCount: 0, ...config }, { random: seeded(10) });
const fire = (world, id, aim = 0) => world.input(id, drive(0, 0, aim, true));
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-7, `${a} should equal ${b}`);

function steps(world, count, controls) {
  const events = [];
  for (let i = 0; i < count; i++) {
    controls?.(i);
    world.step(DT);
    events.push(...world.snapshot().events);
  }
  return events;
}

function rider(world, id, x, y, { shield = false, hp = 100 } = {}) {
  assert.ok(canOccupy(x, y), `invalid test position ${x},${y}`);
  const p = world.add(id, { name: id, color: '#27dffa' });
  Object.assign(p, { x, y, hp, shieldUntil: shield ? world.time + PHYSICS.spawnShieldMs : 0, shield: shield ? PHYSICS.spawnShieldMs : 0 });
  return p;
}

test('arena footprints are unique, points clear, all authored routes join the center', () => {
  const ids = [...MAP.obstacles, ...MAP.pickups, ...MAP.landmarks].map(o => o.id);
  assert.equal(ids.length, new Set(ids).size);
  for (const o of MAP.obstacles) {
    assert.ok(o.w > 0 && o.h > 0 && o.height > 0);
    assert.ok(o.x - o.w / 2 > 0 && o.x + o.w / 2 < MAP.width);
    assert.ok(o.y - o.h / 2 > 0 && o.y + o.h / 2 < MAP.height);
  }
  const world = empty();
  const center = MAP.pickups.find(p => p.type === 'flux');
  for (const point of [...MAP.entry, ...MAP.spawns, ...MAP.pickups, ...MAP.junctions]) {
    assert.ok(canOccupy(point.x, point.y, TANK_RADIUS + 0.6), JSON.stringify(point));
    const route = world.nav.path(point, center);
    assert.ok(route.length, `no center route from ${point.x},${point.y}`);
    let prev = point;
    for (const next of route) {
      assert.ok(clearLine(prev.x, prev.y, next.x, next.y, TANK_RADIUS));
      prev = next;
    }
    assert.equal(prev, center);
  }
});

test('shared movement bounds analog speed and chassis heading independently of aim', () => {
  const p = { x: 10, y: 112, angle: 0, aim: 0 };
  const anchor = { ...p };
  move(p, drive(1, 1, -Math.PI / 2), 0.1);
  near(len(p, anchor), DEFAULT_CONFIG.speed * 0.1);
  near(p.angle, Math.PI / 4);
  near(p.aim, -Math.PI / 2);
  assert.notEqual(p.angle, p.aim);
  p.respawn = 500;
  const { x, y } = p;
  move(p, drive(-1, -1, 2), 0.1);
  assert.deepEqual([p.x, p.y], [x, y]);
});

test('tanks slide along cover and cannot tunnel through it or escape the map', () => {
  const p = { x: 13, y: 48, angle: 0, aim: 0 };
  const config = { ...DEFAULT_CONFIG, speed: 24 };
  for (let i = 0; i < 6; i++) {
    move(p, drive(1, 0.25), 0.1, config);
    assert.ok(canOccupy(p.x, p.y));
  }
  assert.ok(p.x < 17 && p.y > 50, `${p.x},${p.y}`);
  for (let i = 0; i < 200; i++) move(p, drive(-1, -1), 0.1, config);
  near(p.x, TANK_RADIUS);
  near(p.y, TANK_RADIUS);
});

test('segment clipping handles tangents, parallel runs and wall occlusion', () => {
  const box = { x: 10, y: 10, w: 2, h: 4 };
  near(segmentBoxTime(0, 8, 16, 0, box), 9 / 16);
  near(segmentBoxTime(10, 22, 0, -20, box), 0.5);
  near(segmentBoxTime(10, 10, 0, 0, box), 0);
  assert.equal(segmentBoxTime(0, 7, 16, 0, box), Infinity);
  assert.equal(segmentBoxTime(0, 10, 8, 0, box), Infinity);
  assert.equal(clearLine(13, 52, 37, 52, ORB_RADIUS), false);
  assert.equal(clearLine(13, 72, 37, 72, ORB_RADIUS), true);
});

test('bounded config normalization; humans displace bots up to fill target', () => {
  const changed = sanitizeConfig({ botCount: 2.4, speed: 1000, damage: NaN, respawnMs: -50, extraneous: 1 });
  assert.deepEqual(Object.keys(changed), Object.keys(CONFIG_SPEC));
  assert.equal(changed.botCount, 2);
  assert.equal(changed.speed, CONFIG_SPEC.speed.max);
  assert.equal(changed.damage, DEFAULT_CONFIG.damage);
  assert.equal(changed.respawnMs, CONFIG_SPEC.respawnMs.min);
  const world = empty(changed);
  assert.equal(world.players.size, 2);
  const one = world.add('one', { name: 'One' });
  assert.equal(world.add('one', { name: 'Updated' }), one);
  assert.equal(one.name, 'Updated');
  world.add('two');
  world.add('three');
  assert.equal([...world.players.values()].filter(p => p.bot).length, 0);
  assert.equal(world.players.size, 3);
  world.configure({ botCount: 4, speed: 14.7 });
  assert.equal(world.players.size, 4);
  assert.equal(world.config.speed, 14.5);
  assert.equal(world.remove('two'), true);
  assert.equal(world.remove('two'), false);
  assert.equal(world.players.size, 4);
  assert.equal(world.remove('bot-1'), false);
});

test('a saturated 48-player lobby still spawns in legal clear positions', () => {
  const world = empty();
  for (let i = 0; i < 48; i++) {
    const p = world.add(`rider-${i}`);
    assert.ok(canOccupy(p.x, p.y));
    assert.ok([...world.players.values()].every(other => other === p || len(other, p) >= 2 * TANK_RADIUS));
  }
});

test('invalid and stale controls cannot drive/fire forever; fresh commands recover', () => {
  assert.deepEqual(normalizeInput({ x: NaN, y: Infinity, aim: null, fire: 'true' }, 1), drive(0, 0, 1));
  const world = empty();
  const p = rider(world, 'one', 12, 72);
  world.input(p.id, drive(1, 0, 0, true));
  const events = steps(world, 60);
  assert.ok(p.x > 12 && p.x < 25);
  assert.equal(events.filter(e => e.type === 'shot').length, 2);
  const idle = p.x;
  steps(world, 15);
  near(p.x, idle);
  world.input(p.id, drive(-1));
  steps(world, 1);
  assert.ok(p.x < idle);
});

test('an orb hits the nearest tank, wall, or shield first, never a target behind it', () => {
  let world = empty({ fireInterval: 1000, projectileSpeed: 75 });
  const me = rider(world, 'one', 12, 72);
  const nearTank = rider(world, 'two', 19, 72);
  const farTank = rider(world, 'three', 29, 72);
  fire(world, me.id);
  const hits = steps(world, 15).filter(e => e.type === 'hit');
  assert.deepEqual(hits.map(e => e.id), [nearTank.id]);
  assert.equal(farTank.hp, 100);

  world = empty({ fireInterval: 1000 });
  rider(world, 'one', 13, 52);
  const underCover = rider(world, 'two', 37, 52);
  fire(world, 'one');
  const impacts = steps(world, 15).filter(e => e.type === 'impact');
  assert.equal(impacts.length, 1);
  near(impacts[0].x, 17 - ORB_RADIUS);
  assert.equal(underCover.hp, 100);

  world = empty({ fireInterval: 1000 });
  rider(world, 'one', 12, 72);
  const shielded = rider(world, 'two', 24, 72, { shield: true });
  fire(world, 'one');
  assert.ok(steps(world, 15).some(e => e.type === 'impact' && e.shield));
  assert.equal(shielded.hp, 100);
  fire(world, shielded.id, Math.PI);
  steps(world, 1);
  assert.equal(shielded.shield, 0);
});

test('three hits score one elimination, reset victim streak, respawn in cover with shield', () => {
  const world = empty();
  const a = rider(world, 'one', 12, 72);
  const b = rider(world, 'two', 26, 72);
  b.streak = 3;
  const events = steps(world, 47, () => fire(world, a.id));
  const kills = events.filter(e => e.type === 'kill');
  assert.equal(events.filter(e => e.type === 'hit').length, 3);
  assert.equal(kills.length, 1);
  assert.deepEqual([kills[0].killer, kills[0].victim, kills[0].streak], [a.id, b.id, 1]);
  assert.deepEqual([b.hp, b.deaths, b.streak, a.kills, a.bestStreak], [0, 1, 0, 1, 1]);
  assert.ok(b.respawn > 0);
  world.input(b.id, drive(1, 1, Math.PI, true));
  assert.ok(!steps(world, 20).some(e => e.id === b.id));
  near(b.x, 26);
  near(b.y, 72);
  assert.ok(steps(world, 75).some(e => e.type === 'spawn' && e.id === b.id));
  assert.equal(b.hp, 100);
  assert.equal(b.respawn, 0);
  assert.ok(b.shield > 0 && canOccupy(b.x, b.y));
  assert.equal(b.deaths, 1);
});

test('an in-flight orb can trade eliminations without counting a dead streak', () => {
  const world = empty({ fireInterval: 1000 });
  const a = rider(world, 'one', 12, 72, { hp: 34 });
  const b = rider(world, 'two', 26, 72, { hp: 34 });
  fire(world, a.id);
  fire(world, b.id, Math.PI);
  const events = steps(world, 16).filter(e => e.type === 'kill');
  assert.equal(events.length, 2);
  assert.deepEqual([a.kills, b.kills, a.deaths, b.deaths], [1, 1, 1, 1]);
  assert.deepEqual([a.streak, b.streak], [0, 0]);
  assert.equal(events[1].streak, 0);
});

test('repair and overcharge are single-claim, have distinct effects, and recover', () => {
  const world = empty();
  const repair = MAP.pickups.find(p => p.id === 'west-repair');
  const flux = MAP.pickups.find(p => p.type === 'flux');
  const a = rider(world, 'one', repair.x, repair.y, { hp: 45 });
  const b = rider(world, 'two', repair.x + 2.4, repair.y, { hp: 45 });
  assert.deepEqual(steps(world, 1).filter(e => e.type === 'pickup').map(e => [e.id, e.kind]), [[a.id, 'repair']]);
  assert.deepEqual([a.hp, b.hp], [45 + PHYSICS.repairAmount, 45]);
  assert.ok(!world.snapshot().pickups.some(p => p.id === repair.id));
  Object.assign(a, { x: flux.x, y: flux.y });
  Object.assign(b, { x: 36, y: 79 });
  assert.ok(steps(world, 1).some(e => e.type === 'pickup' && e.kind === 'flux' && e.id === a.id));
  assert.equal(a.boost, PHYSICS.boostMs);
  const origin = a.x;
  world.input(a.id, drive(1));
  steps(world, 1);
  near(a.x - origin, DEFAULT_CONFIG.speed * PHYSICS.boostSpeed * DT);
  steps(world, 15, () => fire(world, a.id));
  const boostedFire = steps(world, 48, () => fire(world, a.id)).filter(e => e.type === 'shot');
  assert.ok(boostedFire.length >= 4);
  steps(world, 12, () => world.input(a.id, drive(1)));
  steps(world, 400);
  assert.equal(a.boost, 0);
  assert.ok(world.snapshot().pickups.some(p => p.id === repair.id));
  assert.ok(world.snapshot().pickups.some(p => p.id === flux.id));
});

test('snapshot is public and detached, drains transient events once; leave clears ghost shots', () => {
  const world = empty({ projectileSpeed: 26 });
  const p = rider(world, 'one', 12, 72);
  fire(world, 'one');
  world.step(DT);
  const first = world.snapshot();
  assert.equal(first.shots.length, 1);
  assert.equal(first.shots[0].owner, p.id);
  assert.ok(first.events.some(e => e.type === 'shot'));
  assert.ok(!('controls' in first.players[0]));
  assert.ok(!('inputAt' in first.players[0]));
  assert.ok(!('damage' in first.shots[0]));
  first.players[0].x = -100;
  first.shots[0].x = -100;
  first.pickups[0].x = -100;
  const second = world.snapshot();
  assert.ok(second.players[0].x >= 0 && second.shots[0].x >= 0 && second.pickups[0].x >= 0);
  assert.deepEqual(second.events, []);
  assert.equal(world.remove(p.id), true);
  assert.deepEqual(world.snapshot().shots, []);
});

test('warm lobby gives visible opening action; bots keep fighting without human inputs', () => {
  const world = new World(DEFAULT_CONFIG, { random: seeded(0xAFFE) });
  steps(world, 113);
  const me = world.add('guest');
  assert.equal([...world.players.values()].filter(p => p.bot).length, DEFAULT_CONFIG.botCount - 1);
  assert.ok([...world.players.values()].some(p => p.bot && p.hp > 0 && len(me, p) < 25 && clearLine(me.x, me.y, p.x, p.y, ORB_RADIUS)));
  const events = steps(world, 900);
  assert.ok(events.filter(e => e.type === 'shot').length > 30);
  assert.ok(events.filter(e => e.type === 'kill').length >= 6);
  assert.ok(events.some(e => e.type === 'pickup'));
  assert.ok([...world.players.values()].every(p => canOccupy(p.x, p.y)));
  assert.equal(world.players.size, DEFAULT_CONFIG.botCount);
  world.remove('guest');
  assert.equal([...world.players.values()].filter(p => p.bot).length, DEFAULT_CONFIG.botCount);
});

test('bot careers rotate at the next respawn, even when that respawn follows task replacement', () => {
  const world = empty({ botCount: 2, respawnMs: 1500 });
  const retired = world.players.get('bot-1');
  const stays = world.players.get('bot-2');
  const oldNames = [retired.name, stays.name];
  Object.assign(retired, { kills: 10, streak: 3, bestStreak: 5, hp: 34 });
  Object.assign(stays, { kills: 9, streak: 3, bestStreak: 5, hp: 34 });
  steps(world, 1);
  assert.equal(retired.name, oldNames[0]);
  assert.equal(retired.kills, 10);

  for (const bot of [retired, stays]) {
    const orb = { damage: 99, owner: 'fixture', angle: 0, color: '#27dffa' };
    world.hit(bot, orb, bot.x, bot.y);
    assert.ok(bot.respawn > 0);
  }
  const rebuilt = empty({ botCount: 2, respawnMs: 1500 });
  assert.equal(rebuilt.restore(JSON.parse(JSON.stringify(world.checkpoint()))), true);
  assert.equal(rebuilt.players.get('bot-1').name, oldNames[0]);
  steps(rebuilt, 46);
  const relief = rebuilt.players.get('bot-1');
  assert.notEqual(relief.name, oldNames[0]);
  assert.equal(relief.generation, 1);
  assert.deepEqual([relief.kills, relief.deaths, relief.streak, relief.bestStreak], [0, 0, 0, 0]);
  assert.equal(relief.hp, relief.maxHp);
  assert.equal(rebuilt.players.get('bot-2').name, oldNames[1]);
  assert.equal(rebuilt.players.get('bot-2').kills, 9);
});

test('checkpoint round trip resumes bot runs and pad timers, never human session or transient data', () => {
  const world = empty({ botCount: 3 });
  const human = rider(world, 'human-fixture-id', 12, 72);
  human.name = 'human-fixture-name';
  steps(world, 23);
  world.fire(human);
  const a = world.players.get('bot-1');
  const b = world.players.get('bot-2');
  Object.assign(a, { x: 65, y: 77, hp: 71, kills: 3, deaths: 1, streak: 2, bestStreak: 2, boostUntil: world.time + 5400 });
  Object.assign(b, { hp: 0, deaths: 2, respawnUntil: world.time + 600, shieldUntil: 0 });
  world.pickups[0].readyAt = world.time + 500;
  assert.ok(world.shots.length > 0 && world.events.length > 0);

  const encoded = JSON.stringify(world.checkpoint());
  for (const privateValue of ['human-fixture-id', 'human-fixture-name', 'controls', 'brain', 'orb-', 'events']) {
    assert.ok(!encoded.includes(privateValue));
  }
  const saved = JSON.parse(encoded);
  assert.equal(saved.v, 1);
  assert.equal(saved.bots.length, 2);
  const cold = empty({ botCount: 3 });
  assert.equal(cold.restore(saved), true);
  const snap = cold.snapshot();
  assert.equal(snap.time, saved.time);
  assert.equal(snap.players.length, 3);
  assert.ok(snap.players.every(p => p.bot));
  assert.deepEqual(snap.shots, []);
  assert.deepEqual(snap.events, []);
  const replayed = snap.players.find(p => p.id === a.id);
  assert.deepEqual([replayed.x, replayed.y, replayed.hp, replayed.kills, replayed.streak, replayed.bestStreak, replayed.boost],
    [65, 77, 71, 3, 2, 2, 5400]);
  assert.ok(!snap.pickups.some(p => p.id === 'sunwell-flux'));
  steps(cold, 17);
  assert.ok(cold.snapshot().pickups.some(p => p.id === 'sunwell-flux'));
  assert.equal(cold.players.get('bot-2').hp, 0);
  assert.ok(steps(cold, 3).some(e => e.type === 'spawn' && e.id === 'bot-2'));
  assert.equal(cold.players.get('bot-2').hp, 100);
});

test('restore ignores invalid saves and repairs damaged rows without changing configured fill', () => {
  const world = empty({ botCount: 3 });
  steps(world, 17);
  const save = world.checkpoint();
  assert.equal(world.restore({ ...save, v: 'other' }), false);
  assert.equal(world.restore({ ...save, time: NaN }), false);
  assert.equal(world.snapshot().time, save.time);
  save.bots[0].x = -1;
  save.bots[1].kills = 5;
  save.pickups[0].readyIn = 1e9;
  const cold = empty({ botCount: 2 });
  assert.equal(cold.restore(save), true);
  assert.equal(cold.players.size, 2);
  assert.ok(canOccupy(cold.players.get('bot-1').x, cold.players.get('bot-1').y));
  assert.equal(cold.players.get('bot-2').kills, 5);
  assert.equal(cold.snapshot().pickups.length, MAP.pickups.length);
  cold.add('late-join');
  assert.equal(cold.restore(save), false);
  assert.ok(cold.players.has('late-join'));
});
