import { describe, expect, it } from 'vitest';
import type { ModelCapability } from '@chat/sdk';
import { seatIdsFor, seatModelId, withSeatIds } from './seats';
import { buildReceipt } from './run-receipt';
import { selectMixinModels } from './mixin';

const cap = (provider: string, modelId: string, features: string[] = []): ModelCapability => ({
  provider,
  modelId,
  modalities: ['text'],
  features,
  contextWindow: 100_000,
});

describe('seat ids', () => {
  it('the first seat keeps the model id (stored data reads unchanged); repeats are numbered', () => {
    expect(
      seatIdsFor([{ modelId: 'a' }, { modelId: 'b' }, { modelId: 'a' }, { modelId: 'a' }])
    ).toEqual(['a', 'b', 'a#2', 'a#3']);
    expect(seatModelId('a#3')).toBe('a');
    expect(seatModelId('vendor/model:free')).toBe('vendor/model:free');
    expect(withSeatIds([{ modelId: 'x' }, { modelId: 'x' }]).map((m) => m.seatId)).toEqual([
      'x',
      'x#2',
    ]);
  });

  it('Mezcla keeps a model seated twice (each seat its own instance)', () => {
    const models = [cap('openai', 'gpt-4o'), cap('anthropic', 'haiku')];
    const picked = selectMixinModels(models, ['openai:gpt-4o', 'openai:gpt-4o', 'anthropic:haiku']);
    expect(picked.map((m) => m.modelId)).toEqual(['gpt-4o', 'gpt-4o', 'haiku']);
  });
});

describe('seat receipts', () => {
  it('the receipt has one row per seat', () => {
    const r = buildReceipt(
      [
        {
          provider: 'openai',
          modelId: 'gpt-4o',
          seatId: 'gpt-4o',
          inputTokens: 10,
          outputTokens: 10,
        },
        {
          provider: 'openai',
          modelId: 'gpt-4o',
          seatId: 'gpt-4o#2',
          angle: 'robust',
          inputTokens: 5,
          outputTokens: 5,
        },
        {
          provider: 'anthropic',
          modelId: 'haiku',
          seatId: 'haiku',
          inputTokens: 100,
          outputTokens: 900,
        },
        // A call without a seat (the title) folds into the model's first seat.
        { provider: 'openai', modelId: 'gpt-4o', inputTokens: 1, outputTokens: 1 },
      ],
      1000
    );
    expect(r.models.map((m) => [m.seatId, m.inputTokens])).toEqual([
      ['gpt-4o', 11],
      ['gpt-4o#2', 5],
      ['haiku', 100],
    ]);
    expect(r.models[1]!.angle).toBe('robust');
  });

  it('receipts carry no billing field', () => {
    const r = buildReceipt([{ provider: 'openai', modelId: 'gpt-4o', inputTokens: 1 }], 1);
    expect(r.models[0]).not.toHaveProperty('billing');
  });
});
