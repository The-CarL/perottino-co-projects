import { createWorld } from './world.mjs';
import { ARENA } from './terrain.mjs';
import { RULES } from './config.mjs';

const MAX_PLAYERS = 48;
const DECALS = new Set(['none', 'chevron', 'star', 'stripes']);
const rounded = (n, scale) => Math.round(n * scale) / scale;
const world = Object.freeze({
  id: ARENA.id, name: ARENA.name, width: ARENA.width, height: ARENA.height,
  tankRadius: RULES.hullRadius, shotRadius: RULES.shellRadius,
  obstacles: Object.freeze(ARENA.obstacles.map(({ id, x, y, w, h, kind }) => Object.freeze({
    id, x: x + w / 2, y: y + h / 2, w, h, type: kind,
  }))),
});

function profileFields(profile) {
  const name = typeof profile?.name === 'string' ? profile.name.trim().slice(0, 40) : '';
  const skin = typeof profile?.skin === 'string' && /^[a-z0-9-]{1,32}$/.test(profile.skin) ? profile.skin : 'desert';
  const decals = DECALS.has(profile?.decals) ? profile.decals : 'none';
  return { name: name || 'Rookie', skin, decals };
}

/** Simulated time is advanced only by step(seconds). No timers, network, or storage. */
export function createArena(options = {}) {
  const sim = createWorld(options);

  function addPlayer(id, profile) {
    if (typeof id !== 'string' || !id.length || id.length > 128 || id.startsWith('bot:')) {
      throw new TypeError('Invalid player ID');
    }
    if (sim.tanks.has(id)) throw new RangeError('Player ID already in arena');
    if ([...sim.tanks.values()].filter(tank => !tank.bot).length >= MAX_PLAYERS) {
      throw new RangeError('Arena full');
    }
    sim.addTank({ id, ...profileFields(profile) });
  }

  function setProfile(id, profile) {
    const tank = sim.tanks.get(id);
    if (!tank || tank.bot) return false;
    Object.assign(tank, profileFields(profile));
    return true;
  }

  function input(id, control) {
    if (!control || typeof control !== 'object') return false;
    return sim.input(id, { dx: control.mx, dy: control.my, aim: control.aim, fire: control.fire });
  }

  function snapshot() {
    const { tick, time } = sim;
    return {
      tick,
      tanks: [...sim.tanks.values()].map(t => ({
        id: t.id, name: t.name, skin: t.skin, decals: t.decals, bot: t.bot,
        x: rounded(t.x, 100), y: rounded(t.y, 100), vx: rounded(t.vx, 10), vy: rounded(t.vy, 10),
        body: rounded(t.body, 10_000), aim: rounded(t.aim, 10_000),
        hp: t.hp, maxHp: sim.maxHealth, kills: t.kills, deaths: t.deaths, streak: t.streak,
        respawn: t.alive ? 0 : Math.max(0.001, rounded(t.respawnAt - time, 1000)),
        shield: t.alive ? Math.max(0, rounded(t.shieldUntil - time, 1000)) : 0,
      })),
      shots: sim.shells.map(s => ({
        id: s.id, x: rounded(s.x, 100), y: rounded(s.y, 100), angle: rounded(s.angle, 10_000), owner: s.owner,
      })),
    };
  }

  return {
    world,
    configSchema: sim.configSchema, validateConfig: sim.validateConfig,
    get config() { return sim.config; },
    configure: sim.setConfig,
    addPlayer, setProfile, input, snapshot,
    removePlayer: id => sim.tanks.get(id)?.bot ? false : sim.removeTank(id),
    step: sim.step, drainEvents: sim.drainEvents,
  };
}
