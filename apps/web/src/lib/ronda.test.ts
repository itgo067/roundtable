import { describe, it, expect } from 'vitest';
import { RONDA_VIEW, rondaPhase, seatPositions, voteCounts, votePath, voteTargets } from './ronda';
import { mapPersistedCouncilInfo } from './chat-page-helpers';
import type { CouncilInfo } from '../types/chat';

const info = (over: Partial<CouncilInfo> = {}): CouncilInfo => ({
  members: [],
  winnerModelId: '',
  tally: { for: 0, total: 0 },
  consensus: false,
  votes: [],
  answer: '',
  ...over,
});

describe('La Ronda geometry', () => {
  it('seats three like the design system: two above, one below, on the ring', () => {
    const [a, b, c] = seatPositions(3);
    expect(a).toMatchObject({ x: 57.6, y: 74 });
    expect(b).toMatchObject({ x: 182.4, y: 74 });
    expect(c).toMatchObject({ x: 120, y: 182 });
    for (const p of [a!, b!, c!])
      expect(Math.hypot(p.x - RONDA_VIEW.cx, p.y - RONDA_VIEW.cy)).toBeCloseTo(RONDA_VIEW.r, 0);
    // Labels outside: above the upper seats, below the lower one.
    expect(a!.label.y).toBeLessThan(a!.y);
    expect(c!.label.y).toBeGreaterThan(c!.y);
  });

  it('two seats face each other; none is empty', () => {
    const [a, b] = seatPositions(2);
    expect(a!.y).toBeCloseTo(b!.y, 5);
    expect(seatPositions(0)).toEqual([]);
  });

  it('a vote bows toward the centre; the return vote between the same seats bows out', () => {
    const from = { x: 58, y: 74 };
    const to = { x: 182, y: 74 };
    expect(votePath(from, to)).toBe('M58 74 Q120 95.6 182 74');
    expect(votePath(to, from, true)).toBe('M182 74 Q120 41.6 58 74');
  });
});

describe('La Ronda votes and phases', () => {
  it('counts votes per proposal from the real targets only', () => {
    const c = info({
      votes: [
        { modelId: 'a', targetModelId: 'b' },
        { modelId: 'b', targetModelId: 'b' },
        { modelId: 'c' },
      ].map((v) => ({
        provider: 'x',
        displayName: v.modelId,
        approachLabel: '',
        vote: 'for' as const,
        isWinner: false,
        ...v,
      })),
    });
    expect([...voteTargets(c)]).toEqual([
      ['a', 'b'],
      ['b', 'b'],
    ]);
    expect(voteCounts(c).get('b')).toBe(2);
  });

  it('follows the Council events: deliberate → vote → won → done', () => {
    expect(rondaPhase(info({ status: 'running', currentRoundKind: 'proposals' }))).toBe(
      'deliberate'
    );
    expect(rondaPhase(info({ status: 'running', currentRoundKind: 'debate' }))).toBe('deliberate');
    expect(rondaPhase(info({ status: 'running', currentRoundKind: 'vote' }))).toBe('vote');
    expect(rondaPhase(info({ status: 'running', winnerModelId: 'a' }))).toBe('won');
    expect(rondaPhase(info({ status: 'done', winnerModelId: 'a' }))).toBe('done');
  });

  it('older saved turns point only the votes that backed the winner at it', () => {
    const mapped = mapPersistedCouncilInfo({
      councilTurn: {
        winnerModelId: 'w',
        tallyFor: 2,
        tallyTotal: 3,
        consensus: false,
        answer: '',
        voices: [
          { modelId: 'w', provider: 'p', displayName: 'w', approachLabel: '', vote: 'for' },
          { modelId: 'x', provider: 'p', displayName: 'x', approachLabel: '', vote: 'for' },
          { modelId: 'y', provider: 'p', displayName: 'y', approachLabel: '', vote: 'changed' },
          {
            modelId: 'z',
            provider: 'p',
            displayName: 'z',
            approachLabel: '',
            vote: 'changed',
            targetModelId: 'y',
          },
        ],
      },
    })!;
    expect(mapped.votes.map((v) => v.targetModelId)).toEqual(['w', 'w', undefined, 'y']);
  });
});
