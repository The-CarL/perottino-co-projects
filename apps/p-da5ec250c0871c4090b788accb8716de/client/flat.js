import { MAP, TANK_RADIUS, ORB_RADIUS } from '../shared/game.js';

// Sunwell in plan view. Bake the dirt, cast shadows and roofs once. Nothing on
// the playfield depends on screen pixels except the type above the vehicles.
const TAU = Math.PI * 2;
const { width: W, height: H } = MAP;
const PAD = 42, GROUND = 7, ROOF = 24;
const INK = '#162431', STEEL = '#40505a', LIGHT = '#fff3cd';
const CYAN = '#27dffa', GOLD = '#ffb731', MINT = '#50ffc1';

function surface(w, h, opaque = false) {
  const sheet = document.createElement('canvas');
  sheet.width = w;
  sheet.height = h;
  return sheet.getContext('2d', { alpha: !opaque });
}

function tint(hex, amount) {
  const rgb = parseInt(hex.slice(1), 16);
  const channel = n => Math.round(n * (1 - Math.abs(amount)) + 255 * Math.max(0, amount));
  const mixed = channel(rgb >> 16) << 16 | channel(rgb >> 8 & 255) << 8 | channel(rgb & 255);
  return '#'+mixed.toString(16).padStart(6,'0');
}

function rect(c, x, y, w, h, color) {
  c.fillStyle = color;
  c.fillRect(x, y, w, h);
}

function poly(c, color, ...p) {
  c.beginPath();
  c.moveTo(p[0], p[1]);
  for (let i = 2; i < p.length; i += 2) c.lineTo(p[i], p[i + 1]);
  c.closePath();
  c.fillStyle = color;
  c.fill();
}

function line(c, x, y, u, v, width, color) {
  c.beginPath();
  c.moveTo(x, y);
  c.lineTo(u, v);
  c.strokeStyle = color;
  c.lineWidth = width;
  c.stroke();
}

function disc(c, x, y, r, color) {
  c.beginPath();
  c.arc(x, y, r, 0, TAU);
  c.fillStyle = color;
  c.fill();
}

function arc(c, x, y, r, width, color, a = 0, b = TAU) {
  c.beginPath();
  c.arc(x, y, r, a, b);
  c.lineWidth = width;
  c.strokeStyle = color;
  c.stroke();
}

// Clipped corners, vertical return and a grazing highlight along the sun edge.
function plate(c, x, y, w, h, color, cut = .2, depth = 0) {
  const l = x - w / 2, r = x + w / 2, t = y - h / 2, b = y + h / 2;
  if (depth) plate(c, x, y, w, h, tint(color, -.48), cut);
  const f = b - depth;
  poly(c, color, l + cut,t, r - cut,t, r,t + cut, r,f - cut, r - cut,f, l + cut,f, l,f - cut, l,t + cut);
  if (depth) {
    rect(c, l + cut, t, w - 2 * cut, depth * .45, '#fff7ddab');
    rect(c, l, t + cut, depth * .36, f - t - 2 * cut, '#fff7dd72');
  }
}

function stencil(c, text, x, y, size, color, width) {
  c.font = '900 40px sans-serif';
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.fillStyle = color;
  c.save();
  c.translate(x, y);
  c.scale(size / 40, size / 40);
  c.fillText(text.toUpperCase(), 0, 0, width * 40 / size);
  c.restore();
}

function hazard(c, x, y, w, h) {
  rect(c, x, y, w, h, '#273442');
  for (let u = x; u < x + w - h; u += h) {
    poly(c, '#ffbc41', u,y+h, u+h*.5,y, u+h,y, u+h*.5,y+h);
  }
}

// Layered sandstone outcrops beyond the perimeter, smaller chips on the sand.
function rock(c, x, y, r, face) {
  c.save();
  c.translate(x, y);
  c.scale(r, r);
  poly(c, '#4e293c66', -.8,-.3, .9,-.23, 1.46,.45, .92,.99, -.22,1, -.85,.57);
  poly(c, '#873e36', -1,-.24, .84,-.29, 1,.25, .61,.72, -.52,.68, -.87,.4);
  poly(c, '#c5603e', -.88,.33, -.25,.25, .06,.7, -.53,.68);
  poly(c, face, -1,-.24, -.6,-.66, .24,-.76, .84,-.29, .51,.29, -.38,.45, -.88,.25);
  poly(c, '#ffda9177', -1,-.24, -.6,-.66, .24,-.76, -.47,-.5);
  c.restore();
}

