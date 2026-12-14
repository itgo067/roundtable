import { describe, it, expect } from 'vitest';
import type { ChatChunk } from '@chat/sdk';
import { OpenAIProvider } from './openai';
import { OpenAICompatibleProvider } from './openai-compatible';

/**
 * Wire-level checks with the real AI SDK 7 providers and a fake `fetch`: the
 * request we send (endpoint, system → instructions, usage opt-in) and that the
 * streamed SSE answer is translated into chunks with usage for accounting.
 */

function sse(events: unknown[]): Response {
  const body = events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('') + 'data: [DONE]\n\n';
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

const completionChunks = [
  {
    id: 'c1',
    object: 'chat.completion.chunk',
    created: 1,
    model: 'm',
    choices: [{ index: 0, delta: { role: 'assistant', content: 'Hola' }, finish_reason: null }],
  },
  {
    id: 'c1',
    object: 'chat.completion.chunk',
    created: 1,
    model: 'm',
    choices: [{ index: 0, delta: { content: ' mundo' }, finish_reason: 'stop' }],
  },
  {
    id: 'c1',
    object: 'chat.completion.chunk',
    created: 1,
    model: 'm',
    choices: [],
    usage: { prompt_tokens: 11, completion_tokens: 4, total_tokens: 15 },
  },
];

function capture() {
  const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
  const fetchFn = (async (input: unknown, init?: RequestInit) => {
    calls.push({
      url: typeof input === 'string' ? input : String((input as Request).url ?? input),
      body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
    });
    return sse(completionChunks);
  }) as unknown as typeof fetch;
  return { calls, fetchFn };
}

async function drain(it: AsyncIterable<ChatChunk>): Promise<ChatChunk[]> {
  const out: ChatChunk[] = [];
  for await (const c of it) out.push(c);
  return out;
}

describe('OpenAI provider on the wire (AI SDK 7)', () => {
  it('streams /chat/completions with include_usage and reports token usage', async () => {
    const { calls, fetchFn } = capture();
    const provider = new OpenAIProvider({ id: 'openai', name: 'OpenAI', fetch: fetchFn });
    const chunks = await drain(
      provider.streamChat(
        {
          model: 'gpt-4o',
          messages: [
            { role: 'system', content: 'Sé breve.' },
            { role: 'user', content: 'hola' },
          ],
        },
        'sk-test'
      )
    );

    expect(calls[0]?.url).toBe('https://api.openai.com/v1/chat/completions');
    expect(calls[0]?.body.stream_options).toEqual({ include_usage: true });
    const msgs = calls[0]?.body.messages as Array<{ role: string; content: unknown }>;
    expect(msgs[0]).toMatchObject({ role: 'system', content: 'Sé breve.' });
    expect(chunks.map((c) => c.token).join('')).toBe('Hola mundo');
    expect(chunks[chunks.length - 1]?.usage).toEqual({
      inputTokens: 11,
      outputTokens: 4,
      totalTokens: 15,
    });
  });
});

describe('OpenAI-compatible provider on the wire (AI SDK 7)', () => {
  it('honours the custom endpoint path and headers', async () => {
    const calls: Array<{ url: string; headers: Headers }> = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
      calls.push({ url: String(input), headers: new Headers(init?.headers) });
      return sse(completionChunks);
    }) as unknown as typeof fetch;
    try {
      const provider = new OpenAICompatibleProvider({
        id: 'minimax',
        name: 'MiniMax',
        baseURL: 'https://api.example.com/v1',
        apiEndpoint: '/text/chatcompletion_v2',
        headers: { 'X-Extra': '1' },
        capabilities: [],
      });
      const chunks = await drain(
        provider.streamChat({ model: 'm', messages: [{ role: 'user', content: 'hi' }] }, 'key')
      );
      expect(calls[0]?.url).toBe('https://api.example.com/v1/text/chatcompletion_v2');
      expect(calls[0]?.headers.get('x-extra')).toBe('1');
      expect(calls[0]?.headers.get('authorization')).toBe('Bearer key');
      expect(chunks.map((c) => c.token).join('')).toBe('Hola mundo');
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});
