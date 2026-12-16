'use strict';
const { randomInt, randomBytes } = require('node:crypto');
const id = () => randomBytes(24).toString('base64url');
const prompts = [
  ['Sounds in a house', 'Quietest', 'Loudest'],
  ['Things to carry', 'Lightest', 'Heaviest'],
  ['Places to visit', 'Most relaxing', 'Most exciting'],
  ['Everyday jobs', 'Quickest', 'Longest'],
  ['Things to eat', 'Softest', 'Crunchiest'],
  ['Ways to travel', 'Slowest', 'Fastest'],
  ['Things to touch', 'Coldest', 'Warmest'],
  ['Things to find', 'Easiest', 'Hardest'],
];
const shuffled = values => {
  const result = [...values];
  for (let i = result.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
};
const invalid = (error, status = 409) => ({ error, status });
const count = submissions => Object.keys(submissions).length;
const canReveal = round => count(round.ballots) >= 2 && count(round.ballots) > round.ranks.length / 2;
function orderedClues(round) { return round.ranks.map(seat => round.clues[seat]); }
function finish(round, time, scored) {
  const ballots = Object.values(round.ballots);
  const n = round.ranks.length;
  let correct = 0, total = 0;
  if (scored) {
    const answer = orderedClues(round).map(clue => clue.id);
    for (const ballot of ballots) {
      const positions = new Map(ballot.map((key, index) => [key, index]));
      for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
        total++;
        if (positions.get(answer[i]) < positions.get(answer[j])) correct++;
      }
    }
  }
  round.phase = scored ? 'REVEAL' : 'ENDED_WITHOUT_SCORE';
  round.result = { roundId: round.id, endedAt: time, prompt: prompts[round.prompt][0], players: n,
    ballots: ballots.length, correct: scored ? correct : null, total: scored ? total : null,
    percent: scored ? Math.round(100 * correct / total) : null };
}
function roundView(room, seat) {
  const round = room.round;
  if (!round) return { id: room.lastRoundId ?? null, phase: 'LOBBY', promptsLeft: prompts.length - (room.usedPrompts?.length ?? 0) };
  const [prompt, first, last] = prompts[round.prompt];
  const view = { id: round.id, phase: round.phase, prompt, first, last, players: round.ranks.length };
  if (round.phase === 'CLUE') return { ...view, position: round.ranks.indexOf(seat.id) + 1,
    clueCount: count(round.clues), submitted: Object.hasOwn(round.clues, seat.id) };
  if (round.phase === 'ORDER') return { ...view, clues: round.order, ballotCount: count(round.ballots),
    submitted: Object.hasOwn(round.ballots, seat.id), ...(seat.role === 'host' ? { canReveal: canReveal(round) } : {}) };
  return { ...view, result: round.result, ...(round.phase === 'REVEAL' ? { answer: orderedClues(round) } : {}) };
}
const ops = new Set(['start', 'clue', 'ballot', 'reveal', 'end', 'replay']);
function changeRound(room, seat, op, input, time) {
  const round = room.round;
  const phase = round?.phase ?? 'LOBBY';
  if (input.phase !== phase || input.roundId !== (round?.id ?? room.lastRoundId ?? null)) {
    return invalid('The round changed. Refresh before acting again.');
  }
  if (!['clue', 'ballot'].includes(op) && seat.role !== 'host') return invalid('Only the host can do that.', 403);
  if (op === 'start' && phase === 'LOBBY') {
    if (room.seats.length < 3 || room.seats.length > 8) return invalid('Start with 3–8 players.');
    const available = prompts.map((_, i) => i).filter(i => !room.usedPrompts?.includes(i));
    if (!available.length) return invalid('This room has used all its prompts. Start a new room.');
    const prompt = available[randomInt(available.length)];
    room.usedPrompts = [...(room.usedPrompts ?? []), prompt];
    room.round = { id: id(), phase: 'CLUE', prompt, ranks: shuffled(room.seats.map(s => s.id)), clues: {}, ballots: {} };
  } else if (op === 'clue' && phase === 'CLUE') {
    if (Object.hasOwn(round.clues, seat.id)) return invalid('Your clue is already locked.');
    const text = typeof input.text === 'string' ? input.text.trim().normalize('NFC') : '';
    if (!text || [...text].length > 60 || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(text)) return invalid('Enter a single clue of 1–60 characters.', 400);
    round.clues[seat.id] = { id: id(), text };
    if (count(round.clues) === round.ranks.length) {
      round.phase = 'ORDER';
      const clues = shuffled(Object.values(round.clues));
      const duplicateKey = text => text.toLowerCase();
      const totals = new Map(), indices = new Map();
      for (const clue of clues) { const key = duplicateKey(clue.text); totals.set(key, (totals.get(key) ?? 0) + 1); }
      for (const clue of clues) {
        const key = duplicateKey(clue.text);
        if (totals.get(key) > 1) {
          const index = (indices.get(key) ?? 0) + 1;
          clue.label = String.fromCharCode(64 + index);
          indices.set(key, index);
        }
      }
      round.order = clues;
    }
  } else if (op === 'ballot' && phase === 'ORDER') {
    if (Object.hasOwn(round.ballots, seat.id)) return invalid('Your ballot is already locked.');
    const { order } = input;
    if (!Array.isArray(order) || order.length !== round.ranks.length || new Set(order).size !== order.length ||
      order.some(key => !round.order.some(clue => clue.id === key))) return invalid('Order every clue exactly once.', 400);
    round.ballots[seat.id] = order;
    if (count(round.ballots) === round.ranks.length) finish(round, time, true);
  } else if (op === 'reveal' && phase === 'ORDER' && canReveal(round)) {
    finish(round, time, true);
  } else if (op === 'end' && (phase === 'CLUE' || phase === 'ORDER')) {
    finish(round, time, false);
  } else if (op === 'replay' && (phase === 'REVEAL' || phase === 'ENDED_WITHOUT_SCORE')) {
    room.lastRoundId = round.id;
    delete room.round;
  } else return invalid('That action is not available in this phase.');
  return {};
}
module.exports = { ops, roundView, changeRound };
