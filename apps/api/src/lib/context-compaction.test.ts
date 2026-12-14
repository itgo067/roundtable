import { describe, it, expect, vi } from 'vitest';
import type { Message, ProviderPlugin } from '@chat/sdk';
import {
  chooseCut,
  compactHistory,
  createModelSummarizer,
  estimateHistoryTokens,
  estimateTextTokens,
  hashPrefix,
  renderTranscript,
  trimMiddle,
  trimOversizedOlderContent,
  type StoredSummary,
  type SummaryStore,
} from './context-compaction';
import {
  compactionSettings,
  minContextWindow,
  prepareAgentHistory,
  singleModeMaxSteps,
  SINGLE_MODE_MAX_TOOL_STEPS,
  BROWSER_TURN_MAX_TOOL_STEPS,
} from './agent-turn';

const words = (n: number) => 'palabra '.repeat(n).trim();

/** n user/assistant pairs of ~`size` chars each, then the current question. */
function history(pairs: number, size = 400): Message[] {
  const out: Message[] = [];
  for (let i = 0; i < pairs; i++) {
    out.push({ role: 'user', content: `Pregunta ${i}: ${'x'.repeat(size)}` });
    out.push({ role: 'assistant', content: `Respuesta ${i}: ${'y'.repeat(size)}` });
  }
  out.push({ role: 'user', content: '¿Y ahora qué?' });
  return out;
}

function memoryStore(initial: StoredSummary[] = []): SummaryStore & { saved: StoredSummary[] } {
  const saved = [...initial];
  return {
    saved,
    list: vi.fn(async () => [...saved]),
    save: vi.fn(async (entry) => {
      saved.push({
        prefixHash: entry.prefixHash,
        coveredCount: entry.coveredCount,
        summary: entry.summary,
      });
    }),
  };
}

describe('token estimation', () => {
  it('approximates ~4 chars per token and counts images', () => {
    expect(estimateTextTokens('abcd'.repeat(100))).toBe(100);
    const withImage: Message = {
      role: 'user',
      content: '',
      attachments: [{ type: 'image', base64: 'x'.repeat(1_000_000) }],
    };
    // Base64 payload size does NOT count; a fixed per-image cost does.
    expect(estimateHistoryTokens([withImage])).toBeLessThan(1_100);
  });

  it('counts CJK denser than latin text', () => {
    expect(estimateTextTokens('漢字漢字')).toBeGreaterThan(estimateTextTokens('abcd'));
  });
});

describe('trimming', () => {
  it('trimMiddle keeps head and tail with an omission mark', () => {
    const text = trimMiddle('a'.repeat(50) + 'b'.repeat(50), 20);
    expect(text.startsWith('a')).toBe(true);
    expect(text.endsWith('b')).toBe(true);
    expect(text).toContain('omitidos');
  });

  it('trims old oversized messages and PDF text but never the last turns', () => {
    const big = 'z'.repeat(20_000);
    const msgs: Message[] = [
      {
        role: 'user',
        content: big,
        attachments: [{ type: 'pdf', name: 'a.pdf', extractedText: big }],
      },
      { role: 'assistant', content: 'ok' },
      { role: 'assistant', content: big },
      { role: 'user', content: big },
    ];
    const out = trimOversizedOlderContent(msgs);
    expect(out.trimmed).toBe(1);
    expect(out.messages[0]!.content.length).toBeLessThan(7_000);
    expect(out.messages[0]!.attachments![0]!.extractedText!.length).toBeLessThan(2_200);
    expect(out.messages[2]!.content).toBe(big);
    expect(out.messages[3]!.content).toBe(big);
    // Input is not mutated.
    expect(msgs[0]!.content).toBe(big);
  });
});

describe('chooseCut', () => {
  it('keeps at least the last 2 messages and starts the tail on a user turn', () => {
    const msgs = history(10, 400);
    const cut = chooseCut(msgs, 300);
    expect(cut).toBeLessThanOrEqual(msgs.length - 2);
    expect(msgs[cut]!.role).toBe('user');
  });
});

