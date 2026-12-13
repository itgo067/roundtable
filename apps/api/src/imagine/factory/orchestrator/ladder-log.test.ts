import { describe, expect, it } from 'vitest';
import { lineOutcomes, optionStats } from './ladder-log';

let t = 0;
const row = (
  rootTaskId: string,
  outcome: 'accepted' | 'rejected' | 'failed' | 'model_error',
  extra: Partial<{ climbed: string | null; runId: string; role: string; costUsd: number | null }> = {}
) => ({
  runId: 'r1',
  rootTaskId,
  role: 'backend',
  climbed: null,
  outcome,
  provider: 'p',
  modelId: 'm',
  costUsd: 0.2,
  durationMs: 120_000,
  createdAt: new Date(++t * 1000),
  ...extra,
});

describe('lineOutcomes', () => {
  it('held when accepted without climbing; raised when it climbed or never passed', () => {
    const out = lineOutcomes([
      row('a', 'accepted'),
      row('b', 'rejected'),
      row('b', 'accepted', { climbed: 'review' }),
      row('c', 'failed'),
      row('c', 'failed', { climbed: 'checks' }),
    ]);
    expect(out.get('backend')).toEqual(['held', 'raised', 'raised']);
  });
  it('leaves out provider errors and lines without a verdict', () => {
    const out = lineOutcomes([row('a', 'model_error'), row('b', 'failed')]);
    expect(out.get('backend')).toBeUndefined();
  });
  it('keeps the same root of different runs apart', () => {
    const out = lineOutcomes([row('a', 'accepted'), row('a', 'accepted', { runId: 'r2' })]);
    expect(out.get('backend')).toEqual(['held', 'held']);
  });
});

describe('optionStats', () => {
  it('averages accepted attempts with a known cost', () => {
    const s = optionStats([
      row('a', 'accepted', { costUsd: 0.1 }),
      row('b', 'accepted', { costUsd: 0.3 }),
      row('c', 'failed'),
      row('d', 'accepted', { costUsd: null }),
    ]);
    expect(s.get('p:m')).toEqual({ samples: 2, avgCostUsd: 0.2, avgMinutes: 2 });
  });
});
