import {
  CONFIG_SPEC, MAP, MAX_HP, MAX_STEP, ORB_RADIUS, PHYSICS, TANK_RADIUS, canOccupy, clamp,
  clearLine, move, normalizeInput, sanitizeConfig, segmentBoxTime, wrapAngle,
} from '../shared/game.js';

const BOT_PROFILES = [
  ['Kelp Reactor', '#f28d55'], ['Flare Jack', '#f2595f'], ['Copper Kite', '#ffc34f'],
  ['Mica Bloom', '#bb83f4'], ['Rivet Fox', '#fc9771'], ['Tungsten', '#90d954'],
  ['Comet Silt', '#618cff'], ['Dust Moth', '#ed78b3'], ['Limewire', '#c2db65'],
  ['Cinderline', '#ee7749'], ['Beacon Wisp', '#baabfe'], ['Sunspoke', '#ffb36a'],
  ['Redshift', '#fc8597'], ['Haywire', '#b9ce5c'], ['Coal Ember', '#9baaee'], ['Quarry Arc', '#c5e1b4'],
];
const RELIEF_CALLSIGNS = [
  'Arc Mantis', 'Solar Lynx', 'Quartz Pike', 'Mica Swift', 'Spur Ghost', 'Volt Cricket',
  'Dawn Chime', 'Drift Quill', 'Acid Wren', 'Grit Streak', 'Jasper Ray', 'Flint Opal',
  'Heat Fin', 'Weld Lark', 'Tarn Hawk', 'Static Glen',
];
const ROTATE_BOT_AT = 10;
const CHECKPOINT_VERSION = 1;
const INPUT_TIMEOUT_MS = 750;
const PICKUP_RADIUS = 2.65;
const GRID_SIZE = 4;
const NAV_RADIUS = TANK_RADIUS + 0.27;
const RANGE = PHYSICS.orbRange;
const EPS = 1e-7;
const IDLE = { x: 0, y: 0, fire: false };
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const alive = p => p.respawnUntil === 0;
const remaining = (until, now) => Math.max(0, Math.ceil(until - now - EPS));
const inIntRange = (v, min, max) => Number.isSafeInteger(v) && v >= min && v <= max;
const botId = slot => `bot-${slot + 1}`;
function botProfile(slot, generation) {
  const relief = generation % 2;
  const cycle = Math.floor(generation / 2);
  const base = relief ? RELIEF_CALLSIGNS[slot] : BOT_PROFILES[slot][0];
  const suffix = cycle ? ` ${cycle + 1}` : '';
  return { name: base.slice(0, 16 - suffix.length) + suffix, color: BOT_PROFILES[(slot + relief * 5) % BOT_PROFILES.length][1] };
}

