import { describe, expect, it } from 'vitest';
import {
  MAX_LADDER_STEPS,
  agentLadder,
  buildLadder,
  compareOptions,
  ladderEfforts,
  learnedOffset,
  nextStep,
  startStep,
  type LadderCandidate,
} from './ladder';

const c = (
  modelId: string,
  strength: number,
  price: number,
  efforts: string[] = []
): LadderCandidate => ({ ref: { provider: modelId.split('/')[0]!, modelId }, strength, price, efforts });

describe('ladderEfforts', () => {
  it('keeps up to three levels, lightest first, without none/minimal', () => {
    expect(ladderEfforts(['high', 'low', 'medium'])).toEqual(['low', 'medium', 'high']);
    expect(ladderEfforts(['none', 'minimal', 'low', 'medium', 'high', 'xhigh'])).toEqual([
      'low',
      'medium',
      'xhigh',
    ]);
    expect(ladderEfforts(['high', 'max'])).toEqual(['high', 'max']);
    expect(ladderEfforts([])).toEqual([]);
  });
});

describe('buildLadder', () => {
  it('orders models weakest to strongest, each split into its efforts', () => {
    const l = buildLadder(
      [
        c('a/strong', 9, 15, ['low', 'medium', 'high']),
        c('b/cheap', 5, 0.3),
        c('c/mid', 7.5, 3, ['low', 'high']),
      ],
      7
    );
    expect(l.steps.map((s) => `${s.model.modelId}${s.model.effort ? `@${s.model.effort}` : ''}`)).toEqual([
      'b/cheap',
      'c/mid@low',
      'c/mid@high',
      'a/strong@low',
      'a/strong@medium',
      'a/strong@high',
    ]);
    // Demanding work starts on the first model over the bar (7): c/mid.
    expect(l.base).toBe(1);
  });

  it('starts on the default effort of a model with three levels', () => {
    const l = buildLadder([c('a/x', 8, 2, ['low', 'medium', 'high'])], 7);
    expect(l.steps[l.base]!.model.effort).toBe('medium');
  });

  it('near-ties go cheaper first, or by the money/time rule with history', () => {
    const cands = [c('a/dear', 8, 10), c('b/cheap', 8.2, 2)];
    expect(buildLadder(cands, 7).steps.map((s) => s.model.modelId)).toEqual(['b/cheap', 'a/dear']);
    const stats = new Map([
      ['a:a/dear', { samples: 3, avgCostUsd: 0.1, avgMinutes: 10 }],
      ['b:b/cheap', { samples: 3, avgCostUsd: 0.5, avgMinutes: 12 }],
    ]);
    expect(buildLadder(cands, 7, stats).steps.map((s) => s.model.modelId)).toEqual([
      'a/dear',
      'b/cheap',
    ]);
  });

  it('no model clears the bar: the strongest', () => {
    const l = buildLadder([c('a/x', 4, 1), c('b/y', 5, 1)], 7);
    expect(l.steps[l.base]!.model.modelId).toBe('b/y');
  });

  it('keeps the top when there are too many steps', () => {
    const many = Array.from({ length: 8 }, (_, i) => c(`p${i}/m`, i, 1, ['low', 'medium', 'high']));
    const l = buildLadder(many, 7);
    expect(l.steps).toHaveLength(MAX_LADDER_STEPS);
    expect(l.steps.at(-1)!.model).toMatchObject({ modelId: 'p7/m', effort: 'high' });
  });

  it('drops duplicate models', () => {
    expect(buildLadder([c('a/x', 5, 1), c('a/x', 5, 1)], 7).steps).toHaveLength(1);
  });
});

describe('startStep / nextStep', () => {
  const l = buildLadder([c('a/1', 3, 1), c('a/2', 5, 1), c('a/3', 8, 1), c('a/4', 9, 1)], 7);
  it('light work starts at the bottom, demanding work on its base, plus learning', () => {
    expect(startStep(l, true, 0)).toBe(0);
    expect(startStep(l, false, 0)).toBe(2);
    expect(startStep(l, false, 1)).toBe(3);
    expect(startStep(l, false, 5)).toBe(3);
    expect(startStep(l, false, -9)).toBe(0);
  });
  it('climbs one step, null at the top', () => {
    expect(nextStep(l, 2)).toBe(3);
    expect(nextStep(l, 3)).toBeNull();
  });
});

describe('compareOptions (money versus time)', () => {
  const o = (avgCostUsd: number, avgMinutes: number, samples = 2) => ({
    samples,
    avgCostUsd,
    avgMinutes,
  });
  it('needs two samples each', () => {
    expect(compareOptions(o(1, 1, 1), o(5, 1))).toBe(0);
    expect(compareOptions(undefined, o(5, 1))).toBe(0);
  });
  it('30 % cheaper and at most 25 % slower wins', () => {
    expect(compareOptions(o(0.6, 12), o(1, 10))).toBe(-1);
    expect(compareOptions(o(1, 10), o(0.6, 12))).toBe(1);
  });
  it('under 15 % cheaper: the faster wins', () => {
    expect(compareOptions(o(0.9, 20), o(1, 10))).toBe(1);
  });
  it('in between: the faster only when it saves over 30 minutes', () => {
    expect(compareOptions(o(0.8, 20), o(1, 10))).toBe(-1);
    expect(compareOptions(o(0.8, 60), o(1, 10))).toBe(1);
  });
});

describe('learnedOffset', () => {
  it('three identical outcomes in a row move the start one step', () => {
    expect(learnedOffset(['raised', 'raised'])).toBe(0);
    expect(learnedOffset(['raised', 'raised', 'raised'])).toBe(1);
    expect(learnedOffset(['held', 'held', 'held'])).toBe(-1);
    expect(learnedOffset(['raised', 'held', 'raised', 'raised'])).toBe(0);
    expect(learnedOffset(Array(30).fill('raised'))).toBe(3);
  });
});

describe('agentLadder', () => {
  it('Claude Code climbs sonnet to opus; Codex only its effort', () => {
    expect(agentLadder('claude-code').map((s) => `${s.variant}@${s.effort}`)).toEqual([
      'sonnet@medium',
      'sonnet@high',
      'opus@high',
    ]);
    expect(agentLadder('codex').map((s) => s.effort)).toEqual(['medium', 'high']);
  });
});
