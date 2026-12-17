export const COLORS = Object.freeze(['#27dffa', '#ff784a', '#b5f45b', '#db87ff', '#ffd35c', '#ff70aa']);
export const ACHIEVEMENTS = Object.freeze({
  'first-tag': 'First Tag',
  'ten-tags': 'Ten Tags',
  'hot-streak': 'Hot Streak',
  'canyon-regular': 'Canyon Regular',
});
export const STAT_KEYS = Object.freeze(['kills', 'deaths', 'bestStreak', 'seconds']);
const rawName = /^[\p{L}\p{N}][\p{L}\p{N}\p{M} ._-]*$/u;
const preferenceKeys = ['sound', 'shake'];
const plain = value => !!value && typeof value === 'object' && !Array.isArray(value);
const validName = value => typeof value === 'string' && rawName.test(value) && [...value].length <= 20;
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : 0;
const sum = (a, b) => Math.min(Number.MAX_SAFE_INTEGER, a + b);

export class IdentityError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export function profileUpdate(body) {
  const invalid = message => { throw new IdentityError(400, message); };
  if (!plain(body) || !Object.keys(body).length ||
      Object.keys(body).some(key => !['name', 'color', 'preferences'].includes(key))) invalid('Invalid profile fields.');
  const patch = {};
  if (Object.hasOwn(body, 'name')) {
    const name = typeof body.name === 'string' ? body.name.normalize('NFC').trim().replace(/ +/g, ' ') : null;
    if (!validName(name)) invalid('Use 1–20 letters or numbers, with spaces, dots, dashes or underscores.');
    patch.name = name;
  }
  if (Object.hasOwn(body, 'color')) {
    const color = typeof body.color === 'string' ? body.color.toLowerCase() : null;
    if (!COLORS.includes(color)) invalid('Choose a Flux Ridge paint color.');
    patch.color = color;
  }
  if (Object.hasOwn(body, 'preferences')) {
    if (!plain(body.preferences) || !preferenceKeys.every(key => typeof body.preferences[key] === 'boolean') ||
        Object.keys(body.preferences).length !== preferenceKeys.length) invalid('Set both sound and shake preferences.');
    patch.preferences = { sound: body.preferences.sound, shake: body.preferences.shake };
  }
  return patch;
}

export function presentProfile(item, subjectKey) {
  const progression = Object.fromEntries(STAT_KEYS.map(key => [key, count(item?.progression?.[key])]));
  const { kills, bestStreak, seconds } = progression;
  const achievements = [];
  if (kills >= 1) achievements.push('first-tag');
  if (kills >= 10) achievements.push('ten-tags');
  if (bestStreak >= 5) achievements.push('hot-streak');
  if (seconds >= 600) achievements.push('canyon-regular');
  return {
    name: validName(item?.name) ? item.name : `Pilot ${subjectKey.slice(0, 5).toUpperCase()}`,
    color: COLORS.includes(item?.color) ? item.color : COLORS[0],
    preferences: { sound: item?.preferences?.sound !== false, shake: item?.preferences?.shake !== false },
    progression, achievements,
  };
}

export function nextProgression(previous, delta) {
  return Object.fromEntries(STAT_KEYS.map(key => {
    const a = count(previous?.[key]);
    const b = count(delta?.[key]);
    return [key, key === 'bestStreak' ? Math.max(a, b) : sum(a, b)];
  }));
}
