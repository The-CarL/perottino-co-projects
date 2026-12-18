import { clamp, segmentCircleT } from './geometry.mjs';

const CONTACT_GAP = 0.02;

// For an axis sweep, the perpendicular coordinate is fixed. Slice the
// rectangle expanded by a *circle* at that coordinate so cover corners do
// not have an invisible square bumper. Skimming an exact tangent is legal.
function coverContact(horizontal, x, y, travel, rect, radius) {
  const origin = horizontal ? x : y;
  const alongStart = horizontal ? rect.x : rect.y;
  const alongEnd = alongStart + (horizontal ? rect.w : rect.h);
  if (Math.max(origin, origin + travel) < alongStart - radius ||
      Math.min(origin, origin + travel) > alongEnd + radius) return Infinity;
  const cross = horizontal ? y : x;
  const crossStart = horizontal ? rect.y : rect.x;
  const crossSize = horizontal ? rect.h : rect.w;
  const gap = Math.max(crossStart - cross, cross - crossStart - crossSize, 0);
  if (gap >= radius) return Infinity;
  const pad = Math.sqrt((radius + gap) * (radius - gap));
  const min = alongStart - pad;
  const max = alongEnd + pad;
  if (travel > 0 && origin <= min && origin + travel >= min) return (min - origin) / travel;
  if (travel < 0 && origin >= max && origin + travel <= max) return (max - origin) / travel;
  // A corner contact already on its boundary can move away.
  return origin > min && origin < max ? 0 : Infinity;
}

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
      hit = Math.min(hit, coverContact(horizontal, x0, y0, travel, rect, radius));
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