// A static, padded 8-neighbor grid. The same walls used by tank movement stop links;
// diagonals cannot cut through a solid corner. BFS runs only when a bot changes route.
class Navigation {
  constructor() {
    this.cols = Math.ceil(MAP.width / GRID_SIZE);
    this.rows = Math.ceil(MAP.height / GRID_SIZE);
    this.nodes = Array.from({ length: this.cols * this.rows }, (_, i) => {
      const x = (i % this.cols + 0.5) * GRID_SIZE;
      const y = (Math.floor(i / this.cols) + 0.5) * GRID_SIZE;
      return canOccupy(x, y, NAV_RADIUS) ? { x, y, links: [] } : null;
    });
    for (const [i, start] of this.nodes.entries()) {
      if (!start) continue;
      const row = Math.floor(i / this.cols), col = i % this.cols;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        if ((dx === 0 && dy === 0) || col + dx < 0 || col + dx >= this.cols || row + dy < 0 || row + dy >= this.rows) continue;
        const j = i + dx + dy * this.cols, target = this.nodes[j];
        if (target && clearLine(start.x, start.y, target.x, target.y, NAV_RADIUS)) start.links.push(j);
      }
    }
    this.parent = new Int16Array(this.nodes.length);
    this.queue = new Int16Array(this.nodes.length);
  }

  nearest(point) {
    const col = Math.floor(point.x / GRID_SIZE), row = Math.floor(point.y / GRID_SIZE);
    let index = -1, best = Infinity;
    for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) {
      if (col + dx < 0 || col + dx >= this.cols || row + dy < 0 || row + dy >= this.rows) continue;
      const i = col + dx + (row + dy) * this.cols, node = this.nodes[i];
      if (!node) continue;
      const d = distance(point, node);
      if (d < best && clearLine(point.x, point.y, node.x, node.y, TANK_RADIUS)) { index = i; best = d; }
    }
    return index;
  }

  path(from, to) {
    if (clearLine(from.x, from.y, to.x, to.y, NAV_RADIUS)) return [to];
    const start = this.nearest(from), end = this.nearest(to);
    if (start < 0 || end < 0) return [];
    this.parent.fill(-1);
    this.parent[start] = start;
    this.queue[0] = start;
    let head = 0, tail = 1;
    while (head < tail && this.parent[end] === -1) {
      const i = this.queue[head++];
      for (const j of this.nodes[i].links) if (this.parent[j] === -1) {
        this.parent[j] = i;
        this.queue[tail++] = j;
      }
    }
    if (this.parent[end] === -1) return [];
    const reversed = [to];
    for (let j = end;; j = this.parent[j]) {
      reversed.push(this.nodes[j]);
      if (j === start) break;
    }
    return reversed.reverse();
  }
}

// Solve swept segment/circle entry. This keeps high-speed orbs from ghosting through a tank.
function segmentCircleTime(x, y, dx, dy, cx, cy, radius) {
  const rx = x - cx, ry = y - cy;
  const c = rx * rx + ry * ry - radius * radius;
  if (c <= 0) return 0;
  const a = dx * dx + dy * dy, b = rx * dx + ry * dy;
  const disc = b * b - a * c;
  if (a === 0 || b >= 0 || disc < 0) return Infinity;
  const t = (-b - Math.sqrt(disc)) / a;
  return t >= 0 && t <= 1 ? t : Infinity;
}

function segmentEdgeTime(x, y, dx, dy) {
  let t = Infinity;
  if (dx < 0) t = Math.min(t, (ORB_RADIUS - x) / dx);
  if (dx > 0) t = Math.min(t, (MAP.width - ORB_RADIUS - x) / dx);
  if (dy < 0) t = Math.min(t, (ORB_RADIUS - y) / dy);
  if (dy > 0) t = Math.min(t, (MAP.height - ORB_RADIUS - y) / dy);
  return t >= 0 && t <= 1 ? t : Infinity;
}

export class World {
  constructor(config, { random = Math.random } = {}) {
    this.random = random;
    this.config = sanitizeConfig(config);
    this.time = 0;
    this.players = new Map();
    this.shots = [];
    this.pickups = MAP.pickups.map(pad => ({ ...pad, readyAt: 0 }));
    this.events = [];
    this.nextShot = 0;
    this.nav = new Navigation();
    this.fillBots();
  }

  add(id, profile = {}) {
    if (typeof id !== 'string' || !id || id.startsWith('bot-')) return undefined;
    const actor = this.players.get(id);
    if (actor) {
      actor.name = profile.name ?? actor.name;
      actor.color = profile.color ?? actor.color;
      return actor;
    }
    this.fillBots(1); // Make the slot before picking a spawn.
    const p = this.makePlayer(id, profile);
    return p;
  }

  remove(id) {
    const p = this.players.get(id);
    if (!p || p.bot) return false;
    this.deletePlayer(id);
    this.fillBots();
    return true;
  }

  input(id, input) {
    const p = this.players.get(id);
    if (!p || p.bot) return;
    p.controls = normalizeInput(input, p.aim);
    p.inputAt = this.time;
  }

