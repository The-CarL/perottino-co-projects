import { ARENA, SPAWN_PADS } from './terrain.mjs';
import { RULES, configSchema, validateConfig } from './config.mjs';
import { angleDelta, clamp, wrapAngle } from './geometry.mjs';
import { canOccupy, makeNavigation } from './navigation.mjs';
import { makeBotState, driveBot } from './bots.mjs';
import { moveHull } from './movement.mjs';
import { sweepShell } from './projectiles.mjs';

const BOT_NAMES = ['Switchback', 'Kiln', 'Spindle', 'Dustcap', 'Cinder', 'Anvil', 'Jackrail', 'Flint',
  'Copperhead', 'Drybolt', 'Grit', 'Sparks', 'Whistle', 'Rivet', 'Latch', 'Tinder'];
const NONE = aim => ({ dx: 0, dy: 0, aim, fire: false });
const HOLD_EPSILON = 1e-8;
const BOUNDS_STEP = 1 / 30;
const nav = makeNavigation(ARENA, RULES.hullRadius);
const spawnClearance = RULES.hullRadius + 5;
const fallbackPads = [];
for (let y = 55; y < ARENA.height - 45; y += 64) {
  for (let x = 55; x < ARENA.width - 45; x += 64) {
    if (canOccupy(ARENA, x, y, spawnClearance) && !ARENA.obstacles.some(rect =>
        x >= rect.x - spawnClearance && x <= rect.x + rect.w + spawnClearance &&
        y >= rect.y - spawnClearance && y <= rect.y + rect.h + spawnClearance)) fallbackPads.push({ x, y });
  }
}

function rng(seed) {
  let x = (seed >>> 0) || 0x6d2b79f5;
  return () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return (x >>> 0) / 4294967296;
  };
}

function turnToward(angle, desired, change) {
  return wrapAngle(angle + clamp(angleDelta(angle, desired), -change, change));
}

