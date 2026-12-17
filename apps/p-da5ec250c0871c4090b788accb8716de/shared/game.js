// Arena coordinates are top-down: +x east (screen right), +y south (screen down).
// w/h are full planar dimensions, height is render-only elevation. A pad is not a collider.
const block = (id, x, y, w, h, type, height, accent, label) => ({ id, x, y, w, h, type, height, accent, label });
const pad = (id, x, y, type) => ({ id, x, y, type });
const start = (x, y, aim) => ({ x, y, aim });
const site = (id, x, y, angle, label, type) => ({ id, x, y, angle, label, type });
const lock = rows => Object.freeze(rows.map(Object.freeze));

export const MAP = Object.freeze({
  name: 'Sunwell Junction', width: 184, height: 132,
  obstacles: lock([
    // Deep cover on the rim; these footprints are shared by collision and art.
    block('north-relay',         116,  28, 22, 12, 'building', 7.2, '#f6ad58', 'Relay 04'),
    block('south-pump',           68, 104, 22, 12, 'building', 6.8, '#4fe2dc', 'Pump 07'),
    block('west-loading',         24,  52, 14, 10, 'building', 5.0, '#4fe2dc', 'Cargo W'),
    block('east-loading',        160,  80, 14, 10, 'building', 5.0, '#f6ad58', 'Cargo E'),
    block('north-tank',           46,  20, 12, 13, 'tank',     5.6, '#c8d9c3'),
    block('south-tank',          138, 112, 12, 13, 'tank',     5.6, '#d6cebe'),
    block('west-silo',            38,  96, 10, 10, 'tank',     6.2, '#77beb5'),
    block('east-silo',           146,  36, 10, 10, 'tank',     6.2, '#eab67c'),
    block('north-rimwall',        82,  11, 27,  3, 'wall',     2.6, '#e5ad79'),
    block('south-rimwall',       102, 121, 27,  3, 'wall',     2.6, '#e5ad79'),
    block('west-apron-wall',      14,  89,  3, 18, 'wall',     2.6, '#4fe2dc'),
    block('east-apron-wall',     170,  43,  3, 18, 'wall',     2.6, '#f6ad58'),
    // Two offset, low condenser islands split long sightlines without walling off the plaza.
    block('well-condenser-w',     82,  52, 13,  7, 'tank',     2.7, '#49d0bc', 'Coolant'),
    block('well-condenser-e',    102,  80, 13,  7, 'tank',     2.7, '#e2aa69', 'Coolant'),
    block('well-shield-w',        68,  63,  3, 11, 'wall',     2.3, '#58d2c6'),
    block('well-shield-e',       116,  69,  3, 11, 'wall',     2.3, '#f2ae70'),
    block('west-baffle',          43,  63, 15,  3, 'wall',     2.2, '#d8cc9a'),
    block('east-baffle',         141,  69, 15,  3, 'wall',     2.2, '#d6b18b'),
    block('north-catwalk',        86,  30, 10,  4, 'wall',     2.7, '#c8bd96'),
    block('south-catwalk',        98, 102, 10,  4, 'wall',     2.7, '#c8bd96'),
    // Low modular cover for jukes and short hops between lanes.
    block('cargo-w-a',            28,  34,  5,  4, 'crate',    2.0, '#589fa0'),
    block('cargo-w-b',            34,  36,  5,  3, 'crate',    1.6, '#4e8084'),
    block('cargo-e-a',           156,  98,  5,  4, 'crate',    2.0, '#c68959'),
    block('cargo-e-b',           150,  96,  5,  3, 'crate',    1.6, '#a77553'),
    block('cargo-n-a',            54,  44,  5,  6, 'crate',    2.0, '#ba9b6e'),
    block('cargo-n-b',            59,  40,  4,  4, 'crate',    1.6, '#c5ac82'),
    block('cargo-s-a',           130,  88,  5,  6, 'crate',    2.0, '#ba9b6e'),
    block('cargo-s-b',           125,  92,  4,  4, 'crate',    1.6, '#c5ac82'),
    block('well-crate-n',        111,  47,  6,  4, 'crate',    1.8, '#cabad3'),
    block('well-crate-s',         73,  85,  6,  4, 'crate',    1.8, '#abc9bc'),
    block('west-spur',            52,  82,  5,  5, 'crate',    2.1, '#6ca7ac'),
    block('east-spur',           132,  50,  5,  5, 'crate',    2.1, '#bda383'),
    block('north-gantry-base',   151,  17,  7,  4, 'crate',    2.0, '#b6aa8f'),
    block('south-gantry-base',    33, 115,  7,  4, 'crate',    2.0, '#a8aaa2'),
  ]),
  pickups: lock([
    pad('sunwell-flux', 92, 66, 'flux'),
    pad('west-repair', 31, 76, 'repair'),
    pad('east-repair', 153, 56, 'repair'),
    pad('north-repair', 97, 20, 'repair'),
    pad('south-repair', 87, 112, 'repair'),
  ]),
  landmarks: lock([
    site('sunwell', 92, 66, 0, 'SUNWELL JUNCTION', 'plaza'),
    site('cyan-gate', 8, 65, Math.PI / 2, 'GATE 07 / WEST', 'gate'),
    site('amber-gate', 176, 67, -Math.PI / 2, 'GATE 04 / EAST', 'gate'),
    site('north-ridge', 66, 15, 0, 'RIDGE LINE', 'road'),
    site('south-ridge', 118, 117, Math.PI, 'SERVICE LINE', 'road'),
  ]),
  // The opening spawns favor readable combat nearby, while later lives can fan out.
  entry: lock([
    start(65, 77, -0.28), start(119, 55, 2.86),
    start(62, 54, 0.38), start(122, 78, -2.76),
    start(94, 44, Math.PI / 2), start(90, 88, -Math.PI / 2),
    start(77, 71, -0.32), start(107, 61, 2.82),
  ]),
  spawns: lock([
    start(60, 69, 0), start(124, 63, Math.PI),
    start(94, 38, 1.57), start(90, 94, -1.57),
    start(53, 100, -0.75), start(131, 32, 2.39),
    start(39, 52, 0.18), start(145, 80, -2.96),
    start(29, 87, -0.31), start(155, 45, 2.83),
    start(56, 22, 0.86), start(128, 110, -2.28),
    start(18, 66, 0), start(166, 66, Math.PI),
    start(29, 18, 0.63), start(155, 114, -2.51),
  ]),
  junctions: lock([
    { x: 92, y: 66 }, { x: 62, y: 77 }, { x: 122, y: 55 },
    { x: 94, y: 45 }, { x: 90, y: 87 }, { x: 65, y: 33 }, { x: 119, y: 99 },
    { x: 45, y: 74 }, { x: 139, y: 58 }, { x: 57, y: 90 }, { x: 127, y: 42 },
  ]),
});

