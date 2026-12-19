// The relay yard: centered footprints shared verbatim with the browser.
export const map = Object.freeze({
  width: 110,
  height: 82,
  seed: 359,
  obstacles: Object.freeze([
    { x: 49, y: 36, w: 13, h: 8, kind: 'building' },
    { x: 63, y: 47, w: 13, h: 8, kind: 'building' },
    { x: 27, y: 40, w: 7, h: 14, kind: 'building' },
    { x: 83, y: 42, w: 7, h: 14, kind: 'building' },
    { x: 22, y: 22, w: 14, h: 3, kind: 'wall' },
    { x: 88, y: 60, w: 14, h: 3, kind: 'wall' },
    { x: 52, y: 16, w: 11, h: 3, kind: 'barrier' },
    { x: 58, y: 66, w: 11, h: 3, kind: 'barrier' },
    { x: 83, y: 22, w: 5, h: 7, kind: 'rock' },
    { x: 27, y: 60, w: 5, h: 7, kind: 'rock' },
    { x: 8, y: 51, w: 4, h: 6, kind: 'rock' },
    { x: 102, y: 31, w: 4, h: 6, kind: 'rock' },
    { x: 37, y: 52, w: 4, h: 4, kind: 'crate' },
    { x: 73, y: 30, w: 4, h: 4, kind: 'crate' },
    { x: 68, y: 12, w: 4, h: 5, kind: 'crate' },
    { x: 42, y: 70, w: 4, h: 5, kind: 'crate' },
  ].map(Object.freeze)),
});
