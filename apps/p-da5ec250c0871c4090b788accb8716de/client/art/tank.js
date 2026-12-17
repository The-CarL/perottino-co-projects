import * as THREE from 'three';

// Flux Ridge: +Y up, +Z forward, zero yaw on both chassis and turret.
const palettes = [
  {
    frame: 0x132c45, shell: 0x19566e, seam: 0x091b2e, rubber: 0x0b1524,
    link: 0x233952, steel: 0x617b88, armor: 0x24b2a4, bevel: 0x187e83,
    light: 0xa0f1df, trim: 0xffbc5b, glow: 0x27fff0, core: 0xd5ffff,
    ember: 0x119dc9, accent: 0x65edc9,
  },
  {
    frame: 0x282941, shell: 0x534457, seam: 0x161a2f, rubber: 0x131324,
    link: 0x383245, steel: 0x8d737c, armor: 0xf16f64, bevel: 0xa54053,
    light: 0xffb995, trim: 0xfcc17a, glow: 0xffeb89, core: 0xffffde,
    ember: 0xff9277, accent: 0xff8e79,
  },
];
const ceramicPbr = new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0.16, roughness: 0.57 });
const ceramicLambert = new THREE.MeshLambertMaterial({ vertexColors: true });
const luminous = new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false });
const accentMaterials = new Map();
const accentCacheLimit = 16;
const blueprints = [];
const baked = [[], []];

const TAU = 2 * Math.PI;
const axle = 17.12;
const trackY = 3.91;
const trackR = 3.52;
const trackX = 12.00;
const straight = 2 * axle;
const arc = Math.PI * trackR;
const perimeter = 2 * (straight + arc);
const fullLinksPerSide = 36;
const simpleLinksPerSide = 28;
const turretY = 10.35;
const socketY = 3.88;
const socketZ = 13.18;

function trimMaterial(accent, team) {
  let hex = accent;
  if (typeof hex === 'string' && /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(hex)) {
    const rgb = hex.slice(1);
    hex = Number.parseInt(rgb.length === 3 ? rgb.replace(/./g, c => c + c) : rgb, 16);
  }
  if (!Number.isInteger(hex) || hex < 0 || hex > 0xffffff) hex = palettes[team].accent;
  let mat = accentMaterials.get(hex);
  if (mat) accentMaterials.delete(hex);
  // The identity swatch stays unlit on both tiers so its face renders the exact account hex.
  else mat = new THREE.MeshBasicMaterial({ color: hex, vertexColors: true, toneMapped: false });
  accentMaterials.set(hex, mat);
  if (accentMaterials.size > accentCacheLimit) {
    const oldest = accentMaterials.keys().next().value;
    // Three can re-upload a disposed material if an older, live tank still draws it.
    accentMaterials.get(oldest).dispose();
    accentMaterials.delete(oldest);
  }
  return mat;
}

function corners(w, d, c) {
  const x = w / 2, z = d / 2;
  return [[-x+c,z], [x-c,z], [x,z-c], [x,-z+c], [x-c,-z], [-x+c,-z], [-x,-z+c], [-x,z-c]];
}

