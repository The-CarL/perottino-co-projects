const EPS = 1e-9; // Spatial tolerance in arena units.
const clamp = (n, lo, hi) => Math.max(lo, Math.min(n, hi));

// Signed distance to the footprint (negative strictly inside).
function rectDistance(x, y, left, top, right, bottom) {
  const qx = Math.max(left - x, x - right);
  const qy = Math.max(top - y, y - bottom);
  if (qx <= 0 && qy <= 0) return Math.max(qx, qy);
  return Math.hypot(Math.max(0, qx), Math.max(0, qy));
}

// Free placement permits contact but not overlap.
export function circleFree(x, y, r, map) {
  if (x < r || y < r || x > map.width - r || y > map.height - r) return false;
  for (const {x: cx, y: cy, w, h} of map.obstacles ?? []) {
    if (rectDistance(x, y, cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2) < r - EPS) {
      return false;
    }
  }
  return true;
}

function circleEntry(x, y, dx, dy, r) {
  const c = x * x + y * y - r * r;
  if (c <= 0) return 0;
  const a = dx * dx + dy * dy;
  const toward = -(x * dx + y * dy);
  if (a === 0 || toward <= 0) return Infinity;
  const cross = x * dy - y * dx;
  const limit = r * r * a;
  const disc = limit - cross * cross;
  if (disc < -8 * Number.EPSILON * limit) return Infinity;
  // The equivalent subtractive quadratic root loses precision near contact.
  const t = c / (toward + Math.sqrt(Math.max(0, disc)));
  return t <= 1 + 8 * Number.EPSILON ? Math.min(1, t) : Infinity;
}

// The queried disk is closed: tangency and starting contact both count.
export function firstCircle(x0, y0, x1, y1, cx, cy, r) {
  return circleEntry(x0 - cx, y0 - cy, x1 - x0, y1 - y0, r);
}

// Sweep a disk center against the inset arena and the rounded expansion of
// each obstacle. A movement trace only stops on an approaching surface.
function trace(x, y, dx, dy, r, map, sliding) {
  const rightEdge = map.width - r;
  const bottomEdge = map.height - r;
  if (x < r || y < r || x > rightEdge || y > bottomEdge) return {t: 0};

  let t = Infinity;
  let nx = 0;
  let ny = 0;
  function hit(f, normalX, normalY) {
    if (f >= 0 && f <= 1 && f < t) {
      t = f === 0 ? 0 : f;
      nx = normalX;
      ny = normalY;
    }
  }

  if (dx < 0) hit((r - x) / dx, 1, 0);
  if (dx > 0) hit((rightEdge - x) / dx, -1, 0);
  if (dy < 0) hit((r - y) / dy, 0, 1);
  if (dy > 0) hit((bottomEdge - y) / dy, 0, -1);

  const minX = Math.min(x, x + dx) - r - EPS;
  const maxX = Math.max(x, x + dx) + r + EPS;
  const minY = Math.min(y, y + dy) - r - EPS;
  const maxY = Math.max(y, y + dy) + r + EPS;
  const tangentTolerance = 8 * Number.EPSILON * Math.hypot(dx, dy);
  function face(offset, velocity, along, alongVelocity, lo, hi, normalX, normalY) {
    if (dx * normalX + dy * normalY >= 0) return;
    let f = offset / velocity;
    if (sliding && f < 0 && Math.abs(offset) <= EPS) f = 0;
    if (f < 0 || f > 1 || f >= t) return;
    const p = along + f * alongVelocity;
    if (p < lo - EPS || p > hi + EPS) return;
    // A point grazing a sharp corner can stay outside even while
    // approaching one face; don't prevent it from continuing.
    if (sliding && r === 0 && lo < hi &&
      ((p <= lo + EPS && alongVelocity <= 0) || (p >= hi - EPS && alongVelocity >= 0))) return;
    hit(f, normalX, normalY);
  }

  function corner(cx, cy, sx, sy) {
    const ox = x - cx;
    const oy = y - cy;
    const f = circleEntry(ox, oy, dx, dy, r);
    if (f >= t) return;
    const px = ox + f * dx;
    const py = oy + f * dy;
    if (sx * px < -EPS || sy * py < -EPS) return;
    const length = Math.hypot(px, py);
    if (length === 0) return;
    const normalX = px / length;
    const normalY = py / length;
    if (!sliding || dx * normalX + dy * normalY < -tangentTolerance) hit(f, normalX, normalY);
  }

  for (const {x: cx, y: cy, w, h} of map.obstacles ?? []) {
    const left = cx - w / 2;
    const right = cx + w / 2;
    const top = cy - h / 2;
    const bottom = cy + h / 2;
    if (maxX < left || minX > right || maxY < top || minY > bottom) continue;
    if (!sliding && rectDistance(x, y, left, top, right, bottom) <= r + EPS) return {t: 0};
    face(left - r - x, dx, y, dy, top, bottom, -1, 0);
    face(right + r - x, dx, y, dy, top, bottom, 1, 0);
    face(top - r - y, dy, x, dx, left, right, 0, -1);
    face(bottom + r - y, dy, x, dx, left, right, 0, 1);
    if (r > 0) {
      corner(left, top, -1, -1);
      corner(right, top, 1, -1);
      corner(left, bottom, -1, 1);
      corner(right, bottom, 1, 1);
    }
  }
  return {t, nx, ny};
}

// Padding is a disk radius, not a square expansion. Arena edges count on
// outward arrival, but not when a segment starts there and goes in or along.
export function firstWall(x0, y0, x1, y1, map, padding = 0) {
  return trace(x0, y0, x1 - x0, y1 - y0, padding, map, false).t;
}

export function moveCircle(body, dx, dy, r, map) {
  // Recover out-of-bounds centers. Obstacle-overlapping spawn positions
  // are the caller's responsibility; don't move through a solid to fix them.
  let x = clamp(body.x, r, map.width - r);
  let y = clamp(body.y, r, map.height - r);
  if (circleFree(x, y, r, map)) {
    // Multiple contacts can occur in one step. If the budget runs out,
    // discard the remainder rather than advance it unchecked.
    for (let i = 0; i < 8 && (dx !== 0 || dy !== 0); i++) {
      const {t, nx, ny} = trace(x, y, dx, dy, r, map, true);
      if (t === Infinity) {
        x += dx;
        y += dy;
        break;
      }
      const advance = Math.max(0, t - EPS / Math.hypot(dx, dy));
      x += dx * advance;
      y += dy * advance;
      const inward = dx * nx + dy * ny;
      dx = (dx - inward * nx) * (1 - t);
      dy = (dy - inward * ny) * (1 - t);
    }
  }
  body.x = clamp(x, r, map.width - r);
  body.y = clamp(y, r, map.height - r);
}
