import { defaults, ranges } from '../config.mjs';
import { map as arena } from './arena.mjs';
import { circleFree, moveCircle, firstWall, firstCircle } from './geometry.mjs';
import { buildNavigation } from './navigation.mjs';
import { arrivalCandidates, botClearance, findArrival } from './arrival.mjs';

export const TICK_RATE = 30;
export const TICK_MS = 1000 / TICK_RATE;
export const TANK_RADIUS = 1.3;
export const STALE_INPUT_MS = 420;
const DT = 1 / TICK_RATE;
const SHOT_RADIUS = 0.19;
const SHOT_LIFETIME = 3000;
const SHIELD_MS = 1100;
const ARRIVAL_WINDOW_MS = 60000;
const IDLE_ARRIVAL_GRACE_MS = 12000;
const BOTS = [
  'Rivet', 'Cinder', 'Vesper', 'Switchback', 'Silt', 'Anvil', 'Glint', 'Rook',
  'Junction', 'Quarry', 'Volt', 'Rime', 'Sable', 'Dune', 'Forge', 'Flint',
  'Grit', 'Clutch', 'Weld', 'Beacon',
];
const SKINS = ['desert', 'carbon', 'cobalt', 'ember'];
const zero = Object.freeze({ mx: 0, my: 0, aim: 0, fire: false });
const quantize = (n) => Math.round(n * 1000) / 1000;
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const wrapAngle = (a) => Math.atan2(Math.sin(a), Math.cos(a));

export function gameConfig(input, previous = defaults) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return previous;
  const next = {};
  let changed = false;
  for (const [key, [min, max, integer]] of Object.entries(ranges)) {
    const value = Object.hasOwn(input, key) ? input[key] : defaults[key];
    next[key] = Number.isFinite(value) && value >= min && value <= max && (!integer || Number.isInteger(value))
      ? value : previous[key];
    changed ||= next[key] !== previous[key];
  }
  return changed ? Object.freeze(next) : previous;
}

export function parseInput(message) {
  if (!message || typeof message !== 'object' || Array.isArray(message)) return null;
  const { type, seq, mx, my, aim, fire } = message;
  if (type !== 'input' || !Number.isSafeInteger(seq) || seq < 1
    || !Number.isFinite(mx) || Math.abs(mx) > 1 || !Number.isFinite(my) || Math.abs(my) > 1
    || !Number.isFinite(aim) || Math.abs(aim) > Math.PI * 2 + 1e-6 || typeof fire !== 'boolean') return null;
  const scale = Math.max(1, Math.hypot(mx, my));
  return { seq, mx: mx / scale, my: my / scale, aim: wrapAngle(aim), fire };
}

