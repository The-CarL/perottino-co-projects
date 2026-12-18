import assert from 'node:assert/strict';
import test from 'node:test';
import { createArena } from './arena.mjs';
import { RULES } from './config.mjs';
import { ARENA, SPAWN_PADS } from './terrain.mjs';
import { makeNavigation } from './navigation.mjs';
import { circleIntersectsRect, segmentRectT } from './geometry.mjs';
import { moveHull } from './movement.mjs';
import { sweepShell } from './projectiles.mjs';
import { createWorld } from './world.mjs';

const roundTrip = value => JSON.parse(JSON.stringify(value));
const make = (config = {}) => createArena({ seed: 2, config: { botCount: 0, ...config } });
const stand = (arena, ticks) => { for (let i = 0; i < ticks; i++) arena.step(1 / 30); };
const tank = (arena, id) => arena.snapshot().tanks.find(t => t.id === id);
const near = (actual, expect, tolerance = 0.01) => assert.ok(Math.abs(actual - expect) <= tolerance, `${actual} vs ${expect}`);
function pair(arena) {
  arena.addPlayer('one', { name: 'One', skin: 'desert' });
  arena.addPlayer('two', { name: 'Two', skin: 'sand', decals: 'stripes' });
  const one = tank(arena, 'one');
  const two = tank(arena, 'two');
  assert.ok(Math.hypot(two.x - one.x, two.y - one.y) < arena.config.shellSpeed * RULES.shellLifetime);
  assert.ok(ARENA.obstacles.every(rect => segmentRectT(one.x, one.y, two.x, two.y, rect, RULES.shellRadius) === null));
  return Math.atan2(two.y - one.y, two.x - one.x);
}

test('wire world is immutable, center-based, symmetric, and all spawn pads can route around the relay', () => {
  const { world } = make();
  assert.equal(world.width, 1600);
  assert.equal(world.height, 960);
  assert.ok(Object.isFrozen(world.obstacles));
  for (const [i, o] of world.obstacles.entries()) {
    const rect = ARENA.obstacles[i];
    assert.deepEqual(o, { id: rect.id, x: rect.x + rect.w / 2, y: rect.y + rect.h / 2, w: rect.w, h: rect.h, type: rect.kind });
    assert.ok(world.obstacles.some(v => v.type === o.type && v.x + o.x === world.width &&
      v.y + o.y === world.height && v.w === o.w && v.h === o.h));
  }
  const nav = makeNavigation(ARENA, world.tankRadius);
  for (const pad of SPAWN_PADS) {
    assert.ok(nav.hullClear(pad.x, pad.y, pad.x, pad.y));
    const path = nav.route(pad.x, pad.y, world.width - pad.x, world.height - pad.y);
    assert.ok(path.length > 0);
    assert.deepEqual(path.at(-1), {x: world.width - pad.x, y: world.height - pad.y});
    for (let from = pad, i = 0; i < path.length; from = path[i++]) {
      assert.ok(nav.hullClear(from.x, from.y, path[i].x, path[i].y));
    }
  }
  assert.ok(!nav.hullClear(690, 480, 910, 480));
  const around = nav.route(690, 480, 910, 480);
  assert.ok(around.length > 1, 'relay has a traceable flank');
});

test('finite bounded input, normalized movement, aim wrapping and expiring no-seq intent', () => {
  const arena = createArena({ seed: 42, config: { botCount: 0 } });
  arena.addPlayer('p1', {name: '  Reno  ', skin: 'meridian-1'});
  let t = tank(arena, 'p1');
  assert.equal(t.name, 'Reno');
  assert.equal(t.skin, 'meridian-1');
  assert.equal(t.decals, 'none');
  const initial = { x: t.x, y: t.y };
  assert.throws(() => arena.addPlayer('p1', {}), RangeError);
  assert.throws(() => arena.addPlayer('bot:other', {}), TypeError);
  assert.equal(arena.input('missing', {}), false);
  assert.equal(arena.input('p1', { seq: 99, mx: 1e9, my: 1, aim: Math.PI * 8 + 0.4, fire: 1, x: 0, hp: 10000, decals: 'chevron' }), true);
  arena.step();
  t = tank(arena, 'p1');
  near(t.x - initial.x, 215 / 30 / Math.SQRT2);
  near(t.y - initial.y, 215 / 30 / Math.SQRT2);
  near(t.aim, 0.4);
  assert.equal(t.hp, 100);
  assert.equal(t.decals, 'none');
  assert.equal(arena.snapshot().shots.length, 0);
  arena.input('p1', { mx: NaN, my: Infinity, aim: Infinity, fire: false });
  stand(arena, 6);
  assert.equal(tank(arena, 'p1').x, t.x);
  assert.equal(tank(arena, 'p1').y, t.y);
  assert.equal(tank(arena, 'p1').aim, t.aim);
  assert.equal(arena.setProfile('p1', {name: 'Cape', skin: 'scarlet'}), true);
  assert.equal(tank(arena, 'p1').skin, 'scarlet');
  assert.equal(tank(arena, 'p1').x, t.x);
  const view = arena.snapshot(); view.tanks[0].hp = -1;
  assert.equal(tank(arena, 'p1').hp, 100);
  assert.throws(() => arena.step(Infinity), RangeError);
});