function scrub(c, x, y, r) {
  c.save();
  c.translate(x, y);
  c.scale(r, r);
  disc(c, .19, .27, .6, '#74362f55');
  for (let i = 0; i < 8; i++) {
    c.rotate(2.4);
    const h = 1 - i * .065;
    poly(c, '#52604a', 0,0, -.2,-.34, -.16,-h, .14,-.3);
    poly(c, i % 2 ? '#9eae68' : '#d3c776', 0,0, -.16,-h, .2,-.35);
  }
  c.restore();
}

function road(c, points) {
  c.save();
  c.lineJoin = 'round';
  c.beginPath();
  c.moveTo(...points[0]);
  for (const p of points.slice(1)) c.lineTo(...p);
  for (const [width, color] of [[12,'#9e493124'], [10,'#ffe19948'], [8,'#ffe6ad55'], [5,'#b96c4140'], [3,'#ffd69466']]) {
    c.lineWidth = width;
    c.strokeStyle = color;
    c.stroke();
  }
  c.setLineDash([1.6, 2.2]);
  c.lineWidth = .17;
  c.strokeStyle = '#fff4cfa3';
  c.stroke();
  c.restore();
}

function plaza(c) {
  disc(c, 0, 0, 10.1, '#94544360');
  disc(c, 0, 0, 9.6, '#736056');
  disc(c, 0, 0, 9.35, '#d5ad83');
  disc(c, 0, 0, 7.94, '#edc796');
  arc(c, 0, 0, 8, .31, '#836658');
  arc(c, 0, 0, 7.7, .13, '#fff1bb');
  for (let i = 0; i < 32; i++) {
    c.rotate(TAU / 32);
    line(c, 0, i % 4 ? -8 : -2.7, 0, -9.45, .08, '#81635c99');
    rect(c, .24, -9.1, 1.19, .32, i % 8 < 4 ? '#457175' : '#bf6542');
    rect(c, .59, -7.46, .3, .53, '#fff3c8');
  }
  arc(c, 0, 0, 5.3, .1, '#bd865f');
  arc(c, 0, 0, 4.9, .23, '#fff4c6bd');
  for (const s of [-1, 1]) {
    for (let i = 0; i < 3; i++) {
      const x = (5.8 + i * .56) * s;
      poly(c, '#976753', x,-.91, x-.46*s,0, x,.91, x+.31*s,.91, x-.15*s,0, x+.31*s,-.91);
    }
  }
}

