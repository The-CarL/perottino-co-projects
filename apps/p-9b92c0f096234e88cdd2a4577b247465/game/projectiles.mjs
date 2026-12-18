import { segmentRectT, segmentCircleT } from './geometry.mjs';

// Arena walls win an exact overlap tie. Otherwise always strike the earliest
// shape on the entire swept segment, independent of entity iteration order.
export function sweepShell(shell, step, arena, tanks, rules) {
  const x = shell.x + shell.vx * step;
  const y = shell.y + shell.vy * step;
  const dx = x - shell.x;
  const dy = y - shell.y;
  const r = rules.shellRadius;
  let t = Infinity;
  let hit = null;
  if (x < r) t = (r - shell.x) / dx;
  if (x > arena.width - r) t = (arena.width - r - shell.x) / dx;
  if (y < r) t = Math.min(t, (r - shell.y) / dy);
  if (y > arena.height - r) t = Math.min(t, (arena.height - r - shell.y) / dy);
  for (const rect of arena.obstacles) {
    const candidate = segmentRectT(shell.x, shell.y, x, y, rect, r);
    if (candidate !== null && candidate < t) t = candidate;
  }
  for (const tank of tanks) {
    if (!tank.alive || tank.id === shell.owner ||
        (shell.team != null && tank.team === shell.team)) continue;
    const candidate = segmentCircleT(shell.x, shell.y, x, y, tank.x, tank.y, r + rules.hullRadius);
    if (candidate === null || candidate >= t) continue;
    t = candidate;
    hit = tank;
  }
  return t === Infinity ? { x, y, hit, collided: false } : {
    x: shell.x + dx * t,
    y: shell.y + dy * t,
    hit,
    collided: true,
  };
}
