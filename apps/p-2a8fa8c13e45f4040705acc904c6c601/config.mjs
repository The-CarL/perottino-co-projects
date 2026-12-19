export const defaults = Object.freeze({
  botCount: 8, botDifficulty: 0.60, speed: 10, projectileSpeed: 34,
  damage: 26, fireIntervalMs: 570, respawnMs: 3000, maxHp: 100,
});
export const ranges = Object.freeze({
  botCount: [0, 20, true], botDifficulty: [0.1, 1], speed: [4, 18],
  projectileSpeed: [16, 65], damage: [8, 75, true], fireIntervalMs: [250, 2000, true],
  respawnMs: [1200, 12000, true], maxHp: [50, 250, true],
});
export function validateConfig(input) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) throw new TypeError('Expected game settings object');
  const result = {};
  for (const [key, value] of Object.entries(input)) {
    if (!Object.hasOwn(ranges, key)) throw new RangeError(`Unknown game setting: ${key}`);
    const [min, max, integer] = ranges[key];
    if (!Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) {
      throw new RangeError(`Invalid game setting: ${key}`);
    }
    result[key] = value;
  }
  return result;
}