function ground() {
  // Repeatable weathering, independent of frame rate / camera movement.
  let seed = 341;
  const random = () => (seed = Math.imul(1664525, seed) + 1013904223 >>> 0) / 4294967296;
  const c = surface((W + PAD * 2) * GROUND, (H + PAD * 2) * GROUND, true);
  c.scale(GROUND, GROUND);
  c.translate(PAD, PAD);
  rect(c, -PAD, -PAD, W+PAD*2, H+PAD*2, '#773839');
  for (let i = 0; i < 960; i++) {
    const x = random() * (W + 2 * PAD) - PAD, y = random() * (H + 2 * PAD) - PAD;
    if (x < 6 || y < 6 || x > W-6 || y > H-6) {
      rock(c, x, y, 2 + random() * 10, ['#aa4f36','#e5814c','#c9683f','#d77340'][i%4]);
    }
  }
  rect(c, -1, -1, W+2, H+2, '#593638');
  rect(c, -.5, -.5, W+1, H+1, GOLD);
  const sand = c.createLinearGradient(0, H, W, 0);
  sand.addColorStop(0, '#d98250');
  sand.addColorStop(.52, '#edb471');
  sand.addColorStop(1, '#db8852');
  rect(c, 0, 0, W, H, sand);
  for (let i = 0; i < 760; i++) {
    const x = random()*W, y = random()*H, w = 2+random()*13, h = random()*4;
    poly(c, i%2 ? '#ffde941d' : '#ae503517', x-w,y, x-w*.25,y-h, x+w*.36,y-h, x+w,y-h*.6, x,y);
  }
  const [hub, west, east, north, south, nw, se, w, e, sw, ne] = MAP.junctions;
  const xy = p => [p.x,p.y];
  road(c, [[0,65], xy(w), xy(west), xy(hub), xy(east), xy(e), [W,67]]);
  road(c, [[98,0], xy(north), xy(hub), xy(south), [86,H]]);
  road(c, [[31,0], xy(nw), xy(north), xy(ne), xy(e), [155,H]]);
  road(c, [[29,0], xy(w), xy(sw), xy(south), xy(se), [154,H]]);
  // Faded, curving pairs of old tread prints.
  c.setLineDash([.15, .17]);
  for (const p of MAP.entry.concat(MAP.spawns)) {
    const a = p.aim - Math.PI / 2, r = 16 + random()*18;
    for (const d of [-1, 1]) arc(c, p.x-r*Math.cos(a), p.y-r*Math.sin(a), r+d, .46, '#8b482f33', a-.58, a+.52);
  }
  c.setLineDash([]);
  for (const s of MAP.landmarks) {
    c.save();
    c.translate(s.x, s.y);
    c.rotate(s.angle);
    if (s.type === 'plaza') {
      plaza(c);
      stencil(c, s.label, 0, 6.06, 1.08, '#865844', 8.6);
    } else {
      rect(c, -7, -1.3, 14, 2.6, '#ad57354f');
      stencil(c, s.label, 0, .06, 1.54, '#ffefbf', 12);
      hazard(c, -7, -1.73, 14, .43);
    }
    c.restore();
  }
  const grit = surface(192, 192);
  for (let i = 0; i < 3400; i++) {
    rect(grit, random()*192, random()*192, 1+random()*2, 1, i%3 ? '#fff1ae3b' : '#843d3033');
  }
  rect(c, 0, 0, W, H, c.createPattern(grit.canvas, 'repeat'));
  for (let i = 0; i < 480; i++) {
    const x = random()*W, y = random()*H;
    if (Math.hypot(x-hub.x, y-hub.y) < 10) continue;
    for (let j = 1; j < 5; j++) {
      const u = x+random()*1.7, v = y+random(), r = (.12+random()*.34)/j;
      rect(c, u, v, 1.7*r, r, '#88443691');
      rect(c, u-.06, v-.09, 1.4*r, .56*r, '#ffdd9e');
    }
    if (i%6 === 0) scrub(c, x, y, .45+random()*.5);
  }
  // Perimeter modules keep the exact playable edge apparent against the rock.
  for (let side = 0; side < 4; side++) {
    c.save();
    c.translate(side===1 || side===2 ? W : 0, side>=2 ? H : 0);
    c.rotate(side*Math.PI/2);
    const length = side%2 ? H : W;
    rect(c, 0, 0, length, side===0 || side===3 ? 2.1 : .45, '#45283d52');
    for (let x = 0; x < length; x += 4) {
      plate(c, x+2, -.55, 3.92, 1.15, STEEL, .16, .24);
      rect(c, x+.6, -.4, 2.8, .25, x%16 ? GOLD : LIGHT);
      if (x%12 === 0) scrub(c, x+1, -1.8, 1.3);
    }
    c.restore();
  }
  for (const p of MAP.pickups) {
    disc(c, p.x+.2, p.y+.35, 2.12, '#632e365e');
    disc(c, p.x, p.y, 2.1, STEEL);
    arc(c, p.x, p.y, 1.95, .13, '#e3c69e');
    disc(c, p.x, p.y, 1.38, INK);
    for (let a = 0; a < TAU; a += TAU/8) arc(c, p.x, p.y, 1.65, .17, '#af9580', a, a+.54);
  }
  for (const o of MAP.obstacles) {
    const l = o.x-o.w/2, r = l+o.w, t = o.y-o.h/2, b = t+o.h;
    const dx = o.height*.54, dy = o.height*.82;
    // Worn loading-bay corner paint extends just beyond the collision boxes.
    if (o.type !== 'wall') {
      for (const sx of [-1,1]) for (const sy of [-1,1]) {
        const u = o.x+(o.w/2+.8)*sx, v = o.y+(o.h/2+.8)*sy;
        rect(c, u, v, -sx*1.34, -sy*.16, '#fff2c5b3');
        rect(c, u, v, -sx*.16, -sy*1.18, '#fff2c5b3');
      }
    }
    poly(c, '#42263e75', l,t, r,t, r+dx,t+dy, r+dx,b+dy, l+dx,b+dy, l,b);
    plate(c, o.x+.14, o.y+.23, o.w+.65, o.h+.69, '#6b352f56', .42);
    plate(c, o.x+.08, o.y+.12, o.w+.25, o.h+.3, '#40273696', .31);
    if (o.type !== 'crate') {
      rock(c, l-.4, b-.4, .65, '#d68c50');
      scrub(c, l-.42, b-.8, .83);
      scrub(c, r+.28, t+.4, .65);
    }
  }
  return c.canvas;
}

