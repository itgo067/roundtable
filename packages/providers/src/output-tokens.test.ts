import { describe, it, expect, vi, afterEach } from 'vitest';
import { defaultOutputTokens, fetchModelsDev } from './models-dev';

const model = (output: number | undefined, context: number) => ({
  id: 'm',
  name: 'm',
  family: 'm',
  modalities: { input: ['text'], output: ['text'] },
  limit: { context, ...(output ? { output } : {}) },
  reasoning: true,
  tool_call: true,
  structured_output: false,
  attachment: false,
});

describe('defaultOutputTokens', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('uses the model maximum, bounded only by the free share of its window', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({
          p: {
            id: 'p',
            name: 'p',
            env: [],
            npm: '',
            doc: '',
            models: {
              big: model(64_000, 1_000_000),
              tight: model(64_000, 128_000),
              unknown: model(undefined, 128_000),
            },
          },
        }),
      }))
    );
    await fetchModelsDev();
    expect(defaultOutputTokens('p', 'big')).toBe(64_000);
    expect(defaultOutputTokens('p', 'tight')).toBe(38_400);
    expect(defaultOutputTokens('p', 'unknown')).toBeUndefined();
    expect(defaultOutputTokens('p', 'unknown', 4096)).toBe(4096);
    expect(defaultOutputTokens('nope', 'x')).toBeUndefined();
  });
});