  configure(config) {
    this.config = sanitizeConfig(config, this.config);
    this.fillBots();
    return { ...this.config };
  }

  makePlayer(id, { name = 'Guest', color = '#27dffa' }, slot = null, restored = null) {
    const bot = slot !== null;
    const p = {
      id, name, color, bot, x: 92, y: 66, angle: 0, aim: 0, hp: MAX_HP, maxHp: MAX_HP,
      kills: 0, deaths: 0, streak: 0, bestStreak: 0, respawn: 0, shield: 0, boost: 0,
      respawnUntil: 0, shieldUntil: 0, boostUntil: 0, shotAt: 0,
      controls: IDLE, inputAt: -Infinity,
    };
    if (bot) {
      p.slot = slot;
      p.generation = restored?.generation ?? 0;
      p.brain = { side: this.random() < 0.5 ? -1 : 1, nextThink: 0, nextSide: 0, path: [], roam: null };
    }
    if (restored) {
      const { x, y, angle, aim, hp, kills, deaths, streak, bestStreak, respawn, shield, boost, cooldown } = restored;
      Object.assign(p, {
        x, y, angle: wrapAngle(angle), aim: wrapAngle(aim), hp, kills, deaths, streak, bestStreak, respawn, shield, boost,
        respawnUntil: respawn ? this.time + respawn : 0,
        shieldUntil: shield ? this.time + shield : 0,
        boostUntil: boost ? this.time + boost : 0,
        shotAt: this.time + cooldown,
      });
    } else this.spawn(p, true);
    this.players.set(id, p);
    return p;
  }

  chooseSpawn(p, first) {
    const others = [...this.players.values()].filter(other => other !== p && alive(other));
    // A fresh human gets the action-facing intro lanes if there is room. Respawns prefer
    // cover and clearance; a nearby opponent is not the sole criterion.
    const entries = first && !p.bot ? MAP.entry : [];
    const openEntries = entries.filter(s => others.every(o => distance(s, o) >= (o.bot ? 7 : 12)));
    const candidates = openEntries.length ? openEntries : MAP.spawns;
    let chosen = null, best = -Infinity;
    for (const s of candidates) {
      const nearest = others.reduce((min, o) => Math.min(min, distance(s, o)), Infinity);
      let score = Math.min(40, nearest) + this.random() * 2.5;
      if (nearest < 5) score -= 100;
      if (openEntries.length) {
        if (nearest === Infinity) return s;
        // An opponent just outside ramming distance, actually in view, is a much
        // better first frame than the closest opponent entirely behind a condenser.
        score = 26 - Math.abs(17 - nearest) + this.random() * 2;
        for (const o of others) {
          const gap = distance(o, s);
          if (!o.bot && gap < 22) score -= (22 - gap) * 1.4;
          if (o.bot && gap < 31 && clearLine(s.x, s.y, o.x, o.y, ORB_RADIUS)) score += 3 + (31 - gap) * 0.25;
        }
      } else {
        for (const o of others) {
          const gap = distance(o, s);
          if (gap < 29 && clearLine(s.x, s.y, o.x, o.y, ORB_RADIUS)) score -= (29 - gap) * 0.48;
        }
        // Opening bots seed different approaches but avoid creating a distant empty ring.
        score -= distance(s, { x: 92, y: 66 }) * (first && p.bot ? 0.29 : 0.08);
      }
      if (score > best) { best = score; chosen = s; }
    }
    if (others.some(o => distance(chosen, o) < 6)) {
      // At capacity (or with a deliberately camped lane) every authored spawn
      // can be occupied. Fall back to a clear grid position instead of stacking.
      let spare = null, spareScore = -Infinity;
      for (let i = 0; i < this.nav.nodes.length; i += 2) {
        const s = this.nav.nodes[i];
        if (!s || s.x < 8 || s.y < 8 || s.x > MAP.width - 8 || s.y > MAP.height - 8) continue;
        const nearest = others.reduce((min, o) => Math.min(min, distance(s, o)), Infinity);
        if (nearest < 8) continue;
        const score = Math.min(34, nearest) - Math.hypot(s.x - 92, s.y - 66) * 0.13;
        if (score > spareScore) { spareScore = score; spare = s; }
      }
      if (spare) return { x: spare.x, y: spare.y, aim: Math.atan2(66 - spare.y, 92 - spare.x) };
    }
    return chosen;
  }