test('snapshot appearance validates each decal, keeps bot fallback and updates without a new tank', () => {
  const arena = make({botCount: 1});
  arena.addPlayer('painted', {name: 'Reno', skin: 'cobalt', decals: 'chevron'});
  const spawned = tank(arena, 'painted');
  assert.equal(spawned.decals, 'chevron');
  assert.equal(spawned.skin, 'cobalt');
  assert.equal(arena.snapshot().tanks.find(t => t.bot).decals, 'none');
  for (const [decals, expected] of [['star', 'star'], ['stripes', 'stripes'], ['none', 'none'],
    ['CHEVRON', 'none'], [['star'], 'none'], [undefined, 'none']]) {
    arena.setProfile('painted', {name: 'Reno', skin: 'arctic', decals});
    const updated = tank(arena, 'painted');
    assert.equal(updated.decals, expected);
    assert.equal(updated.skin, 'arctic');
    assert.equal(updated.x, spawned.x);
    assert.equal(updated.y, spawned.y);
    assert.equal(updated.hp, spawned.hp);
  }
});

test('hull sweeps against map, slides, cannot overlap another hull and remains in bounds', () => {
  const arena = {width: 200, height: 160, obstacles: [{ x: 96, y: 60, w: 13, h: 60 }]};
  const a = { x: 70, y: 80, alive: true };
  moveHull(a, 80, 10, 10, arena, [a]);
  near(a.x, 85.98);
  near(a.y, 90);
  moveHull(a, 30, -50, 10, arena, [a], true);
  near(a.x, 115.98);
  near(a.y, 40);
  const obstacleFree = { ...arena, obstacles: [] };
  const b = { x: 145, y: 40, alive: true };
  moveHull(a, 100, 0, 10, obstacleFree, [a, b]);
  near(a.x, 124.98);
  b.alive = false;
  moveHull(a, 100, -100, 10, obstacleFree, [a, b]);
  assert.deepEqual([a.x, a.y], [190, 10]);
});

test('circular hull clears a diagonal corner without slipping through solid cover', () => {
  const rect = {x: 96, y: 60, w: 13, h: 60};
  const arena = {width: 200, height: 160, obstacles: [rect]};
  const a = {x: 75, y: 52, alive: true};
  moveHull(a, 80, 0, 10, arena, [a]);
  near(a.x, 89.98);
  assert.ok(!circleIntersectsRect(a.x, a.y, 10, rect), 'outside rounded corner');
  assert.deepEqual(makeNavigation(arena, 10).route(a.x, a.y, 75, 46), [{x:75,y:46}],
    'bots can exit rounded contact instead of getting stranded in the old square');
  moveHull(a, 0, -3, 10, arena, [a]);
  moveHull(a, 80, 0, 10, arena, [a]);
  near(a.x, 169.98);
  assert.equal(a.y, 49);
});

test('swept projectile picks first tank or cover, never shooter, behind-cover target or beyond world', () => {
  const arena = { width: 400, height: 200, obstacles: [{ x: 210, y: 20, w: 1, h: 110 }] };
  const shot = {x: 60, y: 75, vx: 300, vy: 0, owner: 'owner'};
  const owner = {id: 'owner', x: 60, y: 75, alive: true};
  const front = {id: 'front', x: 130, y: 75, alive: true};
  const behind = {id: 'behind', x: 280, y: 75, alive: true};
  const hit = sweepShell(shot, 1, arena, [behind, owner, front], RULES);
  assert.equal(hit.hit, front);
  near(hit.x, 107);
  const wall = sweepShell(shot, 1, arena, [behind, owner], RULES);
  assert.equal(wall.hit, null);
  assert.equal(wall.collided, true);
  near(wall.x, 206);
  near(sweepShell({ ...shot, y: 180 }, 2, arena, [], RULES).x, 396);
});