/** Private mutable engine. The public wire adapter supplies copied state. */
export function createWorld({ config: initial = {}, seed = Math.floor(Math.random() * 2 ** 32) } = {}) {
  const random = rng(seed);
  let config = validateConfig(initial);
  let time = 0;
  let tick = 0;
  let nextShellId = 1;
  let nextBotId = 1;
  let nextEventId = 1;
  const tanks = new Map();
  let shells = [];
  let events = [];

  function emit(type, fields) {
    events.push({ id: nextEventId++, type, tick, ...fields });
    if (events.length > 1024) events.shift();
  }

  function spawn(tank, emitSpawn = true) {
    const others = [...tanks.values()].filter(t => t !== tank && t.alive);
    let bestScore = -Infinity;
    let here = null;
    for (const p of SPAWN_PADS) consider(p);
    if (!here) for (const p of fallbackPads) consider(p);
    if (!here) return false;
    const graceMs = tank.bot ? RULES.botShieldMs : tank.life === 0 ? RULES.entryShieldMs : RULES.respawnShieldMs;
    const angle = Math.atan2(ARENA.height / 2 - here.y, ARENA.width / 2 - here.x);
    Object.assign(tank, {
      x: here.x, y: here.y, vx: 0, vy: 0, body: angle, aim: angle, alive: true,
      hp: config.maxHealth, shieldUntil: time + graceMs / 1000, respawnAt: 0, life: tank.life + 1,
      spawnPad: here,
      readyAt: time + (tank.bot ? 0.42 + random() * 0.28 : 0), intent: NONE(angle),
      brain: tank.bot ? makeBotState(random, time) : null,
    });
    if (emitSpawn) emit('respawn', { tank: tank.id, x: tank.x, y: tank.y });
    return true;

    function consider(p) {
      let nearest = Infinity;
      let exposed = 0;
      for (const other of others) {
        const d = Math.hypot(p.x - other.x, p.y - other.y);
        if (d < RULES.hullRadius * 2 + 9) return;
        nearest = Math.min(nearest, d);
        if (d < 510 && nav.clear(p.x, p.y, other.x, other.y, RULES.shellRadius)) exposed++;
      }
      const recent = !tank.bot && p === tank.spawnPad ? 120 : 0;
      const score = Math.min(nearest, 730) - 135 * exposed - recent + random() * 90;
      if (score > bestScore) {
        bestScore = score;
        here = p;
      }
    }
  }

  function addTank({ id, name, skin = 'bot', decals = 'none', bot = false }) {
    if (tanks.has(id)) return false;
    const tank = {
      id, name, skin, decals, bot, alive: false, hp: 0, respawnAt: time, brain: null, life: 0,
      x: ARENA.width / 2, y: ARENA.height / 2, vx: 0, vy: 0,
      body: 0, aim: 0, intent: NONE(0), shieldUntil: 0, readyAt: 0,
      kills: 0, deaths: 0, streak: 0, bestStreak: 0, shots: 0, hits: 0, damage: 0,
    };
    tanks.set(id, tank);
    spawn(tank, false);
    return true;
  }

  function removeTank(id) {
    const leaving = tanks.get(id);
    if (!leaving) return false;
    tanks.delete(id);
    shells = shells.filter(shell => shell.owner !== id);
    for (const t of tanks.values()) {
      if (t.brain?.target === leaving) {
        t.brain.target = null;
        t.brain.path = [];
        t.brain.nextThink = time;
      }
    }
    return true;
  }

  function syncBots() {
    const bots = [...tanks.values()].filter(t => t.bot);
    while (bots.length > config.botCount) removeTank(bots.pop().id);
    for (let i = bots.length; i < config.botCount; i++) {
      let id;
      do { id = `bot:${nextBotId++}`; } while (tanks.has(id));
      addTank({ id, name: BOT_NAMES[i], bot: true });
    }
  }

  function setConfig(patch) {
    const next = validateConfig(patch, config);
    if (next.maxHealth !== config.maxHealth) {
      for (const tank of tanks.values()) {
        if (tank.alive) tank.hp = clamp(Math.ceil(tank.hp * next.maxHealth / config.maxHealth), 1, next.maxHealth);
      }
    }
    config = next;
    syncBots();
    return { ...config };
  }

  function fire(tank) {
    tank.readyAt = time + config.fireCooldownMs / 1000;
    tank.shieldUntil = time;
    tank.shots++;
    const id = nextShellId++;
    shells.push({
      id, owner: tank.id, ownerLife: tank.life, x: tank.x, y: tank.y, angle: tank.aim,
      vx: Math.cos(tank.aim) * config.shellSpeed, vy: Math.sin(tank.aim) * config.shellSpeed,
      life: RULES.shellLifetime, damage: config.shellDamage,
    });
    emit('fire', { owner: tank.id, shot: id, x: tank.x, y: tank.y, angle: tank.aim });
  }

  function strike(tank, shell, impact) {
    const source = tanks.get(shell.owner);
    const { x, y } = impact;
    const fields = { target: tank.id, attacker: shell.owner, x, y };
    if (tank.shieldUntil > time) {
      emit('shield', fields);
      return;
    }
    const damage = Math.min(tank.hp, shell.damage);
    tank.hp -= damage;
    if (source) {
      source.hits++;
      source.damage += damage;
    }
    emit('damage', { ...fields, amount: damage });
    if (tank.hp) return;
    const streakEnded = tank.streak;
    Object.assign(tank, {
      alive: false, vx: 0, vy: 0, respawnAt: time + config.respawnMs / 1000,
      shieldUntil: 0, intent: NONE(tank.aim), streak: 0, deaths: tank.deaths + 1,
    });
    if (source) {
      source.kills++;
      // A projectile can finish after its shooter dies, but cannot extend that life’s streak.
      if (source.alive && source.life === shell.ownerLife) source.streak++;
      source.bestStreak = Math.max(source.bestStreak, source.streak);
    }
    emit('kill', { killer: shell.owner, victim: tank.id, x, y, streak: source?.streak ?? 0, streakEnded });
  }

  function substep(dt) {
    tick++;
    time += dt;
    const active = [...tanks.values()];
    for (const tank of active) if (!tank.alive && time + HOLD_EPSILON >= tank.respawnAt) spawn(tank);
    // Rotate priority so tanks meeting in a lane do not all yield to the earliest join.
    const start = tick % (active.length || 1);
    for (let i = 0; i < active.length; i++) {
      const tank = active[(i + start) % active.length];
      if (!tank.alive) continue;
      const intent = tank.bot
        ? driveBot(tank, active, time, nav, RULES, random, config)
        : tank.intent;
      const { dx, dy } = intent;
      if (dx !== 0 || dy !== 0) tank.body = turnToward(tank.body, Math.atan2(dy, dx), RULES.hullTurnSpeed * dt);
      tank.aim = tank.bot ? turnToward(tank.aim, intent.aim, RULES.turretSpeed * dt) : intent.aim;
      const { x, y } = tank;
      moveHull(tank, dx * config.tankSpeed * dt, dy * config.tankSpeed * dt,
        RULES.hullRadius, ARENA, active, (tick & 1) !== 0);
      tank.vx = (tank.x - x) / dt;
      tank.vy = (tank.y - y) / dt;
      tank.wantFire = intent.fire;
    }
    // Use all post-movement hull poses, not a mixture of pre- and post-move.
    for (const tank of active) {
      if (tank.alive && tank.wantFire && time + HOLD_EPSILON >= tank.readyAt) fire(tank);
    }
    const remaining = [];
    for (const shell of shells) {
      const impact = sweepShell(shell, Math.min(shell.life, dt), ARENA, active, RULES);
      if (impact.hit) {
        strike(impact.hit, shell, impact);
      } else if (impact.collided) {
        emit('impact', { owner: shell.owner, shot: shell.id, x: impact.x, y: impact.y });
      } else if (!impact.collided && shell.life > dt + HOLD_EPSILON) {
        Object.assign(shell, { x: impact.x, y: impact.y, life: shell.life - dt });
        remaining.push(shell);
      }
    }
    shells = remaining;
  }

  function step(seconds = BOUNDS_STEP) {
    if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 0.25) {
      throw new RangeError('A game step must be greater than zero and at most 0.25 seconds');
    }
    const count = Math.ceil(seconds / BOUNDS_STEP);
    const dt = seconds / count;
    for (let i = 0; i < count; i++) substep(dt);
  }

  function input(id, intent) {
    const tank = tanks.get(id);
    if (!tank || tank.bot || !tank.alive || !intent || typeof intent !== 'object') return false;
    const x = Number.isFinite(intent.dx) ? clamp(intent.dx, -1, 1) : 0;
    const y = Number.isFinite(intent.dy) ? clamp(intent.dy, -1, 1) : 0;
    const length = Math.max(1, Math.hypot(x, y));
    tank.intent = {
      dx: x / length, dy: y / length,
      aim: Number.isFinite(intent.aim) ? wrapAngle(intent.aim) : tank.aim,
      fire: intent.fire === true,
    };
    return true;
  }

  function drainEvents() {
    const result = events;
    events = [];
    return result;
  }

  syncBots();
  return {
    configSchema, validateConfig, setConfig, addTank, removeTank, input, step, drainEvents,
    get config() { return { ...config }; },
    get maxHealth() { return config.maxHealth; },
    get time() { return time; },
    get tick() { return tick; },
    get tanks() { return tanks; },
    get shells() { return shells; },
  };
}
