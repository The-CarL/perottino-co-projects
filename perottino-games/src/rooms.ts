import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { pick, roundView, startRound } from './round.js';
import type { Round } from './round.js';

const MIN = 3, MAX = 8;
export const roomCode = /^[A-F0-9]{8}$/;
type Room = { code: string; players: string[]; round: Round | null; roundId?: number; revision: number };

export class Rooms {
  private db: DatabaseSync;
  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA journal_mode = WAL; CREATE TABLE IF NOT EXISTS rooms (code TEXT PRIMARY KEY, state TEXT NOT NULL)');
  }
  close() { this.db.close(); }
  create(player: string) {
    for (let attempt = 0; attempt < 16; attempt++) {
      const code = randomBytes(4).toString('hex').toUpperCase();
      const room: Room = { code, players: [player], round: null, revision: 1 };
      if (this.db.prepare('INSERT OR IGNORE INTO rooms (code, state) VALUES (?, ?)').run(code, JSON.stringify(room)).changes) return room;
    }
    throw new Error('room_unavailable');
  }
  private load(code: string) {
    if (!roomCode.test(code)) throw new Error('bad_code');
    const row = this.db.prepare('SELECT state FROM rooms WHERE code = ?').get(code);
    if (!row) throw new Error('room_not_found');
    return JSON.parse(String(row.state)) as Room;
  }
  private save(room: Room) {
    room.revision++;
    this.db.prepare('UPDATE rooms SET state = ? WHERE code = ?').run(JSON.stringify(room), room.code);
    return room;
  }
  join(code: string, player: string) {
    const room = this.load(code);
    if (room.players.includes(player)) return room; // Reclaim a seat in any phase.
    if (room.players.length >= MAX) throw new Error('room_full');
    if (room.round) throw new Error('already_started');
    room.players.push(player);
    return this.save(room);
  }
  start(code: string, player: string) {
    const room = this.load(code);
    if (room.players[0] !== player) throw new Error('host_only');
    if (room.round?.stage === 'choosing') throw new Error('round_in_progress');
    if (room.players.length < MIN) throw new Error('need_three_players');
    room.round = startRound();
    room.roundId = room.revision + 1;
    return this.save(room);
  }
  choose(code: string, player: string, choice: number, roundId: number) {
    const room = this.load(code);
    if (!room.players.includes(player)) throw new Error('not_in_room');
    if (!room.round) throw new Error('no_round');
    // A revision from a prior round must never apply to a new round.
    // Clients send the round ID (the revision at start), not the latest room revision.
    if (roundId !== room.roundId) throw new Error('stale_round');
    pick(room.round, player, choice, room.players.length);
    return this.save(room);
  }
}
export function view(room: Room, actor: string) {
  if (!room.players.includes(actor)) throw new Error('not_in_room');
  return {
    code: room.code, revision: room.revision, count: room.players.length,
    host: room.players[0] === actor,
    round: room.round && { id: room.roundId, ...roundView(room.round, actor) },
  };
}
