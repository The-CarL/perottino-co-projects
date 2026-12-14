// Disposable rules. No transport, storage, or room membership dependencies.
export const choices = ['A surprise guest', 'A secret passage', 'A mixed-up message'] as const;
export type Round = { stage: 'choosing' | 'revealed'; picks: Record<string, number> };
export const startRound = (): Round => ({ stage: 'choosing', picks: {} });
export function pick(round: Round, player: string, index: number, playerCount: number) {
  if (round.stage !== 'choosing') throw new Error('round_closed');
  if (!Number.isInteger(index) || index < 0 || index >= choices.length) throw new Error('bad_choice');
  round.picks[player] = index;
  if (Object.keys(round.picks).length === playerCount) round.stage = 'revealed';
}
export function roundView(round: Round, viewer: string) {
  return {
    stage: round.stage,
    choices,
    ownChoice: round.picks[viewer] ?? null,
    submitted: Object.keys(round.picks).length,
    ...(round.stage === 'revealed' ? { totals: choices.map((_, i) => Object.values(round.picks).filter(n => n === i).length) } : {}),
  };
}
