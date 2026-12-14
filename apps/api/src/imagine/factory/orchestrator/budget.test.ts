import { describe, expect, it } from 'vitest';

describe('budgetForModel', () => {
  it('gives cheaper models proportionally more tokens, at most 4×', async () => {
    const { budgetForModel } = await import('./budget');
    const b = { maxTokens: 200_000, maxSteps: 40, maxMinutes: 20 };
    expect(budgetForModel(b, 2)).toBe(b); // heavy reference model: as planned
    expect(budgetForModel(b, 3)).toBe(b); // pricier: never fewer tokens
    expect(budgetForModel(b, 1).maxTokens).toBe(400_000);
    expect(budgetForModel(b, 0.1).maxTokens).toBe(800_000); // capped at 4×
    expect(budgetForModel(b, undefined)).toBe(b);
    expect(budgetForModel(b, 0.1).maxSteps).toBe(40);
  });
});

describe('run token limit weighted by model price', () => {
  it('cheap calls count less against maxTokens (same cost bound)', async () => {
    const { Budget } = await import('./budget');
    const price = (_p: string, m: string, i: number) => ((m === 'cheap' ? 0.1 : 2) * i) / 1e6;
    const b = new Budget({ maxTokens: 1_000_000 }, {}, { price });
    b.charge({ provider: 'p', modelId: 'cheap' }, { inputTokens: 2_000_000 });
    expect(b.exhausted()).toBeNull(); // 2M cheap tokens count as 500k
    b.charge({ provider: 'p', modelId: 'heavy' }, { inputTokens: 500_000 });
    expect(b.exhausted()).toBe('tokens');
  });

  it('an older saved run without weighted tokens counts its raw tokens', async () => {
    const { Budget } = await import('./budget');
    const b = new Budget({ maxTokens: 100 }, { inputTokens: 80, outputTokens: 30 });
    expect(b.exhausted()).toBe('tokens');
  });
});