describe('compactHistory', () => {
  it('does nothing under the threshold', async () => {
    const msgs = history(2);
    const res = await compactHistory({ messages: msgs, contextWindow: 100_000 });
    expect(res.action).toBe('none');
    expect(res.messages).toEqual(msgs);
  });

  it('trims oversized older content first when that is enough', async () => {
    const msgs: Message[] = [
      { role: 'user', content: 'q'.repeat(40_000) },
      { role: 'assistant', content: 'short' },
      { role: 'user', content: 'and now?' },
    ];
    const summarize = vi.fn();
    const res = await compactHistory({ messages: msgs, contextWindow: 8_000, summarize });
    expect(res.action).toBe('trimmed');
    expect(res.trimmed).toBe(1);
    expect(summarize).not.toHaveBeenCalled();
  });

  it('summarizes older turns above 70% of the window and caches the summary', async () => {
    const msgs = history(30, 400); // ~6k tokens
    const store = memoryStore();
    const summarize = vi.fn(async () => '- resumen');
    const res = await compactHistory({
      messages: msgs,
      contextWindow: 4_000,
      summarize,
      store,
    });
    expect(res.action).toBe('summarized');
    expect(res.summary).toBe('- resumen');
    expect(res.summarizedCount).toBeGreaterThan(0);
    expect(res.messages).toEqual(msgs.slice(res.summarizedCount));
    expect(res.messages[res.messages.length - 1]!.content).toBe('¿Y ahora qué?');
    expect(res.tokens.after).toBeLessThanOrEqual(res.tokens.budget);
    expect(store.saved).toHaveLength(1);
    expect(store.saved[0]!.prefixHash).toBe(hashPrefix(msgs.slice(0, res.summarizedCount)));

    // Next turn: same prefix + one more exchange → cached summary reused.
    const next = [
      ...msgs,
      { role: 'assistant' as const, content: 'ok' },
      { role: 'user' as const, content: 'sigue' },
    ];
    summarize.mockClear();
    const again = await compactHistory({
      messages: next,
      contextWindow: 4_000,
      summarize,
      store,
    });
    expect(again.cached).toBe(true);
    expect(again.summary).toBe('- resumen');
    expect(summarize).not.toHaveBeenCalled();
  });

  it('extends a cached summary incrementally when more turns must be folded', async () => {
    const msgs = history(30, 400);
    const covered = 6;
    const store = memoryStore([
      { prefixHash: hashPrefix(msgs.slice(0, covered)), coveredCount: covered, summary: 'OLD' },
    ]);
    const summarize = vi.fn(async () => 'NEW');
    const res = await compactHistory({ messages: msgs, contextWindow: 4_000, summarize, store });
    expect(res.summary).toBe('NEW');
    const call = summarize.mock.calls[0]![0] as {
      messages: Message[];
      previousSummary?: string;
    };
    expect(call.previousSummary).toBe('OLD');
    // Only the turns after the cached prefix are re-read.
    expect(call.messages[0]).toEqual(msgs[covered]);
  });

  it('ignores a cached summary whose prefix changed (edited history)', async () => {
    const msgs = history(30, 400);
    const store = memoryStore([{ prefixHash: 'stale', coveredCount: 50, summary: 'STALE' }]);
    const summarize = vi.fn(async () => 'FRESH');
    const res = await compactHistory({ messages: msgs, contextWindow: 4_000, summarize, store });
    expect(res.summary).toBe('FRESH');
    expect(res.cached).toBe(false);
  });

  it('drops the oldest turns when summarization fails, never failing the turn', async () => {
    const msgs = history(30, 400);
    const res = await compactHistory({
      messages: msgs,
      contextWindow: 4_000,
      summarize: async () => {
        throw new Error('provider down');
      },
      logger: { warn: vi.fn(), info: vi.fn() },
    });
    expect(res.action).toBe('dropped');
    expect(res.summary).toBeUndefined();
    expect(res.summarizedCount).toBeGreaterThan(0);
    expect(res.messages[res.messages.length - 1]!.content).toBe('¿Y ahora qué?');
  });

  it('uses a conservative default window when the model has none', async () => {
    const msgs = history(200, 1_000); // ~100k tokens
    const res = await compactHistory({ messages: msgs, summarize: async () => 'S' });
    expect(res.action).toBe('summarized');
    expect(res.tokens.budget).toBe(Math.floor(64_000 * 0.7));
  });
});

describe('model summarizer', () => {
  it('renders a capped transcript', () => {
    const text = renderTranscript(
      [
        { role: 'user', content: words(10), attachments: [{ type: 'pdf', name: 'f.pdf' }] },
        { role: 'assistant', content: 'ok' },
      ],
      10_000
    );
    expect(text).toContain('User: palabra');
    expect(text).toContain('[attachments: f.pdf]');
    expect(text).toContain('Assistant: ok');
  });

  it('calls the user model without tools and merges a previous summary', async () => {
    const chat = vi.fn(async () => ({ content: '- s', model: 'm', provider: 'p' }));
    const provider = { chat } as unknown as ProviderPlugin;
    const summarize = createModelSummarizer({ provider, modelId: 'm', apiKey: 'k' });
    expect(
      await summarize({
        messages: [{ role: 'user', content: 'hola' }],
        previousSummary: 'PREV',
        maxInputChars: 1000,
      })
    ).toBe('- s');
    const [request, apiKey, , tools] = chat.mock.calls[0] as unknown as [
      { model: string; messages: Message[] },
      string,
      AbortSignal | undefined,
      unknown,
    ];
    expect(apiKey).toBe('k');
    expect(tools).toBeUndefined();
    expect(request.model).toBe('m');
    expect(request.messages[1]!.content).toContain('PREV');
  });
});

