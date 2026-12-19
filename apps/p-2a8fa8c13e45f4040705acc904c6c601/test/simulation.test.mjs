import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import WebSocket from 'ws';
import { installGame } from '../server/game.mjs';
import { Battlefield, parseInput, TANK_RADIUS, TICK_RATE } from '../server/world.mjs';
import { circleFree, firstCircle, firstWall, moveCircle } from '../server/geometry.mjs';

const empty = { width: 64, height: 48, obstacles: [] };
const wall = { ...empty, obstacles: [{ x: 20, y: 20, w: 2, h: 12, kind: 'wall' }] };
const frame = (seq, overrides = {}) => ({ type: 'input', seq, mx: 0, my: 0, aim: 0, fire: false, ...overrides });
const approx = (observed, expected, tolerance = 1e-6) => assert.ok(Math.abs(observed - expected) <= tolerance, `${observed} ≉ ${expected}`);
const worldAt = (map, config, onDelta) => new Battlefield({ map, config: { botCount: 0, ...config }, epoch: 1_700_000_000_000, random: () => 0.5, onDelta });
const step = (world, ticks) => { for (let i = 0; i < ticks; i++) world.step(); };
function addAt(world, id, x, y) {
  const p = world.add(id);
  p.x = x; p.y = y;
  assert.equal(circleFree(x, y, TANK_RADIUS, world.map), true);
  return p;
}

async function until(read, timeout = 2500) {
  const due = performance.now() + timeout;
  do {
    const value = read();
    if (value !== undefined && value !== null && value !== false) return value;
    await sleep(10);
  } while (performance.now() < due);
  throw new Error('Expected state did not arrive before deadline');
}

