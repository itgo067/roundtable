import { describe, expect, it } from 'vitest';
import { effectiveInputTokens } from './runner';
import {
  ANTHROPIC_CONTEXT_MANAGEMENT,
  compactHistory,
  contextPlan,
  KEEP_RECENT,
  LONG_PAYLOAD,
} from './compact';

const big = 'x'.repeat(LONG_PAYLOAD + 10);
const step = (i: number) => [
  {
    role: 'assistant',
    content: [
      {
        type: 'tool-call',
        toolCallId: `c${i}`,
        toolName: 'fs_write',
        input: { path: `f${i}.ts`, content: big },
      },
    ],
  },
  {
    role: 'tool',
    content: [
      {
        type: 'tool-result',
        toolCallId: `c${i}`,
        toolName: 'fs_read',
        output: { type: 'text', value: big },
      },
    ],
  },
];

describe('compactHistory', () => {
  it('leaves a short history untouched', () => {
    const msgs = [{ role: 'user', content: 'brief' }, ...step(1)];
    expect(compactHistory(msgs)).toBe(msgs);
  });

  it('replaces old long payloads and keeps the brief and recent steps whole', () => {
    const msgs = [
      { role: 'user', content: 'brief' },
      ...Array.from({ length: 10 }, (_, i) => step(i)).flat(),
    ];
    const out = compactHistory(msgs);
    expect(out[0]).toBe(msgs[0]);
    const old = out[1]!.content as Array<{ input: { path: string; content: string } }>;
    expect(old[0]!.input.path).toBe('f0.ts');
    expect(old[0]!.input.content).toMatch(/omitido/);
    const oldResult = out[2]!.content as Array<{ output: { value: string } }>;
    expect(oldResult[0]!.output.value).toMatch(/omitido/);
    for (let i = out.length - KEEP_RECENT; i < out.length; i++) expect(out[i]).toBe(msgs[i]);
  });

  it('keeps short old payloads as they are', () => {
    const small = {
      role: 'tool',
      content: [{ type: 'tool-result', output: { type: 'text', value: 'exit 0' } }],
    };
    const msgs = [
      { role: 'user', content: 'brief' },
      small,
      ...Array.from({ length: 6 }, (_, i) => step(i)).flat(),
    ];
    expect(compactHistory(msgs)[1]).toEqual(small);
  });
});

describe('contextPlan', () => {
  it('Anthropic models (also behind the credits wrapper) compact on the server', () => {
    for (const [provider, id] of [
      ['anthropic.messages', 'anthropic:claude-sonnet-5-5'],
      ['credits', 'roundtable:anthropic/claude-sonnet-5-5'],
    ] as const) {
      const plan = contextPlan({ provider }, id, { anthropic: { effort: 'high' } });
      expect(plan.compactClientSide).toBe(false);
      expect(plan.providerOptions?.anthropic).toEqual({
        effort: 'high',
        contextManagement: ANTHROPIC_CONTEXT_MANAGEMENT,
        cacheControl: { type: 'ephemeral' },
      });
    }
  });

  it('other models compact client-side and keep their options', () => {
    const opts = { openai: { store: false } };
    const plan = contextPlan(
      { provider: 'openai.responses' },
      'roundtable:openai/gpt-6.1-sol',
      opts
    );
    expect(plan).toEqual({ providerOptions: opts, compactClientSide: true });
  });
});

describe('effectiveInputTokens', () => {
  it('weights cache reads and writes by their cost', () => {
    expect(effectiveInputTokens({ inputTokens: 10_000 })).toBe(10_000);
    expect(
      effectiveInputTokens({
        inputTokens: 10_000,
        inputTokenDetails: { cacheReadTokens: 8_000, cacheWriteTokens: 1_000 },
      })
    ).toBe(1_000 + 800 + 1_250);
    expect(effectiveInputTokens(undefined)).toBe(0);
  });
});