// Convex XZ outline, with planar bevels of constant width and a crisp ceramic face.
function shell(points, bottom, top, bevel, topBevelOnly = false) {
  const area = points.reduce((sum, p, i) => {
    const q = points[(i + 1) % points.length];
    return sum + p[0] * q[1] - p[1] * q[0];
  }, 0);
  if (area > 0) points = [...points].reverse();
  const normals = points.map(([x,z], i) => {
    const [nx,nz] = points[(i + 1) % points.length];
    const len = Math.hypot(nx - x, nz - z);
    return [(nz - z) / len, (x - nx) / len];
  });
  const b = Math.min(bevel, (top - bottom) * 0.45);
  const ring = (y, inset) => points.map(([x,z], i) => {
    const [ax,az] = normals[(i + points.length - 1) % points.length];
    const [bx,bz] = normals[i];
    const m = inset / (1 + ax * bx + az * bz);
    return [x + (ax + bx) * m, y, z + (az + bz) * m];
  });
  const rings = topBevelOnly
    ? [ring(bottom,0), ring(top-b,0), ring(top,b)]
    : [ring(bottom,b), ring(bottom+b,0), ring(top-b,0), ring(top,b)];
  const roof = rings[rings.length - 1];
  const positions = [], shade = [];
  const triangle = (a, c, d, s) => { positions.push(...a,...c,...d); shade.push(s,s,s); };
  for (let j = 0; j < rings.length - 1; j++) {
    const low = rings[j], high = rings[j+1];
    for (let i = 0; i < points.length; i++) {
      const n = (i + 1) % points.length, s = [0.42, 0.67, 0.85][j + 4 - rings.length];
      triangle(low[i],low[n],high[n],s);
      triangle(low[i],high[n],high[i],s);
    }
  }
  for (let i = 1; i < points.length - 1; i++) {
    triangle(rings[0][0],rings[0][i+1],rings[0][i],0.42);
    triangle(roof[0],roof[i],roof[i+1],1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setAttribute('faceShade', new THREE.Float32BufferAttribute(shade, 1));
  g.computeVertexNormals();
  return g;
}

function tile(w, h, d, bevel = 0.38, topBevelOnly = false) {
  const chamfer = Math.min(w, d) * 0.17;
  return shell(corners(w, d, chamfer), -h / 2, h / 2, Math.min(bevel, chamfer), topBevelOnly);
}

function cylinder(r, h, segments = 12) {
  return new THREE.CylinderGeometry(r, r, h, segments);
}

function builder(simple = false) {
  const list = [];
  function add(slot, geometry, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) {
    const g = geometry.index ? geometry.toNonIndexed() : geometry.clone();
    if (rx || ry || rz) g.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rx, ry, rz)));
    g.translate(x, y, z);
    list.push({ slot, g });
  }
  function plate(slot, x, y, z, w, h, d, bevel, yaw = 0, pitch = 0) {
    // At the low tier, tiny applique plates read as color blocks rather than beveled relief.
    const g = simple && h <= 0.65 ? new THREE.BoxGeometry(w, h, d) : tile(w, h, d, bevel, simple);
    add(slot, g, x, y, z, pitch, yaw);
  }
  function hull(slot, points, bottom, top, bevel) { add(slot, shell(points, bottom, top, bevel, simple)); }
  function bake() {
    const vertices = list.reduce((sum, {g}) => sum + g.attributes.position.count, 0);
    const positions = new Float32Array(vertices * 3), normals = new Float32Array(vertices * 3);
    const geom = new THREE.BufferGeometry();
    const slots = [];
    let offset = 0;
    for (const {slot, g} of list) {
      positions.set(g.attributes.position.array, offset * 3);
      normals.set(g.attributes.normal.array, offset * 3);
      const count = g.attributes.position.count;
      slots.push({ slot, offset, count, shade: g.attributes.faceShade?.array });
      offset += count;
      g.dispose();
    }
    geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geom.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    geom.computeBoundingBox();
    geom.computeBoundingSphere();
    return { geom, slots, vertices };
  }
  return { add, plate, hull, bake };
}

function paint({geom, slots, vertices}, palette) {
  const out = new THREE.BufferGeometry();
  const rgb = new Float32Array(vertices * 3);
  const color = new THREE.Color();
  for (const {slot, offset, count, shade} of slots) {
    color.setHex(palette[slot]);
    for (let i = 0; i < count; i++) {
      const j = (offset + i) * 3;
      const l = shade ? (slot === 'neutral' || slot === 'glow' ? shade[i] : 0.66 + 0.34 * shade[i]) : 1;
      rgb[j] = color.r * l; rgb[j+1] = color.g * l; rgb[j+2] = color.b * l;
    }
  }
  // The teams only differ in vertex colors. Share the heavy position/normal buffers.
  out.setAttribute('position', geom.attributes.position);
  out.setAttribute('normal', geom.attributes.normal);
  out.setAttribute('color', new THREE.BufferAttribute(rgb, 3));
  out.boundingBox = geom.boundingBox;
  out.boundingSphere = geom.boundingSphere;
  return out;
}

