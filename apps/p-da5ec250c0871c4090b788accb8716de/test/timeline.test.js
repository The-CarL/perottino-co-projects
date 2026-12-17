import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Timeline } from '../client/timeline.js';
import { DEFAULT_CONFIG } from '../shared/game.js';

test('late paint cannot move a remote player or orb behind the previous snapshot', () => {
  const timeline = new Timeline('self');
  const actor = (id, x) => ({id, x, y: 40, aim: 0, angle: 0, respawn: 0});
  const snap = (time, x) => ({
    time, players: [actor('self', 20), actor('other', x)],
    shots: [{id: 'orb', x: x + 2, y: 40}], events: []
  });
  timeline.accept(snap(0, 40), 150);
  timeline.accept(snap(66, 42), 216);
  for (const [time, x] of [[155, 40], [249, 41], [310, 42]]) {
    const view = timeline.frame(time, .033, {x: 0, y: 0, aim: 0, fire: false}, DEFAULT_CONFIG, 0);
    assert.equal(view.players[1].x, x);
    assert.equal(view.shots[0].x, x + 2);
  }
});
