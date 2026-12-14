import { describe, it, expect } from 'vitest';
import i18n from '../i18n';
import {
  exchangeReceipt,
  formatCost,
  formatDuration,
  formatTokens,
  legacyReceipt,
  provenanceOf,
  toolCodeUrl,
  toolsUsed,
} from './receipt';
import { parseReceipt } from '../hooks/useSSE';
import type { ChatMessage, RunReceipt } from '../types/chat';

const es = i18n.getFixedT('es') as never;
const en = i18n.getFixedT('en') as never;

const receipt = (over: Partial<RunReceipt> = {}): RunReceipt => ({
  models: [
    {
      provider: 'anthropic',
      modelId: 'claude-sonnet-4-5',
      inputTokens: 1200,
      outputTokens: 900,
      costUsd: 0.003,
    },
  ],
  inputTokens: 1200,
  outputTokens: 900,
  costUsd: 0.003,
  durationMs: 24_000,
  ...over,
});
const reply = (r?: RunReceipt, extra: Partial<ChatMessage> = {}): ChatMessage => ({
  id: Math.random().toString(),
  role: 'assistant',
  content: 'x',
  receipt: r,
  ...extra,
});

describe('the run receipt (Recibo)', () => {
  it('folds the replies of one run: models, tokens, cost and time add up', () => {
    const r = exchangeReceipt(
      [
        reply(receipt()),
        reply(
          receipt({
            models: [
              {
                provider: 'openai',
                modelId: 'gpt-5',
                inputTokens: 100,
                outputTokens: 50,
                costUsd: 0.001,
              },
            ],
            inputTokens: 100,
            outputTokens: 50,
            costUsd: 0.001,
            durationMs: 6000,
          })
        ),
      ],
      7,
      [],
      es
    )!;
    expect(r.steps).toBe(7);
    expect(r.models.map((m) => m.name)).toEqual(['Claude Sonnet 4.5', 'GPT-5']);
    expect(r.models[0]!.voice).toBe('var(--voice-1)');
    expect(r.modelCount).toBe(2);
    expect(r.inputTokens + r.outputTokens).toBe(2250);
    expect(r.costUsd).toBeCloseTo(0.004);
    expect(r.durationMs).toBe(30_000);
  });

  it('never invents a cost: one unknown price makes the total unknown', () => {
    const r = exchangeReceipt([reply(receipt({ costUsd: null }))], 0, [], es)!;
    expect(r.costUsd).toBeNull();
    expect(formatCost(r.costUsd, 'es', es)).toBe('—');
    expect(formatCost(0, 'es', es, true)).toBe('local');
  });

  it('one row per seat: a model seated twice is two rows, named by its angle', () => {
    const raw = {
      models: [
        {
          provider: 'openai',
          modelId: 'gpt-5',
          seatId: 'gpt-5',
          angle: 'pragmatic',
          inputTokens: 10,
          outputTokens: 10,
          costUsd: 0.001,
        },
        {
          provider: 'openai',
          modelId: 'gpt-5',
          seatId: 'gpt-5#2',
          angle: 'robust',
          inputTokens: 5,
          outputTokens: 5,
          costUsd: 0.0005,
        },
        {
          provider: 'anthropic',
          modelId: 'claude-haiku',
          seatId: 'claude-haiku',
          inputTokens: 20,
          outputTokens: 20,
          costUsd: 0.002,
        },
        {
          provider: 'x',
          modelId: 'y',
          inputTokens: 1,
          outputTokens: 1,
          costUsd: null,
        },
      ],
      inputTokens: 36,
      outputTokens: 36,
      costUsd: null,
      durationMs: 1000,
    };
    const parsed = parseReceipt(raw)!;
    const r = exchangeReceipt([reply(parsed)], 0, [], es)!;
    expect(r.models.map((m) => m.key)).toEqual([
      'openai:gpt-5',
      'openai:gpt-5#2',
      'anthropic:claude-haiku',
      'x:y',
    ]);
    expect(r.models[1]!.name).toBe('GPT-5 · ángulo Robusto');
  });

  it('no receipt while nothing finished (or it failed)', () => {
    expect(exchangeReceipt([reply(undefined)], 0, [], es)).toBeNull();
    expect(exchangeReceipt([reply(receipt(), { isError: true })], 0, [], es)).toBeNull();
  });

  it('a Council counts its seated models', () => {
    const r = exchangeReceipt(
      [
        reply(receipt(), {
          provider: 'council',
          councilInfo: {
            members: [1, 2, 3].map((i) => ({
              modelId: `m${i}`,
              provider: 'p',
              displayName: `m${i}`,
              color: '',
            })),
            winnerModelId: '',
            tally: { for: 0, total: 0 },
            consensus: false,
            votes: [],
            answer: '',
          },
        }),
      ],
      0,
      [],
      es
    )!;
    expect(r.modelCount).toBe(3);
  });

  it('figures read in the language, with tabular-friendly units', () => {
    expect(formatTokens(850, 'es')).toBe('850');
    expect(formatTokens(2100, 'es')).toBe('2,1 k');
    expect(formatTokens(2100, 'en')).toBe('2.1 k');
    expect(formatTokens(1_250_000, 'es')).toBe('1,3 M');
    expect(formatCost(0.0044, 'es', es)).toMatch(/^≈ 0,0044\sUS\$$/);
    expect(formatCost(0.0044, 'en', en)).toBe('≈ $0.0044');
    expect(formatCost(0.00001, 'en', en)).toBe('< $0.0001');
    expect(formatDuration(38_400, es)).toBe('38 s');
    expect(formatDuration(65_000, es)).toBe('1 min 05 s');
  });

  it('names the tools by what they did, never their ids', () => {
    const tools = toolsUsed(
      [
        { name: 'todo_write', args: {} },
        { name: 'list_files', args: {} },
        { name: 'web_search', args: { query: 'x' } },
        { name: 'web_search', args: { query: 'y' } },
        { name: 'create_file', args: { filename: 'informe.pdf' } },
        { name: 'run_python', args: { code: '1' } },
        { name: 'mcp__crm__update_contact', args: {} },
      ],
      es
    );
    expect(tools).toEqual([
      'Busqué en tus archivos',
      'Busqué en la web',
      'Redacté informe.pdf',
      'Hice un análisis',
      'Conector · crm',
    ]);
  });

  it('older replies get a receipt from their own tokens and time, without a cost', () => {
    expect(
      legacyReceipt({
        role: 'assistant',
        providerId: 'openai',
        modelId: 'gpt-5',
        inputTokens: 10,
        outputTokens: 20,
        latencyMs: 3000,
      })
    ).toEqual({
      models: [
        { provider: 'openai', modelId: 'gpt-5', inputTokens: 10, outputTokens: 20, costUsd: null },
      ],
      inputTokens: 10,
      outputTokens: 20,
      costUsd: null,
      durationMs: 3000,
    });
    expect(legacyReceipt({ role: 'assistant' })).toBeUndefined();
    expect(legacyReceipt({ role: 'user', inputTokens: 3 })).toBeUndefined();
    // A multi-model reply never pretends to be one model.
    expect(
      legacyReceipt({ role: 'assistant', providerId: 'council', modelId: 'x', inputTokens: 5 })!
        .models
    ).toEqual([]);
  });

  it('reads the server event defensively', () => {
    expect(parseReceipt(null)).toBeNull();
    expect(parseReceipt({ models: 'no' })).toBeNull();
    expect(
      parseReceipt({
        models: [{ provider: 'a', modelId: 'b', inputTokens: 1, costUsd: null }, { bad: 1 }],
        costUsd: 'x',
        durationMs: 5,
      })
    ).toEqual({
      models: [{ provider: 'a', modelId: 'b', inputTokens: 1, outputTokens: 0, costUsd: null }],
      inputTokens: 0,
      outputTokens: 0,
      costUsd: null,
      durationMs: 5,
    });
  });
});

