/** Collider coordinates are top-left world units; terrain is immutable. */
const box = (id, x, y, w, h, kind) => Object.freeze({ id, x, y, w, h, kind });
const pair = (id, x, y, w, h, kind) => [
  box(`${id}-west`, x, y, w, h, kind),
  box(`${id}-east`, 1600 - x - w, 960 - y - h, w, h, kind),
];

export const ARENA = Object.freeze({
  id: 'cinder-relay',
  name: 'Cinder Relay',
  width: 1600,
  height: 960,
  obstacles: Object.freeze([
    box('relay-core', 724, 402, 152, 156, 'relay'),
    ...pair('railcar', 497, 448, 122, 64, 'railcar'),
    ...pair('gate', 235, 406, 55, 148, 'barrier'),
    ...pair('shed-nw', 244, 205, 148, 78, 'depot'),
    ...pair('shed-sw', 255, 668, 121, 82, 'depot'),
    ...pair('flank', 655, 205, 157, 64, 'barrier'),
    ...pair('crate', 548, 600, 82, 63, 'cargo'),
    ...pair('vent', 569, 322, 61, 52, 'cargo'),
    ...pair('rim-nw', 443, 86, 106, 58, 'slag'),
    ...pair('rim-sw', 462, 809, 112, 59, 'slag'),
  ]),
});

export const SPAWN_PADS = Object.freeze([
  [112, 144], [118, 338], [118, 622], [112, 816],
  [1488, 816], [1482, 622], [1482, 338], [1488, 144],
  [656, 102], [944, 858], [973, 112], [627, 848],
  [352, 388], [1248, 572], [360, 570], [1240, 390],
].map(([x, y]) => Object.freeze({ x, y })));
