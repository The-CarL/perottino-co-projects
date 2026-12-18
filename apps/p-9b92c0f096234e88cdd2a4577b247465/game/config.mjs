export const RULES = Object.freeze({
  hullRadius: 19,
  hullTurnSpeed: 13,
  turretSpeed: 14,
  shellRadius: 4,
  shellLifetime: 1.35,
  entryShieldMs: 3000,
  respawnShieldMs: 1750,
  botShieldMs: 1350,
});

const numeric = (min, max, step) => Object.freeze({ min, max, step });
const choice = (...options) => Object.freeze({ options: Object.freeze(options) });

export const configSchema = Object.freeze({
  botCount: numeric(0, 16, 1),
  botDifficulty: choice('easy', 'normal', 'hard'),
  tankSpeed: numeric(125, 300, 5),
  maxHealth: numeric(80, 160, 5),
  shellDamage: numeric(20, 50, 1),
  shellSpeed: numeric(520, 860, 10),
  fireCooldownMs: numeric(320, 1200, 10),
  respawnMs: numeric(1000, 8000, 100),
});

export const defaultConfig = Object.freeze({
  botCount: 6,
  botDifficulty: 'normal',
  tankSpeed: 215,
  maxHealth: 100,
  shellDamage: 34,
  shellSpeed: 690,
  fireCooldownMs: 580,
  respawnMs: 2100,
});

function configPart(value) {
  if (value === null || typeof value !== 'object' ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    throw new TypeError('Game config must be an object');
  }
  const result = {};
  for (const [key, v] of Object.entries(value)) {
    if (!Object.hasOwn(configSchema, key)) throw new TypeError(`Unknown game setting: ${key}`);
    const rule = configSchema[key];
    if (rule.options) {
      if (typeof v !== 'string') throw new TypeError(`${key} must be a string`);
      if (!rule.options.includes(v)) throw new RangeError(`${key} must be ${rule.options.join(', ')}`);
    } else {
      if (typeof v !== 'number') throw new TypeError(`${key} must be a number`);
      if (!Number.isFinite(v) || v < rule.min || v > rule.max || (v - rule.min) % rule.step !== 0) {
        throw new RangeError(`${key} must be from ${rule.min} to ${rule.max} in steps of ${rule.step}`);
      }
    }
    result[key] = v;
  }
  return result;
}

/** Build a new full config suitable for validating before an external write. */
export function validateConfig(patch, current = defaultConfig) {
  return { ...defaultConfig, ...configPart(current), ...configPart(patch) };
}
