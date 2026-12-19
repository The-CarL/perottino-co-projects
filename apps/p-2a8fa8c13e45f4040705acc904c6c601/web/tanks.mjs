import * as THREE from '/vendor/three.module.js';

// Iron Meridian vehicle kit. Y is up, +Z is forward, and the origin is at ground
// level between the tracks. All geometry is local, with no textures or lights.
const COMMON = {
  rubber: 0x25282a, tread: 0x373b3c, pad: 0x4c4d49,
  shadow: 0x272c2d, lower: 0x454948, steel: 0x646966,
  well: 0x161e21,
};
const FACTIONS = {
  amber: {
    deck: 0x797267, edge: 0x938375, paint: 0xab5738,
    bright: 0xcf8355, dark: 0x6e402e, ink: 0xe0c29b, light: 0xffa54d,
  },
  cyan: {
    deck: 0x67777a, edge: 0x8b9a9b, paint: 0x39787b,
    bright: 0x60a4a7, dark: 0x2b555b, ink: 0xaed7d5, light: 0x78efff,
  },
};

// Each rigid assembly is a single flat-shaded vertex-color batch. No per-detail
// Mesh objects/material switches; only emissive optics get a separate batch.
class Batch {
  positions = [];
  colors = [];
  palette = new Map();

  face(points, hex, reverse = false) {
    let color = this.palette.get(hex);
    if (!color) {
      color = new THREE.Color(hex);
      this.palette.set(hex, color);
    }
    for (let i = 1; i < points.length - 1; i++) {
      const b = reverse ? i + 1 : i;
      const c = reverse ? i : i + 1;
      this.positions.push(...points[0], ...points[b], ...points[c]);
      for (let j = 0; j < 3; j++) this.colors.push(color.r, color.g, color.b);
    }
  }

  // Rings are CCW when viewed from the positive extrusion axis.
  stack(rings, bands, bottom, top) {
    if (bottom != null) this.face(rings[0], bottom, true);
    for (let k = 1; k < rings.length; k++) {
      const a = rings[k - 1], b = rings[k];
      for (let i = 0; i < a.length; i++) {
        const j = (i + 1) % a.length;
        const color = bands[k - 1];
        this.face([a[i], a[j], b[j], b[i]], Array.isArray(color) ? color[i] : color);
      }
    }
    if (top != null) this.face(rings.at(-1), top);
  }

  geometry(compact=false) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.positions, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.colors, 3));
    g.computeVertexNormals();
    if(compact){
      const n=g.getAttribute('normal'), c=g.getAttribute('color');
      for(let i=0;i<n.count;i++){
        const v=.59+.88*Math.max(0,n.getY(i))+.12*Math.abs(n.getX(i));
        c.setXYZ(i,c.getX(i)*v*1.05,c.getY(i)*v,c.getZ(i)*v*.94);
      }
      g.deleteAttribute('normal');
    }
    g.computeBoundingBox();
    g.computeBoundingSphere();
    return g;
  }
}

// Horizontal octagon; back/front chamfers may differ to make a prow.
function ring(x, y, z, w, l, rear, nose = rear) {
  const a = x - w / 2, b = x + w / 2, r = z - l / 2, f = z + l / 2;
  // Chamfer depth is independent of its width on short/wide armor plates.
  const dr = Math.min(rear, l * .45), df = Math.min(nose, l * .45);
  return [
    [a + rear, y, r], [a, y, r + dr], [a, y, f - df], [a + nose, y, f],
    [b - nose, y, f], [b, y, f - df], [b, y, r + dr], [b - rear, y, r],
  ];
}

function slab(g, x, z, sections, bands, top) {
  g.stack(sections.map(s => ring(x, s[0], z, ...s.slice(1))), bands, COMMON.shadow, top);
}

function block(g, x, y, z, w, h, l, side, top = side, yaw = 0) {
  const cos = Math.cos(yaw), sin = Math.sin(yaw);
  const pts = [[-w/2,-l/2], [-w/2,l/2], [w/2,l/2], [w/2,-l/2]];
  const r = dy => pts.map(([a,b]) => [x + a*cos + b*sin, y + dy, z + b*cos - a*sin]);
  g.stack([r(-h/2), r(h/2)], [side], side, top);
}