function trackOutline(r, capSteps = 8) {
  const points = [];
  for (let cap = 0; cap < 2; cap++) {
    for (let i = 0; i <= capSteps; i++) {
      const a = Math.PI * (cap + i / capSteps);
      points.push([Math.cos(a) * r, (cap === 0 ? axle : -axle) + Math.sin(a) * r]);
    }
  }
  return points;
}

function lug(x, skew, toe = 0.25) {
  // A single low ridge, divided at z=0 so it touches the floor along the straight run.
  const a = [x-1.13-skew,toe,-0.66], b = [x+1.13-skew,toe,-0.66];
  const c = [x-1.24,0.39,0], d = [x+1.24,0.39,0];
  const e = [x-1.13+skew,toe,0.66], f = [x+1.13+skew,toe,0.66];
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([
    ...a,...c,...d, ...a,...d,...b, ...c,...e,...f, ...c,...f,...d,
  ], 3));
  return g;
}

function arcSafeLink(g) {
  // Relieve the leading/trailing corners to keep the entire animated belt above y=0.
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const y = p.getY(i), z = p.getZ(i);
    p.setY(i, Math.sqrt((trackR + y) ** 2 - z ** 2) - trackR);
  }
  g.computeVertexNormals();
  return g;
}

function build(simple) {
  const base = builder(simple), lights = builder(simple), swivel = builder(simple), head = builder(simple);
  const face = builder(), lens = builder(simple), orb = builder(), links = builder();

  // Keel, angular dark undershell, swept fenders and a split ceramic prow.
  base.hull('seam', [[-8,18.9],[8,18.9],[10.65,14.4],[10.65,-15],[7.9,-18.7],[-7.9,-18.7],[-10.65,-15],[-10.65,14.4]], 2.45, 7.85, 1.1);
  base.hull('shell', [[-5.7,19.65],[5.7,19.65],[9.9,15.45],[10.7,-11.8],[8.9,-17.55],[-8.9,-17.55],[-10.7,-11.8],[-9.9,15.45]], 6.85, 9.78, 0.88);
  base.plate('frame', 0,9.8,0, 18,0.95,22.1,0.45);
  base.plate('steel', 0,7.23,19.48, 6.4,1.34,1.35,0.3);
  base.plate('seam', 0,8.9,17.2, 2.1,1.5,4.8,0.32);
  for (const s of [-1, 1]) {
    // Track frame and inset suspension assembly; real negative space outside the deck.
    const wheelZ = [-16.75,-9.3,0,9.3,16.75];
    if (simple) {
      // Same outside-facing wheel shapes, without back caps, stacked lips or shocks.
      base.add('rubber', shell(trackOutline(3.58, 4),-2.70,2.70,0.16), s*trackX,trackY,0,0,0,Math.PI/2);
      const rim = new THREE.CircleGeometry(1.98, 8), hub = new THREE.CircleGeometry(0.97, 6);
      for (const z of wheelZ) {
        base.add(z === 0 ? 'bevel' : 'steel', rim, s*14.72,trackY,z,0,s*Math.PI/2);
        base.add('frame', hub, s*14.74,trackY,z,0,s*Math.PI/2);
      }
    } else {
      base.add('rubber', shell(trackOutline(3.58),-2.70,2.70,0.32), s*trackX,trackY,0,0,0,Math.PI/2);
      const hub = cylinder(2.63,0.48,12), rim = cylinder(1.86,0.36,10);
      for (const z of wheelZ) {
        base.add('seam', hub, s*14.65,trackY,z,0,0,Math.PI/2);
        base.add(z === 0 ? 'bevel' : 'steel', rim, s*14.75,trackY,z,0,0,Math.PI/2);
        base.add('frame', cylinder(0.88,0.19,8), s*14.9,trackY,z,0,0,Math.PI/2);
      }
      base.plate('frame', s*14.7,5.1,0, 0.56,1.22,28.6,0.22);
      for (const z of [-7.05, 1.9, 10.0]) {
        base.plate('steel', s*14.68,5.72,z, 0.50,3.03,0.74,0.13,0,-0.31);
        base.plate('trim', s*14.77,6.05,z+0.16, 0.40,1.19,0.78,0.12,0,-0.31);
      }
    }
    const mirror = p => p.map(([x,z]) => [s*x,z]);
    base.hull('frame', mirror([[8.65,15.55],[13.13,15.55],[14.89,11.86],[14.89,-10.68],[13.32,-14.53],[9.45,-15.03],[8.65,-10.0]]), 7.32,9.54,0.63);
    base.hull('armor', mirror([[9.57,13.8],[12.89,13.8],[14.48,10.94],[14.48,-8.63],[13.07,-12.28],[10.58,-12.83],[9.38,-8.65]]), 8.88,10.45,0.55);
    base.hull('bevel', mirror([[9.27,16.47],[12.45,16.47],[13.63,14.31],[13.19,12.26],[9.34,12.26],[8.7,13.82]]), 8.26,9.82,0.46);
    base.hull('light', mirror([[1.05,18.9],[5.73,18.9],[8.65,15.63],[8.57,11.83],[2.62,11.83],[1.05,13.67]]), 9.18,10.69,0.63);
    base.plate('armor', s*4.76,10.74,15.23, 4.6,0.39,2.42,0.17,s*0.48);
    base.plate('seam', s*12.04,10.42,6.78, 2.8,0.30,6.1,0.12);
    base.plate('steel', s*12.04,10.62,6.67, 1.65,0.35,4.92,0.14);
    base.plate('seam', s*11.45,9.8,14.15, 2.95,0.50,2.22,0.18,-s*0.2);
    lights.plate('core', s*11.45,10.07,14.66, 2.19,0.13,0.49,0.06,-s*0.2);
    lights.plate('ember', s*11.74,10.65,8.37, 0.57,0.16,1.14,0.06);
    // Separate dark intake wells on the stern remain legible above both treads.
    base.plate('bevel', s*4.68,9.88,-13.73, 7.15,1.15,5.6,0.44);
    base.plate('seam', s*4.68,10.46,-13.78, 5.76,0.44,4.38,0.21);
    for (let j = 0; j < 4; j++) {
      base.plate(j === 0 ? 'trim' : 'steel', s*4.68,10.77,-12.40-j*0.94, 4.85-j*0.14,0.38,0.50,0.11,s*0.10);
    }
    base.plate('seam', s*4.82,8.8,-17.29, 3.57,1.41,0.86,0.22);
    lights.plate('ember', s*4.82,9.26,-17.25, 2.72,0.49,0.88,0.16);
  }
  for (let j = 0; j < 3; j++) base.plate('trim', -12.03,10.56,-5.7-j*1.43, 2.84,0.28,0.64,0.12,0.34);
  base.plate('seam', 12.0,10.59,-6.98, 2.84,0.33,2.52,0.15,-0.13);
  base.plate('light', 12.0,10.78,-6.98, 1.88,0.30,1.48,0.13,-0.13);
  base.add('seam', cylinder(8.30,0.82,16), 0,10.05,0);
  base.add('steel', cylinder(7.03,0.35,16), 0,10.58,0);

  // Traverse is separate from the animated upper carriage. All turret dimensions are local.
  swivel.add('frame', cylinder(6.81,1.06,12), 0,0.76,0);
  swivel.hull('shell', [[-4.8,7.14],[4.8,7.14],[7.2,4.6],[7.45,-4.65],[5.26,-7.25],[-5.26,-7.25],[-7.45,-4.65],[-7.2,4.6]], 0.9,3.46,0.61);
  for (const s of [-1, 1]) {
    swivel.plate('trim', s*6.83,2.94,0.55, 1.15,0.58,5.86,0.23);
    swivel.plate('seam', s*6.71,3.10,-4.61, 1.35,0.62,2.05,0.23,s*0.31);
  }

  // Faceted cupola. The +Z end is a short, open ceramic cradle, not a barrel.
  head.hull('frame', [[-3.5,9.05],[3.5,9.05],[6.65,5.35],[7.86,-2.8],[5.82,-7.17],[-5.90,-7.17],[-7.76,-3.11],[-6.90,5.04]], 2.44,6.55,0.91);
  head.hull('armor', [[-2.28,8.6],[2.25,8.6],[5.86,5.23],[7.25,-2.31],[5.28,-6.64],[-4.94,-6.64],[-7.16,-3.58],[-6.08,4.69]], 5.11,7.30,0.81);
  head.hull('seam', [[-1.36,9.8],[1.36,9.8],[2.64,5.5],[1.67,2.46],[-1.67,2.46],[-2.64,5.5]], 6.35,7.50,0.29);
  head.plate('steel', 0,3.78,8.77, 5.94,3.44,4.00,0.70);
  head.plate('seam', 0,3.83,10.13, 4.84,3.44,2.9,0.68);
  head.plate('bevel', 0,2.35,11.67, 7.31,1.34,5.12,0.45);
  for (const s of [-1, 1]) {
    const mirror = p => p.map(([x,z]) => [s*x,z]);
    head.hull('shell', mirror([[2.1,14.52],[4.24,14.98],[5.47,12.65],[5.31,8.07],[3.12,7.17],[2.13,9.31]]), 2.76,5.65,0.53);
    head.hull('light', mirror([[2.78,14.22],[4.15,14.55],[5.03,12.65],[4.88,8.93],[3.38,8.46],[2.73,10.10]]), 4.80,6.08,0.40);
    head.plate('trim', s*3.93,5.89,12.77, 1.26,0.44,1.72,0.15,-s*0.2);
    lens.plate('glow', s*2.95,5.24,11.96, 0.40,0.37,3.18,0.11,s*0.12);
  }
  lens.plate('ember', 0,7.53,5.58, 0.65,0.16,4.10,0.07);
  lens.plate('core', 0,7.61,6.34, 0.29,0.12,1.60,0.045);
  // Solid paint swatch: a proud armor face in the exact account color, shaded at its bevels.
  head.hull('seam', [[-3.60,3.18],[3.71,3.18],[5.71,0.72],[5.48,-2.18],[3.15,-4.57],[-3.63,-4.57],[-5.88,-2.15],[-5.41,0.79]], 7.04,7.59,0.27);
  face.hull('neutral', [[-3.49,2.83],[3.57,2.83],[5.31,0.55],[5.08,-2.01],[3.0,-4.20],[-3.48,-4.20],[-5.47,-1.99],[-5.03,0.53]], 7.48,8.05,0.25);
  head.plate('frame', -2.88,8.06,-2.13, 3.34,0.56,2.34,0.26,-0.13);
  head.plate('light', -3.21,8.38,-2.00, 2.05,0.32,1.36,0.15,-0.13);
  head.plate('trim', -2.60,8.55,-2.02, 0.54,0.22,1.09,0.09,-0.13);
  for (let j = 0; j < 3; j++) head.plate('bevel', 3.49+j*0.64,8.13,-0.8+j*0.22, 0.30,0.31,2.62-j*0.48,0.10,0.32);
  head.plate('trim', 0.24,7.48,-5.47, 5.6,0.35,0.80,0.16);

  // A low-poly floating energy knot, with a thin elliptical flux orbit visible from above.
  const crystal = new THREE.IcosahedronGeometry(1.79, 1);
  const vertices = crystal.attributes.position;
  const facets = new Float32Array(vertices.count);
  for (let i = 0; i < vertices.count; i += 3) {
    let value = 0;
    for (let j = i; j < i+3; j++) {
      value += -0.26*vertices.getX(j) + 0.42*vertices.getY(j) + 0.22*vertices.getZ(j);
    }
    facets.fill(THREE.MathUtils.clamp(0.76 + value/5.37, 0.49, 1), i, i+3);
  }
  crystal.setAttribute('faceShade', new THREE.BufferAttribute(facets, 1));
  orb.add('glow', crystal);
  orb.add('core', new THREE.OctahedronGeometry(0.98), -0.98,0.68,0.25,0.1,0.55,0.3);
  const orbitShape = new THREE.TorusGeometry(2.33,0.11,simple ? 3 : 5,simple ? 18 : 30);
  orbitShape.scale(1,0.86,1);
  orb.add('ember', orbitShape, 0,0,0,1.10,0.19,-0.32);
  orb.add('core', new THREE.OctahedronGeometry(0.27), 2.12,0.22,-0.53);
  orb.add('core', new THREE.OctahedronGeometry(0.19), -2.12,-0.22,0.53);

  // One draw for both moving belts. The lugs are included in the per-link geometry.
  if (simple) {
    // Broader, low-relief links with a contrasting ridge still read as moving treads from above.
    links.add('link', arcSafeLink(new THREE.BoxGeometry(6,0.65,2.38).toNonIndexed()));
    links.add('rubber', arcSafeLink(lug(0,0.21,0.18)));
  } else {
    links.add('link', arcSafeLink(tile(6,0.65,1.89,0.20)));
    links.add('rubber', arcSafeLink(lug(-1.43,-0.12)));
    links.add('rubber', arcSafeLink(lug(1.43,0.12)));
  }
  return {
    base: base.bake(), lights: lights.bake(), swivel: swivel.bake(), head: head.bake(),
    identity: paint(face.bake(), { neutral: 0xffffff }), lens: lens.bake(), orb: orb.bake(), links: links.bake(),
  };
}

