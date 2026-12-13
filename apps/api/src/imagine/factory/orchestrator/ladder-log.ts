import type { PrismaClient } from '@chat/db';
import type { RoleId } from '../types';
import { learnedOffset, type LineOutcome, type OptionStats } from './ladder';

/**
 * The model ladder's memory: one row per task attempt (ImagineLadderAttempt)
 * and, from them, each class's learned start (ladder.ts `learnedOffset`) and
 * each model's average cost and time (the money/time rule on near-ties).
 */

export interface LadderAttempt {
  userId: string;
  runId: string;
  taskId: string;
  rootTaskId: string;
  role: string;
  task: string;
  step: number | null;
  steps: number | null;
  provider: string;
  modelId: string;
  effort: string | null;
  climbed: string | null;
  outcome: 'accepted' | 'rejected' | 'failed' | 'model_error';
  inputTokens: number;
  outputTokens: number;
  costUsd: number | null;
  durationMs: number;
}

export interface LadderLog {
  /** Learned start offset per role for this person. */
  offsets(userId: string): Promise<Partial<Record<RoleId, number>>>;
  /** Saves one attempt (fire and forget; never throws). */
  record(attempt: LadderAttempt): void;
}

type Row = Pick<
  LadderAttempt,
  'runId' | 'rootTaskId' | 'role' | 'climbed' | 'outcome' | 'provider' | 'modelId'
> & { costUsd: number | null; durationMs: number; createdAt: Date };

/**
 * How each finished line of work ended, oldest first: «held» when it was
 * accepted without climbing; «raised» when it had to climb or never got
 * accepted. A line whose model failed (provider error) says nothing about
 * the step and is left out, and so is a line still open (no verdict yet).
 */
export function lineOutcomes(rows: readonly Row[]): Map<string, LineOutcome[]> {
  const lines = new Map<string, Row[]>();
  for (const r of [...rows].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())) {
    const key = `${r.runId}\u0000${r.rootTaskId}`;
    lines.set(key, [...(lines.get(key) ?? []), r]);
  }
  const out = new Map<string, LineOutcome[]>();
  for (const line of lines.values()) {
    const judged = line.filter((r) => r.outcome !== 'model_error');
    if (judged.length === 0) continue;
    const last = judged.at(-1)!;
    const climbed = judged.some((r) => r.climbed);
    let outcome: LineOutcome | null = null;
    if (last.outcome === 'accepted') outcome = climbed ? 'raised' : 'held';
    else if (climbed || judged.length > 1) outcome = 'raised';
    if (!outcome) continue;
    out.set(last.role, [...(out.get(last.role) ?? []), outcome]);
  }
  return out;
}

/** Average cost and minutes of each model's accepted attempts (`provider:modelId`). */
export function optionStats(rows: readonly Row[]): Map<string, OptionStats> {
  const acc = new Map<string, { n: number; cost: number; ms: number }>();
  for (const r of rows) {
    if (r.outcome !== 'accepted' || r.costUsd === null) continue;
    const key = `${r.provider}:${r.modelId}`;
    const a = acc.get(key) ?? { n: 0, cost: 0, ms: 0 };
    acc.set(key, { n: a.n + 1, cost: a.cost + r.costUsd, ms: a.ms + r.durationMs });
  }
  return new Map(
    [...acc].map(([k, a]) => [
      k,
      { samples: a.n, avgCostUsd: a.cost / a.n, avgMinutes: a.ms / a.n / 60_000 },
    ])
  );
}

/** Attempts read back for learning (the most recent ones). */
const HISTORY_ROWS = 500;

async function history(db: PrismaClient, userId: string): Promise<Row[]> {
  return db.imagineLadderAttempt.findMany({
    where: { userId },
    orderBy: { createdAt: 'desc' },
    take: HISTORY_ROWS,
    select: {
      runId: true,
      rootTaskId: true,
      role: true,
      climbed: true,
      outcome: true,
      provider: true,
      modelId: true,
      costUsd: true,
      durationMs: true,
      createdAt: true,
    },
  }) as Promise<Row[]>;
}

/** Each model's past cost and time for this person (for the pool's ladder). */
export async function ladderStats(
  db: PrismaClient,
  userId: string
): Promise<Map<string, OptionStats>> {
  try {
    return optionStats(await history(db, userId));
  } catch {
    return new Map();
  }
}

export function prismaLadderLog(
  db: PrismaClient,
  logger?: { warn: (obj: object, msg: string) => void }
): LadderLog {
  return {
    async offsets(userId) {
      const out: Partial<Record<RoleId, number>> = {};
      for (const [role, outcomes] of lineOutcomes(await history(db, userId))) {
        const offset = learnedOffset(outcomes);
        if (offset !== 0) out[role as RoleId] = offset;
      }
      return out;
    },
    record(attempt) {
      db.imagineLadderAttempt.create({ data: attempt }).catch((err: unknown) => {
        logger?.warn({ err }, 'imagine ladder attempt not saved');
      });
    },
  };
}
