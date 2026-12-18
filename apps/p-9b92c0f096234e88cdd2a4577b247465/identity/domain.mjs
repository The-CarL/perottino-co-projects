export class IdentityError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export const PAINTS = Object.freeze(['olive', 'sand', 'slate', 'crimson', 'arctic', 'cobalt']);
export const DECALS = Object.freeze(['none', 'chevron', 'star', 'stripes']);
export const PROFILE_DEFAULT = Object.freeze({ displayName: '', paint: 'olive', decals: 'none', reduceMotion: false });
const fields = Object.freeze(['matches', 'wins', 'kills', 'deaths', 'damage', 'score', 'seconds']);

export function bad(message = 'Check the fields and try again.') {
  return new IdentityError(400, 'invalid_input', message);
}
export function denied() {
  return new IdentityError(403, 'forbidden', 'You do not have access to this action.');
}
export function conflict() {
  return new IdentityError(409, 'conflict', 'This changed in another tab or session. Refresh and try again.');
}
export function expired() {
  return new IdentityError(401, 'session_expired', 'Your session ended. Refresh and try again.');
}

export function normalizeEmail(value) {
  const email = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (email.length > 254 || !/^[a-z0-9!#$%&'*+\/=?^_`{|}~.-]{1,64}@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(email)) {
    throw bad('Enter a valid email address.');
  }
  return email;
}
export function passwordInput(value, isNew) {
  if (typeof value !== 'string' || value.length < (isNew ? 12 : 1) || value.length > 128) {
    throw bad(isNew ? 'Choose a password with 12–128 characters.' : 'Enter your password.');
  }
  return value;
}
export function codeInput(value) {
  if (typeof value !== 'string' || !/^\d{6}$/.test(value.trim())) throw bad('Enter the six-digit email code.');
  return value.trim();
}
export function cleanProfile(raw) {
  const { displayName, paint, decals, reduceMotion } = raw;
  if (typeof displayName !== 'string') throw bad('Enter a pilot name or leave it blank.');
  const name = displayName.trim().normalize('NFKC');
  if ([...name].length > 20 || (name && !/^[\p{L}\p{M}\p{N} _'-]+$/u.test(name))) {
    throw bad('Use up to 20 letters, numbers, spaces, apostrophes, hyphens or underscores for your pilot name.');
  }
  if (!PAINTS.includes(paint) || !DECALS.includes(decals) || typeof reduceMotion !== 'boolean') {
    throw bad('Choose a valid tank finish, decal and motion preference.');
  }
  return { displayName: name, paint, decals, reduceMotion };
}

export function progressDelta(raw) {
  const { matchId, matches = raw.winner === true ? 1 : 0, winner = false, kills = 0, deaths = 0, damage = 0, score = 0, seconds = 0 } = raw;
  if (typeof matchId !== 'string' || !/^[A-Za-z0-9_.:-]{1,128}$/.test(matchId)) throw bad('Invalid checkpoint ID.');
  if (typeof winner !== 'boolean' || (winner && matches !== 1)) throw bad('A win requires a completed sortie.');
  for (const [v, max] of [[matches, 1], [kills, 10000], [deaths, 10000], [damage, 1e8], [score, 1e8], [seconds, 86400]]) {
    if (!Number.isSafeInteger(v) || v < 0 || v > max) throw bad('Invalid authoritative career delta.');
  }
  return { matchId, progress: { matches, wins: Number(winner), kills, deaths, damage, score, seconds } };
}
export function mergeProgress(a, b) {
  return Object.fromEntries(fields.map((field) => [field, Math.min(Number.MAX_SAFE_INTEGER, (a?.[field] ?? 0) + (b?.[field] ?? 0))]));
}
export function careerView(row) {
  const progress = mergeProgress(row);
  const { matches, wins, kills, seconds, score } = progress;
  const achievements = [
    [matches >= 1 || seconds >= 60, 'first-sortie'], [kills >= 1, 'first-knockout'], [kills >= 10, 'ace'],
    [matches >= 25 || seconds >= 3600, 'veteran'], [kills >= 50 || wins >= 25, 'iron-meridian'],
  ].filter(([unlocked]) => unlocked).map(([, id]) => id);
  const rank = wins >= 25 || score >= 25000 || kills >= 200 ? 'Commander'
    : score >= 7500 || kills >= 50 ? 'Veteran' : score >= 2000 || kills >= 10 ? 'Vanguard'
    : score >= 500 || kills >= 1 || seconds >= 60 ? 'Gunner' : 'Recruit';
  return { ...progress, rank, achievements };
}
