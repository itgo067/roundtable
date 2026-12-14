import type { TaskType } from '@chat/sdk';

/**
 * Auto's learning layer: instance-wide usage adjusts the strengths-table prior.
 *
 * Privacy: the unit of data is an AGGREGATE keyed by (provider, modelId,
 * taskType). No user id, no conversation id, no content ever reaches it.
 *
 * Counters decay exponentially (half-life {@link ROUTER_STATS_HALF_LIFE_MS}),
 * so recent usage weighs more and the router adapts when a model changes.
 * The same decay runs in SQL on every increment (apps/api router-learning.ts)
 * and here when a snapshot is loaded.
 */

export const ROUTER_STATS_HALF_LIFE_MS = 14 * 24 * 60 * 60 * 1000;
/** Decayed uses a (model, task) needs before its data may move the prior. */
export const MIN_LEARNING_SAMPLES = 15;
/** Pseudo-count of the Beta prior centred on the task's average reward. */
export const LEARNING_PRIOR_WEIGHT = 10;
/** Strength points per unit of reward above/below the task average. */
export const LEARNING_SCALE = 10;
/** The learned adjustment never moves a strength by more than this. */
export const MAX_LEARNED_ADJUSTMENT = 2;
/** Probability of exploring an under-used model on a non-critical task. */
export const EXPLORATION_RATE = 0.05;
/** Average reward assumed for a task with no data yet. */
const DEFAULT_TASK_REWARD = 0.85;

export type TurnOutcome = 'done' | 'failed' | 'stopped';

/** Aggregated, decayed counters for one (provider, modelId, taskType). */
export interface RouterStat {
  provider: string;
  modelId: string;
  taskType: TaskType;
  n: number;
  successes: number;
  failures: number;
  stopped: number;
  thumbsUp: number;
  thumbsDown: number;
  regenerations: number;
  toolErrors: number;
  sumLatencyMs: number;
  sumCost: number;
  updatedAt: Date;
}

export type RouterStatCounters = Omit<
  RouterStat,
  'provider' | 'modelId' | 'taskType' | 'updatedAt'
>;

const COUNTERS: readonly (keyof RouterStatCounters)[] = [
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

/** 0.5^(age / half-life): the weight left on data of that age. */
export function decayFactor(ageMs: number, halfLifeMs = ROUTER_STATS_HALF_LIFE_MS): number {
  if (!Number.isFinite(ageMs) || ageMs <= 0) return 1;
  return Math.pow(0.5, ageMs / halfLifeMs);
}

/** Brings a stat's counters to `now` (same formula the SQL upsert applies). */
export function decayStat(stat: RouterStat, now: Date): RouterStat {
  const f = decayFactor(now.getTime() - stat.updatedAt.getTime());
  const out = { ...stat, updatedAt: now };
  for (const k of COUNTERS) out[k] = stat[k] * f;
  return out;
}

/** Counter increments for one finished turn (what the API upserts). */
export interface TurnSignal {
  outcome: TurnOutcome;
  toolErrors?: number;
  latencyMs?: number;
  costUsd?: number;
}

export function turnIncrements(signal: TurnSignal): RouterStatCounters {
  return {
    n: 1,
    successes: signal.outcome === 'done' ? 1 : 0,
    failures: signal.outcome === 'failed' ? 1 : 0,
    stopped: signal.outcome === 'stopped' ? 1 : 0,
    thumbsUp: 0,
    thumbsDown: 0,
    regenerations: 0,
    // Capped per turn: one flaky tool loop must not dominate the stat.
    toolErrors: Math.min(Math.max(signal.toolErrors ?? 0, 0), 2),
    sumLatencyMs: Math.max(signal.latencyMs ?? 0, 0),
    sumCost: Math.max(signal.costUsd ?? 0, 0),
  };
}

/** Decays `stat` to `now` and adds the increments (in-memory mirror of the SQL upsert). */
export function applyIncrements(
  stat: RouterStat | undefined,
  key: { provider: string; modelId: string; taskType: TaskType },
  inc: Partial<RouterStatCounters>,
  now: Date
): RouterStat {
  const base: RouterStat = stat
    ? decayStat(stat, now)
    : {
        ...key,
        n: 0,
        successes: 0,
        failures: 0,
        stopped: 0,
        thumbsUp: 0,
        thumbsDown: 0,
        regenerations: 0,
        toolErrors: 0,
        sumLatencyMs: 0,
        sumCost: 0,
        updatedAt: now,
      };
  for (const k of COUNTERS) base[k] = Math.max(0, base[k] + (inc[k] ?? 0));
  return base;
}

/**
 * Positive / negative evidence. Reward = the turn finished, nobody
 * thumbed it down nor regenerated it; tool errors, stops, thumbs-down and
 * regenerations count against it.
 */
export function evidence(stat: RouterStatCounters): { good: number; bad: number } {
  const good = stat.successes + stat.thumbsUp;
  const bad =
    stat.failures +
    0.5 * stat.stopped +
    2 * stat.thumbsDown +
    stat.regenerations +
    0.25 * stat.toolErrors;
  return { good: Math.max(0, good), bad: Math.max(0, bad) };
}

/** Average reward of a task across every model with data (the Beta prior's centre). */
export function taskMeanReward(stats: Iterable<RouterStat>, task: TaskType): number {
  let good = 0;
  let bad = 0;
  for (const s of stats) {
    if (s.taskType !== task) continue;
    const e = evidence(s);
    good += e.good;
    bad += e.bad;
  }
  return good + bad >= 1 ? good / (good + bad) : DEFAULT_TASK_REWARD;
}

/**
 * Strength adjustment learned for one (model, task): the Beta posterior mean
 * of its reward (prior centred on the task average, weight
 * {@link LEARNING_PRIOR_WEIGHT}) compared with that average, scaled and
 * clamped. Zero below {@link MIN_LEARNING_SAMPLES} decayed uses: until then
 * the strengths table decides alone.
 */
export function learnedAdjustment(stat: RouterStat | undefined, taskMean: number): number {
  if (!stat || stat.n < MIN_LEARNING_SAMPLES) return 0;
  const { good, bad } = evidence(stat);
  const posterior =
    (good + taskMean * LEARNING_PRIOR_WEIGHT) / (good + bad + LEARNING_PRIOR_WEIGHT);
  const adj = LEARNING_SCALE * (posterior - taskMean);
  return Math.max(-MAX_LEARNED_ADJUSTMENT, Math.min(MAX_LEARNED_ADJUSTMENT, adj));
}

// ── In-memory snapshot (loaded by the API from the RouterStat table) ──────

let snapshot = new Map<string, RouterStat>();
const taskMeans = new Map<TaskType, number>();

export function statKey(provider: string, modelId: string, task: TaskType): string {
  return `${provider}:${modelId}:${task}`;
}

/** Replaces the snapshot Auto reads (decaying every row to `now`). */
export function setRouterStats(rows: RouterStat[], now = new Date()): void {
  snapshot = new Map(
    rows.map((r) => [statKey(r.provider, r.modelId, r.taskType), decayStat(r, now)])
  );
  taskMeans.clear();
}

export function getRouterStat(
  provider: string,
  modelId: string,
  task: TaskType
): RouterStat | undefined {
  return snapshot.get(statKey(provider, modelId, task));
}

export function getTaskMeanReward(task: TaskType): number {
  let mean = taskMeans.get(task);
  if (mean === undefined) {
    mean = taskMeanReward(snapshot.values(), task);
    taskMeans.set(task, mean);
  }
  return mean;
}

export function clearRouterStats(): void {
  snapshot = new Map();
  taskMeans.clear();
}