export const CONFIG_SPEC = Object.freeze(Object.fromEntries(Object.entries({
  botCount:        { min: 0,    max: 16,   step: 1,    label: 'Arena fill (including players)' },
  difficulty:      { min: 1,    max: 5,    step: 1,    label: 'Bot difficulty' },
  speed:           { min: 9,    max: 24,   step: 0.5,  label: 'Drive speed' },
  fireInterval:    { min: 350,  max: 1000, step: 10,   label: 'Orb cooldown (ms)' },
  projectileSpeed: { min: 26,   max: 75,   step: 1,    label: 'Orb speed' },
  damage:          { min: 16,   max: 60,   step: 1,    label: 'Orb damage' },
  respawnMs:       { min: 1400, max: 6000, step: 100,  label: 'Respawn delay (ms)' },
}).map(([key, value]) => [key, Object.freeze(value)])));

export const DEFAULT_CONFIG = Object.freeze({
  botCount: 10, difficulty: 2, speed: 16.5, fireInterval: 560,
  projectileSpeed: 50, damage: 34, respawnMs: 2600,
});

export const TANK_RADIUS = 1.55;
export const ORB_RADIUS = 0.43;
export const MAX_HP = 100;
export const MAX_STEP = 0.1;
export const PHYSICS = Object.freeze({
  boostMs: 7500, boostSpeed: 1.24, boostInterval: 0.7, spawnShieldMs: 2000,
  repairAmount: 46, repairRespawnMs: 9000, fluxRespawnMs: 13000, orbRange: 62,
});
export const clamp = (value, lo, hi) => Math.min(hi, Math.max(lo, value));
export const wrapAngle = a => Math.atan2(Math.sin(a), Math.cos(a));

