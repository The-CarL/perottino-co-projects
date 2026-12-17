const paths = {
  account: '<circle cx="12" cy="8" r="3.2"/><path d="M5 20v-1a7 6 0 0 1 14 0v1"/>',
  loadout: '<path d="m12 3 8 4.5v9L12 21l-8-4.5v-9L12 3Z"/><path d="m4 7.5 8 4.5 8-4.5M12 12v9M8 5.25l8 4.5"/>',
  settings: '<path d="M4 6h7m4 0h5M4 12h2m4 0h10M4 18h10m4 0h2"/><circle cx="13" cy="6" r="2"/><circle cx="8" cy="12" r="2"/><circle cx="16" cy="18" r="2"/>',
  admin: '<path d="M12 2.8 20 6v5.5c0 4.4-3.2 7.6-8 9.7-4.8-2.1-8-5.3-8-9.7V6l8-3.2Z"/><path d="m8.8 12 2.1 2.1 4.3-4.3"/>',
  standings: '<path d="M3 20h18M5 17v-6h3v6m2.5 0V5h3v12m2.5 0V8h3v9"/>',
  cross: '<path d="m6 6 12 12M18 6 6 18"/>',
  scope: '<circle cx="12" cy="12" r="6"/><path d="M12 2v5m0 10v5M2 12h5m10 0h5"/>',
  signal: '<path d="M5 19v-3m5 3v-7m5 7V8m5 11V4"/>',
  north: '<path d="m12 3 5 14-5-3-5 3 5-14Z"/>',
  triangle: '<path d="m12 5 7 13-7-3-7 3 7-13Z"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  rotate: '<path d="M20 9a8 8 0 1 0 .2 5M20 4v5h-5"/>',
  bolt: '<path d="m13 2-8 12h6l-1 8 9-12h-6l1-8Z"/>',
};

export const ridgeMark = `<svg aria-hidden="true" class="fr-mark" viewBox="0 0 52 50" fill="none">
  <path class="fr-mark-border" d="M0.75.75h36.9l13.6 13.6v34.9H14.35L.75 35.65V.75Z" stroke="currentColor" stroke-width="1.5"/>
  <path class="fr-mark-ridge" d="M7 31 22 12h7L14 31H7Zm11 5 15-19h8L26 36h-8Z" fill="currentColor"/>
  <path class="fr-mark-cut" d="M29 36 40 22l5 6-6 8H29Z" fill="currentColor"/>
</svg>`;

export function icon(name) {
  return `<svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">${paths[name] ?? ''}</svg>`;
}
