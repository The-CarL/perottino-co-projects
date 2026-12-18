const TAU = 2 * Math.PI;

export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

export function wrapAngle(radians) {
  const angle = radians % TAU;
  if (angle < -Math.PI) return angle + TAU;
  if (angle >= Math.PI) return angle - TAU;
  return angle === 0 ? 0 : angle;
}

// Signed shortest turn from one heading to another; a half-turn is -PI.
export function angleDelta(from, to) {
  return wrapAngle(to - from);
}

// Rectangles use a top-left origin and nonnegative dimensions.
export function segmentRectT(x0, y0, x1, y1, rect, padding = 0) {
  const left = rect.x - padding;
  const top = rect.y - padding;
  const right = rect.x + rect.w + padding;
  const bottom = rect.y + rect.h + padding;
  if (left > right || top > bottom) return null;

  // Clip the segment's parameter interval against each axis's closed slab.
  let enter = 0;
  let exit = 1;
  function clip(start, delta, low, high) {
    if (delta === 0) return start >= low && start <= high;
    const a = (low - start) / delta;
    const b = (high - start) / delta;
    enter = Math.max(enter, Math.min(a, b));
    exit = Math.min(exit, Math.max(a, b));
    return enter <= exit;
  }

  return clip(x0, x1 - x0, left, right) &&
    clip(y0, y1 - y0, top, bottom) ? enter : null;
}

export function segmentCircleT(x0, y0, x1, y1, cx, cy, r) {
  if (cx + r < Math.min(x0, x1) || cx - r > Math.max(x0, x1) ||
      cy + r < Math.min(y0, y1) || cy - r > Math.max(y0, y1)) return null;
  const ox = cx - x0;
  const oy = cy - y0;
  const startDistance = Math.hypot(ox, oy);
  if (startDistance <= r) return 0;

  const dx = x1 - x0;
  const dy = y1 - y0;
  const lengthSquared = dx * dx + dy * dy;
  if (lengthSquared === 0) return null;

  const dot = ox * dx + oy * dy;
  if (dot <= 0) return null;

  // Compare perpendicular distance to the radius before solving for entry.
  // Both are scaled by segment length to avoid dividing and rounding a tangent.
  const cross = Math.abs(ox * dy - oy * dx);
  const limit = r * Math.sqrt(lengthSquared);
  if (cross > limit) return null;

  const reach = Math.sqrt((limit - cross) * (limit + cross));
  const entry = dot - reach;
  // Use the equivalent product-of-roots formula near the start to avoid
  // subtracting two nearly equal values.
  const t = entry < dot / 2
    ? (startDistance - r) * ((startDistance + r) / (dot + reach))
    : entry / lengthSquared;
  if (t <= 1) return t;
  // An entry exactly at the endpoint can round just beyond 1.
  return Math.hypot(x1 - cx, y1 - cy) <= r ? 1 : null;
}

export function circleIntersectsRect(cx, cy, r, rect) {
  const x = clamp(cx, rect.x, rect.x + rect.w);
  const y = clamp(cy, rect.y, rect.y + rect.h);
  return Math.hypot(cx - x, cy - y) <= r;
}

/** Is a swept radius-r circle blocked by this rectangle? Inclusive contact. */
export function segmentIntersectsRoundedRect(x0, y0, x1, y1, rect, r) {
  const boxEntry = segmentRectT(x0, y0, x1, y1, rect, r);
  if (boxEntry === null) return false;
  const { x, y, w, h } = rect;
  const px = x0 + (x1 - x0) * boxEntry;
  const py = y0 + (y1 - y0) * boxEntry;
  if ((px >= x && px <= x + w) || (py >= y && py <= y + h)) return true;
  // Only broad-phase hits entering at a square corner need the exact pass.
  return segmentRectT(x0, y0, x1, y1, { x: x - r, y, w: w + 2 * r, h }) !== null ||
    segmentRectT(x0, y0, x1, y1, { x, y: y - r, w, h: h + 2 * r }) !== null ||
    segmentCircleT(x0, y0, x1, y1, x, y, r) !== null ||
    segmentCircleT(x0, y0, x1, y1, x + w, y, r) !== null ||
    segmentCircleT(x0, y0, x1, y1, x, y + h, r) !== null ||
    segmentCircleT(x0, y0, x1, y1, x + w, y + h, r) !== null;
}
