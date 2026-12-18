import { clamp, segmentRectT, segmentCircleT } from './geometry.mjs';

const CONTACT_GAP = 0.02;

/** Constant-step hull movement; resolve axes separately for smooth wall slide. */
export function moveHull(tank, dx, dy, radius, arena, tanks, verticalFirst = false) {
  function advance(horizontal, delta) {
    if (!delta) return;
    const x0 = tank.x;
    const y0 = tank.y;
    const x1 = horizontal ? clamp(x0 + delta, radius, arena.width - radius) : x0;
    const y1 = horizontal ? y0 : clamp(y0 + delta, radius, arena.height - radius);
    const travel = horizontal ? x1 - x0 : y1 - y0;
    if (!travel) return;
    let hit = Infinity;
    for (const rect of arena.obstacles) {
      const t = segmentRectT(x0, y0, x1, y1, rect, radius);
      if (t !== null) hit = Math.min(hit, t);
    }
    for (const other of tanks) {
      if (tank === other || !other.alive) continue;
      const t = segmentCircleT(x0, y0, x1, y1, other.x, other.y, radius * 2);
      if (t !== null) hit = Math.min(hit, t);
    }
    const amount = travel * (hit === Infinity ? 1 : Math.max(0, hit - CONTACT_GAP / Math.abs(travel)));
    if (horizontal) tank.x += amount;
    else tank.y += amount;
  }
  if (verticalFirst) {
    advance(false, dy);
    advance(true, dx);
  } else {
    advance(true, dx);
    advance(false, dy);
  }
}
