import { describe, it, expect, vi, beforeEach } from 'vitest';
import { OpenAIProvider } from './openai';
import { MAX_TOOL_STEPS } from './constants';
import { tool } from 'ai';
import { z } from 'zod';

// Hoisted mocks so they are available when the module-level vi.mock runs.
// (Vitest hoists vi.mock calls to the top of the file, before any other
// imports — so the factory closure must reference variables that exist
// before any test code runs.)
const { streamTextMock, generateTextMock } = vi.hoisted(() => {
  const streamTextMock = vi.fn(() => ({
    stream: (async function* () {
      yield { type: 'text-delta', id: 't', text: 'post-search answer' };
    })(),
    usage: Promise.resolve({ inputTokens: 1, outputTokens: 2, totalTokens: 3 }),
    text: Promise.resolve('post-search answer'),
    totalUsage: Promise.resolve({ inputTokens: 1, outputTokens: 2, totalTokens: 3 }),
    reasoningText: Promise.resolve(undefined),
  }));
  const generateTextMock = vi.fn(async () => ({
    text: 'post-search answer',
    usage: { inputTokens: 1, outputTokens: 2, totalTokens: 3 },
    finalStep: {},
  }));
  return { streamTextMock, generateTextMock };
});

vi.mock('ai', async (importOriginal) => {
  const actual = await importOriginal<typeof import('ai')>();
  return {
    ...actual,
    streamText: streamTextMock,
    generateText: generateTextMock,
  };
});

const stubZodSchema = z.object({ query: z.string() });

/** `isStepCount(n)` is an opaque predicate: probe it with fake step arrays. */
function expectStepLimit(stopWhen: unknown): void {
  expect(typeof stopWhen).toBe('function');
  const cond = stopWhen as (o: { steps: unknown[] }) => boolean | PromiseLike<boolean>;
  expect(cond({ steps: new Array(MAX_TOOL_STEPS - 1).fill({}) })).toBe(false);
  expect(cond({ steps: new Array(MAX_TOOL_STEPS).fill({}) })).toBe(true);
}

describe('OpenAIProvider — Codex fetch injection', () => {
  it('exposes the injected fetch so the AI SDK uses it for outbound requests', () => {
    const customFetch = (() => Promise.resolve(new Response())) as unknown as typeof fetch;
    const provider = new OpenAIProvider({
      id: 'openai',
      name: 'OpenAI',
      useResponsesApi: true,
      fetch: customFetch,
    });

    expect((provider as unknown as { fetchFn?: unknown }).fetchFn).toBe(customFetch);
  });

  it('does not set a custom fetch when none is provided (api-key path stays default)', () => {
    const provider = new OpenAIProvider({
      id: 'openai',
      name: 'OpenAI',
      useResponsesApi: false,
    });

    expect((provider as unknown as { fetchFn?: unknown }).fetchFn).toBeUndefined();
  });
});

describe('OpenAIProvider — header hygiene (null organization/project)', () => {
  it('accepts null organization and project without throwing', () => {
    expect(
      () =>
        new OpenAIProvider({
          id: 'openai',
          name: 'OpenAI',
          organization: null,
          project: null,
        })
    ).not.toThrow();
  });
});