// Inputs are directions/magnitude, not coordinates or client timestamps. Clamp before
// normalizing so arbitrarily large/invalid components can't propagate non-finite values.
export function normalizeInput(input, defaultAim = 0) {
  let x = Number.isFinite(input?.x) ? clamp(input.x, -1, 1) : 0;
  let y = Number.isFinite(input?.y) ? clamp(input.y, -1, 1) : 0;
  const length = Math.hypot(x, y);
  if (length > 1) { x /= length; y /= length; }
  return { x, y, aim: Number.isFinite(input?.aim) ? wrapAngle(input.aim) : defaultAim, fire: input?.fire === true };
}

export function sanitizeConfig(config = {}, defaults = DEFAULT_CONFIG) {
  const result = {};
  for (const [key, { min, max, step }] of Object.entries(CONFIG_SPEC)) {
    const value = Number.isFinite(config?.[key]) ? config[key] : defaults[key] ?? DEFAULT_CONFIG[key];
    result[key] = clamp(min + Math.round((clamp(value, min, max) - min) / step) * step, min, max);
  }
  return result;
}

export function canOccupy(x, y, radius = TANK_RADIUS) {
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < radius || y < radius || x > MAP.width - radius || y > MAP.height - radius) return false;
  for (const o of MAP.obstacles) {
    const dx = Math.abs(x - o.x) - o.w / 2;
    if (dx >= radius) continue;
    const dy = Math.abs(y - o.y) - o.h / 2;
    if (dy >= radius) continue;
    if (Math.max(0, dx) ** 2 + Math.max(0, dy) ** 2 < radius * radius) return false;
  }
  return true;
}

// Entry time in [0,1] for a segment vs a rectangle (optionally padded), or Infinity.
export function segmentBoxTime(x, y, dx, dy, box, pad = 0) {
  const left = box.x - box.w / 2 - pad, right = box.x + box.w / 2 + pad;
  const top = box.y - box.h / 2 - pad, bottom = box.y + box.h / 2 + pad;
  if (Math.max(x, x + dx) < left || Math.min(x, x + dx) > right
      || Math.max(y, y + dy) < top || Math.min(y, y + dy) > bottom) return Infinity;
  let a = 0, b = 1;
  if (dx !== 0) {
    const u = (left - x) / dx, v = (right - x) / dx;
    a = Math.max(a, Math.min(u, v)); b = Math.min(b, Math.max(u, v));
  }
  if (dy !== 0) {
    const u = (top - y) / dy, v = (bottom - y) / dy;
    a = Math.max(a, Math.min(u, v)); b = Math.min(b, Math.max(u, v));
  }
  return a <= b ? a : Infinity;
}

export function clearLine(x, y, endX, endY, pad = 0) {
  return !MAP.obstacles.some(o => segmentBoxTime(x, y, endX - x, endY - y, o, pad) !== Infinity);
}

// Shared predicted + authoritative chassis control: analog world-space tread movement, independent aim.
// Sub-steps and axis slides keep a tank from clipping a thin bulkhead or snagging when grazing it.
export function move(player, input, dt, config = DEFAULT_CONFIG) {
  input = normalizeInput(input, player.aim);
  player.aim = input.aim;
  if (player.respawn > 0 || !Number.isFinite(dt) || dt <= 0) return player;
  dt = Math.min(MAX_STEP, dt);
  if (Math.abs(input.x) + Math.abs(input.y) < 0.002) return player;
  const desired = Math.atan2(input.y, input.x);
  player.angle = wrapAngle(player.angle + clamp(wrapAngle(desired - player.angle), -13 * dt, 13 * dt));
  const speed = config.speed * (player.boost > 0 ? PHYSICS.boostSpeed : 1);
  const steps = Math.max(1, Math.ceil(speed * dt / 0.6));
  const dx = input.x * speed * dt / steps, dy = input.y * speed * dt / steps;
  for (let i = 0; i < steps; i++) {
    const x = clamp(player.x + dx, TANK_RADIUS, MAP.width - TANK_RADIUS);
    const y = clamp(player.y + dy, TANK_RADIUS, MAP.height - TANK_RADIUS);
    if (canOccupy(x, y)) { player.x = x; player.y = y; }
    else if (Math.abs(dx) >= Math.abs(dy)) {
      if (canOccupy(x, player.y)) player.x = x;
      if (canOccupy(player.x, y)) player.y = y;
    } else {
      if (canOccupy(player.x, y)) player.y = y;
      if (canOccupy(x, player.y)) player.x = x;
    }
  }
  return player;
}