function fan(c, x, y, r, accent) {
  c.save();
  c.translate(x, y);
  c.scale(r, r);
  disc(c, .07, .13, 1.04, '#293641cc');
  disc(c, 0, 0, 1, STEEL);
  arc(c, 0, 0, .92, .09, '#adbbb8');
  disc(c, 0, 0, .81, INK);
  for (let i = 0; i < 9; i++) {
    c.rotate(TAU/9);
    poly(c, '#718585', 0,0, -.18,-.55, .03,-.77, .3,-.7, .12,-.22);
    line(c, .03, -.77, .3, -.7, .04, LIGHT);
  }
  disc(c, 0, 0, .31, INK);
  disc(c, 0, 0, .2, accent);
  c.restore();
}

function roof(c, { w, h, type, accent, label }) {
  const l = -w/2, t = -h/2;
  plate(c, 0, 0, w, h, INK, .35);
  if (type === 'wall') {
    if (h > w) { c.rotate(Math.PI/2); [w,h] = [h,w]; }
    const n = Math.round(w / 3.6), step = w/n;
    for (let i = 0; i < n; i++) {
      const x = (i+.5)*step-w/2;
      plate(c, x, 0, step-.09, h-.14, '#988276', .21, .48);
      plate(c, x, -.24, step-.33, h-.94, '#d6c5aa', .18, .21);
      rect(c, x-step*.36, -h/2+.4, step*.72, .34, accent);
      if (i === 0 || i === n-1) hazard(c, x-step*.38, -.41, step*.76, .58);
      else plate(c, x, -.11, step*.56, .34, STEEL, .1);
    }
    return;
  }
  const steel = type === 'crate' ? accent : '#738081';
  plate(c, 0, -.04, w-.21, h-.25, steel, .31, .5);
  if (type === 'crate') {
    plate(c, 0, -.25, w-.78, h-1.18, tint(accent,-.24));
    for (const s of [-1,1]) {
      line(c, l+.57, (t+.84)*s-.25, -l-.57, -(t+.84)*s-.25, .32, tint(accent,.28));
      plate(c, (w/2-.51)*s, -.2, .29, h-.41, '#e6cf9c', .07, .2);
    }
    plate(c, 0, -.26, 1.05, .64, STEEL, .1);
    rect(c, -.28, -.35, .56, .16, GOLD);
  } else if (type === 'building') {
    plate(c, 0, -.4, w-.91, h-1.76, '#ddc8a6', .55, .38);
    plate(c, 0, t+.92, w-2.2, 1.24, accent, .23, .21);
    for (let i = 0; i < 3; i++) {
      const x = l+1.3+i*1.33;
      plate(c, x+.49, -.4, 1.26, h-4.32, STEEL, .17, .28);
      for (let y = t+2.08; y < -t-3.1; y += .56) rect(c, x, y, .98, .22, '#839d9b');
    }
    fan(c, -l-3.17, -.59, 2.14, accent);
    plate(c, 0, -t-2.38, w-3, 1.5, INK, .22);
    stencil(c, label, 0, -t-2.29, 1.25, LIGHT, w-6);
    hazard(c, l+1, -t-.61, w-2, .46);
  } else if (w > h*1.4) {
    plate(c, 0, -.37, w-1.18, h-1.57, accent, .37, .39);
    for (const s of [-1,1]) fan(c, w*.245*s, -.51, 2.11, accent);
    for (let i = -1; i <= 1; i++) plate(c, i*.48, -.38, .45, h-1.1, '#dab077', .1, .4);
    for (const s of [-1,1]) hazard(c, w*.25*s-1.61, -t-.85, 3.22, .55);
  } else {
    const r = Math.min(w,h)*.44;
    disc(c, .18, .43, r, '#313f49');
    disc(c, 0, -.42, r, accent);
    arc(c, 0, -.42, r-.2, .23, LIGHT, 2.6, 5.4);
    arc(c, 0, -.42, r-.61, .19, STEEL);
    for (let i = 0; i < 12; i++) {
      const a = i*TAU/12;
      disc(c, (r-.6)*Math.cos(a), (r-.6)*Math.sin(a)-.42, .16, INK);
    }
    for (const s of [-1,1]) plate(c, s*.36, t/2-.4, .63, h*.44, '#bd8c57', .13, .19);
    fan(c, 0, -.38, r*.5, GOLD);
    hazard(c, -2, -t-.75, 4, .54);
  }
  for (const x of [l+.37,-l-.37]) for (const y of [t+.38,-t-.79]) disc(c,x,y,.115,INK);
}

