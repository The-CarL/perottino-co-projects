import * as T from 'three';

export const SUN_DIRECTION = new T.Vector3(-65, 105, -51).normalize();
export function random(seed) {
  let n = seed | 0;
  return () => {
    n = (n + 0x6D2B79F5) | 0;
    let t = Math.imul(n ^ (n >>> 15), 1 | n);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = t => t * t * (3 - 2 * t);
const noise = (rng, n) => {
  const cells = Float32Array.from({length: (n + 1) ** 2}, rng);
  return (x, y) => {
    x = clamp(x * n, 0, n - 0.00001);
    y = clamp(y * n, 0, n - 0.00001);
    const ix = Math.floor(x), iy = Math.floor(y), p = iy * (n + 1) + ix;
    const tx = smooth(x - ix), ty = smooth(y - iy);
    return lerp(lerp(cells[p], cells[p + 1], tx), lerp(cells[p + n + 1], cells[p + n + 2], tx), ty);
  };
};

function padMark(c, x, z, radius, side) {
  c.save();
  c.translate(x, z);
  c.lineWidth = 0.28;
  c.strokeStyle = side === 'warm' ? '#ad5948' : '#40827b';
  c.fillStyle = side === 'warm' ? '#c56b5144' : '#52a39a55';
  c.beginPath(); c.arc(0, 0, radius, 0, Math.PI * 2); c.fill(); c.stroke();
  c.strokeStyle = '#fff3cba8';
  c.beginPath(); c.arc(0, 0, radius * 0.80, 0, Math.PI * 2); c.stroke();
  for (let k = 0; k < 4; k++) {
    c.rotate(Math.PI / 2);
    c.fillStyle = '#fff1cbcd';
    c.fillRect(-0.65, -radius * 1.14, 1.30, 0.26);
  }
  c.restore();
}

function stencil(c, x, z, text, angle = 0, size = 2.5, color = '#fff4d7b0') {
  c.save(); c.translate(x, z); c.rotate(angle);
  c.font = `800 ${size}px monospace`;
  c.textBaseline = 'middle'; c.textAlign = 'center'; c.fillStyle = color;
  c.fillText(text, 0, 0);
  c.restore();
}

function drawTerrain(bounds, solids, roads, decorations, cliffs, pickups, spawns, landmarks, maxAnisotropy) {
  const W = bounds.maxX - bounds.minX, D = bounds.maxZ - bounds.minZ;
  const pad = 47, left = bounds.minX - pad, top = bounds.minZ - pad;
  const tw = W + 2 * pad, td = D + 2 * pad;
  const canvas = document.createElement('canvas');
  canvas.width = 1792; canvas.height = Math.max(768, Math.round(canvas.width * td / tw));
  const c = canvas.getContext('2d');
  const rng = random(45712);
  const base = c.createImageData(canvas.width, canvas.height);
  const dune = noise(rng, 12), field = noise(rng, 35), grain = noise(rng, 105);
  for (let y = 0, k = 0; y < canvas.height; y++) {
    for (let x = 0; x < canvas.width; x++, k += 4) {
      const u = x / canvas.width, v = y / canvas.height;
      const shape = dune(u, v);
      const val = (shape - 0.5) * 24 + (field(u, v) - 0.5) * 16 + (grain(u, v) - 0.5) * 15 + (rng() - 0.5) * 9;
      const east = (u - 0.5) * 15;
      base.data[k] = 210 + val + east * 0.05;
      base.data[k + 1] = 148 + val * 1.20 + east * 0.5;
      base.data[k + 2] = 101 + val * 1.14 + east;
      base.data[k + 3] = 255;
    }
  }
  c.putImageData(base, 0, 0);
  c.setTransform(canvas.width / tw, 0, 0, canvas.height / td, -left * canvas.width / tw, -top * canvas.height / td);

  // Small layered streaks read as painted sandstone instead of high-contrast gravel noise.
  c.lineCap = 'round';
  for (let j = 0; j < 4300; j++) {
    const x = left + rng() * tw, z = top + rng() * td, width = 0.15 + rng() ** 4 * 2.4;
    c.strokeStyle = rng() > 0.55 ? '#f9d8a56b' : '#9c593d4a'; c.lineWidth = 0.065 + rng() * 0.09;
    c.beginPath(); c.moveTo(x, z); c.lineTo(x + width, z + width * (0.1 + rng() * 0.2)); c.stroke();
  }

  c.lineJoin = 'round';
  const path = points => {
    c.beginPath();
    points.forEach(([x,z], i) => i ? c.lineTo(x,z) : c.moveTo(x,z));
  };
  const paved = roads.filter(r => r.points?.length > 1);
  // Dry runoff cuts into the floor along this soft, branching underpainting. Keep it
  // on the same navigable plane, with no geometry or hard lines that imply a collision.
  for (const [side, phase] of [[-1,.1],[1,1.6]]) {
    const run = Array.from({length:25}, (_,i) => {
      const x=bounds.minX-14+(W+28)*i/24;
      const wave = Math.sin(i*.34+phase) * 4.6 + Math.sin(i*.67+phase) * .95;
      return [x, (side < 0 ? bounds.minZ+D*.16 : bounds.maxZ-D*.14) + wave];
    });
    for (const [width,color] of [[17,'#e6a37883'],[10,'#c3835a65'],[4.5,'#ba78545c'],[1.4,'#e5ab7976']]) {
      c.lineWidth = width; c.strokeStyle = color; path(run); c.stroke();
    }
  }
  for (const l of landmarks) {
    if (l.type !== 'plaza') continue;
    c.save();
    c.translate(l.x,l.y);
    const apron = (radius,ink) => {
      c.beginPath(); c.ellipse(0,0,radius,radius*.66,-.16,0,Math.PI*2);
      c.fillStyle = ink; c.fill();
    };
    apron(22,'#765d4a55');
    apron(20.5,'#edb884');
    apron(20.1,'#ba9e83');
    c.lineWidth = .26; c.strokeStyle = '#69524188';
    for (const r of [18.8,16.7]) {
      c.beginPath(); c.ellipse(0,0,r,r*.66,-.16,0,Math.PI*2); c.stroke();
    }
    c.restore();
  }
  for (const r of paved) {
    c.lineCap = 'round';
    c.lineWidth = r.width + 3.1; c.strokeStyle = r.side ?? '#a7674774'; path(r.points); c.stroke();
    c.lineWidth = r.width + 0.7; c.strokeStyle = r.edge ?? '#edba82'; c.stroke();
  }

  // A little site identity large enough to read at play scale; not game-critical text.
  for (const l of landmarks) {
    if (l.type === 'plaza') {
      c.save(); c.translate(l.x,l.y); c.rotate(-.16);
      for (const d of [-1,1]) {
        for (const e of [-1,1]) {
          c.save(); c.scale(d,e);
          c.strokeStyle = '#fce9c5b3'; c.lineWidth = .24;
          c.beginPath(); c.moveTo(9.7,10.4); c.lineTo(12.1,10.4); c.lineTo(14.4,8.72); c.stroke();
          c.fillStyle = '#f8d297b3';
          for (let i=0;i<4;i++) {
            c.beginPath(); c.moveTo(12.9+i*.65,10.45-i*.31); c.lineTo(13.8+i*.65,9.75-i*.31);
            c.lineTo(14.04+i*.65,10.0-i*.31); c.lineTo(13.10+i*.65,10.70-i*.31); c.fill();
          }
          c.restore();
        }
      }
      c.restore();
      stencil(c,l.x+1,l.y-4.0,'S U N W E L L',-.12,2.22,'#f9edc9c8');
      stencil(c,l.x+1,l.y-6.1,'0 7 / JUNCTION',-.12,.94,'#fcf0d4ba');
    } else if (l.type === 'gate') {
      stencil(c,l.x,l.y,String(l.label ?? 'GATE'),l.angle ?? 0,1.45,'#fff4d7b8');
    } else if (l.type === 'road') {
      stencil(c,l.x,l.y,String(l.label ?? ''),l.angle ?? 0,1.02,'#fff4d798');
    }
  }
  for (const r of paved) {
    c.lineWidth = r.width; c.strokeStyle = r.color ?? '#a68d77'; path(r.points); c.stroke();
  }
  for (const r of paved) {
    c.save();
    c.lineWidth = 0.16; c.strokeStyle = r.mark ?? '#f3ddaeab';
    c.setLineDash(r.isSpur ? [0.9, 2.7] : [2.8, 2.9]); path(r.points); c.stroke();
    c.restore();
  }
  // Fine expansion joins; short shoulder bars make the drive lines read without overpowering play.
  for (const r of paved) {
    for (let i = 1; i < r.points.length; i++) {
      const [ax, az] = r.points[i - 1], [bx, bz] = r.points[i];
      const l = Math.hypot(bx - ax, bz - az);
      if (l < 4) continue;
      const ux = (bx - ax) / l, uz = (bz - az) / l, half = r.width * 0.5;
      for (let distance = 5; distance < l - 4; distance += 8) {
        const x = ax + ux * distance, z = az + uz * distance;
        c.lineWidth = 0.095; c.strokeStyle = '#382c2433';
        c.beginPath(); c.moveTo(x - uz * half, z + ux * half); c.lineTo(x + uz * half, z - ux * half); c.stroke();
        c.strokeStyle = '#fff1ca99'; c.lineWidth = 0.22;
        for (const sign of [-1, 1]) {
          const px = x + sign * uz * (half - 0.34), pz = z - sign * ux * (half - 0.34);
          c.beginPath(); c.moveTo(px, pz); c.lineTo(px + ux * 1.1, pz + uz * 1.1); c.stroke();
        }
      }
    }
  }

  // Broad contact shadows also anchor geometry when real-time shadows are disabled.
  function shadow(x,z,w,d,opacity) {
    c.save(); c.translate(x,z); c.scale(w / 2,d / 2);
    const grad = c.createRadialGradient(0,0,0.38,0,0,1.32);
    grad.addColorStop(0, `rgba(74,39,38,${opacity})`);
    grad.addColorStop(1, 'rgba(118,61,44,0)');
    c.fillStyle = grad; c.fillRect(-1.33,-1.33,2.66,2.66); c.restore();
  }
  for (const a of cliffs) shadow(a.x + a.h * 0.2, a.z + a.h * 0.18, a.w * 1.30, a.d * 1.25, 0.31);
  for (const a of solids) {
    const rock = a.kind === 'rock' || a.kind === 'boulder';
    shadow(a.x + a.h * 0.20, a.z + a.h * 0.18, a.w * 1.2, a.d * 1.28, 0.34);
    if (rock) continue;
    c.save(); c.translate(a.x, a.z);
    c.fillStyle = '#6e553532'; c.strokeStyle = '#f3cb9177'; c.lineWidth = 0.29;
    c.fillRect(-a.w / 2 - 0.8, -a.d / 2 - 0.8, a.w + 1.6, a.d + 1.6);
    c.strokeRect(-a.w / 2 - 0.8, -a.d / 2 - 0.8, a.w + 1.6, a.d + 1.6);
    c.restore();
  }
  for (const a of decorations) shadow(a.x + 0.15, a.z + 0.2, a.s * 3, a.s * 2.3, 0.25);

  for (const [i,p] of pickups.entries()) {
    padMark(c, p.x, p.z, p.radius ?? 2.65, p.kind === 'health' || p.kind === 'repair' ? 'cool' : 'warm');
    stencil(c, p.x, p.z + (p.radius ?? 2.65) + 0.85, `R-${String(i + 1).padStart(2, '0')}`, 0, 0.92, '#523830b3');
  }
  for (const [i,p] of spawns.entries()) {
    // Mark staging zones, not every individual spawn slot in a group.
    if (spawns.some((s, j) => j < i && Math.hypot(s.x - p.x, s.z - p.z) < 11)) continue;
    padMark(c, p.x, p.z, 3.0, p.x > 0 ? 'warm' : 'cool');
    stencil(c, p.x, p.z + 4.15, p.x > 0 ? 'E / BAY' : 'W / BAY', 0, 1.2, '#fff0cfae');
  }

  c.lineWidth = 0.2; c.strokeStyle = '#fff2ca86'; c.setLineDash([1.4, 0.65]);
  c.strokeRect(bounds.minX + 0.5, bounds.minZ + 0.5, W - 1, D - 1); c.setLineDash([]);
  const early = bounds.minZ + D * 0.23, late = bounds.minZ + D * 0.77;
  for (const z of [early, late]) {
    stencil(c, bounds.minX + 2.35, z, 'SECTOR / WEST', -Math.PI / 2, 1.4);
    stencil(c, bounds.maxX - 2.35, z, 'SECTOR / EAST', Math.PI / 2, 1.4);
  }
  const texture = new T.CanvasTexture(canvas);
  texture.colorSpace = T.SRGBColorSpace;
  texture.anisotropy = Math.min(8, maxAnisotropy);
  const geometry = new T.PlaneGeometry(tw, td).rotateX(-Math.PI / 2);
  const material = new T.MeshLambertMaterial({map: texture});
  const floor = new T.Mesh(geometry, material);
  floor.receiveShadow = true;
  floor.position.set(left + tw / 2, 0, top + td / 2);
  return floor;
}

const strata = [0x9b5144, 0xc37153, 0xe09267, 0xbf674f, 0xe68960, 0xefaa73, 0xd27f59, 0xf5bf89];

// Closed tapered volumes, with deliberate terraced profile and differently exposed strata.
function batchMesa(list, seed, boundary = false) {
  const rng = random(seed), positions = [], colors = [], shade = new T.Color();
  const push = (a,b,c,color,vary) => {
    shade.setHex(color).multiplyScalar(vary);
    for (const p of [a,b,c]) { positions.push(...p); colors.push(shade.r, shade.g, shade.b); }
  };
  for (const item of list) {
    const {x,z,w,d,h} = item;
    const n = boundary ? 10 : 8, phase = (rng() - 0.5) * 0.35;
    const shape = Array.from({length: n}, (_, k) => {
      const a = phase + k * Math.PI * 2 / n;
      const r = (0.82 + rng() * 0.17) * 0.5;
      const cheb = Math.max(Math.abs(Math.sin(a)), Math.abs(Math.cos(a)));
      return [Math.cos(a) * r / cheb, Math.sin(a) * r / cheb, rng()];
    });
    const drift = (rng() - 0.5) * 0.19;
    const tiers = boundary
      ? [[-0.04,1], [.15,1.00], [.23,.89], [.39,.85], [.44,.90], [.63,.83], [.69,.78], [.86,.74], [1,.62]]
      : [[-0.05,1], [.18,1], [.27,.92], [.57,.83], [.75,.68], [1,.52]];
    const rings = tiers.map(([height, scale]) => shape.map(([sx,sz,sj]) => [
      x + clamp(sx * scale + drift * height,-.497,.497) * w,
      h * (height + (sj - 0.5) * Math.min(0.16, height * 0.46)),
      z + clamp(sz * scale - drift * height * .64,-.497,.497) * d,
    ]));
    const hot = 0.87 + rng() * 0.20;
    for (let j = 0; j < rings.length - 1; j++) {
      const color = strata[Math.min(7, j + (boundary ? 0 : 2))];
      const lower = rings[j], upper = rings[j + 1];
      for (let k = 0; k < n; k++) {
        const i = (k + 1) % n;
        const v = hot * (0.90 + rng() * 0.18);
        push(lower[k],upper[k],lower[i],color,v);
        push(lower[i],upper[k],upper[i],color,v * (0.95 + rng() * 0.09));
      }
    }
    const top = rings.at(-1), center = [x + drift * w, h * 1.015, z - drift * d * 0.64];
    for (let k = 0; k < n; k++) push(top[k],center,top[(k+1)%n],strata.at(-1),hot * (0.93 + rng() * 0.12));
  }
  const geo = new T.BufferGeometry();
  geo.setAttribute('position', new T.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new T.Float32BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  const mesh = new T.Mesh(geo, new T.MeshLambertMaterial({vertexColors: true}));
  mesh.castShadow = true; mesh.receiveShadow = true;
  return mesh;
}

function makeCliffs({minX,maxX,minZ,maxZ}) {
  const rng = random(25105), cliffs = [];
  const spanX = maxX - minX, spanZ = maxZ - minZ;
  for (const side of [-1,1]) {
    const x0 = side < 0 ? minX : maxX, z0 = side < 0 ? minZ : maxZ;
    for (let x = minX - 18; x < maxX + 30; x += 15 + rng() * 12) {
      const d = 17 + rng() * 19, well = 0.74 + Math.sin(x * 0.040 + side * 2) * 0.29;
      cliffs.push({x, z: z0 + side * (d / 2 + 2.7 + rng() * 5.7), w: 22 + rng() * 19, d, h: (10 + rng() * 15) * well});
      if (rng() < 0.67) cliffs.push({x: x + (rng() - 0.5) * 10, z: z0 + side * (d / 2 + 14), w: 19 + rng() * 14, d: 25 + rng() * 12, h: 22 + rng() * 16});
    }
    for (let z = minZ - 9; z < maxZ + 19; z += 14 + rng() * 13) {
      const w = 17 + rng() * 21;
      cliffs.push({x: x0 + side * (w / 2 + 3 + rng() * 4.5), z, w, d: 23 + rng() * 18, h: 8 + rng() * 18});
    }
    for (let i = 0; i < 15; i++) {
      const w = 1.2 + rng() * 5.5, d = 1.2 + rng() * 5.5;
      if (rng() < 0.53) cliffs.push({x: minX + rng() * spanX, z: z0 + side * (d / 2 + 0.5 + rng() * 4.6), w, d, h: 0.65 + rng() * 3.8});
      else cliffs.push({x: x0 + side * (w / 2 + 0.5 + rng() * 4.6), z: minZ + rng() * spanZ, w, d, h: 0.65 + rng() * 3.8});
    }
  }
  return cliffs;
}

function distToSegment(x,z,[ax,az],[bx,bz]) {
  const dx = bx - ax, dz = bz - az;
  const t = clamp(((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1), 0, 1);
  return Math.hypot(x - ax - t * dx, z - az - t * dz);
}

function scatter(bounds, solids, roads, pickups) {
  const rng = random(232533), pebbles = [], tufts = [];
  const {minX,maxX,minZ,maxZ} = bounds;
  for (let i = 0; i < 560; i++) {
    const x = lerp(minX - 7, maxX + 7, rng()), z = lerp(minZ - 7, maxZ + 7, rng());
    if (solids.some(r => Math.abs(r.x - x) < r.w / 2 + 1 && Math.abs(r.z - z) < r.d / 2 + 1)) continue;
    if (roads.some(r => r.points.some((p,j) => j > 0 && distToSegment(x,z,r.points[j-1],p) < r.width / 2 + 0.5))) continue;
    if (pickups.some(r => Math.hypot(x-r.x,z-r.z) < 4)) continue;
    const edge = Math.min(x - minX, maxX - x, z - minZ, maxZ - z);
    const s = 0.16 + rng() ** 2 * (edge < 3 ? 0.9 : 0.42);
    (rng() < 0.36 ? tufts : pebbles).push({x,z,s});
  }
  return {pebbles, tufts};
}

function decorations(pebbles, tufts) {
  const group = new T.Group(), rng = random(6037), o = new T.Object3D(), shade = new T.Color();
  const stones = new T.InstancedMesh(new T.IcosahedronGeometry(1,0), new T.MeshLambertMaterial({color: 0xffffff}), pebbles.length);
  pebbles.forEach(({x,z,s},i) => {
    o.position.set(x,s * .31,z); o.rotation.set(rng(),rng()*Math.PI*2,rng()*.4); o.scale.set(s*1.3,s*.56,s*.89); o.updateMatrix();
    shade.setHex([0xb06447,0xe8b27f,0xc97f5c,0xf0c69a][i%4]); stones.setColorAt(i,shade); stones.setMatrixAt(i,o.matrix);
  });
  group.add(stones);
  const positions = [], colors = [];
  tufts.forEach(({x,z,s},i) => {
    for (let k=0;k<5;k++) {
      const a = rng()*Math.PI*2, dx = Math.cos(a), dz = Math.sin(a), h = s*(0.5+rng()*1.1), start = rng()*s*0.55;
      const px=x+dx*start, pz=z+dz*start, bend = h*(0.45+rng()*0.43), half = s*(0.15+rng()*0.20);
      positions.push(px-dz*half,0.01,pz+dx*half, px+dz*half,0.01,pz-dx*half, px+dx*bend,h,pz+dz*bend);
      shade.setHex(i%4 ? 0x956e49 : 0x627b6a);
      for (let j=0;j<2;j++) colors.push(shade.r,shade.g,shade.b);
      shade.setHex(i%4 ? 0xe3bd75 : 0xabb994); colors.push(shade.r,shade.g,shade.b);
    }
  });
  const geom = new T.BufferGeometry(); geom.setAttribute('position',new T.Float32BufferAttribute(positions,3));
  geom.setAttribute('color',new T.Float32BufferAttribute(colors,3)); geom.computeVertexNormals();
  group.add(new T.Mesh(geom,new T.MeshLambertMaterial({vertexColors:true,side:T.DoubleSide})));
  return group;
}

export function makeTerrain({bounds, solids, roads = [], pickups = [], spawns = [], landmarks = [], maxAnisotropy = 4}) {
  const root = new T.Group();
  const cliffData = makeCliffs(bounds), scatterData = scatter(bounds,solids,roads,pickups);
  root.add(drawTerrain(bounds,solids,roads,[...scatterData.pebbles,...scatterData.tufts],cliffData,pickups,spawns,landmarks,maxAnisotropy));
  const cliffs = batchMesa(cliffData, 1313, true);
  root.add(cliffs);
  const rocks = solids.filter(s => s.kind === 'rock' || s.kind === 'boulder');
  if (rocks.length) root.add(batchMesa(rocks, 987));
  root.add(decorations(scatterData.pebbles, scatterData.tufts));
  return {root, update() {}};
}