test('shield absorbs an incoming shot, intended firing drops the shooter’s shield, hit/death/respawn score exactly once', () => {
  const arena = make();
  const aim = pair(arena);
  assert.equal(tank(arena, 'one').shield, 3);
  const fire = value => arena.input('one', { mx: 0, my: 0, aim, fire: value });
  fire(true);
  arena.step();
  assert.equal(tank(arena, 'one').shield, 0);
  assert.equal(arena.snapshot().shots[0].owner, 'one');
  fire(false);
  stand(arena, 38);
  assert.ok(arena.drainEvents().some(e => e.type === 'shield' && e.target === 'two'));
  assert.equal(tank(arena, 'two').hp, 100);
  assert.ok(tank(arena, 'two').shield > 1.5, 'idle entrant has a useful sorting-out window');
  stand(arena, Math.ceil(tank(arena, 'two').shield * 30) + 1);
  fire(true);
  // Wait just through the third impact, not the victim's respawn.
  stand(arena, 75);
  fire(false);
  const events = arena.drainEvents();
  assert.deepEqual(events.filter(e => e.type === 'damage').map(e => [e.attacker, e.target, e.amount]),
    [['one', 'two', 34], ['one', 'two', 34], ['one', 'two', 32]]);
  const kills = events.filter(e => e.type === 'kill');
  assert.equal(kills.length, 1);
  assert.deepEqual([kills[0].killer, kills[0].victim, kills[0].streak], ['one', 'two', 1]);
  for (let i = 1; i < events.length; ++i) assert.ok(events[i - 1].id < events[i].id);
  assert.deepEqual(arena.drainEvents(), []);
  let two = tank(arena, 'two');
  assert.equal(two.hp, 0);
  assert.equal(two.deaths, 1);
  assert.ok(two.respawn > 0 && two.respawn <= 2.1);
  assert.equal(tank(arena, 'one').kills, 1);
  assert.equal(arena.input('two', { mx: 1, my: 0, aim, fire: true }), false);
  stand(arena, Math.ceil(two.respawn * 30) + 1);
  two = tank(arena, 'two');
  assert.equal(two.hp, 100);
  assert.equal(two.respawn, 0);
  assert.ok(two.shield > 1.65 && two.shield <= 1.75);
  assert.equal(two.deaths, 1);
  assert.equal(two.decals, 'stripes');
  assert.equal(arena.drainEvents().filter(e => e.type === 'respawn' && e.tank === 'two').length, 1);
});

test('an unobstructed human re-entry avoids the prior pad and bot grace stays short', () => {
  const world = createWorld({ seed: 36, config: {botCount: 1} });
  assert.equal([...world.tanks.values()][0].shieldUntil, 1.35);
  world.setConfig({botCount: 0});
  world.addTank({id: 'player', name: 'Rookie'});
  const t = world.tanks.get('player');
  const before = {x: t.x, y: t.y};
  t.alive = false;
  t.hp = 0;
  world.step();
  assert.ok(t.alive);
  assert.notDeepEqual({x: t.x, y: t.y}, before);
  near(t.shieldUntil - world.time, 1.75, 1e-6);
});

test('config schema and validation are pure, changes are atomic, live, and JSON-restorable', () => {
  const arena = make();
  const before = arena.config;
  assert.throws(() => arena.validateConfig({ botCount: '4' }, before), TypeError);
  assert.throws(() => arena.validateConfig({ botCount: Infinity }, before), RangeError);
  assert.throws(() => arena.validateConfig({ botCount: 17 }, before), RangeError);
  assert.throws(() => arena.validateConfig({ tankSpeed: 221 }, before), RangeError);
  assert.throws(() => arena.validateConfig({ botDifficulty: 'unlisted' }, before), RangeError);
  assert.throws(() => arena.validateConfig(JSON.parse('{"__proto__":{"botCount":3}}'), before), TypeError);
  assert.throws(() => arena.configure({ botCount: 4, maxHealth: 500 }), RangeError);
  assert.deepEqual(arena.config, before);
  assert.equal(arena.snapshot().tanks.length, 0);
  for (const key of Object.keys(before)) assert.ok(Object.hasOwn(arena.configSchema, key));
  const normalized = arena.validateConfig({ botCount: 4, botDifficulty: 'easy', maxHealth: 120 }, before);
  assert.deepEqual(arena.config, before);
  arena.addPlayer('a', {});
  arena.configure(normalized);
  assert.equal(tank(arena, 'a').maxHp, 120);
  assert.equal(tank(arena, 'a').hp, 120);
  assert.equal(arena.snapshot().tanks.filter(t => t.bot).length, 4);
  assert.equal(arena.removePlayer(arena.snapshot().tanks.find(t => t.bot).id), false);
  const restored = createArena({ config: roundTrip(arena.config) });
  assert.deepEqual(restored.config, arena.config);
  assert.equal(restored.snapshot().tanks.filter(t => t.bot).length, 4);
  arena.configure({ botCount: 0 });
  assert.deepEqual(arena.snapshot().tanks.map(t => t.id), ['a']);
});