// One transparent atlas, size determined by the shared footprints. The tall
// faces are painted *inside* each footprint so they cannot hide a passing tank.
function roofs() {
  let x = 0, y = 0, row = 0;
  const width = 1536;
  const tiles = MAP.obstacles.slice().sort((a,b) => b.h-a.h).map(o => {
    const w = Math.ceil(o.w*ROOF), h = Math.ceil(o.h*ROOF);
    if (x+w > width) { y += row+2; x = row = 0; }
    const tile = { o, x, y, w, h };
    row = Math.max(row,h);
    x += w+2;
    return tile;
  });
  const c = surface(width, y+row);
  for (const t of tiles) {
    c.setTransform(ROOF, 0, 0, ROOF, t.x+t.w/2, t.y+t.h/2);
    roof(c, t.o);
  }
  return { image: c.canvas, tiles };
}

// Three sprites per paint finish: chassis, independently rotating emitter,
// and a reusable light falloff. No blur/compositing passes on the game canvas.
const CELL = 128;
function livery(color) {
  const c = surface(CELL*3, CELL);
  const dark = tint(color,-.46), hi = tint(color,.53);
  c.setTransform(32, 0, 0, 32, 64, 64);
  plate(c, 0, 0, 2.96, 2.4, INK, .35);
  for (const s of [-1,1]) {
    // Exposed segmented runners, armored fenders, marker lights and rear vents.
    const y = s*1.07;
    plate(c, 0, y, 3.27, .84, '#0a1726', .2);
    for (let i = -4; i <= 4; i++) {
      plate(c, i*.342, y, .28, .7, '#475462', .06, .13);
    }
    plate(c, 0, y*.91, 2.55, .7, dark, .16, .12);
    plate(c, .38, y*.91, 1.95, .62, color, .15, .14);
    rect(c, .7, y*.91-.29, .18, .46, '#fffde6');
    for (let i = 0; i < 3; i++) rect(c, -1.15+i*.18, y*.91-.21, .11, .35, INK);
    rect(c, 1.31, y-.16, .18, .32, '#fffbc2');
    rect(c, -1.48, y-.15, .13, .3, '#ff603e');
  }
  plate(c, -.02, 0, 2.88, 1.69, '#24344a', .31, .14);
  plate(c, .04, -.04, 2.66, 1.44, color, .28, .22);
  for (let i = 0; i < 3; i++) rect(c, -1.26, -.46+i*.28, .4, .15, INK);
  disc(c, .06, .04, .99, '#0a122dcc');
  arc(c, 0, 0, .86, .13, STEEL);

  c.translate(4, 0);
  // Twin prismatic jaws cradle a bright pearl at the simulated release point.
  plate(c, 1.01, 0, 1.42, .97, INK, .2);
  for (const s of [-1,1]) {
    plate(c, 1.36, .34*s, 1.13, .4, '#111e31', .11);
    plate(c, 1.38, .34*s, .86, .28, color, .08, .09);
    rect(c, 1.35, .34*s-.13, .13, .2, LIGHT);
  }
  disc(c, 1.68, 0, .31, color);
  disc(c, 1.71, -.03, .19, 'white');
  plate(c, -.07, .01, 1.86, 1.7, INK, .44);
  plate(c, -.07, -.04, 1.69, 1.48, dark, .37);
  plate(c, -.09, -.15, 1.54, 1.22, color, .32, .16);
  line(c, -.56, -.65, -.8, -.38, .08, hi);
  disc(c, -.24, -.16, .42, dark);
  disc(c, -.24, -.18, .33, INK);
  arc(c, -.24, -.18, .24, .08, hi);
  disc(c, -.24, -.18, .13, 'white');
  rect(c, .37, -.44, .12, .53, hi);

  c.translate(4, 0);
  const glow = c.createRadialGradient(0, 0, .08, 0, 0, 2);
  glow.addColorStop(0, 'white');
  glow.addColorStop(.2, color);
  glow.addColorStop(.5, color+'7a');
  glow.addColorStop(1, color+'00');
  rect(c, -2, -2, 4, 4, glow);
  return c.canvas;
}

function glow(c, sheet, x, y, r) {
  c.drawImage(sheet, CELL*2,0,CELL,CELL, x-r,y-r,r*2,r*2);
}