  spawn(p, first) {
    if (p.bot && !first && p.kills >= ROTATE_BOT_AT) {
      p.generation++;
      Object.assign(p, botProfile(p.slot, p.generation), { kills: 0, deaths: 0, streak: 0, bestStreak: 0 });
      this.shots = this.shots.filter(s => s.owner !== p.id);
    }
    const spot = this.chooseSpawn(p, first);
    Object.assign(p, {
      x: spot.x, y: spot.y, angle: spot.aim, aim: spot.aim, hp: MAX_HP,
      respawn: 0, respawnUntil: 0, boost: 0, boostUntil: 0,
      shield: PHYSICS.spawnShieldMs, shieldUntil: this.time + PHYSICS.spawnShieldMs,
      // Preserve held human controls through respawn, but not through a dropped connection.
      shotAt: p.bot ? this.time + 300 + this.random() * 650 : this.time,
    });
    if (p.brain) Object.assign(p.brain, { nextThink: 0, target: null, lastSeen: null, lock: 0, path: [], roam: null, destination: null });
    this.emit({ type: 'spawn', id: p.id, x: p.x, y: p.y, color: p.color });
  }

  deletePlayer(id) {
    this.players.delete(id);
    this.shots = this.shots.filter(s => s.owner !== id);
    this.events = this.events.filter(e => e.type !== 'spawn' || e.id !== id);
  }

  fillBots(incoming = 0) {
    const bots = [...this.players.values()].filter(p => p.bot);
    const humans = this.players.size - bots.length;
    const count = Math.max(0, this.config.botCount - humans - incoming);
    while (bots.length > count) this.deletePlayer(bots.pop().id);
    for (let i = 0; i < BOT_PROFILES.length && bots.length < count; i++) {
      const id = botId(i);
      if (this.players.has(id)) continue;
      bots.push(this.makePlayer(id, botProfile(i, 0), i));
    }
  }

  emit(event) {
    // Snapshot drains every two ticks in production. Bound event memory even when run headless.
    if (this.events.length >= 256) this.events.shift();
    this.events.push(event);
  }

  routeBot(p, goal) {
    const b = p.brain;
    if (!b.destination || distance(b.destination, goal) > 5 || this.time >= b.nextRoute) {
      b.path = this.nav.path(p, goal);
      b.destination = { x: goal.x, y: goal.y };
      b.nextRoute = this.time + (b.path.length ? 700 : 280);
    }
  }

  followRoute(p) {
    const b = p.brain;
    if (!b.path.length) return { x: 0, y: 0 };
    for (let i = b.path.length - 1; i > 0; i--) {
      const point = b.path[i];
      if (clearLine(p.x, p.y, point.x, point.y, NAV_RADIUS)) { b.path.splice(0, i); break; }
    }
    while (b.path.length && distance(p, b.path[0]) < 0.95) b.path.shift();
    return b.path.length ? { x: b.path[0].x - p.x, y: b.path[0].y - p.y } : { x: 0, y: 0 };
  }

