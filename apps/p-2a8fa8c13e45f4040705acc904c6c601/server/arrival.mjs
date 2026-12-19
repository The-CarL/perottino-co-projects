import { circleFree, firstWall } from './geometry.mjs';

// Keep a fresh opponent inside the narrow portrait combat camera without a
// camera override or an artificial foyer. Most of the separation is depth.
const OFFSETS = [9, 11, 8, 12].flatMap((distance) => [0, 4, -4, 6, -6].flatMap((dx) => {
  const dy = Math.sqrt(distance ** 2 - dx ** 2);
  return [{ x: dx, y: dy, distance }, { x: dx, y: -dy, distance }];
}));
const VIEW_SIDE = 3.6; // The combat camera looks from the +Y side of the arena.
const VIEW_RADIUS = 1.6;

function openToCamera(point, map) {
  return firstWall(point.x, point.y, point.x, point.y + VIEW_SIDE, map, VIEW_RADIUS) === Infinity;
}

export function arrivalCandidates(anchor, map, radius) {
  if (!openToCamera(anchor, map)) return [];
  const candidates = [];
  for (const d of OFFSETS) {
    const point = { x: anchor.x + d.x, y: anchor.y + d.y };
    if (!circleFree(point.x, point.y, radius + 0.65, map) || !openToCamera(point, map)) continue;
    if (firstWall(anchor.x, anchor.y, point.x, point.y, map, radius * 0.45) !== Infinity) continue;
    candidates.push({ ...point, distance: d.distance });
  }
  return candidates;
}

// Stay out of close combat around either arrival. An approaching bot behind
// cover is less immediately dangerous, but cannot overlap the entry lane.
export function botClearance(point, bots, map) {
  let nearest = 18;
  for (const bot of bots) {
    const d = Math.hypot(bot.x - point.x, bot.y - point.y);
    if (d < 5 || (d < 8.5 && firstWall(point.x, point.y, bot.x, bot.y, map) === Infinity)) return 0;
    nearest = Math.min(nearest, d);
  }
  return nearest;
}

export function findArrival(candidates, bots, map, random) {
  let chosen;
  let score = -Infinity;
  for (const point of candidates) {
    const safe = botClearance(point, bots, map);
    if (!safe) continue;
    const value = safe - Math.abs(point.distance - 10) + random();
    if (value > score) { chosen = point; score = value; }
  }
  return chosen;
}