function vehicle(c, p, sheet, self, time, state) {
  c.save();
  c.translate(p.x, p.y);
  const scale = TANK_RADIUS/1.55;
  c.scale(scale, scale);
  c.save();
  c.translate(.38,.51);
  c.rotate(p.angle);
  plate(c, 0, 0, 3.31, 2.94, '#3d223e83', .37);
  c.restore();
  disc(c, .06, .16, 1.68, '#431e3880');
  if (self) {
    for (let i = 0; i < 4; i++) {
      const a = i*TAU/4;
      arc(c, 0, 0, 2.06, .23, '#132439aa', a+.29, a+1.28);
      arc(c, 0, 0, 2.06, .104, 'white', a+.3, a+1.27);
    }
  }
  c.save();
  c.rotate(p.angle);
  if (p.boost > 0) {
    const f = Math.sin(time*38)*.23;
    for (const s of [-1,1]) {
      const y = s*1.08;
      poly(c, '#ff8520cc', -1.13,y-.31, -3.19-f,y, -1.13,y+.31);
      poly(c, '#fff8a9', -1.23,y-.19, -2.65-f,y, -1.23,y+.19);
    }
  }
  c.drawImage(sheet, 0,0,CELL,CELL, -2,-2,4,4);
  c.restore();
  c.save();
  c.rotate(p.aim);
  const kick = Math.max(0, 1-(time-state.shot)/.14);
  c.drawImage(sheet, CELL,0,CELL,CELL, -2-.24*kick,-2,4,4);
  glow(c, sheet, 1.72, 0, .49+kick*1.42);
  c.restore();
  if (p.shield > 0) {
    const r = 2.34+.07*Math.cos(time*6);
    disc(c, 0, 0, r, '#59f5ff32');
    arc(c, 0, 0, r, .16, '#0a93bdb0');
    for (let i = 0; i < 6; i++) {
      const a = i*TAU/6+time;
      arc(c, 0, 0, r, .1, '#ceffff', a, a+.84);
    }
  }
  if (time-state.hit < .13) {
    disc(c, 0, 0, 1.6, '#fff2c46b');
    arc(c, 0, 0, 1.62, .15, '#fff9dc');
  }
  c.restore();
}

function orb(c, s, sheet, color, angle) {
  c.save();
  c.translate(s.x, s.y);
  c.rotate(angle);
  c.scale(ORB_RADIUS, ORB_RADIUS);
  poly(c, color+'84', -7,0, 0,-1, 0,1);
  poly(c, '#fffeeaac', -4,0, 0,-.48, 0,.48);
  glow(c, sheet, 0, 0, 4);
  disc(c, 0, 0, 1.19, INK);
  disc(c, 0, 0, 1.04, color);
  disc(c, 0, 0, .69, 'white');
  c.restore();
}

function pickup(c, p, sheet, time) {
  const repair = p.type === 'repair', color = repair ? MINT : GOLD;
  c.save();
  c.translate(p.x, p.y);
  for (let i = 0; i < 3; i++) {
    const a = i*TAU/3-time;
    arc(c, 0, 0, 1.67, .15, color, a, a+1.39);
  }
  c.translate(0, -.31+.18*Math.sin(time*3.3+p.x));
  glow(c, sheet, 0, 0, 2.54);
  if (repair) {
    plate(c, 0, 0, 1.97, 1.94, '#0e665a', .34);
    plate(c, 0, -.13, 1.72, 1.68, '#22bd87', .26, .14);
    rect(c, -.56, -.38, 1.12, .36, 'white');
    rect(c, -.18, -.76, .36, 1.12, 'white');
  } else {
    poly(c, '#643835', -1.27,0, 0,-1.52, 1.27,0, 0,1.52);
    poly(c, GOLD, -1.13,0, 0,-1.35, 1.13,0, 0,1.35);
    poly(c, '#f37624', 0,-1.14, .91,0, 0,1.14, -.91,0);
    poly(c, 'white', .4,-.95, -.61,.14, -.04,.14, -.32,.91, .63,-.15, .11,-.15);
  }
  c.restore();
}