// Profile [distance along axis, radius, color of band leading to this ring].
// An equal-distance ring makes a shoulder; an inward/backward ring forms a bore.
function tube(g, origin, profile, sides, axis, end, phase = Math.PI / sides) {
  const [x,y,z] = origin;
  const rings = profile.map(([d,r]) => Array.from({length: sides}, (_, i) => {
    const a = i * 2 * Math.PI / sides + phase;
    const u = r * Math.cos(a), v = r * Math.sin(a);
    if (axis === 'x') return [x+d, y+v, z-u];
    if (axis === 'y') return [x+u, y+d, z-v];
    return [x+u, y+v, z+d];
  }));
  g.stack(rings, profile.slice(1).map(p => p[2]), COMMON.shadow, end);
}

function runningGear(g, cyan, p, compact) {
  // Lozenge-shaped closed belts; beveled shoulders expose the separate shoes.
  const profile = [
    [.028,-1.06], [.19,-1.43], [.43,-1.43], [.55,-1.19],
    [.55,1.16], [.43,1.44], [.21,1.44], [.028,1.08],
  ];
  for (const sign of [-1, 1]) {
    const x = sign * (cyan ? .795 : .801);
    const width = cyan ? .296 : .363;
    const ringAt = (dx, k) => profile.map(([y,z]) => [x+dx, .29+(y-.29)*k, z*k]);
    g.stack([
      ringAt(-width/2, .938), ringAt(-width/2+.025, 1),
      ringAt(width/2-.025, 1), ringAt(width/2, .938),
    ], [COMMON.pad, COMMON.rubber, COMMON.pad], COMMON.tread, COMMON.tread);

    for (let i = 0; i < 14; i+=compact?2:1) {
      const z = -1.105 + i * .17;
      block(g,x,.556,z,width*.97,.035,.122,COMMON.tread,i%3 === 1 ? COMMON.pad : COMMON.tread);
      if(!compact)block(g,x+sign*width*.49,.40,z,.033,.078,.124,COMMON.tread,COMMON.pad);
    }
    for (const z of [-1.26,1.24]) {
      block(g,x,.493,z,width*.95,.055,.108,COMMON.tread,COMMON.pad);
    }
    // Overlapping wheel rims and inboard steel suspension runs, not floating tires.
    for (const [i,z] of [-1.155,-.71,-.24,.24,.71,1.16].entries()) {
      const r = i === 0 || i === 5 ? .151 : .174;
      const face = x + sign*(width/2);
      if(compact){
        const lo=sign>0?-.018:-.046, hi=sign>0?.046:.018;
        tube(g,[face,.256,z],[[lo,r],[hi,r,COMMON.lower]],6,'x',COMMON.pad);
        continue;
      }
      const offsets = sign > 0
        ? [[-.018,r],[.017,r,COMMON.rubber],[.032,r*.86,COMMON.steel],[.032,r*.53,COMMON.lower],[.046,r*.47,COMMON.pad]]
        : [[-.046,r*.47],[-.032,r*.53,COMMON.pad],[-.032,r*.86,COMMON.lower],[-.017,r,COMMON.steel],[.018,r,COMMON.rubber]];
      tube(g,[face,.256,z],offsets,10,'x',sign>0 ? p.dark : COMMON.rubber);
      // One small hub fastener per wheel, lit on either flank.
      const lo = sign > 0 ? .046 : -.053;
      tube(g,[face,.256,z],[[lo,.035],[lo+.007,.035,p.edge]],6,'x',p.edge);
    }
    block(g,x+sign*(width/2+.014),.425,-.015,.072,.078,1.71,COMMON.lower,p.edge);
  }
}