describe('agent-turn glue', () => {
  it('compactionSettings reads env safely', () => {
    expect(compactionSettings({})).toEqual({ enabled: true, threshold: 0.7 });
    expect(compactionSettings({ CONTEXT_COMPACTION: 'off' }).enabled).toBe(false);
    expect(compactionSettings({ CONTEXT_COMPACTION_THRESHOLD: '0.5' }).threshold).toBe(0.5);
    expect(compactionSettings({ CONTEXT_COMPACTION_THRESHOLD: '2' }).threshold).toBe(0.7);
  });

  it('minContextWindow ignores unknown windows', () => {
    expect(minContextWindow([{ contextWindow: 128_000 }, {}, { contextWindow: 32_000 }])).toBe(
      32_000
    );
    expect(minContextWindow([{}, { contextWindow: null }])).toBeUndefined();
  });

  it('singleModeMaxSteps defaults to 40 and accepts a sane override', () => {
    expect(singleModeMaxSteps({})).toBe(SINGLE_MODE_MAX_TOOL_STEPS);
    expect(singleModeMaxSteps({ AGENT_MAX_TOOL_STEPS: '60' })).toBe(60);
    expect(singleModeMaxSteps({ AGENT_MAX_TOOL_STEPS: '1000' })).toBe(SINGLE_MODE_MAX_TOOL_STEPS);
  });

  it('a turn that offers the browser has no product step cap, only a high runaway bound', () => {
    expect(singleModeMaxSteps({}, { browser: true })).toBe(BROWSER_TURN_MAX_TOOL_STEPS);
    expect(singleModeMaxSteps({ BROWSER_TURN_MAX_TOOL_STEPS: '2500' }, { browser: true })).toBe(
      2500
    );
    // Out of range falls back to the default; never below the normal bound.
    expect(singleModeMaxSteps({ BROWSER_TURN_MAX_TOOL_STEPS: '5' }, { browser: true })).toBe(
      BROWSER_TURN_MAX_TOOL_STEPS
    );
    expect(singleModeMaxSteps({ AGENT_MAX_TOOL_STEPS: '60' }, { browser: false })).toBe(60);
  });

  it('prepareAgentHistory publishes context.compacted and skips the cache in incognito', async () => {
    const prisma = {
      conversation: { findFirst: vi.fn() },
      conversationSummary: { findMany: vi.fn(), upsert: vi.fn() },
      message: { findMany: vi.fn() },
    };
    const onCompacted = vi.fn();
    const chat = vi.fn(async () => ({ content: '- s', model: 'm', provider: 'p' }));
    const res = await prepareAgentHistory({
      prisma: prisma as never,
      userId: 'u1',
      conversationId: 'c1',
      incognito: true,
      messages: history(30, 400),
      contextWindow: 4_000,
      summarizer: { provider: { chat } as unknown as ProviderPlugin, modelId: 'm', apiKey: 'k' },
      onCompacted,
    });
    expect(res.historySummary).toBe('- s');
    expect(onCompacted).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'context.compacted', action: 'summarized', cached: false })
    );
    expect(prisma.conversationSummary.findMany).not.toHaveBeenCalled();
    expect(prisma.conversationSummary.upsert).not.toHaveBeenCalled();
  });

  it('prepareAgentHistory caches per user + conversation when persisted', async () => {
    const prisma = {
      conversation: { findFirst: vi.fn(async () => ({ id: 'c1' })) },
      conversationSummary: { findMany: vi.fn(async () => []), upsert: vi.fn(async () => ({})) },
      message: { findMany: vi.fn(async () => []) },
    };
    const chat = vi.fn(async () => ({ content: '- s', model: 'm', provider: 'p' }));
    await prepareAgentHistory({
      prisma: prisma as never,
      userId: 'u1',
      conversationId: 'c1',
      incognito: false,
      messages: history(30, 400),
      contextWindow: 4_000,
      summarizer: { provider: { chat } as unknown as ProviderPlugin, modelId: 'm', apiKey: 'k' },
    });
    expect(prisma.conversationSummary.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: 'u1', conversationId: 'c1' } })
    );
    expect(prisma.conversation.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'c1', userId: 'u1' } })
    );
    const upsert = (
      prisma.conversationSummary.upsert.mock.calls[0] as unknown as [{ create: { userId: string } }]
    )[0];
    expect(upsert.create.userId).toBe('u1');
  });
});