// One short parametric animation per event rather than a particle object per
// spark. Event positions come from the simulation, including contacts on cover.
const LIFE = { shot: .13, impact: .24, hit: .29, kill: .76, pickup: .46, spawn: .49 };
function burst(c, e, t) {
  c.save();
  c.translate(e.x, e.y);
  const fade = 1-t, spread = 1-fade*fade;
  const big = e.type === 'kill';
  const pulse = e.type === 'pickup' || e.type === 'spawn';
  const color = e.type === 'pickup' ? (e.kind === 'repair' ? MINT : GOLD) : e.color ?? LIGHT;
  c.globalAlpha = fade;
  if (pulse) {
    arc(c, 0, 0, 1.3+spread*2.3, .22*fade, color);
    arc(c, 0, 0, 1.52+spread*2.3, .07, 'white');
  } else if (big) {
    arc(c, 0, 0, .4+spread*5.3, .31*fade, LIGHT);
    arc(c, 0, 0, .4+spread*4.8, .51*fade, GOLD);
    for (let i = 0; i < 10; i++) {
      const a = i*2.4, d = (.8+i*.26)*spread;
      const x = Math.cos(a)*d, y = Math.sin(a)*d-t*1.8;
      const r = (.8+i*.055)*(.64+spread*.75);
      disc(c, x, y, r, '#563747');
      disc(c, x-.19, y-.3, r*.88, '#97605a');
      if (t < .58) disc(c, x, y, r*(1-t/.58), i%2 ? GOLD : '#ff662e');
    }
  }
  if (!pulse) {
    const r = (big ? 2.54 : .84)*fade;
    disc(c, 0, 0, r, big ? GOLD : color);
    disc(c, -.04, -.05, r*.72, 'white');
  }
  for (let i = 0; i < (big ? 19 : 8); i++) {
    const a = 2.4*i + e.x, d = (.55+spread*(1.2+i%4*.45)) * (big ? 2.1 : 1);
    const x = d*Math.cos(a), y = d*Math.sin(a);
    line(c, x*.69, y*.69, x, y, big ? .14 : .09, i%2 ? 'white' : big ? GOLD : color);
    if (big) rect(c, x, y, .27, .21, i%3 ? color : INK);
  }
  c.restore();
}

function tracks(c, mark, age) {
  c.save();
  c.translate(mark.x, mark.y);
  c.rotate(mark.angle);
  c.globalAlpha = 1-age;
  for (const y of [-1.07,1.07]) {
    rect(c, -1.49, y-.24, .32, .48, '#672f344e');
    if (age < .36) {
      c.globalAlpha = 1-age/.36;
      disc(c, -1.8-age*2, y, .34+age*1.9, '#ffe5b884');
      c.globalAlpha = 1-age;
    }
  }
  c.restore();
}

function nameplate(c, p, self, x, cy, font, unit, occupied) {
  const name = self ? 'YOU' : p.name;
  const w = Math.ceil(Math.max(font*4, Math.min(font*10, c.measureText(name).width+font*1.25)));
  const h = font*1.82, left = x-w/2;
  const gap = 2.18*unit+font+(self ? 8 : 1);
  const crowded = y => y < h/2 || occupied.some(other =>
    Math.abs(x-other.x) < w/2+other.w && Math.abs(y-other.y) < h/2+other.h);
  let y = Math.round(cy-gap);
  if (crowded(y)) {
    y = Math.round(cy+gap);
    if (crowded(y) && !self) return;
  }
  occupied.push({ x, y, w:w/2+2, h:h/2+2 });
  const hp = Math.min(1, Math.max(0, p.hp/p.maxHp));
  const fill = hp <= .34 ? '#ff644b' : self ? '#62ffbc' : p.color;
  plate(c, x, y, w, h, '#091b2ce0', 4);
  c.fillStyle = self ? '#99f9ff' : 'white';
  c.fillText(name, x, y-font*.18, w-font*.75);
  rect(c, left+4, y+h/2-6, w-8, 3, '#536674');
  rect(c, left+4, y+h/2-6, (w-8)*hp, 3, fill);
  if (self) {
    const dir = y < cy ? 1 : -1, b = y+dir*h/2;
    poly(c, INK, x-8,b-dir, x+8,b-dir, x,b+dir*7);
    poly(c, 'white', x-5,b, x+5,b, x,b+dir*5);
  }
}