  botControls(p, dt, actors) {
    const b = p.brain, d = this.config.difficulty;
    if (this.time >= b.nextThink) {
      b.nextThink = this.time + 150 + this.random() * 135;
      let target = null, best = Infinity;
      for (const o of actors) {
        if (o === p || !alive(o) || o.shield > 0) continue;
        const gap = distance(p, o);
        if (gap > 52 || gap > best + 16 || !clearLine(p.x, p.y, o.x, o.y, ORB_RADIUS)) continue;
        const score = gap + (o.bot ? 0 : 1.2) - (o === b.target ? 8 : 0);
        if (score < best) { target = o; best = score; }
      }
      if (target && target !== b.target) {
        b.lock = this.time + 465 - 62 * d + 200 * this.random();
        b.error = (this.random() - 0.5) * (0.32 - d * 0.046);
      }
      b.target = target;
      if (target) {
        b.lastSeen = { x: target.x, y: target.y };
        b.seenAt = this.time;
      }
      b.repair = p.hp <= (d >= 3 ? 62 : 42)
        ? this.pickups.filter(a => a.type === 'repair' && a.readyAt <= this.time && distance(a, p) < 28)
          .sort((a, c) => distance(a, p) - distance(c, p))[0]
        : null;
      if (this.time >= b.nextSide) {
        if (this.random() < 0.72) b.side *= -1;
        b.nextSide = this.time + 1050 + this.random() * 1650;
      }
    }
    let v = { x: 0, y: 0 };
    let aim = p.aim, fire = false;
    const target = b.target;
    const gap = target ? distance(p, target) : Infinity;
    const visible = target && alive(target) && target.shield <= 0 && gap <= 55 && clearLine(p.x, p.y, target.x, target.y, ORB_RADIUS);
    if (visible) {
      const dx = target.x - p.x, dy = target.y - p.y;
      const norm = Math.max(0.01, gap);
      // Strafe across the current line of fire, close if too far, peel off up close.
      const radial = clamp((gap - (19 + (d - 2) * 1.3)) / 10, -1.1, 1.65);
      v = { x: (radial * dx - b.side * dy) / norm, y: (radial * dy + b.side * dx) / norm };
      const lead = Math.min(0.85, gap / this.config.projectileSpeed) * (0.05 + 0.13 * d);
      const desired = wrapAngle(Math.atan2(dy + (target.stepVy || 0) * lead, dx + (target.stepVx || 0) * lead)
        + b.error + Math.sin(this.time * 0.003 + p.x) * (0.075 - d * 0.01));
      aim = wrapAngle(p.aim + clamp(wrapAngle(desired - p.aim), -4.5 * dt, 4.5 * dt));
      fire = this.time >= b.lock && gap <= 44 + d * 1.4 && Math.abs(wrapAngle(desired - aim)) < 0.065;
    }
    if (b.repair?.readyAt <= this.time && p.hp < 80) {
      this.routeBot(p, b.repair);
      v = this.followRoute(p);
    } else if (!visible) {
      if (!b.roam || distance(p, b.roam) < 3 || this.time > b.roamUntil) {
        // Prefer the central approaches. Occasionally tour the rim, then cycle back in.
        const choices = this.random() < 0.86 ? MAP.junctions : MAP.spawns;
        const i = Math.floor(this.random() * choices.length);
        b.roam = distance(p, choices[i]) < 12 ? choices[(i + 3) % choices.length] : choices[i];
        b.roamUntil = this.time + 3800 + 2600 * this.random();
      }
      const chase = b.lastSeen && this.time - b.seenAt < 1800 && distance(p, b.lastSeen) > 4;
      this.routeBot(p, chase ? b.lastSeen : b.roam);
      v = this.followRoute(p);
      if (Math.hypot(v.x, v.y) > 0.05) aim = wrapAngle(p.aim + clamp(wrapAngle(Math.atan2(v.y, v.x) - p.aim), -3 * dt, 3 * dt));
    }
    return { ...this.steerBot(p, v, actors), aim, fire };
  }