describe('«Cómo se hizo» (a card’s provenance)', () => {
  it('the tool, who made it, its sources, its time, the run’s cost and its code', () => {
    const calls = [
      {
        name: 'web_search',
        args: { query: 'memes' },
        result: { results: [{ title: 'W', url: 'https://www.wired.com/a', snippet: '' }] },
        ms: 1800,
      },
    ];
    const r = exchangeReceipt([reply(receipt())], 2, calls, es);
    const p = provenanceOf({
      name: 'web_search',
      calls,
      makers: [reply(receipt(), { provider: 'anthropic', model: 'claude-sonnet-4-5' })],
      runCalls: calls,
      receipt: r,
      t: es,
      lng: 'es',
    });
    expect(p.tool).toBe('Busqué en la web');
    expect(p.models).toEqual([{ name: 'Claude Sonnet 4.5', voice: 'var(--voice-1)' }]);
    expect(p.sources).toEqual(['wired.com']);
    expect(p.ms).toBe(1800);
    expect(p.cost).toMatch(/≈ 0,003\sUS\$ · 2,1 k tokens/);
    expect(p.codeUrl).toBe(
      'https://github.com/wonder-red/roundtable/blob/main/apps/api/src/tools/web-search.ts'
    );
  });

  it('a connector’s code is not ours: no link', () => {
    expect(toolCodeUrl('mcp__crm__x')).toBeNull();
    expect(toolCodeUrl('agenda_list')).toMatch(/native-assistant\.ts$/);
  });
});