function getGeometry(team, simple) {
  const tier = simple ? 1 : 0;
  const blueprint = blueprints[tier] ?? (blueprints[tier] = build(simple));
  const cache = baked[tier];
  if (!cache[team]) {
    const result = { identity: blueprint.identity };
    for (const slot of ['base','lights','swivel','head','lens','orb','links']) {
      result[slot] = paint(blueprint[slot], palettes[team]);
    }
    cache[team] = result;
  }
  return cache[team];
}

function mesh(parent, name, geometry, material, shadow = false) {
  const object = new THREE.Mesh(geometry, material);
  object.name = name;
  object.castShadow = shadow;
  object.receiveShadow = shadow;
  parent.add(object);
  return object;
}

function placeTracks(belts, linksPerSide, phase, matrix) {
  const pitch = perimeter / linksPerSide;
  for (let i = 0; i < linksPerSide; i++) {
    let path = (i * pitch + phase) % perimeter;
    let y, z, bend;
    if (path < straight) {
      y = trackR; z = path - axle; bend = 0;
    } else if ((path -= straight) < arc) {
      bend = path / trackR; y = trackR*Math.cos(bend); z = axle + trackR*Math.sin(bend);
    } else if ((path -= arc) < straight) {
      y = -trackR; z = axle - path; bend = Math.PI;
    } else {
      bend = Math.PI + (path - straight) / trackR;
      y = trackR*Math.cos(bend); z = -axle + trackR*Math.sin(bend);
    }
    matrix.makeRotationX(bend).setPosition(-trackX, y + trackY, z);
    belts.setMatrixAt(i, matrix);
    matrix.setPosition(trackX, y + trackY, z);
    belts.setMatrixAt(i + linksPerSide, matrix);
  }
  belts.instanceMatrix.needsUpdate = true;
}