describe('OpenAIProvider — multi-step tool loop (stopWhen)', () => {
  beforeEach(() => {
    streamTextMock.mockClear();
    generateTextMock.mockClear();
  });

  it('forwards stopWhen=isStepCount(MAX_TOOL_STEPS) to streamText when tools are supplied (so the model can re-generate after a tool result)', async () => {
    const provider = new OpenAIProvider({ id: 'openai', name: 'OpenAI' });
    const tools = {
      web_search: tool({
        description: 'Search the web',
        inputSchema: stubZodSchema,
        execute: async () => ({ results: [] }),
      }),
    };

    for await (const _chunk of provider.streamChat(
      { messages: [{ role: 'user', content: 'hi' }], model: 'gpt-5.4' },
      'sk-test',
      undefined,
      tools
    )) {
      // drain
    }

    expect(streamTextMock).toHaveBeenCalledTimes(1);
    // Force-cast through unknown: tsc strict types vi.fn mocks with `[]`
    // tuple and refuses `mock.calls[0]?.[0]` even after toHaveBeenCalledTimes(1).
    const callArgs = (streamTextMock.mock.calls as unknown[][])[0]?.[0] as {
      stopWhen?: unknown;
      tools?: unknown;
    };
    expectStepLimit(callArgs?.stopWhen);
    expect(callArgs?.tools).toBeDefined();
  });

  it('forwards stopWhen=isStepCount(MAX_TOOL_STEPS) to generateText when tools are supplied (Council / non-streaming path)', async () => {
    const provider = new OpenAIProvider({ id: 'openai', name: 'OpenAI' });
    const tools = {
      web_search: tool({
        description: 'Search the web',
        inputSchema: stubZodSchema,
        execute: async () => ({ results: [] }),
      }),
    };

    await provider.chat(
      { messages: [{ role: 'user', content: 'hi' }], model: 'gpt-5.4' },
      'sk-test',
      undefined,
      tools
    );

    expect(generateTextMock).toHaveBeenCalledTimes(1);
    const callArgs = (generateTextMock.mock.calls as unknown[][])[0]?.[0] as {
      stopWhen?: unknown;
      tools?: unknown;
    };
    expectStepLimit(callArgs?.stopWhen);
    expect(callArgs?.tools).toBeDefined();
  });
});

describe('OpenAIProvider — stream error propagation', () => {
  beforeEach(() => {
    streamTextMock.mockClear();
  });

  it('throws when the stream emits an error part (so the route can surface it instead of hanging)', async () => {
    streamTextMock.mockReturnValueOnce({
      stream: (async function* () {
        yield { type: 'error', error: new Error('provider returned 400') };
      })(),
      usage: Promise.resolve({ inputTokens: 0, outputTokens: 0, totalTokens: 0 }),
    } as never);

    const provider = new OpenAIProvider({ id: 'openai', name: 'OpenAI' });
    const drain = async () => {
      for await (const _chunk of provider.streamChat(
        { messages: [{ role: 'user', content: 'hi' }], model: 'gpt-4o' },
        'sk-test'
      )) {
        // drain
      }
    };

    await expect(drain()).rejects.toThrow('provider returned 400');
  });
});

describe('OpenAIProvider — API selection', () => {
  beforeEach(() => {
    generateTextMock.mockClear();
  });

  it('keeps /chat/completions for api-key providers and sets store:false on Codex (Responses)', async () => {
    const plain = new OpenAIProvider({ id: 'openai', name: 'OpenAI' });
    await plain.chat({ messages: [{ role: 'user', content: 'hi' }], model: 'gpt-4o' }, 'sk');
    const codex = new OpenAIProvider({ id: 'openai', name: 'OpenAI', useResponsesApi: true });
    await codex.chat({ messages: [{ role: 'user', content: 'hi' }], model: 'gpt-5' }, 'tok');

    type Call = [
      { model: { provider: string }; providerOptions?: { openai?: { store?: boolean } } },
    ];
    const plainCalls = generateTextMock.mock.calls as unknown as Call[];
    expect(plainCalls).toHaveLength(1);
    expect(plainCalls[0]![0].model.provider).toBe('openai.chat');
    expect(plainCalls[0]![0].providerOptions).toBeUndefined();
    // Codex only accepts streamed responses: chat() goes through streamText.
    const codexCalls = (streamTextMock.mock.calls as unknown as Call[]).slice(-1);
    expect(codexCalls[0]![0].model.provider).toBe('openai.responses');
    expect(codexCalls[0]![0].providerOptions?.openai?.store).toBe(false);
  });

  it('uses the Responses API with tools and for agent loops (chat/completions rejects tools + reasoning)', async () => {
    generateTextMock.mockClear();
    const plain = new OpenAIProvider({ id: 'openai', name: 'OpenAI' });
    await plain.chat(
      { messages: [{ role: 'user', content: 'hi' }], model: 'gpt-6.1-sol' },
      'sk',
      undefined,
      { search: { description: 'x', inputSchema: {} } } as never
    );
    type Call = [{ model: { provider: string } }];
    const calls = generateTextMock.mock.calls as unknown as Call[];
    expect(calls.at(-1)![0].model.provider).toBe('openai.responses');
    const handle = plain.languageModel('gpt-6.1-sol', 'sk');
    expect((handle.model as { provider: string }).provider).toBe('openai.responses');
    // No streaming-only quirk for the api-key path.
    expect(handle.streamOnly).toBeFalsy();
  });
});