test('shell speed is bounded and hot-applied to new shots, not silently changed in flight', () => {
  const arena = createArena({ seed: 42, config: { botCount: 0 } });
  assert.equal(arena.config.shellSpeed, 690, 'legacy config without shellSpeed retains original default');
  assert.deepEqual(arena.configSchema.shellSpeed, {min: 520, max: 860, step: 10});
  assert.throws(() => arena.validateConfig({shellSpeed: 861}, arena.config), RangeError);
  assert.throws(() => arena.validateConfig({shellSpeed: 699}, arena.config), RangeError);
  assert.throws(() => arena.validateConfig({shellSpeed: '800'}, arena.config), TypeError);
  arena.addPlayer('test', {});
  const initial = tank(arena, 'test');
  const send = fire => arena.input('test', {mx: 0, my: 0, aim: 0, fire});
  send(true);
  arena.step();
  const old = arena.snapshot().shots[0];
  near(old.x - initial.x, 690 / 30);
  arena.configure({shellSpeed: 800});
  send(false);
  arena.step();
  near(arena.snapshot().shots.find(s => s.id === old.id).x - old.x, 690 / 30);
  stand(arena, 18);
  send(true);
  arena.step();
  const shot = arena.snapshot().shots.at(-1);
  assert.notEqual(shot.id, old.id);
  near(shot.x - initial.x, 800 / 30);
});

test('removal clears owned shots and a new occupant is not a clone of the departed player', () => {
  const arena = make();
  pair(arena);
  arena.input('one', { mx: 0, my: 0, aim: 0, fire: true });
  arena.step();
  assert.ok(arena.snapshot().shots.some(s => s.owner === 'one'));
  assert.equal(arena.removePlayer('one'), true);
  assert.equal(arena.removePlayer('one'), false);
  assert.ok(arena.snapshot().shots.every(s => s.owner !== 'one'));
  assert.equal(tank(arena, 'one'), undefined);
  arena.addPlayer('new', {});
  assert.equal(tank(arena, 'new').kills, 0);
  assert.equal(tank(arena, 'new').hp, 100);
});

test('six seeded opponents navigate, fire, exchange scores, and rejoin without hull overlaps', () => {
  const a = make({ botCount: 6 });
  const b = make({ botCount: 6 });
  const fired = new Set();
  let kills = 0;
  let deaths = 0;
  for (let i = 0; i < 25 * 30; i++) {
    a.step(); b.step();
    const events = a.drainEvents();
    const otherEvents = b.drainEvents();
    assert.deepEqual(events, otherEvents, 'same seed+steps replay identically');
    for (const e of events) {
      if (e.type === 'fire') fired.add(e.owner);
      if (e.type === 'kill') kills++;
      if (e.type === 'respawn') deaths++;
    }
    if (i % 13 !== 0) continue;
    const view = a.snapshot();
    const live = view.tanks.filter(t => !t.respawn);
    for (let j = 0; j < live.length; j++) {
      const t = live[j];
      assert.ok(t.x >= RULES.hullRadius && t.x <= a.world.width - RULES.hullRadius);
      assert.ok(t.y >= RULES.hullRadius && t.y <= a.world.height - RULES.hullRadius);
      assert.ok(ARENA.obstacles.every(o => !circleIntersectsRect(t.x, t.y, RULES.hullRadius - 0.015, o)));
      for (const other of live.slice(j + 1)) assert.ok(Math.hypot(other.x - t.x, other.y - t.y) >= RULES.hullRadius * 2 - 0.015);
    }
  }
  assert.equal(fired.size, 6);
  assert.ok(kills >= 4 && deaths >= 3, {kills, deaths});
  assert.equal(a.snapshot().tanks.reduce((total, t) => total + t.kills, 0), kills);
  assert.deepEqual(a.snapshot(), b.snapshot());
});
