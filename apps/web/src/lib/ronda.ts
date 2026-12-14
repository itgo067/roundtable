import type { CouncilInfo, CouncilVote } from '../types/chat';

/*
 * La Ronda (design system `Ronda`): the Council as a scene. The models sit
 * around the brand ring in their fixed voices; each vote is an arc from the
 * voter's seat to the proposal it backed; the chosen proposal's seat is
 * marked. Pure geometry and tallies here; the drawing is CouncilRonda.tsx.
 *
 * The scene's viewBox is 240 × 220 with the table (r = 72) centred at
 * (120, 110), as in the design system's preview.
 */

export const RONDA_VIEW = { w: 240, h: 220, cx: 120, cy: 110, r: 72 } as const;

export interface RondaPoint {
  x: number;
  y: number;
}

/**
 * Where `n` seats sit on the ring: evenly spaced, the first one up-left so
 * three seats read like the design system (two above, one below) and two sit
 * face to face. Labels go outside, above the upper seats and below the lower.
 */
export function seatPositions(n: number): Array<RondaPoint & { label: RondaPoint }> {
  const { cx, cy, r } = RONDA_VIEW;
  if (n <= 0) return [];
  const start = -90 - 180 / Math.max(n, 1);
  return Array.from({ length: n }, (_, i) => {
    const a = ((start + (360 / n) * i) * Math.PI) / 180;
    const x = round(cx + r * Math.cos(a));
    const y = round(cy + r * Math.sin(a));
    const above = y <= cy;
    return { x, y, label: { x, y: above ? y - 30 : y + 32 } };
  });
}

/**
 * The path of a vote from one seat to another: a quadratic curve bowed
 * toward the centre. The second vote between the same two seats (the other
 * way round) bows outward so both stay visible. A vote for one's own
 * proposal is a halo around the seat (`selfVoteRadius`), not a path.
 */
export function votePath(from: RondaPoint, to: RondaPoint, outward = false): string {
  const { cx, cy } = RONDA_VIEW;
  const mx = (from.x + to.x) / 2;
  const my = (from.y + to.y) / 2;
  const k = outward ? -0.9 : 0.6;
  const qx = round(mx + (cx - mx) * k);
  const qy = round(my + (cy - my) * k);
  return `M${from.x} ${from.y} Q${qx} ${qy} ${to.x} ${to.y}`;
}

/** The halo of a vote for one's own proposal, around the seat (r = 13). */
export const SELF_VOTE_RADIUS = 19;

/**
 * Whose proposal each member voted for (voter modelId → author modelId).
 * The live `vote.cast` event and newer saved turns carry the target; for
 * older saved turns `mapPersistedCouncilInfo` points the votes that backed
 * the winner at it and leaves the others unknown (no arc is invented).
 */
export function voteTargets(info: CouncilInfo): Map<string, string> {
  const out = new Map<string, string>();
  for (const v of info.votes) if (v.targetModelId) out.set(v.modelId, v.targetModelId);
  return out;
}

/** Votes per proposal (author modelId → count), from the known targets. */
export function voteCounts(info: CouncilInfo): Map<string, number> {
  const out = new Map<string, number>();
  for (const to of voteTargets(info).values()) out.set(to, (out.get(to) ?? 0) + 1);
  return out;
}

/** True when every cast vote has a known target (older turns may not). */
export function allTargetsKnown(info: CouncilInfo): boolean {
  const known = voteTargets(info);
  return info.votes.every((v: CouncilVote) => v.vote === 'pending' || known.has(v.modelId));
}

/**
 * The live phase of La Ronda, driven by the Council's own events:
 * `deliberate` (proposals and debate: the cobalt arc turns, the seats sit
 * as their proposals arrive), `vote` (the arcs draw as votes are cast),
 * `won` (the decision: the winner's seat pulses and its proposal is
 * «Elegida»), `done` (the turn ended: the final state, still).
 */
export type RondaPhase = 'deliberate' | 'vote' | 'won' | 'done';

export function rondaPhase(info: CouncilInfo): RondaPhase {
  if (info.status !== 'running') return 'done';
  if (info.winnerModelId) return 'won';
  if (info.currentRoundKind === 'vote') return 'vote';
  if (info.currentRoundKind === 'synthesis') return 'won';
  return 'deliberate';
}

function round(n: number): number {
  return Math.round(n * 10) / 10;
}