async function fixture(t, args = {}) {
  const origin = 'https://arena.example';
  const server = createServer();
  const clients = new Set();
  const game = installGame({ server, origin, config: () => ({ botCount: 0 }), ...args });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `ws://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    for (const socket of clients) socket.terminate();
    await game.close();
    await new Promise((resolve) => server.close(resolve));
  });
  function connect(options = {}, path = '/play') {
    const socket = new WebSocket(base + path, { origin, ...options });
    clients.add(socket);
    socket.on('error', () => {});
    socket.once('close', () => clients.delete(socket));
    return socket;
  }
  async function join(options) {
    const socket = connect(options);
    const history = [];
    socket.on('message', (data) => history.push(JSON.parse(data.toString())));
    await once(socket, 'open');
    const welcome = await until(() => history[0]);
    assert.equal(welcome.type, 'welcome');
    assert.equal(welcome.tickRate, TICK_RATE);
    return {
      socket, welcome,
      send: (data) => socket.send(JSON.stringify(data)),
      since: () => history.length,
      wait: (predicate = () => true, since = 0) => until(() => history.slice(since).find((packet) => packet.type === 'state' && predicate(packet))),
    };
  }
  return { join, connect, game, server };
}

test('strict input fields, finite values and normalized arcade controls', () => {
  const input = parseInput(frame(1, { mx: 1, my: -1, aim: 2 * Math.PI, name: 'untrusted', hp: 900 }));
  assert.deepEqual(Object.keys(input), ['seq', 'mx', 'my', 'aim', 'fire']);
  approx(Math.hypot(input.mx, input.my), 1);
  approx(input.aim, 0);
  assert.deepEqual(parseInput(frame(2, { mx: 0.25, my: 0.1 })), { seq: 2, mx: 0.25, my: 0.1, aim: 0, fire: false });
  for (const message of [null, [], frame(0), frame(1.5), frame(Number.MAX_SAFE_INTEGER + 1), frame(1, { mx: null }),
    frame(1, { my: -1.001 }), frame(1, { fire: 1 }), frame(1, { aim: 900 }), frame(1, { aim: Infinity }),
    { type: 'hit', seq: 3, hp: 0 }]) assert.equal(parseInput(message), null);
});

test('continuous collision stops at thin cover, slides and stays in arena', () => {
  approx(firstWall(5, 20, 35, 20, wall), 14 / 30);
  assert.equal(firstWall(5, 8, 35, 8, wall), Infinity);
  approx(firstCircle(0, 0, 10, 0, 5, 1, 1), 0.5);
  const body = { x: 10, y: 19 };
  moveCircle(body, 17, 2, TANK_RADIUS, wall);
  approx(body.x, 19 - TANK_RADIUS);
  approx(body.y, 21);
  assert.equal(circleFree(body.x, body.y, TANK_RADIUS, wall), true);
  moveCircle(body, -500, -500, TANK_RADIUS, wall);
  approx(body.x, TANK_RADIUS);
  approx(body.y, TANK_RADIUS);
});

test('fixed tick applies input once per world step, expires stale controls and rejects old sequences', () => {
  const world = worldAt(empty, { speed: 12 });
  const p = addAt(world, 'p', 10, 10);
  assert.equal(world.input('p', parseInput(frame(2, { mx: 1, my: 1 }))), true);
  assert.equal(world.input('p', parseInput(frame(1, { mx: -1, fire: true }))), false);
  assert.equal(p.ack, 0);
  step(world, 10);
  approx(Math.hypot(p.x - 10, p.y - 10), 10 * 12 / TICK_RATE);
  assert.equal(p.ack, 2);
  step(world, 4);
  const position = [p.x, p.y];
  step(world, 100);
  assert.deepEqual([p.x, p.y], position);
  assert.equal(world.shots.length, 0);
});

test('tank movement cannot pass through another active tank or an obstacle', () => {
  const world = worldAt(wall, { speed: 18 });
  const p = addAt(world, 'p', 10, 20);
  const b = addAt(world, 'b', 15, 20);
  const forward = (i) => { world.input('p', parseInput(frame(i, { mx: 1 }))); world.step(); };
  for (let i = 1; i <= 20; i++) forward(i);
  assert.ok(b.x - p.x >= 2 * TANK_RADIUS - 1e-5);
  assert.ok(p.x > 10);
  assert.equal(world.remove('b'), true);
  for (let i = 21; i < 60; i++) forward(i);
  approx(p.x, 19 - TANK_RADIUS);
  for (let i = 60; i < 68; i++) { world.input('p', parseInput(frame(i, { mx: 1, my: 1 }))); world.step(); }
  approx(p.x, 19 - TANK_RADIUS);
  assert.ok(p.y > 22);
});

test('cover blocks server-computed shots, including at maximum speed and against the muzzle', () => {
  const data = [];
  const world = worldAt(wall, { projectileSpeed: 65 }, (...delta) => data.push(delta));
  const p = addAt(world, 'p', 19 - TANK_RADIUS, 20);
  const b = addAt(world, 'b', 22.4, 20);
  step(world, 40);
  world.snapshot();
  assert.equal(world.input('p', parseInput(frame(1, { fire: true }))), true);
  step(world, 23);
  assert.equal(p.hp, 100);
  assert.equal(b.hp, 100);
  assert.equal(world.shots.length, 0);
  assert.equal(world.snapshot().events.filter((e) => e.kind === 'fire').length, 1);
  assert.deepEqual(data.filter(([, key]) => key !== 'seconds'), [['p', 'shots']]);
});

test('server computes a lethal hit and cooldown, then respawns safely with protection', () => {
  const deltas = [];
  const world = worldAt(empty, { maxHp: 50, damage: 75, projectileSpeed: 65, fireIntervalMs: 250, respawnMs: 1200 },
    (...delta) => deltas.push(delta));
  const a = addAt(world, 'a', 10, 20);
  const b = addAt(world, 'b', 18, 20);
  // The first hit despawns into the fresh target's shield and cannot deal damage.
  world.input('a', parseInput(frame(1, { fire: true })));
  step(world, 7);
  assert.equal(b.hp, 50);
  assert.equal(a.shieldUntil, 0);
  assert.equal(world.snapshot().events.filter(({ kind }) => kind === 'fire').length, 1);
  world.input('a', parseInput(frame(2)));
  step(world, 30);
  world.snapshot();
  world.input('a', parseInput(frame(3, { fire: true, kills: 700, damage: 0 })));
  step(world, 6);
  const death = world.snapshot();
  const dead = death.players.find((p) => p.id === 'b');
  assert.equal(dead.hp, 0);
  assert.equal(dead.alive, false);
  assert.ok(dead.respawnAt > death.now);
  assert.equal(b.deaths, 1);
  assert.equal(a.kills, 1);
  assert.deepEqual(death.events.map((e) => [e.kind, e.actor, e.target]), [
    ['fire', 'a', undefined], ['hit', 'a', 'b'], ['explode', 'a', 'b'],
  ]);
  assert.deepEqual(deltas.filter(([, key]) => !['seconds', 'shots'].includes(key)), [['a', 'hits'], ['a', 'kills'], ['b', 'deaths']]);
  assert.equal(world.combatKills, 1);
  world.input('a', parseInput(frame(4)));
  step(world, 38);
  const spawn = world.snapshot();
  const alive = spawn.players.find((p) => p.id === 'b');
  assert.equal(alive.alive, true);
  assert.equal(alive.hp, 50);
  assert.equal(alive.deaths, 1);
  assert.equal(alive.respawnAt, 0);
  assert.ok(alive.shieldUntil > spawn.now);
  assert.ok(Math.hypot(alive.x - a.x, alive.y - a.y) >= 2 * TANK_RADIUS);
  assert.ok(spawn.events.some((e) => e.kind === 'spawn' && e.actor === 'b'));
  assert.equal(world.snapshot().events.length, 0);
});

test('unoccupied battlefield keeps running and bots move, compete, and obey geometry', () => {
  let seed = 27;
  const random = () => ((seed = Math.imul(seed, 1664525) + 1013904223 | 0) >>> 0) / 2 ** 32;
  const world = new Battlefield({ config: { botCount: 8 }, random });
  step(world, 900);
  const bots = [...world.players.values()];
  assert.equal(bots.length, 8);
  assert.ok(bots.every((p) => p.bot && (!p.alive || circleFree(p.x, p.y, TANK_RADIUS, world.map))));
  assert.ok(bots.reduce((sum, p) => sum + p.kills, 0) >= 5);
  world.configure({ botCount: 2, maxHp: 180 });
  assert.equal(world.players.size, 2);
  assert.ok(world.shots.every((s) => world.players.has(s.owner)));
  assert.ok(world.snapshot().players.every(({ maxHp }) => maxHp === 180));
});

test('fresh desktop and portrait players get safe clear-sight arrivals on empty and default-bot worlds', () => {
  for (const botCount of [0, 8]) {
    for (let seed = 1; seed <= 32; seed++) {
      let state = seed;
      const random = () => ((state = Math.imul(state, 1664525) + 1013904223 | 0) >>> 0) / 2 ** 32;
      const world = new Battlefield({ config: { botCount }, random });
      step(world, botCount ? 150 : 0); // Include ambient bots already patrolling.
      const a = world.add('desktop');
      const { x, y } = a;
      const b = world.add('portrait');
      assert.equal(b.arrivalPaired, true, `No rendezvous for seed ${seed} at ${botCount} bots`);
      assert.equal(a.arrivalPaired, true);
      assert.equal(a.x, x);
      assert.equal(a.y, y);
      const dx = Math.abs(b.x - a.x), dy = Math.abs(b.y - a.y);
      const separation = Math.hypot(dx, dy);
      assert.ok(separation >= 8 - 1e-7 && separation <= 12 + 1e-7);
      for (const [width, height, view] of [[390, 844, 42], [320, 568, 42], [1280, 780, 33]]) {
        assert.ok(dx + TANK_RADIUS < view * width / height / 2);
        assert.ok(dy * 48 / Math.hypot(48, 32) + TANK_RADIUS < view / 2);
      }
      assert.equal(firstWall(a.x, a.y, b.x, b.y, world.map), Infinity);
      for (const p of [a, b]) {
        assert.equal(circleFree(p.x, p.y, TANK_RADIUS, world.map), true);
        assert.ok(p.shieldUntil > world.time);
        for (const bot of world.players.values()) if (bot.bot && bot.alive) {
          assert.ok(Math.hypot(p.x - bot.x, p.y - bot.y) >= 5);
        }
      }
    }
  }
});

test('arrival preference never routes busy matches, repeat partners, or routine respawns together', () => {
  const world = worldAt(empty);
  const a = world.add('one'), b = world.add('two');
  assert.equal(b.arrivalPaired, true);
  // Even when there is an otherwise eligible peer, a third human uses the ordinary path.
  a.arrivalPaired = false;
  const c = world.add('three');
  assert.equal(c.arrivalPaired, false);
  assert.equal(a.arrivalPaired, false);
  assert.equal(c.alive, true);
  world.remove(c.id);
  b.arrivalPaired = false;
  b.alive = false;
  b.respawnAt = world.time;
  const firstSpawnAt = b.firstSpawnAt;
  world.step();
  assert.equal(b.alive, true);
  assert.equal(b.arrivalPaired, false);
  assert.equal(b.firstSpawnAt, firstSpawnAt);

  // Removing a paired partner does not offer the remaining peer an endless
  // supply of adjacent replacements.
  a.arrivalPaired = b.arrivalPaired = true;
  world.remove(b.id);
  assert.equal(world.add('replacement').arrivalPaired, false);
});

test('delayed first arrivals fall back to ordinary clearance when the lone tank is under nearby bot pressure or behind cover', () => {
  const crowded = worldAt(empty);
  addAt(crowded, 'first', 18, 20);
  const threat = crowded.add('threat', { bot: true });
  threat.x = 24; threat.y = 20;
  const safe = crowded.add('second');
  assert.equal(safe.arrivalPaired, false);
  assert.ok(safe.alive && Math.hypot(safe.x - threat.x, safe.y - threat.y) >= 2 * TANK_RADIUS);

  const blocked = worldAt(wall);
  addAt(blocked, 'first', 18, 13);
  const other = blocked.add('second');
  assert.equal(other.arrivalPaired, false);
  assert.ok(other.alive && circleFree(other.x, other.y, TANK_RADIUS, blocked.map));

  const longBattle = worldAt(empty);
  longBattle.add('early');
  step(longBattle, 61 * TICK_RATE);
  const late = longBattle.add('late');
  assert.equal(late.arrivalPaired, false);
  assert.equal(late.alive, true);
});

test('solo grace covers an idle second-device delay and ends on move, fire or timeout', () => {
  for (const action of [{ mx: 1 }, { fire: true }]) {
    const world = worldAt(empty, { botCount: 2 });
    const a = world.add('first');
    assert.ok(a.arrivalGraceUntil > 8000);
    step(world, 3 * TICK_RATE);
    assert.equal(a.hp, world.config.maxHp);
    assert.ok([...world.players.values()].filter((p) => p.bot).every((p) => p.target !== a.id));
    world.input(a.id, parseInput(frame(1, action)));
    world.step();
    assert.equal(a.arrivalGraceUntil, 0);
    assert.ok(a.shieldUntil <= world.time);
  }
  const timeLimit = worldAt(empty, { botCount: 2 });
  const idle = timeLimit.add('idle');
  step(timeLimit, 12 * TICK_RATE + 1);
  assert.ok(idle.arrivalGraceUntil <= timeLimit.time);
  assert.ok(idle.shieldUntil <= timeLimit.time);
});

test('a staggered quiet pair survives the observed 12.5s paint delay in the stock arena', () => {
  for (let seed = 1; seed <= 12; seed++) {
    let state = seed;
    const random = () => ((state = Math.imul(state, 1664525) + 1013904223 | 0) >>> 0) / 2 ** 32;
    const world = new Battlefield({ config: { botCount: 8 }, random });
    step(world, 15 * TICK_RATE);
    const a = world.add('desktop');
    const { x, y } = a;
    step(world, 8 * TICK_RATE);
    assert.equal(a.x, x);
    assert.equal(a.y, y);
    assert.ok(a.alive);
    const b = world.add('portrait');
    const pairedAt = world.time;
    const bx = b.x, by = b.y;
    assert.equal(b.arrivalPaired, true, `No delayed rendezvous for seed ${seed}`);
    assert.equal(firstWall(a.x, a.y, b.x, b.y, world.map), Infinity);
    assert.ok(Math.abs(a.x - b.x) <= 6);
    assert.ok(Math.hypot(a.x - b.x, a.y - b.y) <= 12 + 1e-7);
    assert.equal(a.arrivalGraceUntil, b.arrivalGraceUntil);
    assert.ok(a.arrivalGraceUntil <= pairedAt + 18000);
    // Real clients send neutral commands while drawing. Those aren't actions.
    for (let second = 1; second <= 13; second++) {
      world.input(a.id, parseInput(frame(second)));
      world.input(b.id, parseInput(frame(second)));
      step(world, TICK_RATE);
    }
    assert.equal(a.hp, world.config.maxHp);
    assert.equal(b.hp, world.config.maxHp);
    assert.equal(a.deaths + b.deaths, 0);
    assert.deepEqual([a.x, a.y, b.x, b.y], [x, y, bx, by]);
    assert.ok(a.shieldUntil <= world.time && b.shieldUntil <= world.time);
    step(world, 5 * TICK_RATE + 1);
    assert.ok(a.arrivalGraceUntil <= world.time && b.arrivalGraceUntil <= world.time);
  }
});

test('paired grace drops on action, does not protect against people, and cannot be regained', () => {
  const world = worldAt(empty, { botCount: 2 });
  const a = world.add('first'), b = world.add('second');
  const bot = world.players.get('b1');
  const aimAt = (from, to) => Math.atan2(to.y - from.y, to.x - from.x);
  assert.ok(a.arrivalGraceUntil > world.time && b.arrivalGraceUntil > world.time);
  step(world, 2 * TICK_RATE); // Only the bot grace remains.
  const hp = a.hp;
  const fireBotFromPartner = () => {
    const { x, y } = bot;
    bot.x = b.x; bot.y = b.y;
    // Use the known clear lane, without putting both shooters at its muzzle.
    b.alive = false;
    bot.aim = aimAt(bot, a);
    bot.nextFire = world.time;
    world.shots.length = 0;
    world.fire(bot);
    bot.x = x; bot.y = y;
    for (let i = 0; i < 20; i++) world.advanceShots();
    b.alive = true;
  };
  fireBotFromPartner();
  assert.equal(a.hp, hp, 'ambient rounds do not damage the idle tank');

  world.shots.length = 0;
  world.input(b.id, parseInput(frame(1, { fire: true, aim: aimAt(b, a) })));
  world.step();
  for (let i = 0; i < 20; i++) world.advanceShots();
  assert.equal(b.arrivalGraceUntil, 0);
  assert.ok(a.arrivalGraceUntil > world.time);
  assert.equal(a.hp, hp - world.config.damage, 'ordinary PvP damage hits the idle tank');

  world.input(a.id, parseInput(frame(1, { mx: 1 })));
  world.step();
  assert.equal(a.arrivalGraceUntil, 0);
  fireBotFromPartner();
  assert.equal(a.hp, hp - 2 * world.config.damage, 'ambient rounds hit after movement');

  const active = worldAt(empty, { botCount: 2 });
  const early = active.add('already-active');
  active.input(early.id, parseInput(frame(1, { fire: true })));
  // A join can arrive before the simulation applies that accepted action.
  const late = active.add('second');
  assert.equal(late.arrivalPaired, true);
  assert.equal(early.arrivalGraceUntil, 0);
  assert.equal(late.arrivalGraceUntil, 0);
});

test('quiet pair grace ends on third arrival or partner exit and never applies on respawn', () => {
  for (const transition of ['join', 'leave', 'respawn']) {
    const world = worldAt(empty, { botCount: 2 });
    const a = world.add('first'), b = world.add('second');
    assert.ok(a.arrivalGraceUntil > world.time && b.arrivalGraceUntil > world.time);
    if (transition === 'join') {
      const c = world.add('third');
      assert.equal(c.arrivalGraceUntil, 0);
      assert.equal(b.arrivalGraceUntil, 0);
    } else if (transition === 'leave') {
      world.remove(b.id);
    } else {
      a.alive = false;
      a.respawnAt = world.time;
      world.step();
      assert.equal(a.alive, true);
      assert.ok(a.shieldUntil > world.time);
    }
    assert.equal(a.arrivalGraceUntil, 0, transition);
  }
});

test('reloading both guests cannot immediately renew grace in the empty room', () => {
  const world = worldAt(empty, { botCount: 2 });
  const a = world.add('first'), b = world.add('second');
  assert.ok(a.arrivalGraceUntil > world.time && b.arrivalGraceUntil > world.time);
  world.remove(a.id);
  const replacement = world.add('single-rejoin');
  assert.equal(replacement.arrivalPaired, false);
  assert.equal(replacement.arrivalGraceUntil, 0);
  world.remove(b.id);
  world.remove(replacement.id);

  const c = world.add('both-rejoin-first'), d = world.add('both-rejoin-second');
  assert.equal(d.arrivalPaired, true, 'normal rendezvous is available during the cooldown');
  assert.equal(c.arrivalGraceUntil, 0);
  assert.equal(d.arrivalGraceUntil, 0);
  step(world, 10 * TICK_RATE);
  world.remove(c.id);
  world.remove(d.id);
  step(world, 20 * TICK_RATE + 1);
  const next = world.add('fresh-cohort');
  assert.ok(next.arrivalGraceUntil > world.time, 'cooldown does not permanently disable new cohorts');
});

test('real WebSockets share one room, receive per-connection acknowledgements, and see live config', async (t) => {
  let config = { botCount: 2 };
  const { join, game } = await fixture(t, { config: () => config });
  const [a, b] = await Promise.all([join(), join()]);
  const ids = [a.welcome.id, b.welcome.id];
  assert.notEqual(...ids);
  const initial = await a.wait(({ players }) => ids.every((id) => players.some((p) => p.id === id)));
  const me = initial.players.find((p) => p.id === ids[0]);
  a.send(frame(7, { mx: 1, fire: true, id: ids[1], x: -99, name: 'spoof', hp: 900 }));
  const updated = await a.wait((packet) => packet.ack === 7 && packet.tick > initial.tick);
  const observed = await b.wait((packet) => packet.tick === updated.tick);
  assert.equal(observed.ack, 0);
  assert.deepEqual(updated.players, observed.players);
  assert.deepEqual(updated.shots, observed.shots);
  assert.deepEqual(updated.events, observed.events);
  const moved = updated.players.find((p) => p.id === ids[0]);
  assert.ok(moved.x > me.x);
  assert.equal(moved.name, me.name);
  assert.equal(moved.hp, me.hp);
  assert.ok(observed.events.some((e) => e.kind === 'fire' && e.actor === ids[0]));
  config = { botCount: 4, maxHp: 150, speed: 99999 };
  const changed = await b.wait((packet) => packet.config.botCount === 4);
  assert.equal(changed.players.filter((p) => p.bot).length, 4);
  assert.equal(changed.config.speed, 10);
  assert.ok(changed.players.every((p) => p.maxHp === 150));
  const closing = once(a.socket, 'close');
  a.socket.close();
  await closing;
  await b.wait(({ players }) => players.some((p) => p.id === ids[1]) && !players.some((p) => p.id === ids[0]));
  assert.equal(game.status().humans, 1);
  assert.equal(game.status().players, 5);
  assert.equal(game.status().joins, 2);
  assert.equal(game.status().messages, 1);
  assert.ok(game.status().tickP95Ms > 0);
});

test('WS origin, query and protocol ownership are enforced before lookup', async (t) => {
  let lookups = 0;
  const { connect, game, server } = await fixture(t, { sessionFor: async () => { lookups++; return null; } });
  let delegated = false;
  server.on('upgrade', (req, socket) => {
    if (req.url !== '/other') return;
    delegated = true;
    socket.end('HTTP/1.1 418 Teapot\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
  });
  const rejection = async (socket, code) => {
    const [error] = await once(socket, 'error');
    assert.match(error.message, new RegExp(`Unexpected server response: ${code}`));
  };
  await rejection(connect({ origin: 'https://cross-origin.example' }), 403);
  await rejection(connect({ origin: undefined }), 403);
  await rejection(connect({}, '/play?bad=1'), 400);
  await rejection(connect({}, '/other'), 418);
  assert.equal(delegated, true);
  assert.equal(lookups, 0);
  assert.equal(game.status().humans, 0);
});

test('oversized, malformed, binary, and high-rate frames cannot occupy a gameplay seat', async (t) => {
  const { join, game } = await fixture(t);
  const oversized = await join();
  const oversizeClose = once(oversized.socket, 'close');
  oversized.socket.send('A'.repeat(1000));
  assert.equal((await oversizeClose)[0], 1009);
  const malformed = await join();
  const malformedClose = once(malformed.socket, 'close');
  for (let i = 0; i < 9; i++) malformed.socket.send('{');
  assert.equal((await malformedClose)[0], 1008);
  const binary = await join();
  const binaryClose = once(binary.socket, 'close');
  binary.socket.send(Buffer.from([0]));
  assert.equal((await binaryClose)[0], 1003);
  const flooding = await join();
  const floodClose = once(flooding.socket, 'close');
  for (let i = 1; i <= 80; i++) flooding.send(frame(i));
  const [code, reason] = await floodClose;
  assert.equal(code, 1008);
  assert.equal(reason.toString(), 'Input rate limit');
  await until(() => game.status().humans === 0);
});

test('only verified identities receive server-derived stat deltas, and can reconnect', async (t) => {
  const writes = [];
  // This marker is only a lookup fixture, never accepted by production identity.
  const registered = { headers: { 'x-fixture-seat': 'registered' } };
  const { join, connect } = await fixture(t, {
    sessionFor: async (req) => req.headers['x-fixture-seat'] === 'registered' ? { id: 'verified-fixture', name: 'Relay Driver', skin: 'cobalt' } : null,
    onStats: async (id, delta) => { writes.push({ id, delta }); },
  });
  const signed = await join(registered);
  const guest = await join();
  const repeat = connect(registered);
  assert.match((await once(repeat, 'error'))[0].message, /Unexpected server response: 409/);
  const started = await guest.wait(({ players }) => players.some((p) => p.id === signed.welcome.id));
  assert.equal(started.players.find((p) => p.id === signed.welcome.id).name, 'Relay Driver');
  assert.equal(started.players.find((p) => p.id === signed.welcome.id).skin, 'cobalt');
  const forged = { fire: true, accountId: 'verified-fixture', kills: 90, hits: 50, seconds: 100000 };
  signed.send(frame(1, forged));
  guest.send(frame(1, forged));
  await signed.wait((packet) => packet.ack === 1 && packet.events.some((e) => e.kind === 'fire' && e.actor === signed.welcome.id));
  await guest.wait((packet) => packet.ack === 1 && packet.events.some((e) => e.kind === 'fire' && e.actor === guest.welcome.id));
  for (const peer of [guest, signed]) {
    const close = once(peer.socket, 'close');
    peer.socket.close();
    await close;
  }
  await until(() => writes.length > 0);
  assert.deepEqual(writes, [{ id: 'verified-fixture', delta: { shots: 1 } }]);
  const rejoined = await join(registered);
  assert.notEqual(rejoined.welcome.id, signed.welcome.id);
});

test('one direct source cannot fill the battlefield, even with spoofed forwarding headers', async (t) => {
  const { join, connect, game } = await fixture(t);
  const peers = await Promise.all(Array.from({ length: 4 }, (_, i) => join({ headers: { 'x-forwarded-for': `192.0.2.${i + 10}` } })));
  const blocked = connect({ headers: { 'x-forwarded-for': '192.0.2.99' } });
  assert.match((await once(blocked, 'error'))[0].message, /Unexpected server response: 429/);
  assert.equal(game.status().humans, 4);
  await join({ localAddress: '127.0.0.2' });
  const closed = once(peers[0].socket, 'close');
  peers[0].socket.close();
  await closed;
  await until(() => game.status().humans === 4);
  await join();
  assert.equal(game.status().humans, 5);
});

test('trusted ALB mode uses only its appended source and canonicalizes mapped IPv4', async (t) => {
  const { join, connect } = await fixture(t, { trustAlb: true });
  const source = (value) => ({ headers: { 'x-forwarded-for': value } });
  await Promise.all(Array.from({ length: 4 }, (_, i) => join(source(`198.51.100.${i + 10}, 192.0.2.8`))));
  const sameAddress = connect(source('203.0.113.5, [::ffff:c000:208]:12723'));
  assert.match((await once(sameAddress, 'error'))[0].message, /Unexpected server response: 429/);
  await join(source('192.0.2.8, 198.51.100.1'));
});

test('HTTP sign-out drain fences the exact session and saves progress before revocation', async (t) => {
  const writes = [];
  let valid = true;
  const { join, connect, game } = await fixture(t, {
    sessionFor: async (req) => {
      const key = req.headers['x-fixture-login'];
      return key && (key !== 'first-login' || valid)
        ? { id: 'drain-fixture', sessionKey: key, name: 'Verified Driver' } : null;
    },
    onStats: async (id, delta) => {
      await sleep(80);
      assert.equal(valid, true);
      writes.push({ id, delta });
    },
  });
  const login = (key) => ({ headers: { 'x-fixture-login': key } });
  const signed = await join(login('first-login'));
  await game.drainSession({ id: 'drain-fixture', sessionKey: 'other-login' });
  assert.equal(game.status().humans, 1);
  signed.send(frame(1, { fire: true }));
  await signed.wait((packet) => packet.ack === 1 && packet.events.some((e) => e.kind === 'fire'));
  const closed = once(signed.socket, 'close');
  const verified = { id: 'drain-fixture', sessionKey: 'first-login' };
  const drain = game.drainSession(verified);
  assert.equal(game.drainSession(verified), drain);
  assert.equal(game.status().humans, 0);
  const earlyReconnect = connect(login('first-login'));
  assert.match((await once(earlyReconnect, 'error'))[0].message, /Unexpected server response: 409/);
  await drain;
  valid = false;
  assert.equal((await closed)[0], 1000);
  assert.deepEqual(writes, [{ id: 'drain-fixture', delta: { shots: 1 } }]);
  const guest = await join(login('first-login'));
  assert.match((await guest.wait()).players.find((p) => p.id === guest.welcome.id).name, /^Guest \d+$/);
  const renewed = await join(login('fresh-login'));
  assert.equal((await renewed.wait()).players.find((p) => p.id === renewed.welcome.id).name, 'Verified Driver');
});

test('sign-out still saves authorized progress when the socket closed just before the HTTP request', async (t) => {
  const account = { id: 'verified-fixture', sessionKey: 'closing-login' };
  const checking = Promise.withResolvers();
  const allowCheck = Promise.withResolvers();
  let lookups = 0;
  let valid = true;
  const writes = [];
  const { join, game } = await fixture(t, {
    sessionFor: async () => {
      if (++lookups > 1) {
        checking.resolve(true);
        await allowCheck.promise;
      }
      return valid ? account : null;
    },
    onStats: async (id, delta) => {
      assert.equal(valid, true);
      writes.push({ id, delta });
    },
  });
  const signed = await join();
  signed.send(frame(1, { fire: true }));
  await signed.wait((packet) => packet.ack === 1 && packet.events.some((e) => e.kind === 'fire'));
  signed.socket.terminate();
  try {
    assert.equal(await Promise.race([checking.promise, sleep(1000, false, { ref: false })]), true);
    assert.equal(game.status().humans, 0);
    await game.drainSession({ ...account, sessionKey: 'different-login' });
    assert.deepEqual(writes, []);
    await game.drainSession(account);
    valid = false;
    assert.deepEqual(writes, [{ id: 'verified-fixture', delta: { shots: 1 } }]);
  } finally {
    allowCheck.resolve();
  }
});

test('sign-out fences an exact-session upgrade even before it attaches to the battlefield', async (t) => {
  const account = { id: 'verified-fixture', sessionKey: 'pending-login' };
  const verifying = Promise.withResolvers();
  const allowUpgrade = Promise.withResolvers();
  const { connect, game } = await fixture(t, {
    sessionFor: async () => {
      verifying.resolve(true);
      await allowUpgrade.promise;
      return account;
    },
  });
  const pending = connect();
  const outcome = Promise.race([
    once(pending, 'open').then(() => 'attached'),
    sleep(2500, 'no outcome', { ref: false }),
  ]).catch((error) => error.message);
  try {
    assert.equal(await Promise.race([verifying.promise, sleep(1000, false, { ref: false })]), true);
    assert.equal(game.status().humans, 0);
    await game.drainSession(account);
  } finally {
    allowUpgrade.resolve();
  }
  assert.match(await outcome, /Unexpected server response: 409/);
  assert.equal(game.status().humans, 0);
});

test('revoking a session also removes an authenticated socket left open', { timeout: 16000 }, async (t) => {
  let active = true;
  const writes = [];
  const { join, game } = await fixture(t, {
    sessionFor: async () => active ? { id: 'revocation-fixture', name: 'Verified Driver' } : null,
    onStats: async (id, delta) => writes.push({ id, delta }),
  });
  const signed = await join();
  const closed = once(signed.socket, 'close');
  active = false;
  signed.send(frame(1, { fire: true }));
  const [code, reason] = await closed;
  assert.equal(code, 1008);
  assert.equal(reason.toString(), 'Session ended');
  assert.equal(game.status().humans, 0);
  assert.deepEqual(writes, []);
  const guest = await join();
  const snapshot = await guest.wait();
  assert.match(snapshot.players.find((p) => p.id === guest.welcome.id).name, /^Guest \d+$/);
});
