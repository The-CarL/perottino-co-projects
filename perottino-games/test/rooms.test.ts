import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Rooms, view } from '../src/rooms.js';

test('room limits, host permissions, and idempotent reconnect at capacity', () => {
  const rooms = new Rooms(':memory:');
  try {
    const { code } = rooms.create('host');
    rooms.join(code, 'guest');
    assert.throws(() => rooms.start(code, 'host'), /need_three_players/);
    for (let i = 3; i <= 8; i++) rooms.join(code, `player-${i}`);
    assert.throws(() => rooms.join(code, 'ninth'), /room_full/);
    assert.throws(() => rooms.start(code, 'guest'), /host_only/);
    const started = rooms.start(code, 'host');
    assert.equal(view(rooms.join(code, 'guest'), 'guest').count, 8);
    assert.equal(rooms.join(code, 'guest').revision, started.revision);
  } finally { rooms.close(); }
});

test('restart preserves seat and choice; reveal has only aggregates and old actions cannot affect next round', () => {
  const dir = mkdtempSync(join(tmpdir(), 'plot-'));
  const db = join(dir, 'rooms.sqlite');
  let rooms = new Rooms(db);
  try {
    const { code } = rooms.create('host');
    rooms.join(code, 'guest');
    rooms.join(code, 'third');
    const round = rooms.start(code, 'host').roundId!;
    assert.throws(() => rooms.join(code, 'late'), /already_started/);
    assert.throws(() => rooms.choose(code, 'late', 2, round), /not_in_room/);
    assert.throws(() => rooms.choose(code, 'host', 99, round), /bad_choice/);
    rooms.choose(code, 'host', 2, round);
    rooms.close();
    rooms = new Rooms(db);
    const state = rooms.join(code, 'host');
    assert.equal(view(state, 'host').round?.ownChoice, 2);
    const guestRound = view(state, 'guest').round!;
    assert.equal(guestRound.ownChoice, null);
    assert.equal(guestRound.submitted, 1);
    assert.equal('picks' in guestRound, false);
    assert.equal('totals' in guestRound, false);
    rooms.choose(code, 'guest', 0, round);
    const revealed = view(rooms.choose(code, 'third', 2, round), 'guest').round!;
    assert.equal(revealed.stage, 'revealed');
    assert.deepEqual(revealed.totals, [1, 0, 2]);
    assert.equal('picks' in revealed, false);
    rooms.start(code, 'host');
    assert.throws(() => rooms.choose(code, 'guest', 2, round), /stale_round/);
  } finally { rooms.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('a room blocked on an absent player can be replaced with a fresh room', () => {
  const rooms = new Rooms(':memory:');
  try {
    const { code: original } = rooms.create('host');
    for (const player of ['guest', 'third', 'absent']) rooms.join(original, player);
    const originalRound = rooms.start(original, 'host').roundId!;
    for (const player of ['host', 'guest', 'third']) rooms.choose(original, player, 0, originalRound);
    const waiting = view(rooms.join(original, 'host'), 'host');
    assert.equal(waiting.round?.stage, 'choosing');
    assert.equal(waiting.round?.submitted, 3);
    assert.equal(waiting.count, 4);
    assert.throws(() => rooms.start(original, 'host'), /round_in_progress/);

    const { code: replacement } = rooms.create('host');
    assert.notEqual(replacement, original);
    for (const player of ['guest', 'third']) rooms.join(replacement, player);
    const restarted = rooms.start(replacement, 'host');
    assert.equal(view(restarted, 'host').round?.submitted, 0);
    for (const player of ['host', 'guest', 'third']) rooms.choose(replacement, player, 1, restarted.roundId!);
    const recovered = view(rooms.join(replacement, 'host'), 'host');
    assert.equal(recovered.count, 3);
    assert.equal(recovered.round?.stage, 'revealed');
    assert.deepEqual(recovered.round?.totals, [0, 3, 0]);
  } finally { rooms.close(); }
});
