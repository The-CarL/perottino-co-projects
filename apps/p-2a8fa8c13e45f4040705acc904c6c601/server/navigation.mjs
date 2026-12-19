import { circleFree, firstWall } from './geometry.mjs';

// Static visibility graph around cover. A bot first tries its direct path;
// the corner graph lets it take an actual flank rather than pushing into walls.
export function buildNavigation(map, radius) {
  const points = [];
  for (const { x, y, w, h } of map.obstacles) {
    for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
      const px = x + sx * (w / 2 + radius + 0.55);
      const py = y + sy * (h / 2 + radius + 0.55);
      if (circleFree(px, py, radius + 0.25, map)) points.push({ x: px, y: py });
    }
  }
  const neighbors = points.map(() => []);
  const clear = (a, b) => firstWall(a.x, a.y, b.x, b.y, map, radius + 0.08) === Infinity;
  const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  for (let i = 0; i < points.length; i++) {
    for (let j = i + 1; j < points.length; j++) {
      if (!clear(points[i], points[j])) continue;
      const cost = distance(points[i], points[j]);
      neighbors[i].push([j, cost]);
      neighbors[j].push([i, cost]);
    }
  }
  return function waypoint(start, goal) {
    if (clear(start, goal)) return goal;
    const cost = new Float64Array(points.length).fill(Infinity);
    const estimate = new Float64Array(points.length).fill(Infinity);
    const first = new Int16Array(points.length).fill(-1);
    const visited = new Uint8Array(points.length);
    for (let i = 0; i < points.length; i++) {
      if (!clear(start, points[i])) continue;
      cost[i] = distance(start, points[i]);
      estimate[i] = cost[i] + distance(points[i], goal);
      first[i] = i;
    }
    for (let remaining = points.length; remaining > 0; remaining--) {
      let best = -1;
      let score = Infinity;
      for (let i = 0; i < estimate.length; i++) {
        if (!visited[i] && estimate[i] < score) { best = i; score = estimate[i]; }
      }
      if (best === -1) break;
      if (clear(points[best], goal)) return points[first[best]];
      visited[best] = 1;
      for (const [next, link] of neighbors[best]) {
        const newCost = cost[best] + link;
        if (visited[next] || newCost >= cost[next]) continue;
        cost[next] = newCost;
        estimate[next] = newCost + distance(points[next], goal);
        first[next] = first[best];
      }
    }
    // In the unusual case that a tank is wedged against its cover, its wall
    // slide/physical avoidance can still clear the corner on the next update.
    return goal;
  };
}