  steerBot(p, v, actors) {
    const mag = Math.hypot(v.x, v.y);
    if (mag < 0.05) return { x: 0, y: 0 };
    const dir = Math.atan2(v.y, v.x);
    let best = -Infinity, angle = dir;
    // A short lookahead steers around walls and other competitors without constant bumps.
    for (const offset of [0, 0.56, -0.56, 1.08, -1.08, 1.62, -1.62, Math.PI]) {
      const a = dir + offset;
      let score = Math.cos(offset) * 1.8;
      const nx = Math.cos(a), ny = Math.sin(a);
      if (!canOccupy(p.x + nx * 0.85, p.y + ny * 0.85)) continue;
      if (!canOccupy(p.x + nx * 2.45, p.y + ny * 2.45, TANK_RADIUS + 0.08)) score -= 2.2;
      for (const other of actors) {
        if (other === p || !alive(other)) continue;
        const d = Math.hypot(other.x - p.x - 2.4 * nx, other.y - p.y - 2.4 * ny);
        if (d < 3.1) score -= (3.1 - d) * 1.35;
      }
      if (score > best) { best = score; angle = a; }
    }
    if (best === -Infinity) return { x: 0, y: 0 };
    const pace = Math.min(1, mag) * (0.83 + this.config.difficulty * 0.028);
    return { x: Math.cos(angle) * pace, y: Math.sin(angle) * pace };
  }

  separate(actors) {
    // Soft mutual clearance avoids a hard deadlock in tight passages. Static obstacles win.
    for (let i = 0; i < actors.length; i++) for (let j = i + 1; j < actors.length; j++) {
      const a = actors[i], b = actors[j];
      if (!alive(a) || !alive(b)) continue;
      const dx = a.x - b.x, dy = a.y - b.y, gap = Math.hypot(dx, dy);
      if (gap >= TANK_RADIUS * 2) continue;
      const ax = gap > EPS ? dx / gap : 1, ay = gap > EPS ? dy / gap : 0;
      const push = Math.min(0.6, (TANK_RADIUS * 2 - gap) / 2);
      const aFree = canOccupy(a.x + ax * push, a.y + ay * push);
      const bFree = canOccupy(b.x - ax * push, b.y - ay * push);
      if (aFree) { a.x += ax * push; a.y += ay * push; }
      if (bFree) { b.x -= ax * push; b.y -= ay * push; }
    }
  }

  fire(p) {
    if (p.shield > 0) {
      p.shieldUntil = 0;
      p.shield = 0;
    }
    const d = this.config.difficulty;
    const interval = p.bot ? (1.55 - 0.115 * d) + this.random() * (0.98 - 0.13 * d) : 1;
    p.shotAt = this.time + this.config.fireInterval * interval * (p.boost > 0 ? PHYSICS.boostInterval : 1);
    const vx = Math.cos(p.aim), vy = Math.sin(p.aim);
    const x = clamp(p.x + 1.7 * vx, ORB_RADIUS, MAP.width - ORB_RADIUS);
    const y = clamp(p.y + 1.7 * vy, ORB_RADIUS, MAP.height - ORB_RADIUS);
    const shot = {
      id: `orb-${++this.nextShot}`, owner: p.id, color: p.color, x: p.x, y: p.y, angle: p.aim,
      vx, vy, muzzle: Math.hypot(x - p.x, y - p.y), range: RANGE, speed: this.config.projectileSpeed,
      damage: p.bot ? Math.round(this.config.damage * (0.55 + d * 0.075)) : this.config.damage,
    };
    this.emit({ type: 'shot', id: p.id, x, y, angle: p.aim, color: p.color });
    this.shots.push(shot);
  }

  hit(target, shot, x, y) {
    const owner = this.players.get(shot.owner);
    target.hp = Math.max(0, target.hp - shot.damage);
    this.emit({ type: 'hit', id: target.id, owner: shot.owner, x, y, angle: shot.angle, color: shot.color });
    if (target.hp > 0) return;
    target.deaths++;
    target.streak = 0;
    target.shieldUntil = 0;
    target.shield = 0;
    target.boostUntil = 0;
    target.boost = 0;
    target.respawnUntil = this.time + this.config.respawnMs;
    target.respawn = this.config.respawnMs;
    if (owner) {
      owner.kills++;
      if (alive(owner)) owner.streak++;
      owner.bestStreak = Math.max(owner.bestStreak, owner.streak);
    }
    this.emit({ type: 'kill', killer: shot.owner, victim: target.id, x: target.x, y: target.y, streak: owner?.streak ?? 0, color: target.color });
  }