function hull(g, glow, p, cyan, compact) {
  runningGear(g, cyan, p, compact);
  const bevel = cyan ? .33 : .17;
  slab(g,0,0,[
    [.112,1.16,2.60,.14,bevel], [.33,1.56,2.89,.16,bevel],
    [.62,1.55,2.89,.16,bevel], [.795,1.20,2.56,.22,bevel+.11],
  ], [COMMON.lower, p.dark, [p.edge,p.deck,p.deck,p.edge,p.edge,p.deck,p.deck,p.edge]],p.deck);

  // Front glacis and side skirts. Amber's blunt segmented shoulders contrast
  // with Cyan's split swept fenders and narrow pointed front armor.
  if (cyan) {
    slab(g,0,.978,[ [.63,1.35,.9,.125,.37],[.749,1.36,.89,.115,.42],
      [.827,1.06,.64,.15,.41] ],[p.dark,p.paint],p.paint);
    for (const s of [-1,1]) {
      for (const [z,l] of [[-.72,1.17],[.72,.92]]) {
        slab(g,s*.75,z,[ [.525,.365,l,.11,.16],[.63,.391,l,.13,.18],
          [.735,.28,l-.08,.10,.137]], [p.dark,p.deck],p.edge);
      }
      block(g,s*.737,.743,.66,.123,.015,.28,p.dark,p.paint,s*.24);
      block(g,s*.737,.752,.66,.037,.009,.24,p.ink,p.ink,s*.24);
    }
  } else {
    slab(g,0,1.12,[ [.435,1.49,.64,.09,.20],[.66,1.62,.66,.08,.23],
      [.815,1.31,.42,.075,.13]], [p.dark,p.paint],p.paint);
    for (const s of [-1,1]) {
      for (const z of [-.814,-.057,.702]) {
        slab(g,s*.758,z,[ [.51,.373,.73,.064],[.66,.404,.73,.078],
          [.728,.311,.658,.065]], [p.dark,p.paint],p.paint);
        block(g,s*.879,.733,z,.035,.010,.45,p.bright);
      }
      for (let i=0;i<3;i++) {
        block(g,s*.58,.825,1.013+i*.077,.16,.011,.033,p.ink,p.ink,s*.50);
      }
    }
  }

  // Recessed rear powerpack with patterned louvers and flank exhausts.
  slab(g,0,-.996,[ [.765,.905,.59,.065],[.831,.925,.57,.071],
    [.854,.85,.50,.054]], [COMMON.lower,p.edge],COMMON.well);
  for (let i=0;i<6;i++) {
    block(g,0,.86,-1.188 + i*.076,.737,.023,.032,COMMON.shadow,i%2 ? p.deck : p.edge);
  }
  block(g,0,.872,-.996,.063,.017,.475,COMMON.steel,p.edge);
  for (const s of [-1,1]) {
    const x=s*.597;
    block(g,x,.74,-1.018,.149,.136,.53,COMMON.shadow,p.dark);
    for (let i=0;i<4;i++) {
      block(g,x,.819,-1.203 + i*.122,.12,.024,.038,COMMON.steel,p.edge);
    }
    // Armored running lights, arranged across the front rather than pointing at the sky.
    block(g,s*.523,.654,1.362,.208,.14,.151,COMMON.well,p.dark);
    block(glow,s*.523,.687,1.439,.139,.034,.018,p.light);
    block(glow,s*.523,.729,1.394,.093,.010,.045,p.light);
    block(g,s*.408,.583,-1.421,.163,.082,.087,COMMON.well);
    block(glow,s*.408,.596,-1.464,.104,.018,.013,p.light);
  }
  // Turret race remains on the chassis when the gun rotates.
  tube(g,[0,.785,cyan ? .02 : .065],[[0,.578],[.065,.578,COMMON.shadow],
    [.095,.523,COMMON.steel]],12,'y',COMMON.lower);
}

