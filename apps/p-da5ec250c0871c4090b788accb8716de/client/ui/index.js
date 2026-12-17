import { MAP } from '../../shared/game.js';
import { createPanels } from './panels/index.js';
import { createHud } from './hud.js';
import './hud.css';

export function createUI(root, actions) {
  // Keep the full notices with the self-hosted WOFF2s in production too.
  const licenses = root.ownerDocument.createElement('meta');
  licenses.name = 'flux-ridge-font-licenses';
  licenses.content = [
    new URL('./fonts/OFL-Barlow.txt', import.meta.url).href,
    new URL('./fonts/OFL-Space-Grotesk.txt', import.meta.url).href,
  ].join(' ');
  const hud = createHud(root, actions, { map: MAP, attachPanels: createPanels });
  root.ownerDocument.head.append(licenses);
  return { ...hud, dispose() { hud.dispose(); licenses.remove(); } };
}