  advanceOrbs(actors, dt) {
    const survivors = [];
    for (const s of this.shots) {
      const distance = Math.min(s.range, s.speed * dt + s.muzzle);
      s.muzzle = 0;
      const dx = s.vx * distance, dy = s.vy * distance;
      let t = segmentEdgeTime(s.x, s.y, dx, dy);
      for (const o of MAP.obstacles) t = Math.min(t, segmentBoxTime(s.x, s.y, dx, dy, o, ORB_RADIUS));
      let target = null;
      for (const p of actors) {
        if (!alive(p) || p.id === s.owner) continue;
        const impact = segmentCircleTime(s.x, s.y, dx, dy, p.x, p.y, TANK_RADIUS + ORB_RADIUS);
        if (impact < t) { t = impact; target = p; }
      }
      if (t !== Infinity) {
        const x = s.x + t * dx, y = s.y + t * dy;
        if (target && target.shield <= 0) this.hit(target, s, x, y);
        else this.emit({ type: 'impact', id: s.id, x, y, color: s.color, shield: !!target });
      } else {
        s.x += dx; s.y += dy; s.range -= distance;
        if (s.range > EPS) survivors.push(s);
      }
    }
    this.shots = survivors;
  }

  collectPickups(actors) {
    for (const pad of this.pickups) {
      if (pad.readyAt > this.time) continue;
      let closest = PICKUP_RADIUS, p = null;
      for (const a of actors) {
        if (!alive(a) || (pad.type === 'repair' ? a.hp >= MAX_HP : a.boost > PHYSICS.boostMs / 2)) continue;
        const gap = distance(a, pad);
        if (gap < closest) { closest = gap; p = a; }
      }
      if (!p) continue;
      if (pad.type === 'repair') {
        p.hp = Math.min(MAX_HP, p.hp + PHYSICS.repairAmount);
        pad.readyAt = this.time + PHYSICS.repairRespawnMs;
      } else {
        p.boost = PHYSICS.boostMs;
        p.boostUntil = this.time + PHYSICS.boostMs;
        pad.readyAt = this.time + PHYSICS.fluxRespawnMs;
      }
      this.emit({ type: 'pickup', id: p.id, kind: pad.type, x: pad.x, y: pad.y, color: p.color });
    }
  }

  step(dt) {
    if (!Number.isFinite(dt) || dt <= 0) return;
    dt = Math.min(MAX_STEP, dt);
    this.time += dt * 1000;
    const actors = [...this.players.values()];
    for (const p of actors) {
      if (!alive(p) && p.respawnUntil <= this.time + EPS) this.spawn(p, false);
      p.respawn = remaining(p.respawnUntil, this.time);
      p.shield = remaining(p.shieldUntil, this.time);
      p.boost = remaining(p.boostUntil, this.time);
    }
    const commands = new Map();
    for (const p of actors) {
      if (!alive(p)) continue;
      commands.set(p, p.bot ? this.botControls(p, dt, actors) : (this.time - p.inputAt <= INPUT_TIMEOUT_MS ? p.controls : IDLE));
    }
    for (const [p, command] of commands) {
      const x = p.x, y = p.y;
      move(p, command, dt, this.config);
      p.stepVx = (p.x - x) / dt;
      p.stepVy = (p.y - y) / dt;
    }
    this.separate(actors);
    this.collectPickups(actors);
    for (const [p, command] of commands) if (command.fire && this.time + EPS >= p.shotAt) this.fire(p);
    this.advanceOrbs(actors, dt);
  }

