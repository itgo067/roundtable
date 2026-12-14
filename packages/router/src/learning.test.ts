import { describe, it, expect } from 'vitest';
import {
  ROUTER_STATS_HALF_LIFE_MS,
  MIN_LEARNING_SAMPLES,
  MAX_LEARNED_ADJUSTMENT,
  applyIncrements,
  decayFactor,
  decayStat,
  evidence,
  learnedAdjustment,
  taskMeanReward,
  turnIncrements,
  type RouterStat,
} from './learning';

const KEY = { provider: 'openai', modelId: 'gpt-6-luna', taskType: 'coding' as const };

function grow(n: number, signal: Parameters<typeof turnIncrements>[0], now = new Date()) {
  let s: RouterStat | undefined;
  for (let i = 0; i < n; i++) s = applyIncrements(s, KEY, turnIncrements(signal), now);
  return s!;
}

describe('router learning', () => {
  it('a finished turn increments n and successes; failures and stops are separate', () => {
    const now = new Date();
    let s = applyIncrements(
      undefined,
      KEY,
      turnIncrements({ outcome: 'done', latencyMs: 900, costUsd: 0.01 }),
      now
    );
    s = applyIncrements(s, KEY, turnIncrements({ outcome: 'failed' }), now);
    s = applyIncrements(s, KEY, turnIncrements({ outcome: 'stopped', toolErrors: 7 }), now);
    expect(s).toMatchObject({
      n: 3,
      successes: 1,
      failures: 1,
      stopped: 1,
      toolErrors: 2,
      sumLatencyMs: 900,
      sumCost: 0.01,
    });
  });

  it('feedback deltas never drive a counter below zero', () => {
    const s = applyIncrements(undefined, KEY, { thumbsUp: -1 }, new Date());
    expect(s.thumbsUp).toBe(0);
  });

  it('decays by half every half-life', () => {
    expect(decayFactor(ROUTER_STATS_HALF_LIFE_MS)).toBeCloseTo(0.5);
    expect(decayFactor(2 * ROUTER_STATS_HALF_LIFE_MS)).toBeCloseTo(0.25);
    expect(decayFactor(-5)).toBe(1);
    const then = new Date(Date.now() - ROUTER_STATS_HALF_LIFE_MS);
    const s = grow(40, { outcome: 'done' }, then);
    expect(decayStat(s, new Date()).n).toBeCloseTo(20, 0);
  });

  it('negative signals weigh against the reward', () => {
    const e = evidence({ ...grow(10, { outcome: 'done' }), thumbsDown: 2, regenerations: 1 });
    expect(e.good).toBe(10);
    expect(e.bad).toBe(5);
  });

  it('no adjustment below the minimum sample size', () => {
    const s = grow(MIN_LEARNING_SAMPLES - 1, { outcome: 'failed' });
    expect(learnedAdjustment(s, 0.9)).toBe(0);
  });

  it('enough data moves the prior, bounded', () => {
    const bad = grow(60, { outcome: 'failed' });
    const good = grow(60, { outcome: 'done' });
    expect(learnedAdjustment(bad, 0.8)).toBe(-MAX_LEARNED_ADJUSTMENT);
    expect(learnedAdjustment(good, 0.8)).toBeGreaterThan(0);
    expect(learnedAdjustment(good, 0.8)).toBeLessThanOrEqual(MAX_LEARNED_ADJUSTMENT);
  });

  it('task mean pools every model of that task (and defaults without data)', () => {
    const a = grow(10, { outcome: 'done' });
    const b = { ...grow(10, { outcome: 'failed' }), modelId: 'other' };
    expect(taskMeanReward([a, b], 'coding')).toBeCloseTo(0.5);
    expect(taskMeanReward([a, b], 'chat')).toBe(0.85);
  });

  it('aggregates carry no user or conversation identity', () => {
    const s = grow(1, { outcome: 'done' });
    expect(Object.keys(s).sort()).toEqual(
      [
        'provider',
        'modelId',
        'taskType',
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
        'updatedAt',
      ].sort()
    );
  });
});
