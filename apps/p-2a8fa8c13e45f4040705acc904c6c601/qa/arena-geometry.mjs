// Test navigation through the published fictional arena. Nothing here runs on a public target.
export const vector = (a, b) => ({ x: b.x - a.x, y: b.y - a.y });
export const gap = (a, b) => Math.hypot(b.x - a.x, b.y - a.y);

export function clearSegment(a, b, obstacles, padding = 0) {
  const d = vector(a, b);
  return !obstacles.some((wall) => {
    let low = 0, high = 1;
    for (const [axis, size] of [['x', 'w'], ['y', 'h']]) {
      const extent = wall[size] / 2 + padding;
      const min = wall[axis] - extent;
      const max = wall[axis] + extent;
      if (Math.abs(d[axis]) < 1e-8) {
        if (a[axis] < min || a[axis] > max) return false;
        continue;
      }
      const t0 = (min - a[axis]) / d[axis];
      const t1 = (max - a[axis]) / d[axis];
      low = Math.max(low, Math.min(t0, t1));
      high = Math.min(high, Math.max(t0, t1));
      if (low > high) return false;
    }
    return true;
  });
}

export function contactPath(from, target, map, { step = 3, margin = 2, range = 14 } = {}) {
  const clearShot = (point) => gap(point, target) > 4 && gap(point, target) < range
    && clearSegment(point, target, map.obstacles, 0.3);
  if (clearShot(from)) return [];
  const columns = Math.floor((map.width - 2 * margin) / step) + 1;
  const rows = Math.floor((map.height - 2 * margin) / step) + 1;
  if (columns <= 0 || rows <= 0 || columns * rows > 100_000) return null;
  const ck = (axis, count) => Math.max(0, Math.min(count - 1, Math.round((axis - margin) / step)));
  const sx = ck(from.x, columns), sy = ck(from.y, rows);
  const visited = new Map();
  const queue = [];
  const add = (i, j, previous, start) => {
    if (i < 0 || j < 0 || i >= columns || j >= rows) return;
    const key = i + columns * j;
    if (visited.has(key)) return;
    const p = { x: margin + i * step, y: margin + j * step };
    if (!clearSegment(start, p, map.obstacles, margin)) return;
    if (gap(p, target) < 3.5) return;
    const item = { i, j, p, previous };
    visited.set(key, item);
    queue.push(item);
  };
  for (let i = sx - 2; i <= sx + 2; i++) for (let j = sy - 2; j <= sy + 2; j++) add(i, j, null, from);
  for (let k = 0; k < queue.length; k++) {
    const item = queue[k];
    if (clearShot(item.p)) {
      const path = [];
      for (let node = item; node; node = node.previous) path.push(node.p);
      return path.reverse();
    }
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
      add(item.i + di, item.j + dj, item, item.p);
    }
  }
  return null;
}