  snapshot() {
    const events = this.events;
    this.events = [];
    return {
      time: Math.round(this.time),
      players: [...this.players.values()].map(({
        id, name, color, bot, x, y, angle, aim, hp, maxHp, kills, deaths, streak, bestStreak, respawn, shield, boost,
      }) => ({ id, name, color, bot, x, y, angle, aim, hp, maxHp, kills, deaths, streak, bestStreak, respawn, shield, boost })),
      shots: this.shots.map(({ id, x, y, owner, angle, color }) => ({ id, x, y, owner, angle, color })),
      pickups: this.pickups.filter(p => p.readyAt <= this.time).map(({ id, x, y, type }) => ({ id, x, y, type })),
      events,
    };
  }

  // Preserve enough world state for a replaced single task to continue the arena,
  // not a live session. Deadlines are relative to the paused simulation clock.
  checkpoint() {
    return {
      v: CHECKPOINT_VERSION,
      time: Math.round(this.time),
      bots: [...this.players.values()].filter(p => p.bot).map(p => {
        const { slot, generation, x, y, angle, aim, hp, kills, deaths, streak, bestStreak } = p;
        return {
          slot, generation, x, y, angle, aim, hp, kills, deaths, streak, bestStreak,
          respawn: remaining(p.respawnUntil, this.time), shield: remaining(p.shieldUntil, this.time),
          boost: remaining(p.boostUntil, this.time), cooldown: remaining(p.shotAt, this.time),
        };
      }),
      pickups: this.pickups.map(p => ({ id: p.id, readyIn: remaining(p.readyAt, this.time) })),
    };
  }

  restore(saved) {
    if (saved?.v !== CHECKPOINT_VERSION || !inIntRange(saved.time, 0, Number.MAX_SAFE_INTEGER / 2)
        || !Array.isArray(saved.bots) || saved.bots.length > BOT_PROFILES.length
        || !Array.isArray(saved.pickups) || saved.pickups.length > MAP.pickups.length
        || [...this.players.values()].some(p => !p.bot)) return false;

    this.time = saved.time;
    this.players.clear();
    this.shots = [];
    this.events = [];
    for (const b of saved.bots) {
      if (!b || !inIntRange(b.slot, 0, this.config.botCount - 1) || !inIntRange(b.generation, 0, 1_000_000)
          || !canOccupy(b.x, b.y) || !Number.isFinite(b.aim) || !Number.isFinite(b.angle)
          || !inIntRange(b.kills, 0, 1_000_000) || !inIntRange(b.deaths, 0, 1_000_000)
          || !inIntRange(b.bestStreak, 0, b.kills) || !inIntRange(b.streak, 0, b.bestStreak)
          || !inIntRange(b.respawn, 0, CONFIG_SPEC.respawnMs.max)
          || !inIntRange(b.hp, b.respawn ? 0 : 1, b.respawn ? 0 : MAX_HP)
          || !inIntRange(b.shield, 0, b.respawn ? 0 : PHYSICS.spawnShieldMs)
          || !inIntRange(b.boost, 0, b.respawn ? 0 : PHYSICS.boostMs)
          || !inIntRange(b.cooldown, 0, 3000)) continue;
      const id = botId(b.slot);
      if (!this.players.has(id)) this.makePlayer(id, botProfile(b.slot, b.generation), b.slot, b);
    }
    for (const pad of this.pickups) {
      const src = saved.pickups.find(p => p?.id === pad.id);
      const max = pad.type === 'repair' ? PHYSICS.repairRespawnMs : PHYSICS.fluxRespawnMs;
      pad.readyAt = src && inIntRange(src.readyIn, 0, max) ? this.time + src.readyIn : 0;
    }
    this.fillBots(); // Reconcile active config and slots left by disconnected humans.
    this.events = []; // Restore isn't a burst of fresh spawns for clients.
    return true;
  }
}
