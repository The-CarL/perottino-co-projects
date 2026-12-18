import { circleIntersectsRect, segmentIntersectsRoundedRect, segmentRectT } from './geometry.mjs';

// Use rounded cover footprints for hull routes. Nodes are only a
// fallback: direct, unobstructed moves do not follow a visible tile grid.
export function makeNavigation(arena, radius, cell = 44) {
  const pad = radius + 5;
  const clear = (x0, y0, x1, y1, clearance = 0) =>
    !arena.obstacles.some(rect => segmentRectT(x0, y0, x1, y1, rect, clearance) !== null);
  const walkClear = (x0, y0, x1, y1, clearance = pad) =>
    !arena.obstacles.some(rect => segmentIntersectsRoundedRect(x0, y0, x1, y1, rect, clearance));
  const nodes = [];
  const grid = new Map();
  const key = (col, row) => `${col},${row}`;
  for (let row = 0, y = cell / 2 + pad; y < arena.height - pad; row++, y += cell) {
    for (let col = 0, x = cell / 2 + pad; x < arena.width - pad; col++, x += cell) {
      if (!walkClear(x, y, x, y)) continue;
      const node = { x, y, col, row, index: nodes.length, edges: [] };
      nodes.push(node);
      grid.set(key(col, row), node);
    }
  }
  for (const a of nodes) {
    for (let dc = -1; dc <= 1; dc++) {
      for (let dr = -1; dr <= 1; dr++) {
        if (!dc && !dr) continue;
        const b = grid.get(key(a.col + dc, a.row + dr));
        if (!b || !walkClear(a.x, a.y, b.x, b.y)) continue;
        a.edges.push([b.index, dc && dr ? cell * Math.SQRT2 : cell]);
      }
    }
  }

  function nearest(x, y) {
    let best = -1;
    let distance = Infinity;
    for (const n of nodes) {
      const d = (n.x - x) ** 2 + (n.y - y) ** 2;
      if (d >= distance || !walkClear(x, y, n.x, n.y, radius)) continue;
      best = n.index;
      distance = d;
    }
    return best;
  }

  // A* on a bounded graph (< 800 nodes on Cinder Relay). Only used when a
  // bot's route is blocked, on its staggered thinking cadence, never per tick.
  function route(sx, sy, tx, ty) {
    if (walkClear(sx, sy, tx, ty, radius)) return [{ x: tx, y: ty }];
    const start = nearest(sx, sy);
    const goal = nearest(tx, ty);
    if (start < 0 || goal < 0) return [];
    const target = nodes[goal];
    const open = [start];
    const status = new Uint8Array(nodes.length);
    const parent = new Int32Array(nodes.length).fill(-1);
    const cost = new Float64Array(nodes.length).fill(Infinity);
    const estimate = new Float64Array(nodes.length).fill(Infinity);
    status[start] = 1;
    cost[start] = 0;
    estimate[start] = Math.hypot(nodes[start].x - target.x, nodes[start].y - target.y);
    while (open.length) {
      let i = 0;
      for (let j = 1; j < open.length; j++) {
        if (estimate[open[j]] < estimate[open[i]]) i = j;
      }
      const current = open[i];
      open[i] = open.at(-1);
      open.pop();
      if (current === goal) {
        const path = [];
        for (let p = current; p !== -1; p = parent[p]) {
          path.push({ x: nodes[p].x, y: nodes[p].y });
        }
        path.reverse();
        if (walkClear(target.x, target.y, tx, ty, radius)) path.push({ x: tx, y: ty });
        return path;
      }
      status[current] = 2;
      for (const [neighbor, step] of nodes[current].edges) {
        if (status[neighbor] === 2 || cost[current] + step >= cost[neighbor]) continue;
        const n = nodes[neighbor];
        parent[neighbor] = current;
        cost[neighbor] = cost[current] + step;
        estimate[neighbor] = cost[neighbor] + Math.hypot(n.x - target.x, n.y - target.y);
        if (!status[neighbor]) {
          status[neighbor] = 1;
          open.push(neighbor);
        }
      }
    }
    return [];
  }
  function hullClear(x0, y0, x1, y1, clearance = radius) {
    return x1 >= radius && x1 <= arena.width - radius && y1 >= radius && y1 <= arena.height - radius &&
      walkClear(x0, y0, x1, y1, clearance);
  }
  return { clear, hullClear, route };
}

export function canOccupy(arena, x, y, r) {
  return x >= r && x <= arena.width - r && y >= r && y <= arena.height - r &&
    !arena.obstacles.some(rect => circleIntersectsRect(x, y, r, rect));
}
