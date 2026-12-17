import assert from 'node:assert/strict';
import { inflateRawSync } from 'node:zlib';

// CONTRACT.md, Protocol v1. The game client receives these unmodified; this
// observer keeps only fields needed for assertions and never emits raw traffic.
export function decode(data) {
  if (typeof data === 'string') {
    const message = JSON.parse(data);
    if (message.type === 'welcome') {
      assert(typeof message.id === 'string' && message.id.length > 0, 'Welcome player id');
      assert(message.session === null, 'QA is anonymous only');
      return { id: message.id };
    }
    if (message.type === 'config' || message.type === 'pong') return undefined;
    assert.fail('Unexpected server text message');
  }
  const { players, shots } = JSON.parse(inflateRawSync(data, { maxOutputLength: 2 * 1024 * 1024 }).toString('utf8'));
  assert(Array.isArray(players) && Array.isArray(shots), 'Expected authoritative snapshot');
  return {
    snapshot: {
      players: players.map(({ id, bot, x, y, aim, hp, deaths, respawn }) => {
        assert(typeof id === 'string' && typeof bot === 'boolean' && [x, y, aim, hp, deaths, respawn].every(Number.isFinite), 'Player snapshot shape');
        return { id, bot, x, y, aim, hp, deaths, respawn };
      }),
      shots: shots.map(({ id, owner }) => {
        assert(['string', 'number'].includes(typeof id) && typeof owner === 'string', 'Orb snapshot shape');
        return { id, owner };
      }),
    },
  };
}