export function createFlat(canvas) {
  const c = canvas.getContext('2d', { alpha: false });
  const dirt = ground(), atlas = roofs(), paints = new Map();
  const motion = new Map(), marks = [], effects = [];
  let time = 0, disposed = false, slow = 0, pixels = 2000000;

  function paint(color) {
    if (!paints.has(color)) {
      if (paints.size >= 32) {
        const oldest = paints.keys().next().value;
        paints.get(oldest).width = 0;
        paints.delete(oldest);
      }
      paints.set(color, livery(color));
    }
    return paints.get(color);
  }

  function render(frame, dt) {
    if (disposed) return;
    time += Math.min(.1, Math.max(0, dt));
    const width = canvas.clientWidth, height = canvas.clientHeight;
    if (!width || !height) return;
    // ~64x38 desktop, ~33x57 portrait. Use one world scale (also for aim),
    // and cap both backing pixels and the visible out-of-bounds canyon.
    // Only step down for sustained slow frames. Never change the view or
    // continually reallocate the canvas around a frame-rate threshold.
    slow = dt > .04 ? slow+1 : Math.max(0,slow-2);
    if (slow >= 20) {
      canvas.classList.add('fr-slow-paint');
      pixels = Math.max(720000, Math.round(Math.min(pixels, canvas.width*canvas.height)*.65));
      slow = 0;
    }
    const ratio = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(pixels/(width*height)), 4096/Math.max(width,height));
    const w = Math.round(width*ratio), h = Math.round(height*ratio);
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    const zoom = Math.max(1/(17/w+28/h), Math.max(w,h)/(2*PAD));
    const rx = w/(2*zoom), ry = h/(2*zoom);
    const { me, players, events, shots, pickups } = frame;
    const x = me?.x ?? W/2, y = me?.y ?? H/2;
    const visible = (p, r) => Math.abs(p.x-x) < rx+r && Math.abs(p.y-y) < ry+r;
    c.setTransform(zoom,0,0,zoom,w/2-x*zoom,h/2-y*zoom);
    c.drawImage(dirt, -PAD,-PAD,W+2*PAD,H+2*PAD);

    const actors = [];
    for (const p of players) {
      if (p.respawn > 0 || !visible(p, 4)) continue;
      actors.push(p);
      let state = motion.get(p.id);
      if (!state) {
        state = { x:p.x, y:p.y, hit:-1, shot:-1 };
        motion.set(p.id, state);
      }
      state.seen = time;
      const distance = Math.hypot(p.x-state.x,p.y-state.y);
      if (distance > .58) {
        if (distance < 3) marks.push({ x:p.x, y:p.y, angle:p.angle, time });
        state.x = p.x;
        state.y = p.y;
      }
    }
    for (const [id, state] of motion) if (state.seen !== time) motion.delete(id);
    while (marks.length && (marks.length > 160 || marks[0].time+1.3 <= time)) marks.shift();
    for (const m of marks) if (visible(m,4)) tracks(c, m, (time-m.time)/1.3);
    for (const t of atlas.tiles) {
      const o = t.o;
      if (Math.abs(o.x-x) < rx+o.w/2 && Math.abs(o.y-y) < ry+o.h/2) {
        c.drawImage(atlas.image, t.x,t.y,t.w,t.h, o.x-o.w/2,o.y-o.h/2,o.w,o.h);
      }
    }
    for (const p of pickups) {
      if (visible(p, 3)) pickup(c, p, paint(p.type === 'repair' ? MINT : GOLD), time);
    }
    for (const e of events) {
      if (!LIFE[e.type] || !visible(e, 7)) continue;
      effects.push({ e, time });
      const state = motion.get(e.id);
      if (state && (e.type === 'shot' || e.type === 'hit')) state[e.type] = time;
    }
    // Give the local marker priority when two players pass each other.
    actors.sort((a,b) => Number(b.id === frame.id)-Number(a.id === frame.id));
    for (const p of actors) vehicle(c, p, paint(p.color), p.id === frame.id, time, motion.get(p.id));
    for (const s of shots) {
      if (!visible(s, 4)) continue;
      disc(c, s.x+.28, s.y+.55, ORB_RADIUS, '#57353e89');
      const owner = s.color && s.angle != null ? null : players.find(p => p.id === s.owner);
      const color = s.color ?? owner?.color ?? CYAN;
      orb(c, s, paint(color), color, s.angle ?? owner?.aim ?? 0);
    }
    if (effects.length > 80) effects.splice(0, effects.length-80);
    for (let i = effects.length-1; i >= 0; i--) {
      const fx = effects[i], age = (time-fx.time)/LIFE[fx.e.type];
      if (age >= 1) effects.splice(i, 1);
      else burst(c, fx.e, age);
    }
    c.setTransform(ratio,0,0,ratio,0,0);
    const font = Math.min(width,height) < 530 ? 11 : 12;
    c.font = `bold ${font}px system-ui, sans-serif`;
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    const unit = zoom/ratio;
    const occupied = actors.map(p => ({
      x: Math.round((w/2+(p.x-x)*zoom)/ratio), y: Math.round((h/2+(p.y-y)*zoom)/ratio),
      w: 1.8*unit, h: 1.8*unit,
    }));
    for (let i = 0; i < actors.length; i++) {
      const p = actors[i], pos = occupied[i];
      nameplate(c, p, p.id === frame.id, pos.x, pos.y, font, unit, occupied);
    }
  }

  function dispose() {
    disposed = true;
    for (const sheet of [dirt, atlas.image, ...paints.values()]) sheet.width = 0;
    paints.clear();
    motion.clear();
    effects.length = marks.length = 0;
  }

  return { render, dispose, yScale: 1 };
}
