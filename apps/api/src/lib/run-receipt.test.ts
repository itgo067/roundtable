import { describe, it, expect, vi } from 'vitest';

vi.mock('@chat/providers', () => ({
  // $1 per 1M input tokens and $2 per 1M output tokens, for priced models only.
  estimateCostUsd: (provider: string, _model: string, input?: number, output?: number) =>
    provider === 'unpriced' ? undefined : ((input ?? 0) * 1 + (output ?? 0) * 2) / 1_000_000,
}));

const { buildReceipt, receiptByRole } = await import('./run-receipt');

describe('receiptByRole (Imagine: cost and activity per seat)', () => {
  it('one row per role with its calls, tokens and an estimated cost (null when unknown)', () => {
    const rows = receiptByRole([
      { role: 'plan', provider: 'anthropic', modelId: 'c', inputTokens: 1000, outputTokens: 500 },
      { role: 'build', provider: 'anthropic', modelId: 'c', inputTokens: 2000, outputTokens: 0 },
      { role: 'build', provider: 'unpriced', modelId: 'x', inputTokens: 10, outputTokens: 10 },
      { role: 'review', provider: 'ollama', modelId: 'l', inputTokens: 10, outputTokens: 10 },
      { provider: 'anthropic', modelId: 'c', inputTokens: 1 },
    ]);
    expect(rows).toEqual([
      {
        role: 'plan',
        calls: 1,
        inputTokens: 1000,
        outputTokens: 500,
        costUsd: 0.002,
        estimated: true,
      },
      {
        role: 'build',
        calls: 2,
        inputTokens: 2010,
        outputTokens: 10,
        costUsd: null,
        estimated: true,
      },
      { role: 'review', calls: 1, inputTokens: 10, outputTokens: 10, costUsd: 0, estimated: true },
    ]);
  });
});

describe('buildReceipt (Recibo)', () => {
  it('folds every call into one row per model with its tokens and estimated cost', () => {
    const r = buildReceipt(
      [
        { provider: 'anthropic', modelId: 'claude', inputTokens: 1000, outputTokens: 500 },
        { provider: 'openai', modelId: 'gpt', inputTokens: 200, outputTokens: 100 },
        { provider: 'anthropic', modelId: 'claude', inputTokens: 1000, outputTokens: 500 },
      ],
      38_400.4
    );
    expect(r.models).toHaveLength(2);
    expect(r.models[0]).toMatchObject({ modelId: 'claude', inputTokens: 2000, outputTokens: 1000 });
    expect(r.models[0]!.costUsd).toBeCloseTo(0.004);
    expect(r.inputTokens).toBe(2200);
    expect(r.outputTokens).toBe(1100);
    expect(r.costUsd).toBeCloseTo(0.0044);
    expect(r.durationMs).toBe(38_400);
  });

  it('never invents a cost: an unknown price is null and so is the total', () => {
    const r = buildReceipt(
      [
        { provider: 'anthropic', modelId: 'claude', inputTokens: 10, outputTokens: 10 },
        { provider: 'unpriced', modelId: 'x', inputTokens: 10, outputTokens: null },
      ],
      1000
    );
    expect(r.models[1]!.costUsd).toBeNull();
    expect(r.models[1]!.outputTokens).toBe(0);
    expect(r.costUsd).toBeNull();
  });

  it('a local model costs nothing and says so', () => {
    const r = buildReceipt([{ provider: 'ollama', modelId: 'llama3', inputTokens: 5 }], 10);
    expect(r.models[0]).toMatchObject({ costUsd: 0, local: true });
    expect(r.costUsd).toBe(0);
  });

  it('an empty run has no cost to show', () => {
    expect(buildReceipt([], 0)).toEqual({
      models: [],
      inputTokens: 0,
      outputTokens: 0,
      costUsd: null,
      durationMs: 0,
    });
  });
});
