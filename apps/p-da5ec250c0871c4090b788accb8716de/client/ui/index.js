import { MAP } from '../../shared/game.js';
import { createPanels } from './panels/index.js';
import { createHud } from './hud.js';
import './hud.css';

export function createUI(root, actions) {
  return createHud(root, actions, { map: MAP, attachPanels: createPanels });
}