/**
 * Create a shared-geometry tank. Root is ground-level, turret is centered on +Y.
 * Set root.rotation.y for hull yaw and turret.rotation.y for relative yaw.
 * Idle energy center in the turret's rest pose: (0, 14.23, +13.18) in root space.
 * `accent` accepts #RGB, #RRGGBB, or a 24-bit integer, with team default on invalid input.
 * `{simple: true}` selects lower-detail armor and belts, with no dynamic shadows.
 * `speed` is signed model units/s, `time` and `dt` are seconds. `recoil` is a 0–1 kick;
 * the upper carriage attacks immediately and relaxes over subsequent updates.
 */
export function createTank(variant = 0, accent, { simple = false } = {}) {
  const team = variant === 1 ? 1 : 0;
  const g = getGeometry(team, simple);
  const linksPerSide = simple ? simpleLinksPerSide : fullLinksPerSide;
  // Armor and its baked trim use the same shader, including on the instanced belts.
  const ceramic = simple ? ceramicLambert : ceramicPbr;
  const root = new THREE.Group();
  root.name = 'Flux Ridge / tank';
  const turret = new THREE.Group();
  turret.name = 'Traverse';
  turret.position.y = turretY;
  const carriage = new THREE.Group();
  carriage.name = 'Recoiling carriage';
  root.add(turret);
  turret.add(carriage);
  mesh(root, 'Chassis', g.base, ceramic, !simple);
  mesh(root, 'Running lights', g.lights, luminous);
  mesh(turret, 'Traverse housing', g.swivel, ceramic);
  mesh(carriage, 'Ceramic cradle', g.head, ceramic, !simple);
  mesh(carriage, 'Player identity armor', g.identity, trimMaterial(accent, team));
  mesh(carriage, 'Focus lights', g.lens, luminous);
  const energy = mesh(carriage, 'Flux knot', g.orb, luminous);
  energy.position.set(0, socketY, socketZ);

  const belts = new THREE.InstancedMesh(g.links, ceramic, linksPerSide * 2);
  belts.name = 'Moving caterpillar belts';
  belts.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  // Cover the full cycle, not just the positions at construction, without per-frame bounds work.
  belts.boundingBox = new THREE.Box3(new THREE.Vector3(-15,0,-21.1), new THREE.Vector3(15,7.9,21.1));
  belts.boundingSphere = belts.boundingBox.getBoundingSphere(new THREE.Sphere());
  root.add(belts);
  const matrix = new THREE.Matrix4();
  let phase = 0, kick = 0;
  placeTracks(belts, linksPerSide, phase, matrix);

  function update({ speed = 0, dt = 0, recoil = 0, time = 0 } = {}) {
    const step = Math.max(0, dt);
    if (speed !== 0 && step > 0) {
      phase = ((phase + speed * step) % perimeter + perimeter) % perimeter;
      placeTracks(belts, linksPerSide, phase, matrix);
    }
    const impulse = THREE.MathUtils.clamp(recoil, 0, 1);
    kick = step > 0 ? Math.max(impulse, kick * Math.exp(-13.4 * step)) : impulse;
    carriage.position.set(0, -0.13 * kick, -2.15 * kick);
    carriage.rotation.x = -0.052 * kick;
    energy.position.y = socketY + 0.21 * Math.sin(time * 6.1);
    energy.rotation.set(0.12 * Math.sin(time * 2.1), time * 1.32, 0.14 * Math.sin(time * 3.0));
    energy.scale.setScalar(1 + 0.045 * Math.sin(time * 8.3) + 0.095 * kick);
  }

  return { root, turret, update };
}