function turretArmor(g, glow, p, cyan, variant) {
  const w = variant === 'heavy' ? 1.09 : variant === 'scout' ? .90 : 1;
  if (cyan) {
    slab(g,0,-.105,[ [.045,1.045*w,1.22,.17,.33],[.185,1.262*w,1.37,.25,.43],
      [.348,1.09*w,1.22,.22,.40],[.403,.956*w,1.06,.18,.34]],
    [COMMON.shadow,p.paint,p.edge],p.deck);
    // Split glacis: two wedge crests framing the gun axis; long inlaid insignia.
    for (const s of [-1,1]) {
      slab(g,s*.359*w,-.105,[ [.31,.295*w,1.01,.07,.13], [.418,.274*w,.99,.073,.111],
        [.452,.191*w,.85,.06,.077]], [p.dark,p.bright],p.paint);
      block(g,s*.344*w,.455,-.041,.032,.012,.52,p.ink,p.ink,s*.07);
      block(g,s*.454*w,.332,.15,.132,.084,.234,COMMON.well);
      block(glow,s*.454*w,.376,.176,.073,.010,.128,p.light,p.light,s*.08);
    }
  } else {
    slab(g,0,-.064,[ [.045,1.11*w,1.02,.14,.13],[.183,1.38*w,1.20,.15,.20],
      [.34,1.29*w,1.12,.12,.19],[.416,1.105*w,.984,.11,.15]],
    [COMMON.shadow,p.paint,p.edge],p.deck);
    for (const s of [-1,1]) {
      slab(g,s*.473*w,.115,[ [.241,.352*w,.634,.075,.099],[.341,.349*w,.644,.078,.103],
        [.427,.267*w,.49,.072,.087]], [p.dark,p.paint],p.paint);
      block(g,s*.469*w,.432,.196,.164,.016,.117,p.bright);
      for (let i=0;i<3;i++) {
        block(g,s*.468*w,.443,.155+i*.04,.128,.006,.017,p.ink,p.ink,s*.12);
      }
    }
    // Offset rangefinder makes the large turret immediately asymmetric from above.
    slab(g,-.348*w,-.084,[ [.382,.26,.34,.04],[.482,.268,.33,.046],
      [.507,.216,.248,.034]], [COMMON.shadow,p.edge],p.dark);
    block(g,-.348*w,.464,.078,.196,.077,.056,COMMON.well);
    block(glow,-.348*w,.471,.108,.132,.032,.010,p.light);
    block(glow,-.348*w,.509,-.053,.102,.012,.082,p.light);
  }

  // Offset command hatch and a compact protective brow around the gun mount.
  tube(g,[.145*w,0,-.29],[[.40,.162],[.439,.162,COMMON.lower],
    [.454,.139,p.edge]],10,'y',p.deck);
  block(g,.145*w,.461,-.29,.107,.019,.042,COMMON.shadow,p.edge);
  slab(g,0,.382,[ [.122,.398,.35,.06],[.202,.485,.37,.073],
    [.338,.44,.35,.065],[.367,.347,.264,.045]], [COMMON.lower,COMMON.steel,p.edge],COMMON.lower);
  block(g,0,.386,.402,.20,.039,.12,COMMON.well);
  block(glow,0,.41,.424,.127,.011,.035,p.light);
  for (let i=0;i<(variant === 'heavy' ? 3 : variant === 'scout' ? 1 : 2);i++) {
    block(g,-.065-i*.055,.421,-.391,.028,.012,.108,p.ink);
  }
}

function gun(g, p, cyan, variant) {
  const reach = (cyan ? 1.73 : 1.50) + (variant === 'heavy' ? .085 : variant === 'scout' ? -.16 : 0);
  const r = (cyan ? .078 : .103) * (variant === 'heavy' ? 1.13 : 1);
  tube(g,[0,0,0],[
    [0,r*1.53], [.227,r*1.53,COMMON.lower], [.303,r*1.24,p.edge],
    [.374,r*1.24,p.paint], [.405,r,COMMON.shadow],
    [reach-.303,r,COMMON.steel], [reach-.276,r*1.19,p.edge],
    [reach-.208,r*1.19,p.paint], [reach-.185,r,COMMON.shadow],
  ],8,'z',COMMON.shadow);
  // Faceted compensator with an actual recessed opening; no bright dot decal.
  tube(g,[0,0,0],[
    [reach-.199,r], [reach-.162,r*1.54,COMMON.lower],
    [reach-.038,r*1.54,p.deck], [reach,r*1.27,p.edge],
    [reach,r*.71,COMMON.steel], [reach-.129,r*.67,COMMON.well],
  ],8,'z',COMMON.well);
  if (cyan) {
    for (const x of [-r*.54,r*.54]) {
      block(g,x,r*.96,.82,.026,.026,.65,p.dark,p.bright);
    }
  }
  return reach;
}

