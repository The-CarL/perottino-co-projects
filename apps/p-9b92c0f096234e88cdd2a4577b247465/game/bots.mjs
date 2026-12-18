import { angleDelta } from './geometry.mjs';

const idle = aim => ({ dx: 0, dy: 0, aim, fire: false });
const DIFFICULTY = {
  easy: { delay: 0.59, jitter: 0.145, lead: 0.30, speed: 0.83, range: 520 },
  normal: { delay: 0.32, jitter: 0.075, lead: 0.62, speed: 1, range: 650 },
  hard: { delay: 0.22, jitter: 0.040, lead: 0.92, speed: 1.12, range: 710 },
};

export function makeBotState(random, now) {
  return {
    target: null,
    path: [],
    pathIndex: 0,
    nextThink: now + 0.10 + random() * 0.33,
    turn: random() < 0.5 ? -1 : 1,
    distance: 190 + random() * 105,
    speed: 0.73 + random() * 0.13,
    aimOffset: 0,
  };
}

/** Imperfect, bounded arcade opponent: reaction delay, varied pace, no shots through cover. */
export function driveBot(tank, tanks, now, nav, rules, random, config) {
  const bot = tank.brain;
  const difficulty = DIFFICULTY[config.botDifficulty];
  if (now >= bot.nextThink) {
    bot.nextThink = now + difficulty.delay + random() * 0.19;
    let best = Infinity;
    let target = null;
    for (const other of tanks) {
      if (other === tank || !other.alive || (tank.team != null && tank.team === other.team)) continue;
      const d = Math.hypot(other.x - tank.x, other.y - tank.y);
      const base = d + (other === bot.target ? -115 : 0) + (other.shieldUntil > now ? 145 : 0);
      if (base >= best) continue;
      const open = nav.clear(tank.x, tank.y, other.x, other.y, rules.shellRadius);
      const score = base + (open ? 0 : 170);
      if (score < best) {
        target = other;
        best = score;
      }
    }
    bot.target = target;
    bot.path = target ? nav.route(tank.x, tank.y, target.x, target.y) : [];
    bot.pathIndex = 0;
    bot.aimOffset = (random() * 2 - 1) * difficulty.jitter;
  }

  const target = bot.target;
  if (!target?.alive) return idle(tank.aim);
  const x = target.x - tank.x;
  const y = target.y - tank.y;
  const distance = Math.hypot(x, y);
  if (distance < 0.001) return idle(tank.aim);
  const ux = x / distance;
  const uy = y / distance;
  const visible = nav.clear(tank.x, tank.y, target.x, target.y, rules.shellRadius);
  let dx = 0;
  let dy = 0;
  if (visible && distance < bot.distance + 48) {
    const radial = distance < bot.distance - 70 ? -0.52 : 0.08;
    dx = ux * radial - uy * 0.66 * bot.turn;
    dy = uy * radial + ux * 0.66 * bot.turn;
    // Try the other lateral side rather than orbit into a static collider.
    if (!nav.hullClear(tank.x, tank.y, tank.x + dx * 45, tank.y + dy * 45)) {
      bot.turn *= -1;
      dx = ux * radial - uy * 0.66 * bot.turn;
      dy = uy * radial + ux * 0.66 * bot.turn;
    }
  } else if (nav.clear(tank.x, tank.y, target.x, target.y, rules.hullRadius)) {
    dx = ux;
    dy = uy;
  } else {
    // Retain waypoints until the next thinking update; only shorten to a
    // farther waypoint if the entire hull can take the direct route.
    let i = bot.pathIndex;
    while (i < bot.path.length && Math.hypot(bot.path[i].x - tank.x, bot.path[i].y - tank.y) < 6) i++;
    for (let j = bot.path.length - 1; j > i; j--) {
      const p = bot.path[j];
      if (nav.clear(tank.x, tank.y, p.x, p.y, rules.hullRadius + 2)) {
        i = j;
        break;
      }
    }
    bot.pathIndex = i;
    if (i < bot.path.length) {
      const p = bot.path[i];
      const length = Math.hypot(p.x - tank.x, p.y - tank.y);
      dx = (p.x - tank.x) / length;
      dy = (p.y - tank.y) / length;
    }
  }

  const lead = Math.min(0.65, distance / config.shellSpeed) * difficulty.lead;
  const aim = Math.atan2(y + target.vy * lead, x + target.vx * lead) + bot.aimOffset;
  const fire = visible && distance < difficulty.range && target.shieldUntil <= now &&
    Math.abs(angleDelta(tank.aim, aim)) < 0.125;
  const speed = bot.speed * difficulty.speed;
  return { dx: dx * speed, dy: dy * speed, aim, fire };
}
