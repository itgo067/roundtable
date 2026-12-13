import { describe, it, expect, vi, beforeEach } from 'vitest';
import { clearRouterStats, getRouterStat } from '@chat/router';
import {
  buildIncrementSql,
  countToolErrors,
  feedbackDelta,
  isTaskType,
  recordRegeneration,
  recordTurnOutcome,
  refreshRouterStats,
  type RouterStatsDb,
} from './router-learning';

function fakeDb(rows: unknown[] = []) {
  return {
    $executeRawUnsafe: vi.fn(async () => 1),
    routerStat: { findMany: vi.fn(async () => rows) },
  } satisfies RouterStatsDb;
}

const KEY = { provider: 'openai', modelId: 'gpt-6-luna', taskType: 'coding' as const };

describe('router learning (API persistence)', () => {
  beforeEach(() => clearRouterStats());

  it('one atomic upsert that decays existing counters and never goes below zero', () => {
    const sql = buildIncrementSql();
    expect(sql).toMatch(/^INSERT INTO "RouterStat"/);
    expect(sql).toContain('ON CONFLICT ("provider", "modelId", "taskType") DO UPDATE');
    expect(sql).toContain('POWER(0.5,');
    expect(sql).toContain('GREATEST("RouterStat"."thumbsDown" *');
  });

  it('a finished turn sends the aggregate key and counters only (no user, no content)', async () => {
    const db = fakeDb();
    await recordTurnOutcome(db, KEY, {
      outcome: 'done',
      toolErrors: 1,
      latencyMs: 800,
      costUsd: 0.01,
    });
    const [sql, id, provider, modelId, taskType, ...counters] = db.$executeRawUnsafe.mock
      .calls[0] as unknown as [string, string, string, string, string, ...number[]];
    expect(sql).toBe(buildIncrementSql());
    expect(typeof id).toBe('string');
    expect([provider, modelId, taskType]).toEqual(['openai', 'gpt-6-luna', 'coding']);
    // n, successes, failures, stopped, thumbsUp, thumbsDown, regenerations, toolErrors, sumLatencyMs, sumCost
    expect(counters).toEqual([1, 1, 0, 0, 0, 0, 0, 1, 800, 0.01]);
    expect(db.$executeRawUnsafe.mock.calls[0]).toHaveLength(15);
  });

  it('a regeneration marks the replaced reply', async () => {
    const db = fakeDb();
    await recordRegeneration(db, KEY);
    const counters = (db.$executeRawUnsafe.mock.calls[0] as unknown[]).slice(5);
    expect(counters).toEqual([0, 0, 0, 0, 0, 0, 1, 0, 0, 0]);
  });

  it('never throws when the DB fails (learning is best effort)', async () => {
    const db = fakeDb();
    db.$executeRawUnsafe.mockRejectedValueOnce(new Error('down'));
    await expect(recordTurnOutcome(db, KEY, { outcome: 'failed' })).resolves.toBeUndefined();
  });

  it('feedback deltas: set, switch and undo', () => {
    expect(feedbackDelta(null, 'up')).toEqual({ thumbsUp: 1 });
    expect(feedbackDelta('up', 'down')).toEqual({ thumbsUp: -1, thumbsDown: 1 });
    expect(feedbackDelta('down', null)).toEqual({ thumbsDown: -1 });
    expect(feedbackDelta('up', 'up')).toEqual({});
  });

  it('counts tool results that report an error', () => {
    expect(
      countToolErrors([
        { name: 'a', result: { ok: true } },
        { name: 'b', result: { error: 'boom' } },
        { name: 'c', result: { status: 'error' } },
        { name: 'd' },
      ])
    ).toBe(2);
  });

  it('loads the aggregates into the router snapshot, skipping unknown task types', async () => {
    const row = {
      ...KEY,
      n: 20,
      successes: 20,
      failures: 0,
      stopped: 0,
      thumbsUp: 0,
      thumbsDown: 0,
      regenerations: 0,
      toolErrors: 0,
      sumLatencyMs: 0,
      sumCost: 0,
      updatedAt: new Date(),
    };
    await refreshRouterStats(fakeDb([row, { ...row, taskType: 'bogus' }]));
    expect(getRouterStat('openai', 'gpt-6-luna', 'coding')?.n).toBeCloseTo(20);
    expect(isTaskType('bogus')).toBe(false);
  });
});