const SKINS = {
  carbon: {deck:0x353c42,edge:0x77838a,paint:0x475059,bright:0x8c9ca8,dark:0x292e33,ink:0xc1cbd1},
  cobalt: {deck:0x394b67,edge:0x6583a5,paint:0x3a62a3,bright:0x7aa4db,dark:0x304267,ink:0xb1c9ee},
  ember: {deck:0x68544c,edge:0x9d7562,paint:0xae462a,bright:0xe18053,dark:0x723c32,ink:0xf7c687},
};
const cache = new Map();
function build(team, variant, skin, compact) {
  const cyan = team === 'cyan', p = {...FACTIONS[team],...SKINS[skin]};
  const base = new Batch(), baseGlow = new Batch(), head = new Batch();
  const headGlow = new Batch(), barrel = new Batch();
  hull(base,baseGlow,p,cyan,compact);
  turretArmor(head,headGlow,p,cyan,variant);
  const reach = gun(barrel,p,cyan,variant);
  const Armor=compact?THREE.MeshBasicMaterial:THREE.MeshLambertMaterial;
  const armor = new Armor({vertexColors:true});
  const optics = new THREE.MeshBasicMaterial({color:p.light,toneMapped:false});
  return {
    refs:0, reach, armor, optics,
    geometry:[base,baseGlow,head,headGlow,barrel].map((batch,i)=>batch.geometry(compact&&i%2===0)),
  };
}

/**
 * Create an Amber siege or Cyan recon tank, facing +Z at rest. Variants are
 * 'scout', 'heavy' and 'standard' (the default for any unrecognized value).
 * Nominal static chassis envelope: 2.1 wide × 3.0 long; ground clearance .03.
 * The barrel can be pitched around its local X. Its local origin is the trunnion;
 * getObjectByName('muzzle') on barrel returns an Object3D at the bore opening.
 * dispose() detaches the tank and releases shared GPU assets when last in use.
 */
export function createTank({team = 'amber', variant = 'standard', skin = 'desert', compact=false} = {}) {
  team = team === 'cyan' ? 'cyan' : 'amber';
  variant = variant === 'scout' || variant === 'heavy' ? variant : 'standard';
  skin=Object.hasOwn(SKINS,skin)?skin:'desert';
  const key = `${team}/${variant}/${skin}/${compact?'compact':'full'}`;
  let kit = cache.get(key);
  if (!kit) {
    kit = build(team,variant,skin,compact);
    cache.set(key,kit);
  }
  kit.refs++;

  const root = new THREE.Group(), turret = new THREE.Group(), barrel = new THREE.Group();
  root.name = `iron-meridian/${key}`;
  turret.name = 'turret';
  turret.position.set(0,.835,team === 'cyan' ? .02 : .065);
  barrel.name = 'barrel';
  barrel.position.set(0,.256,.32);
  const muzzle = new THREE.Object3D();
  muzzle.name = 'muzzle';
  muzzle.position.z = kit.reach;

  function attach(parent, index, name, lit = false) {
    const mesh = new THREE.Mesh(kit.geometry[index], lit ? kit.optics : kit.armor);
    mesh.name = name;
    mesh.castShadow = mesh.receiveShadow = !lit;
    parent.add(mesh);
  }
  attach(root,0,'chassis');
  attach(root,1,'running-lights',true);
  attach(turret,2,'turret-armor');
  attach(turret,3,'rangefinders',true);
  attach(barrel,4,'cannon');
  root.add(turret);
  turret.add(barrel);
  barrel.add(muzzle);

  let disposed = false;
  return {root, turret, barrel, dispose() {
    if (disposed) return;
    disposed = true;
    root.removeFromParent();
    root.clear();
    turret.clear();
    barrel.clear();
    if (--kit.refs === 0) {
      for (const geometry of kit.geometry) geometry.dispose();
      kit.armor.dispose();
      kit.optics.dispose();
      cache.delete(key);
    }
  }};
}