function displayName(value, fallback) {
  if (typeof value !== 'string') return fallback;
  // Strip control/bidi formatting, while retaining ZWJ for ordinary names/emoji.
  const text = value.replace(/[\p{Cc}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, '').trim();
  return [...text].slice(0, 24).join('') || fallback;
}

export class Battlefield {
  constructor({ map = arena, config = defaults, random = Math.random, epoch = Date.now(), onDelta = () => {} } = {}) {
    this.map = map;
    this.random = random;
    this.epoch = epoch;
    this.onDelta = onDelta;
    this.tick = 0;
    this.combatKills = 0;
    this.time = 0;
    this.players = new Map();
    this.shots = [];
    this.events = [];
    this.idSerial = 0;
    this.config = defaults;
    this.botCount = 0;
    this.waypoint = buildNavigation(map, TANK_RADIUS);
    this.spawns = [];
    this.arrivalAnchors = new WeakMap();
    const columns = Math.max(2, Math.floor(map.width / 12));
    const rows = Math.max(2, Math.floor(map.height / 12));
    for (let j = 0; j < rows; j++) for (let i = 0; i < columns; i++) {
      const x = map.width * (i + 0.5) / columns;
      const y = map.height * (j + 0.5) / rows;
      if (circleFree(x, y, TANK_RADIUS + 0.65, map)) this.spawns.push({ x, y });
    }
    this.configure(config);
  }

  configure(input) {
    const next = gameConfig(input, this.config);
    if (next.maxHp !== this.config.maxHp) {
      for (const p of this.players.values()) {
        p.hp = p.alive ? Math.max(1, Math.round(p.hp * next.maxHp / this.config.maxHp)) : 0;
      }
    }
    this.config = next;
    while (this.botCount > next.botCount) this.remove(`b${this.botCount--}`);
    while (this.botCount < next.botCount) {
      const index = this.botCount++;
      this.add(`b${this.botCount}`, { name: BOTS[index], skin: SKINS[index % SKINS.length], bot: true });
    }
  }

  add(id, { name, skin, bot = false } = {}) {
    if (this.players.has(id)) return null;
    const player = {
      id, name: displayName(name, 'Guest'), skin: SKINS.includes(skin) ? skin : 'desert', bot,
      x: this.map.width / 2, y: this.map.height / 2, a: 0, aim: 0,
      vx: 0, vy: 0, hp: 0, alive: false, kills: 0, deaths: 0,
      respawnAt: this.time, shieldUntil: 0, nextFire: this.time,
      firstSpawnAt: -Infinity, arrivalPaired: false, arrivalGraceUntil: 0,
      input: zero, inputAt: -Infinity, ack: 0, playedTicks: 0,
      thinkAt: 0, goal: null, target: null, course: 0, strafe: 1,
    };
    this.players.set(id, player);
    if (!bot) {
      // Never carry quiet entry protection into a human-vs-human encounter.
      for (const other of this.players.values()) if (other !== player && !other.bot) this.endArrivalGrace(other);
    }
    this.spawn(player);
    return player;
  }

  remove(id) {
    if (!this.players.delete(id)) return false;
    this.shots = this.shots.filter((shot) => shot.owner !== id);
    return true;
  }

  input(id, input) {
    const p = this.players.get(id);
    if (!p || p.bot || input.seq <= (p.input.seq ?? 0)) return false;
    p.input = input;
    p.inputAt = this.time;
    return true;
  }

  event(kind, x, y, actor, target, a) {
    this.events.push({
      id: `e${(++this.idSerial).toString(36)}`, kind, x: quantize(x), y: quantize(y),
      actor: actor.id, name: actor.name,
      ...(target ? { target: target.id, targetName: target.name } : {}),
      ...(a !== undefined ? { a: quantize(a) } : {}),
    });
    if (this.events.length > 384) this.events.shift();
  }

  endArrivalGrace(p) {
    if (!p.arrivalGraceUntil) return;
    p.arrivalGraceUntil = 0;
    p.shieldUntil = Math.min(p.shieldUntil, p.firstSpawnAt + SHIELD_MS);
  }

  spawn(p) {
    const enemies = [...this.players.values()].filter((other) => other !== p && other.alive);
    const first = !p.bot && p.firstSpawnAt === -Infinity;
    const humans = first ? [...this.players.values()].filter((other) => other !== p && !other.bot) : [];
    const lone = humans.length === 1 ? humans[0] : null;
    const readyLone = lone?.alive && !lone.arrivalPaired && this.time - lone.firstSpawnAt <= ARRIVAL_WINDOW_MS;
    const bots = first && humans.length <= 1 ? enemies.filter((other) => other.bot) : [];
    let chosen = readyLone && botClearance(lone, bots, this.map)
      ? findArrival(arrivalCandidates(lone, this.map, TANK_RADIUS), bots, this.map, this.random) : null;
    const partner = chosen ? lone : null;
    let quietAnchor = false;
    if (!chosen) {
      let score = -Infinity, anchorScore = -Infinity, anchor;
      for (const point of this.spawns) {
        let nearest = Infinity;
        let exposed = 0;
        for (const other of enemies) {
          const d = dist(point, other);
          nearest = Math.min(nearest, d);
          if (d < 18 && firstWall(point.x, point.y, other.x, other.y, this.map) === Infinity) {
            exposed += 18 - d;
          }
        }
        if (nearest < TANK_RADIUS * 2 + 0.5) continue;
        // Avoid spawn traps, without placing new players miles from the action.
        const value = Math.min(nearest, p.bot ? 28 : 22) - exposed * 1.25 + this.random() * 8;
        if (value > score) { chosen = point; score = value; }
        // Give the first quiet entrant a little more breathing room instead
        // of treating every unoccupied point beyond 22 units as equally safe.
        const anchorValue = value + Math.min(nearest, 54) * 1.2;
        if (first && humans.length === 0 && anchorValue > anchorScore && botClearance(point, bots, this.map)) {
          let options = this.arrivalAnchors.get(point);
          if (!options) {
            options = arrivalCandidates(point, this.map, TANK_RADIUS);
            this.arrivalAnchors.set(point, options);
          }
          if (options.some((next) => botClearance(next, bots, this.map))) {
            anchor = point;
            anchorScore = anchorValue;
          }
        }
      }
      chosen = anchor ?? chosen;
      quietAnchor = Boolean(anchor) && bots.length > 0;
    }
    if (!chosen) { p.respawnAt = this.time + 500; return false; }
    if (first) p.firstSpawnAt = this.time;
    if (partner) {
      p.arrivalPaired = true;
      partner.arrivalPaired = true;
    }
    const heading = Math.atan2(this.map.height / 2 - chosen.y, this.map.width / 2 - chosen.x);
    p.x = chosen.x;
    p.y = chosen.y;
    p.a = p.aim = heading;
    p.vx = p.vy = 0;
    p.hp = this.config.maxHp;
    p.alive = true;
    p.respawnAt = 0;
    // Let the idle first human open a second device without being farmed by
    // ambient bots. Any movement/fire or another human arrival ends the grace.
    p.arrivalGraceUntil = quietAnchor ? this.time + IDLE_ARRIVAL_GRACE_MS : 0;
    p.shieldUntil = p.arrivalGraceUntil || this.time + SHIELD_MS;
    p.nextFire = this.time;
    p.thinkAt = this.time + this.random() * 260;
    p.goal = p.target = null;
    this.event('spawn', p.x, p.y, p, null, heading);
    return true;
  }

  botInput(p) {
    const difficulty = this.config.botDifficulty;
    if (this.time >= p.thinkAt) {
      p.thinkAt = this.time + 190 + 290 * (1 - difficulty) + this.random() * 230;
      let target = null;
      let score = Infinity;
      for (const other of this.players.values()) {
        if (other === p || !other.alive || other.arrivalGraceUntil > this.time) continue;
        const d = dist(p, other);
        const value = d + ((d < 35 && firstWall(p.x, p.y, other.x, other.y, this.map) === Infinity) ? -9 : 0)
          + (other.id === p.target ? -6 : 0) + this.random() * 10;
        if (value < score) { target = other; score = value; }
      }
      p.target = target?.id ?? null;
      p.goal = target ? this.waypoint(p, target) : (p.goal && dist(p, p.goal) > 1.4
        ? p.goal : this.spawns[Math.floor(this.random() * this.spawns.length)]);
      p.course = (this.random() - 0.5) * (0.09 + (1 - difficulty) * 0.51);
      if (this.random() < 0.17) p.strafe *= -1;
    }
    const target = this.players.get(p.target);
    const goal = p.goal || p;
    let angle = Math.atan2(goal.y - p.y, goal.x - p.x);
    let power = dist(goal, p) > 0.2 ? 0.69 + difficulty * 0.23 : 0;
    let aim = p.a;
    let fire = false;
    if (target?.alive) {
      const distance = dist(target, p);
      const visible = distance < 41 && firstWall(p.x, p.y, target.x, target.y, this.map, SHOT_RADIUS) === Infinity;
      if (visible) {
        const direction = Math.atan2(target.y - p.y, target.x - p.x);
        aim = wrapAngle(Math.atan2(target.y + target.vy * 0.16 * difficulty - p.y,
          target.x + target.vx * 0.16 * difficulty - p.x) + p.course);
        fire = distance < Math.min(20 + 16 * difficulty, this.config.projectileSpeed * 2.4)
          && this.time >= target.shieldUntil;
        if (distance < 7) { angle = direction + Math.PI * 0.85 * p.strafe; }
        else if (distance < 13 && this.random() < 0.985) { angle = direction + Math.PI / 2.5 * p.strafe; }
      }
    }
    let mx = Math.cos(angle) * power;
    let my = Math.sin(angle) * power;
    for (const other of this.players.values()) {
      if (other === p || !other.alive) continue;
      const dx = p.x - other.x;
      const dy = p.y - other.y;
      const distance = Math.hypot(dx, dy);
      if (distance > 0 && distance < 3.8) {
        const scale = (3.8 - distance) / (distance * 2.1);
        mx += dx * scale;
        my += dy * scale;
      }
    }
    const scale = Math.max(1, Math.hypot(mx, my));
    return { mx: mx / scale, my: my / scale, aim, fire };
  }

  move(p, controls) {
    const { mx, my } = controls;
    const x = p.x;
    const y = p.y;
    const dx = mx * this.config.speed * DT;
    const dy = my * this.config.speed * DT;
    if (dx || dy) {
      const collides = () => {
        for (const other of this.players.values()) {
          if (other === p || !other.alive) continue;
          if ((p.x - other.x) ** 2 + (p.y - other.y) ** 2 < (TANK_RADIUS * 2 - 1e-5) ** 2) return true;
        }
        return false;
      };
      moveCircle(p, dx, dy, TANK_RADIUS, this.map);
      if (collides()) {
        for (const [sx, sy] of [[dx, 0], [0, dy]]) {
          p.x = x; p.y = y;
          moveCircle(p, sx, sy, TANK_RADIUS, this.map);
          if (!collides() && (p.x !== x || p.y !== y)) break;
          p.x = x; p.y = y;
        }
      }
      const heading = Math.atan2(my, mx);
      const turn = wrapAngle(heading - p.a);
      p.a = wrapAngle(p.a + Math.max(-0.35, Math.min(0.35, turn)));
    }
    p.vx = (p.x - x) / DT;
    p.vy = (p.y - y) / DT;
    p.aim = controls.aim;
  }

  fire(p) {
    if (this.time + 0.001 < p.nextFire) return;
    p.nextFire = this.time + this.config.fireIntervalMs * (p.bot ? 1.74 - this.config.botDifficulty * 0.64 : 1);
    p.shieldUntil = 0;
    const a = p.aim;
    const ux = Math.cos(a);
    const uy = Math.sin(a);
    const reach = TANK_RADIUS + 0.28;
    const x = p.x + ux * reach;
    const y = p.y + uy * reach;
    const wall = firstWall(p.x, p.y, x, y, this.map, SHOT_RADIUS);
    this.event('fire', p.x + (x - p.x) * Math.min(1, wall), p.y + (y - p.y) * Math.min(1, wall), p, null, a);
    if (!p.bot) this.onDelta(p.id, 'shots');
    // Trace the muzzle segment on the first tick too: a tank at touch distance
    // is hittable, but a muzzle against cover cannot start a shot beyond a wall.
    this.shots.push({
      id: `s${(++this.idSerial).toString(36)}`, owner: p.id, x: p.x, y: p.y, a, ux, uy,
      damage: this.config.damage, speed: this.config.projectileSpeed,
      reach, until: this.time + SHOT_LIFETIME,
    });
  }

  advanceShots() {
    let surviving = 0;
    for (const shot of this.shots) {
      const p = this.players.get(shot.owner);
      if (!p || this.time >= shot.until) continue;
      const travel = shot.reach + shot.speed * DT;
      shot.reach = 0;
      const x = shot.x + shot.ux * travel;
      const y = shot.y + shot.uy * travel;
      const wall = firstWall(shot.x, shot.y, x, y, this.map, SHOT_RADIUS);
      let impact = wall;
      let target = null;
      for (const other of this.players.values()) {
        if (other.id === shot.owner || !other.alive) continue;
        const hit = firstCircle(shot.x, shot.y, x, y, other.x, other.y, TANK_RADIUS + SHOT_RADIUS);
        if (hit < impact) { impact = hit; target = other; }
      }
      if (target) {
        if (this.time >= target.shieldUntil) {
          target.hp = Math.max(0, target.hp - shot.damage);
          if (!p.bot) this.onDelta(p.id, 'hits');
          this.event('hit', shot.x + (x - shot.x) * impact, shot.y + (y - shot.y) * impact, p, target, shot.a);
          if (target.hp === 0) {
            target.alive = false;
            target.respawnAt = this.time + this.config.respawnMs;
            target.deaths++;
            target.vx = target.vy = 0;
            p.kills++;
            this.combatKills++;
            if (!p.bot) this.onDelta(p.id, 'kills');
            if (!target.bot) this.onDelta(target.id, 'deaths');
            this.event('explode', target.x, target.y, p, target, shot.a);
          }
        }
        continue;
      }
      if (wall !== Infinity) continue;
      shot.x = x;
      shot.y = y;
      this.shots[surviving++] = shot;
    }
    this.shots.length = surviving;
  }

  step() {
    this.time = ++this.tick * TICK_MS;
    const ordered = [...this.players.values()];
    // Rotate update priority on physical contact rather than favor earlier joins.
    for (let i = 0; i < ordered.length; i++) {
      const p = ordered[(i + this.tick) % ordered.length];
      if (!p.bot) {
        if (++p.playedTicks % TICK_RATE === 0) this.onDelta(p.id, 'seconds');
        p.ack = p.input.seq ?? 0;
      }
      if (!p.alive && this.time + 0.001 >= p.respawnAt) this.spawn(p);
      if (!p.alive) continue;
      const fresh = this.time - p.inputAt < STALE_INPUT_MS;
      const input = p.bot ? this.botInput(p) : fresh ? p.input : null;
      if (input) {
        if (p.arrivalGraceUntil && (input.mx || input.my || input.fire)) this.endArrivalGrace(p);
        this.move(p, input);
        if (input.fire) this.fire(p);
      } else {
        p.vx = p.vy = 0;
      }
    }
    this.advanceShots();
  }

  snapshot() {
    return {
      type: 'state', tick: this.tick, now: Math.floor(this.epoch + this.time),
      players: [...this.players.values()].map((p) => ({
        id: p.id, name: p.name, skin: p.skin, bot: p.bot,
        x: quantize(p.x), y: quantize(p.y), a: quantize(p.a), aim: quantize(p.aim),
        hp: p.hp, maxHp: this.config.maxHp, alive: p.alive, kills: p.kills, deaths: p.deaths,
        respawnAt: p.alive ? 0 : Math.ceil(this.epoch + p.respawnAt),
        shieldUntil: p.alive && this.time < p.shieldUntil ? Math.ceil(this.epoch + p.shieldUntil) : 0,
      })),
      shots: this.shots.map(({ id, owner, x, y, a }) => ({ id, owner, x: quantize(x), y: quantize(y), a: quantize(a) })),
      events: this.events.splice(0), config: this.config,
    };
  }
}
