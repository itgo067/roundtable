import { randomUUID } from 'node:crypto';
import {
  ROUTER_STATS_HALF_LIFE_MS,
  TASK_TYPES,
  setRouterStats,
  turnIncrements,
  type RouterStat,
  type RouterStatCounters,
  type TurnSignal,
} from '@chat/router';
import type { TaskType } from '@chat/sdk';
import { logger } from '../lib/logger';
import type { ToolCallEntry } from '../lib/tool-call-log';

/**
 * Auto's learning layer, persistence side (see packages/router/src/learning.ts
 * for the maths). Every finished single-mode turn that Auto routed adds one
 * aggregated sample to `RouterStat` keyed by (provider, modelId, taskType):
 * NO user id, NO conversation id, NO content. Feedback and regenerations
 * adjust the same row later. All users of this instance feed the same rows
 * («global» = this instance; cross-instance sharing is out of scope).
 */

/** The subset of Prisma this module needs (keeps it easy to fake in tests). */
export interface RouterStatsDb {
  $executeRawUnsafe(query: string, ...values: unknown[]): Promise<unknown>;
  routerStat: { findMany(args?: unknown): Promise<unknown[]> };
}

export interface RouterStatKey {
  provider: string;
  modelId: string;
  taskType: TaskType;
}

const COLUMNS: readonly (keyof RouterStatCounters)[] = [
  'n',
  'successes',
  'failures',
  'stopped',
  'thumbsUp',
  'thumbsDown',
  'regenerations',
  'toolErrors',
  'sumLatencyMs',
  'sumCost',
];

const NOW_UTC = `(NOW() AT TIME ZONE 'UTC')`;

/**
 * One atomic statement: decay the existing counters to now (same 0.5^(age /
 * half-life) as the router) and add the increments; insert the row when it
 * does not exist. Counters never go below zero (feedback can be undone).
 */
export function buildIncrementSql(): string {
  const cols = COLUMNS.map((c) => `"${c}"`).join(', ');
  const insertValues = COLUMNS.map((_, i) => `GREATEST($${i + 5}::double precision, 0)`).join(', ');
  const halfLifeSeconds = ROUTER_STATS_HALF_LIFE_MS / 1000;
  const decay = `POWER(0.5, GREATEST(EXTRACT(EPOCH FROM (${NOW_UTC} - "RouterStat"."updatedAt")), 0) / ${halfLifeSeconds})`;
  const updates = COLUMNS.map(
    (c, i) => `"${c}" = GREATEST("RouterStat"."${c}" * ${decay} + $${i + 5}::double precision, 0)`
  ).join(',\n    ');
  return `INSERT INTO "RouterStat" ("id", "provider", "modelId", "taskType", ${cols}, "updatedAt")
VALUES ($1, $2, $3, $4, ${insertValues}, ${NOW_UTC})
ON CONFLICT ("provider", "modelId", "taskType") DO UPDATE SET
    ${updates},
    "updatedAt" = ${NOW_UTC}`;
}

let incrementSql: string | undefined;

export function isTaskType(value: unknown): value is TaskType {
  return typeof value === 'string' && (TASK_TYPES as readonly string[]).includes(value);
}

/** Adds counters to a (provider, model, task) row. Never throws: learning is best effort. */
export async function incrementRouterStat(
  db: RouterStatsDb,
  key: RouterStatKey,
  inc: Partial<RouterStatCounters>
): Promise<void> {
  try {
    incrementSql ??= buildIncrementSql();
    await db.$executeRawUnsafe(
      incrementSql,
      randomUUID(),
      key.provider,
      key.modelId,
      key.taskType,
      ...COLUMNS.map((c) => inc[c] ?? 0)
    );
  } catch (err) {
    logger.warn({ err, ...key }, 'router learning: failed to update stats');
  }
}

/** Tool results that report a failure (an `error` field or an error status). */
export function countToolErrors(calls: ToolCallEntry[]): number {
  let errors = 0;
  for (const call of calls) {
    const r = call.result as { error?: unknown; status?: unknown } | undefined;
    if (r && typeof r === 'object' && (r.error || r.status === 'error')) errors++;
  }
  return errors;
}

export function recordTurnOutcome(
  db: RouterStatsDb,
  key: RouterStatKey,
  signal: TurnSignal
): Promise<void> {
  return incrementRouterStat(db, key, turnIncrements(signal));
}

/** Counter deltas when a message's feedback changes from `prev` to `next`. */
export function feedbackDelta(
  prev: string | null | undefined,
  next: string | null | undefined
): Partial<RouterStatCounters> {
  const delta: Partial<RouterStatCounters> = {};
  const bump = (v: string | null | undefined, by: number) => {
    if (v === 'up') delta.thumbsUp = (delta.thumbsUp ?? 0) + by;
    if (v === 'down') delta.thumbsDown = (delta.thumbsDown ?? 0) + by;
  };
  if (prev === next) return delta;
  bump(prev, -1);
  bump(next, 1);
  return delta;
}

export function recordRegeneration(db: RouterStatsDb, key: RouterStatKey): Promise<void> {
  return incrementRouterStat(db, key, { regenerations: 1 });
}

/** Loads every aggregate into the router (decayed to now). */
export async function refreshRouterStats(db: RouterStatsDb): Promise<number> {
  const rows = (await db.routerStat.findMany()) as RouterStat[];
  setRouterStats(rows.filter((r) => isTaskType(r.taskType)));
  return rows.length;
}

/** Keeps Auto's snapshot fresh (every 5 minutes by default). */
export function startRouterStatsRefresh(db: RouterStatsDb, intervalMs = 5 * 60 * 1000): () => void {
  const run = () =>
    refreshRouterStats(db).catch((err) =>
      logger.warn({ err }, 'router learning: failed to refresh stats')
    );
  void run();
  const timer = setInterval(run, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
