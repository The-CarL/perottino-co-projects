import * as THREE from 'three';

const PAINT = Object.fromEntries(Object.entries({
  cream: '#fff4df', bone: '#d2c5a9', dark: '#122b34', peacock: '#214750',
  teal: '#689693', pale: '#94b5a8', coral: '#d97854', tile: '#e98e69',
  oxide: '#a65143', ochre: '#eab27c', mint: '#63f6e1', glass: '#337c79',
}).map(([key, hex]) => [key, new THREE.Color(hex)]));

const BOX = new THREE.BoxGeometry();
const DRUM = new THREE.CylinderGeometry(.5, .5, 1, 12);
const SHOULDER = new THREE.CylinderGeometry(.42, .5, 1, 12);
const X_AXIS = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), -Math.PI / 2);
const Y = new THREE.Vector3(0, 1, 0);

// Truncated gable, long axis X; a flat ridge gives equipment a real mounting surface.
function gable() {
  const profile = [[-.5,-.5], [0,-.5], [.5,-.17], [.5,.17], [0,.5], [-.5,.5]];
  const points = [];
  const vertex = (x, i) => points.push(x, ...profile[i]);
  for (let i = 0; i < profile.length; i++) {
    const j = (i + 1) % profile.length;
    vertex(-.5,i); vertex(-.5,j); vertex(.5,j);
    vertex(-.5,i); vertex(.5,j); vertex(.5,i);
  }
  for (let i = 1; i < profile.length - 1; i++) {
    vertex(.5,0); vertex(.5,i); vertex(.5,i + 1);
    vertex(-.5,0); vertex(-.5,i + 1); vertex(-.5,i);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
  geo.computeVertexNormals();
  return geo;
}
const GABLE = gable();

const SLASH = [[-.5,-.5], [.02,-.5], [.5,.5], [-.02,.5]];
const BOLT = [[-.5,.09], [-.06,-.5], [.29,-.5], [.04,-.09],
  [.5,-.09], [.06,.5], [-.29,.5], [-.04,.09]];
const BOLT_FACES = THREE.ShapeUtils.triangulateShape(BOLT.map(([x, z]) => new THREE.Vector2(x, z)), []);
const QUAD_FACES = [[0, 1, 2], [0, 2, 3]];
const RECT = [[-.5,-.5], [.5,-.5], [.5,.5], [-.5,.5]];

// Tiny optional painted asset IDs, built from flat strips (no texture or font dependency).
const GLYPHS = {
  A:'25755', B:'65656', C:'34443', D:'65556', E:'74647', F:'74644', G:'34553',
  H:'55755', I:'72227', J:'11152', K:'55655', L:'44447', M:'57555', N:'67555',
  O:'25552', P:'65644', Q:'25573', R:'65655', S:'34216', T:'72222', U:'55557',
  V:'55552', W:'55575', X:'55255', Y:'55222', Z:'71247',
  0:'25752', 1:'26227', 2:'61247', 3:'61216', 4:'55711', 5:'74616',
  6:'34653', 7:'71122', 8:'25252', 9:'35616', '-':'00700', ' ':'00000',
};

function batch() {
  return { pos: [], nor: [], rgb: [], idx: [] };
}

function mesh(data, material, name, ox, oz) {
  if (!data.idx.length) return null;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(data.pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(data.nor, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(data.rgb, 3));
  g.setIndex(data.idx);
  g.computeBoundingBox();
  g.computeBoundingSphere();
  const m = new THREE.Mesh(g, material);
  m.name = name;
  m.position.set(ox, 0, oz);
  return m;
}

function builder(solid, height, flip, ox, oz, enamel, lit) {
  const alongZ = solid.d > solid.w;
  const length = Math.max(solid.w, solid.d);
  const depth = Math.min(solid.w, solid.d);
  const s = depth / length;
  const sign = flip ? -1 : 1;
  const c = alongZ ? 0 : sign;
  const r = alongZ ? sign : 0;
  const cx = solid.x - ox, cz = solid.z - oz;
  const p = new THREE.Vector3(), n = new THREE.Vector3();
  const center = new THREE.Vector3(), size = new THREE.Vector3();
  const matrix = new THREE.Matrix4(), normal = new THREE.Matrix3();
  const rotation = new THREE.Quaternion(), identity = new THREE.Quaternion();
  const from = new THREE.Vector3(), to = new THREE.Vector3();

  function material(ink) {
    return ink === 'mint' ? lit : enamel;
  }

  function addPoint(data, x, y, z, nx, ny, nz, col) {
    data.pos.push(cx + c*x - r*z, y, cz + r*x + c*z);
    data.nor.push(c*nx - r*nz, ny, r*nx + c*nz);
    data.rgb.push(col.r, col.g, col.b);
  }

  function stamp(geometry, ink, q = identity) {
    const data = material(ink), col = PAINT[ink] || ink;
    const initial = data.pos.length / 3;
    const { position, normal: normals } = geometry.attributes;
    matrix.compose(center, q, size);
    normal.getNormalMatrix(matrix);
    for (let i = 0; i < position.count; i++) {
      p.fromBufferAttribute(position, i).applyMatrix4(matrix);
      n.fromBufferAttribute(normals, i).applyNormalMatrix(normal);
      addPoint(data, p.x, p.y, p.z, n.x, n.y, n.z, col);
    }
    const index = geometry.index?.array;
    if (index) {
      for (let i = 0; i < index.length; i++) data.idx.push(initial + index[i]);
    } else {
      for (let i = 0; i < position.count; i++) data.idx.push(initial + i);
    }
  }

  function shape(geometry, x, y, z, w, h, d, ink) {
    center.set(x*length, y*height, z*depth);
    size.set(w*length, h*height, d*depth);
    stamp(geometry, ink);
  }

  function pipe(a, b, radius, ink = 'bone') {
    from.set(a[0]*length, a[1]*height, a[2]*depth);
    to.set(b[0]*length, b[1]*height, b[2]*depth);
    center.copy(from).lerp(to, .5);
    to.sub(from);
    const len = to.length();
    if (len === 0) return;
    const dia = radius*2*Math.min(depth, height);
    size.set(dia, len, dia);
    rotation.setFromUnitVectors(Y, to.multiplyScalar(1 / len));
    stamp(DRUM, ink, rotation);
  }

  function drumX(x, y, z, w, h, d, ink) {
    center.set(x*length, y*height, z*depth);
    size.set(h*height, w*length, d*depth);
    stamp(DRUM, ink, X_AXIS);
  }

  function stencil(x, y, z, w, d, ink, outline = RECT, faces = QUAD_FACES) {
    const data = material(ink), col = PAINT[ink];
    const start = data.pos.length / 3;
    for (const [vx, vz] of outline) {
      addPoint(data, (x + vx*w)*length, y*height, (z + vz*d)*depth, 0, 1, 0, col);
    }
    for (const [a, b, f] of faces) {
      const u = outline[a], v = outline[b], q = outline[f];
      const ccw = (v[0]-u[0])*(q[1]-u[1]) > (v[1]-u[1])*(q[0]-u[0]);
      data.idx.push(start + a, start + (ccw ? f : b), start + (ccw ? b : f));
    }
  }

  const box = (...args) => shape(BOX, ...args);
  const roof = (...args) => shape(GABLE, ...args);
  const drum = (...args) => shape(DRUM, ...args);
  const shoulder = (...args) => shape(SHOULDER, ...args);

  function hazard(x, y, z, w, d, count = 5) {
    stencil(x, y, z, w, d, 'dark');
    for (let i = 0; i < count; i++) {
      stencil(x + (i - (count - 1) / 2)*w/count, y + .0008, z,
        w/count*.87, d*.71, 'ochre', SLASH);
    }
  }

  function id(x, y, z, w, d) {
    const text = typeof solid.label === 'string' || typeof solid.label === 'number'
      ? String(solid.label).toUpperCase().replace(/[^A-Z0-9 -]/g, '').trim().slice(0, 8) : '';
    if (!text) return;
    const unit = Math.min(w / (text.length*4 - 1), d*s/5);
    const row = unit/s;
    const left = x - (text.length*4 - 1)*unit/2;
    for (let i = 0; i < text.length; i++) {
      const glyph = GLYPHS[text[i]];
      for (let j = 0; j < 5; j++) {
        const mask = Number(glyph[j]);
        for (let k = 0; k < 3;) {
          if (!(mask & (4 >> k))) { k++; continue; }
          let span = 1;
          while (k + span < 3 && mask & (4 >> (k + span))) span++;
          stencil(left + (i*4 + k + span/2)*unit, y, z + (j - 2)*row,
            (span - .09)*unit, .91*row, 'cream');
          k += span;
        }
      }
    }
  }

  return {
    s, hash: solid.hash, box, roof, drum, drumX, shoulder, pipe, stencil, id, hazard,
    bolt: (x, y, z, w, d, ink = 'mint') => stencil(x, y, z, w, d, ink, BOLT, BOLT_FACES),
    accent(ink) {
      const a = solid.accent;
      const named = a === 'salmon' ? 'coral' : a === 'desat-teal' ? 'teal' : a;
      const hex = (typeof a === 'string' && /^#[\da-f]{6}$/i.test(a)) ||
        (Number.isInteger(a) && a >= 0 && a <= 0xffffff);
      const tint = typeof named === 'string' && Object.hasOwn(PAINT, named) ? PAINT[named]
        : hex ? new THREE.Color(a) : null;
      return tint ? PAINT[ink].clone().lerp(tint, ink === 'coral' ? .23 : .5) : ink;
    },
  };
}

function pad(b, d = .936) {
  b.box(0, .023, 0, .952, .046, d, 'peacock');
}

function door(b, x, z, w, h = .18) {
  const y = .063 + h/2;
  b.box(x, y, z, w*1.13, h*1.12, .024, 'dark');
  b.box(x, y, z + .012, w, h, .016, 'teal');
  for (let i = 1; i < 5; i++) {
    b.box(x, .063 + h*i/5, z + .022, w, .006, .004, 'peacock');
  }
  b.box(x, y + h*.52, z + .022, w*.62, .012, .016, 'ochre');
}

function louver(b, x, y, z, w, h, d) {
  b.box(x, y + h/2, z, w, h, d, 'bone');
  b.box(x, y + h + .004, z, w*.85, .008, d*.86, 'dark');
  for (let j = -2; j <= 2; j++) b.box(x, y + h + .011, z + j*d*.145, w*.73, .008, d*.06, 'pale');
}

// Enamel frames, chunky mint glass and opaque clamps, in one repeated rhythm.
function collector(b, x, y, z, w, d, count) {
  b.box(x, y + .017, z, w, .034, d, 'dark');
  const pitch = w/(count + .38), bar = pitch*.66;
  for (let i = 0; i < count; i++) {
    const u = x + (i - (count - 1)/2)*pitch;
    b.box(u, y + .043, z, bar, .04, d*.83, 'glass');
    b.box(u, y + .066, z, bar*.78, .018, d*.73, 'mint');
    b.box(u, y + .077, z - d*.291, bar*.84, .018, d*.13, 'cream');
    b.box(u, y + .077, z + d*.291, bar*.84, .018, d*.13, 'cream');
  }
}

function exchange(b) {
  pad(b);
  const { box, s } = b;
  box(0, .087, -.045, .878, .083, .702, 'dark');
  box(0, .215, -.045, .853, .196, .683, 'cream');
  box(0, .317, -.045, .877, .047, .707, 'teal');
  box(0, .365, -.045, .909, .052, .747, b.accent('coral'));
  box(0, .397, -.045, .898, .013, .728, 'tile');
  box(-.168, .451, -.051, .481, .099, .497, 'teal');
  box(-.168, .507, -.051, .45, .019, .455, 'cream');
  box(-.168, .523, -.051, .406, .019, .406, 'dark');
  b.bolt(-.168, .534, -.051, Math.min(.287, .31*s), .283);
  b.id(-.168, .534, .111, .22, .037);
  collector(b, .233, .404, -.087, .326, .477, 3);
  box(.232, .424, .225, .306, .04, .096, 'oxide');
  for (const x of [.126, .233, .340]) box(x, .452, .225, .058, .016, .054, 'ochre');
  door(b, -.233, .304, .227, .194);
  b.hazard(-.233, .047, .405, .222, .075);
  b.hazard(.325, .047, .404, .151, .071, 4);
  b.pipe([.045,.145,.351], [.338,.145,.351], .025, 'peacock');
  b.pipe([.338,.145,.351], [.338,.289,.351], .025, 'peacock');
  box(.338, .145, .351, .048*s, .046, .051, 'peacock');
  box(.338, .287, .329, .072*s, .069, .076, 'teal');
  for (const x of [-.377, .026]) box(x, .231, .302, .038, .135, .024, 'pale');
}

function vessel(b, x, z, wx, dz, shell, cap, y = 0) {
  const { drum, shoulder } = b;
  drum(x, y + .085, z, wx, .092, dz, 'dark');
  drum(x, y + .14, z, wx*.955, .048, dz*.955, 'bone');
  drum(x, y + .266, z, wx*.927, .217, dz*.927, shell);
  drum(x, y + .209, z, wx*.96, .03, dz*.96, 'peacock');
  drum(x, y + .356, z, wx*.961, .036, dz*.961, cap);
  shoulder(x, y + .401, z, wx*.963, .054, dz*.963, cap);
  drum(x, y + .434, z, wx*.807, .025, dz*.807, 'dark');
  drum(x, y + .45, z, wx*.704, .014, dz*.704, 'mint');
  drum(x, y + .459, z, wx*.579, .011, dz*.579, 'peacock');
}

function rotor(b, x, z, wx, dz) {
  const fan = [[-.13,-.17], [.25,-.85], [.75,-.74], [.24,.09]];
  for (let i = 0; i < 5; i++) {
    const a = i*Math.PI*2/5, c = Math.cos(a), s = Math.sin(a);
    const blade = fan.map(([u, v]) => [c*u - s*v, s*u + c*v]);
    b.stencil(x, .4655, z, wx*.292, dz*.292, 'pale', blade);
  }
  b.drum(x, .474, z, wx*.109, .022, dz*.109, 'cream');
}

function condensers(b) {
  pad(b);
  const { box, s } = b, wx = Math.min(.372, .623*s), dz = wx/s;
  box(0, .064, -.032, .873, .053, .743, 'teal');
  vessel(b, -.232, -.037, wx, dz, 'cream', b.accent('teal'));
  vessel(b, .232, -.037, wx, dz, 'pale', b.accent('coral'));
  rotor(b, -.232, -.037, wx, dz);
  rotor(b, .232, -.037, wx, dz);
  const z = Math.min(.382, dz/2 + .058);
  b.pipe([-.232,.138,z], [.232,.138,z], .025, 'bone');
  for (const x of [-.232, .232]) {
    b.pipe([x,.138,z], [x,.138,dz*.37-.037], .027, 'teal');
    b.drum(x, .14, z, .078*s, .058, .078, 'peacock');
  }
  louver(b, 0, .092, -.028, .086, .198, .296);
  b.hazard(0, .047, .426, .253, .066);
  b.id(0, .091, -.325, .27, .058);
}

function transfer(b) {
  pad(b, .878);
  const { box, roof, s } = b;
  box(0, .083, 0, .898, .073, .701, 'peacock');
  box(0, .221, 0, .873, .222, .666, b.hash & 2 ? 'pale' : 'cream');
  box(0, .32, 0, .893, .042, .703, 'teal');
  box(0, .349, 0, .93, .034, .756, 'oxide');
  roof(0, .397, 0, .905, .14, .744, b.accent('coral'));
  for (const x of [-.41, -.185, .178, .417]) roof(x, .398, 0, .016, .14, .757, 'tile');
  box(0, .472, 0, .798, .017, .205, 'oxide');
  box(-.247, .485, 0, .232, .015, .188, 'dark');
  b.bolt(-.247, .493, 0, Math.min(.168, .171*s), .138, 'cream');
  collector(b, .164, .481, 0, .316, .185, 4);
  b.id(-.038, .481, 0, .126, .1);
  for (const x of [-.289, .014, .302]) {
    door(b, x, .336, .176, .177);
    b.hazard(x, .047, .407, .163, .056, 4);
    box(x + .112, .187, .341, .023, .181, .023, 'bone');
  }
  b.pipe([-.363,.261,-.377], [.368,.261,-.377], .032, 'teal');
  for (const x of [-.362, .365]) box(x, .262, -.363, .054*s, .082, .104, 'dark');
}

function relay(b) {
  pad(b);
  const { box, s } = b;
  box(-.225, .252, .046, .428, .417, .673, 'cream');
  box(-.225, .367, .046, .445, .19, .699, 'teal');
  box(-.225, .468, .046, .46, .056, .714, b.accent('coral'));
  box(-.225, .532, -.093, .31, .08, .354, 'oxide');
  box(-.225, .583, -.093, .327, .027, .374, 'cream');
  box(-.249, .617, -.093, .113, .042, .294, 'peacock');
  box(-.249, .650, -.093, .089, .03, .257, 'dark');
  box(-.249, .67, -.093, .057, .019, .202, 'mint');
  b.id(-.225, .497, .267, .273, .093);
  box(.204, .154, -.129, .422, .226, .561, 'teal');
  box(.204, .284, -.129, .447, .048, .595, 'pale');
  collector(b, .192, .308, -.145, .371, .395, 3);
  louver(b, .2, .046, .272, .253, .124, .187);
  b.hazard(.203, .047, .414, .276, .069);
  b.pipe([.027,.193,.273], [.027,.415,.273], .033, 'oxide');
  b.pipe([.027,.415,.273], [-.057,.415,.273], .033, 'oxide');
  box(.027, .415, .273, .067*s, .062, .063, 'coral');
  box(.021, .19, .273, .097*s, .044, .085, 'dark');
  door(b, -.261, .386, .219);
}

function storageTank(b) {
  pad(b, .895);
  if (b.s >= .64) {
    const dz = .724, wx = dz*b.s;
    vessel(b, 0, -.023, wx, dz, 'cream', b.accent('teal'));
    b.drum(0, .474, -.023, wx*.48, .022, dz*.48, 'dark');
    b.bolt(0, .486, -.023, wx*.31, dz*.224);
    b.id(0, .486, -.132, wx*.25, .038);
    b.hazard(0, .047, .389, .356, .073);
  } else {
    const { box, drumX } = b;
    for (const x of [-.245, .245]) {
      box(x, .106, -.022, .144, .125, .644, 'peacock');
      box(x, .072, -.022, .185, .048, .75, 'teal');
    }
    drumX(0, .268, -.022, .788, .39, .70, b.accent('teal'));
    for (const x of [-.3, .3]) drumX(x, .268, -.022, .069, .414, .741, 'cream');
    for (const x of [-.402, .402]) drumX(x, .268, -.022, .027, .352, .633, 'peacock');
    box(0, .461, -.022, .406, .055, .236, 'dark');
    b.bolt(-.125, .4895, -.022, Math.min(.12, .262*b.s), .178);
    b.id(.078, .4895, -.022, .218, .166);
    b.hazard(0, .047, .405, .34, .053);
  }
}

function cargo(b) {
  const { box } = b;
  box(0, .035, 0, .918, .07, .906, 'dark');
  box(0, .152, 0, .861, .188, .814, b.hash & 2 ? 'teal' : 'cream');
  box(0, .25, 0, .917, .056, .884, b.accent(b.hash & 2 ? 'pale' : 'coral'));
  for (const x of [-.31, .31]) {
    box(x, .162, 0, .083, .202, .867, 'peacock');
    box(x, .283, 0, .083, .028, .885, 'peacock');
  }
  box(0, .284, 0, .359, .026, .463, 'dark');
  b.bolt(-.054, .298, 0, Math.min(.113, .242*b.s), .244, 'cream');
  b.id(.084, .298, 0, .144, .162);
  for (const z of [-.361, .361]) b.hazard(0, .279, z, .406, .089);
}

function barrier(b) {
  const { box, s } = b;
  box(0, .032, 0, .929, .064, .908, 'dark');
  box(0, .151, 0, .901, .196, .655, b.accent('teal'));
  box(0, .226, 0, .899, .035, .706, 'cream');
  box(0, .27, 0, .924, .055, .732, 'peacock');
  const count = Math.min(8, Math.max(2, Math.ceil(.78/s)));
  for (let j = 0; j < count; j++) {
    const x = (j - (count - 1)/2)*.803/(count - 1);
    box(x, .132, 0, Math.min(.095, .32*s), .162, .856, 'bone');
    box(x, .283, 0, Math.min(.088, .32*s), .054, .78, 'ochre');
  }
  const space = .803 / (count - 1);
  if (count % 2 === 0) b.id(0, .2985, .185, space*.66, .186);
  for (let j = 0; j < count - 1; j++) {
    b.hazard((j - (count - 2)/2)*space, .2985,
      count % 2 === 0 && j === (count - 2)/2 ? -.148 : 0, space*.72, .293, 3);
  }
}

const PROFILE = {
  exchange: [exchange, .534, .55],
  condensers: [condensers, .485, .51],
  transfer: [transfer, .567, .45],
  relay: [relay, .6795, .59],
  tank: [storageTank, .4895, .46],
  crate: [cargo, .298, .26],
  wall: [barrier, .310, .49],
};

function mix(n) {
  n = Math.imul(n ^ (n >>> 16), 0x7feb352d);
  n = Math.imul(n ^ (n >>> 15), 0x846ca68b);
  return (n ^ (n >>> 16)) >>> 0;
}

/**
 * Procedural Flux Ridge props. Solids use center x/z, full w/d and optional
 * total height h; geometry is grounded at Y=0. Only industry-owned kinds
 * (building, tank, wall, crate) are rendered. update(time) takes seconds.
 */
export function makeIndustry({ bounds, solids, seed = 250, simple = false }) {
  const root = new THREE.Group();
  root.name = 'Flux Ridge · Industry';
  const enamel = batch(), lit = batch();
  const items = [];
  const minX = Number.isFinite(bounds?.minX) ? bounds.minX : 0;
  const minZ = Number.isFinite(bounds?.minZ) ? bounds.minZ : 0;
  const ox = Number.isFinite(bounds?.maxX) ? minX/2 + bounds.maxX/2 : minX;
  const oz = Number.isFinite(bounds?.maxZ) ? minZ/2 + bounds.maxZ/2 : minZ;
  for (const solid of solids ?? []) {
    if (!solid || !['building', 'tank', 'wall', 'crate'].includes(solid.kind)) continue;
    const { x, z, w, d } = solid;
    if (![x, z, w, d].every(Number.isFinite) || w <= 0 || d <= 0) continue;
    const hash = mix((seed | 0) ^ mix((x - minX)*32 | 0) ^ mix(((z - minZ)*32 | 0) ^ 0x63f6e1));
    const style = solid.kind === 'building' ? (Math.max(w, d)/Math.min(w, d) > 2.55 ? 'transfer' : null)
      : solid.kind;
    items.push({ ...solid, hash, style });
  }
  items.sort((a, b) => a.hash - b.hash || a.x - b.x || a.z - b.z || a.w - b.w || a.d - b.d);
  // Anchor the district with the largest compact building, then cycle the other
  // silhouettes in hashed spatial order so even short solid lists have variety.
  let flagship;
  for (const item of items) {
    if (!item.style && (!flagship || item.w*item.d > flagship.w*flagship.d)) flagship = item;
  }
  if (flagship) flagship.style = 'exchange';
  const styles = ['condensers', 'relay', 'transfer', 'exchange'];
  let next = 0;
  for (const item of items) {
    const [model, top, ratio] = PROFILE[item.style ?? styles[next++ % styles.length]];
    const target = Number.isFinite(item.h) && item.h > 0 ? item.h : Math.min(item.w, item.d)*ratio;
    model(builder(item, target/top, item.hash & 1, ox, oz, enamel, lit));
  }

  const shaded = (options, roughness) => simple
    ? new THREE.MeshLambertMaterial(options)
    : new THREE.MeshStandardMaterial({...options, roughness});
  if (enamel.idx.length) {
    const shell = mesh(enamel, shaded({vertexColors: true},.79), 'Batched enamel & hardware', ox, oz);
    shell.castShadow = true;
    shell.receiveShadow = true;
    root.add(shell);
  }
  let emit;
  if (lit.idx.length) {
    emit = shaded({vertexColors:true, emissive:'#35bfa9',emissiveIntensity:.42},.63);
    root.add(mesh(lit, emit, 'Batched peppermint cells', ox, oz));
  }
  return {
    root,
    update(time) {
      if (emit && Number.isFinite(time)) emit.emissiveIntensity = .42 + .105*Math.sin(time*1.75);
    },
  };
}
