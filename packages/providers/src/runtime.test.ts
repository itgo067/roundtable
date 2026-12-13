import { describe, it, expect } from 'vitest';
import { tool } from 'ai';
import { MockLanguageModelV4, convertArrayToReadableStream } from 'ai/test';
import { z } from 'zod';
import type { ChatChunk } from '@chat/sdk';
import {
  createStepTextJoiner,
  createToolInputTracker,
  partToChunk,
  resolveMaxSteps,
  runChat,
  runStream,
  runStructured,
} from './runtime';
import { MAX_TOOL_STEPS } from './constants';

/**
 * End-to-end checks of the shared AI SDK 7 call path against the SDK's own
 * mock model (no network). These pin the behaviors the chat routes depend on:
 * the multi-step tool loop, chunk translation, usage aggregation and the
 * `instructions` hoisting of system messages.
 */

const usage = (input: number, output: number) => ({
  inputTokens: { total: input, noCache: input, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: output, text: output, reasoning: undefined },
});
const finish = (unified: 'stop' | 'tool-calls', input: number, output: number) => ({
  type: 'finish' as const,
  finishReason: { unified, raw: unified },
  usage: usage(input, output),
});

function toolLoopModel() {
  // Step 1: the model calls web_search. Step 2: it answers with text.
  return new MockLanguageModelV4({
    doStream: [
      {
        stream: convertArrayToReadableStream([
          { type: 'stream-start', warnings: [] },
          { type: 'reasoning-start', id: 'r1' },
          { type: 'reasoning-delta', id: 'r1', delta: 'need data' },
          { type: 'reasoning-end', id: 'r1' },
          {
            type: 'tool-call',
            toolCallId: 'call-1',
            toolName: 'web_search',
            input: JSON.stringify({ query: 'news' }),
          },
          finish('tool-calls', 10, 5),
        ]),
      },
      {
        stream: convertArrayToReadableStream([
          { type: 'stream-start', warnings: [] },
          { type: 'text-start', id: 't1' },
          { type: 'text-delta', id: 't1', delta: 'Here ' },
          { type: 'text-delta', id: 't1', delta: 'it is' },
          { type: 'text-end', id: 't1' },
          finish('stop', 20, 7),
        ]),
      },
    ],
    doGenerate: [
      {
        content: [
          {
            type: 'tool-call',
            toolCallId: 'call-1',
            toolName: 'web_search',
            input: JSON.stringify({ query: 'news' }),
          },
        ],
        finishReason: { unified: 'tool-calls', raw: 'tool_calls' },
        usage: usage(10, 5),
        warnings: [],
      },
      {
        content: [{ type: 'text', text: 'final answer' }],
        finishReason: { unified: 'stop', raw: 'stop' },
        usage: usage(20, 7),
        warnings: [],
      },
    ],
  });
}

const tools = {
  web_search: tool({
    description: 'Search',
    inputSchema: z.object({ query: z.string() }),
    execute: async ({ query }) => ({ query, results: [] }),
  }),
};

describe('runStream (AI SDK 7)', () => {
  it('runs the multi-step tool loop and translates every part into ChatChunks', async () => {
    const model = toolLoopModel();
    const chunks: ChatChunk[] = [];
    for await (const c of runStream({
      providerId: 'openai',
      model,
      request: {
        model: 'gpt-x',
        messages: [
          { role: 'system', content: 'be brief' },
          { role: 'user', content: 'what happened?' },
        ],
      },
      targetModalities: ['text'],
      tools,
    })) {
      chunks.push(c);
    }

    expect(chunks.find((c) => c.reasoning)?.reasoning).toBe('need data');
    expect(chunks.find((c) => c.toolCall)?.toolCall).toEqual({
      id: 'call-1',
      name: 'web_search',
      args: { query: 'news' },
    });
    expect(chunks.find((c) => c.toolResult)?.toolResult).toEqual({
      name: 'web_search',
      result: { query: 'news', results: [] },
    });
    expect(
      chunks
        .map((c) => c.token)
        .join('')
        .trim()
    ).toBe('Here it is');
    const last = chunks[chunks.length - 1]!;
    expect(last.isFinished).toBe(true);
    // Usage is aggregated across both steps of the loop.
    expect(last.usage).toEqual({ inputTokens: 30, outputTokens: 12, totalTokens: 42 });
    // The second model call happened (the loop fed the tool result back).
    expect(model.doStreamCalls).toHaveLength(2);
    // System messages travel as instructions, never inside `messages`.
    const firstPrompt = model.doStreamCalls[0]!.prompt;
    expect(firstPrompt[0]).toMatchObject({ role: 'system', content: 'be brief' });
    expect(firstPrompt.filter((m) => m.role === 'system')).toHaveLength(1);
  });

  it('rethrows provider stream errors instead of ending silently', async () => {
    const model = new MockLanguageModelV4({
      doStream: {
        stream: convertArrayToReadableStream([
          { type: 'stream-start', warnings: [] },
          { type: 'error', error: new Error('provider returned 400') },
        ]),
      },
    });
    const drain = async () => {
      for await (const _ of runStream({
        providerId: 'openai',
        model,
        request: { model: 'm', messages: [{ role: 'user', content: 'hi' }] },
        targetModalities: ['text'],
      })) {
        // drain
      }
    };
    await expect(drain()).rejects.toThrow('provider returned 400');
  });
});

describe('runStream terminal paths', () => {
  it('invalid tool input (broken JSON args) becomes a tool error and the turn still finishes', async () => {
    const model = new MockLanguageModelV4({
      doStream: [
        {
          stream: convertArrayToReadableStream([
            { type: 'stream-start', warnings: [] },
            {
              type: 'tool-call',
              toolCallId: 'call-1',
              toolName: 'web_search',
              input: '{"query": ',
            },
            finish('tool-calls', 5, 2),
          ]),
        },
        {
          stream: convertArrayToReadableStream([
            { type: 'stream-start', warnings: [] },
            { type: 'text-start', id: 't1' },
            { type: 'text-delta', id: 't1', delta: 'No pude buscar.' },
            { type: 'text-end', id: 't1' },
            finish('stop', 5, 3),
          ]),
        },
      ],
    });
    const chunks: ChatChunk[] = [];
    for await (const c of runStream({
      providerId: 'openai',
      model,
      request: { model: 'm', messages: [{ role: 'user', content: 'q' }] },
      targetModalities: ['text'],
      tools,
    })) {
      chunks.push(c);
    }
    const failed = chunks.find((c) => c.toolResult);
    expect((failed?.toolResult?.result as { error?: string })?.error).toBeTruthy();
    expect(chunks[chunks.length - 1]!.isFinished).toBe(true);
  });
});

describe('runChat (AI SDK 7)', () => {
  it('loops through tool calls and reports the final text with summed usage', async () => {
    const model = toolLoopModel();
    const res = await runChat({
      providerId: 'anthropic',
      model,
      request: { model: 'claude-x', messages: [{ role: 'user', content: 'q' }] },
      targetModalities: ['text'],
      defaults: { temperature: 0.7, maxOutputTokens: 4096 },
      tools,
    });
    expect(res.content).toBe('final answer');
    expect(res.inputTokens).toBe(30);
    expect(res.outputTokens).toBe(12);
    expect(res.tokensUsed).toBe(42);
    expect(model.doGenerateCalls).toHaveLength(2);
    expect(model.doGenerateCalls[0]!.maxOutputTokens).toBe(4096);
    expect(model.doGenerateCalls[0]!.temperature).toBe(0.7);
  });

  it('does not loop when no tools are supplied', async () => {
    const model = new MockLanguageModelV4({
      doGenerate: {
        content: [{ type: 'text', text: 'hi' }],
        finishReason: { unified: 'stop', raw: 'stop' },
        usage: usage(1, 2),
        warnings: [],
      },
    });
    const res = await runChat({
      providerId: 'openai',
      model,
      request: { model: 'm', messages: [{ role: 'user', content: 'q' }] },
      targetModalities: ['text'],
    });
    expect(res.content).toBe('hi');
    expect(model.doGenerateCalls[0]!.tools).toBeUndefined();
  });
});

describe('runStructured (AI SDK 7)', () => {
  it('returns a schema-validated object via generateText + Output.object', async () => {
    const model = new MockLanguageModelV4({
      doGenerate: {
        content: [{ type: 'text', text: JSON.stringify({ vote: 'a', reason: 'best' }) }],
        finishReason: { unified: 'stop', raw: 'stop' },
        usage: usage(3, 4),
        warnings: [],
      },
    });
    const res = await runStructured(
      {
        providerId: 'openai',
        model,
        request: { model: 'm', messages: [{ role: 'user', content: 'vote' }] },
        targetModalities: ['text'],
      },
      z.object({ vote: z.string(), reason: z.string() })
    );
    expect(res.object).toEqual({ vote: 'a', reason: 'best' });
    expect(res.tokensUsed).toBe(7);
    expect(model.doGenerateCalls[0]!.responseFormat).toMatchObject({ type: 'json' });
  });
});

describe('partToChunk', () => {
  const base = { model: 'm', provider: 'p' };
  it('maps tool-error to a toolResult carrying the error message', () => {
    expect(
      partToChunk({ type: 'tool-error', toolName: 'run_python', error: new Error('boom') }, base)
    ).toMatchObject({ toolResult: { name: 'run_python', result: { error: 'boom' } } });
  });
  it('ignores step boundaries and empty deltas', () => {
    expect(partToChunk({ type: 'start-step' }, base)).toBeNull();
    expect(partToChunk({ type: 'text-delta', text: '' }, base)).toBeNull();
  });
});

describe('agentic step progress + per-request step cap', () => {
  it('emits a step chunk for every step after the first, with the cap', async () => {
    const chunks: ChatChunk[] = [];
    for await (const c of runStream({
      providerId: 'openai',
      model: toolLoopModel(),
      request: { model: 'gpt-x', messages: [{ role: 'user', content: 'q' }], maxToolSteps: 7 },
      targetModalities: ['text'],
      tools,
    })) {
      chunks.push(c);
    }
    const steps = chunks.filter((c) => c.step).map((c) => c.step);
    expect(steps).toEqual([{ index: 2, max: 7 }]);
  });

  it('honours maxToolSteps: a cap of 1 stops right after the tool call', async () => {
    const model = toolLoopModel();
    for await (const c of runStream({
      providerId: 'openai',
      model,
      request: { model: 'gpt-x', messages: [{ role: 'user', content: 'q' }], maxToolSteps: 1 },
      targetModalities: ['text'],
      tools,
    })) {
      void c;
    }
    expect(model.doStreamCalls).toHaveLength(1);
  });

  it('separates the text of successive steps with a paragraph break', async () => {
    const model = new MockLanguageModelV4({
      doStream: [
        {
          stream: convertArrayToReadableStream([
            { type: 'stream-start', warnings: [] },
            { type: 'text-start', id: 't1' },
            { type: 'text-delta', id: 't1', delta: 'No tengo el evento.' },
            { type: 'text-end', id: 't1' },
            {
              type: 'tool-call',
              toolCallId: 'call-1',
              toolName: 'web_search',
              input: JSON.stringify({ query: 'x' }),
            },
            finish('tool-calls', 1, 1),
          ]),
        },
        {
          stream: convertArrayToReadableStream([
            { type: 'stream-start', warnings: [] },
            { type: 'text-start', id: 't2' },
            { type: 'text-delta', id: 't2', delta: 'Espero ' },
            { type: 'text-delta', id: 't2', delta: 'esos datos.' },
            { type: 'text-end', id: 't2' },
            finish('stop', 1, 1),
          ]),
        },
      ],
    });
    let text = '';
    for await (const c of runStream({
      providerId: 'openai',
      model,
      request: { model: 'gpt-x', messages: [{ role: 'user', content: 'q' }] },
      targetModalities: ['text'],
      tools,
    })) {
      text += c.token;
    }
    expect(text).toBe('No tengo el evento.\n\nEspero esos datos.');
  });

  it('step text joiner: only when the earlier text does not already end in whitespace', () => {
    const j = createStepTextJoiner();
    j.step();
    expect(j.text('Hola.')).toBe('Hola.'); // first text: nothing before it
    expect(j.text(' sigo')).toBe(' sigo'); // same step: untouched
    j.step();
    expect(j.text('Listo')).toBe('\n\nListo');
    j.step();
    expect(j.text('\nYa')).toBe('\nYa'); // starts with whitespace
    j.step();
    j.step(); // a step with no text (only a tool call)
    expect(j.text('Fin')).toBe('\n\nFin');
    expect(j.text('')).toBe('');
  });

  it('resolveMaxSteps falls back to MAX_TOOL_STEPS on invalid values', () => {
    expect(resolveMaxSteps({})).toBe(MAX_TOOL_STEPS);
    expect(resolveMaxSteps({ maxToolSteps: 0 })).toBe(MAX_TOOL_STEPS);
    expect(resolveMaxSteps({ maxToolSteps: 2.5 })).toBe(MAX_TOOL_STEPS);
    expect(resolveMaxSteps({ maxToolSteps: 40 })).toBe(40);
  });
});

describe('tool input streaming (tool.preparing)', () => {
  it('reports a call while its arguments are written, with filename/format once readable', async () => {
    const args = JSON.stringify({
      filename: 'ensayo-memes.pdf',
      format: 'pdf',
      content: 'x'.repeat(50),
    });
    const model = new MockLanguageModelV4({
      doStream: [
        {
          stream: convertArrayToReadableStream([
            { type: 'stream-start', warnings: [] },
            { type: 'tool-input-start', id: 'call-9', toolName: 'web_search' },
            { type: 'tool-input-delta', id: 'call-9', delta: args.slice(0, 14) },
            { type: 'tool-input-delta', id: 'call-9', delta: args.slice(14, 40) },
            { type: 'tool-input-delta', id: 'call-9', delta: args.slice(40) },
            { type: 'tool-input-end', id: 'call-9' },
            { type: 'tool-call', toolCallId: 'call-9', toolName: 'web_search', input: args },
            finish('tool-calls', 1, 1),
          ]),
        },
        {
          stream: convertArrayToReadableStream([
            { type: 'stream-start', warnings: [] },
            { type: 'text-start', id: 't' },
            { type: 'text-delta', id: 't', delta: 'ok' },
            { type: 'text-end', id: 't' },
            finish('stop', 1, 1),
          ]),
        },
      ],
    });
    const chunks: ChatChunk[] = [];
    for await (const c of runStream({
      providerId: 'openai',
      model,
      request: { model: 'gpt-x', messages: [{ role: 'user', content: 'q' }] },
      targetModalities: ['text'],
      tools,
    })) {
      chunks.push(c);
    }
    const preparing = chunks.filter((c) => c.toolPreparing).map((c) => c.toolPreparing);
    expect(preparing[0]).toEqual({ id: 'call-9', name: 'web_search' });
    expect(preparing[preparing.length - 1]).toEqual({
      id: 'call-9',
      name: 'web_search',
      filename: 'ensayo-memes.pdf',
      format: 'pdf',
    });
    // Never the payload.
    expect(JSON.stringify(preparing)).not.toContain('xxxx');
    // The tool call carries the same id so the client can pair them.
    const call = chunks.find((c) => c.toolCall);
    expect(call?.toolCall?.id).toBe('call-9');
    // The preparing notes come before the call.
    expect(chunks.indexOf(call!)).toBeGreaterThan(chunks.findIndex((c) => c.toolPreparing));
  });

  it('tracker: only emits on start and when a field becomes readable; ignores unknown ids', () => {
    const tr = createToolInputTracker();
    expect(tr.part({ type: 'tool-input-delta', id: 'nope', delta: '{}' })).toBeNull();
    expect(tr.part({ type: 'tool-input-start', id: 'a', toolName: 'create_file' })).toEqual({
      id: 'a',
      name: 'create_file',
    });
    expect(tr.part({ type: 'tool-input-delta', id: 'a', delta: '{"filename":"inf' })).toBeNull();
    expect(tr.part({ type: 'tool-input-delta', id: 'a', delta: 'orme \\"Q3\\".pdf",' })).toEqual({
      id: 'a',
      name: 'create_file',
      filename: 'informe "Q3".pdf',
    });
    expect(tr.part({ type: 'tool-input-delta', id: 'a', delta: '"format":"do' })).toBeNull();
    expect(tr.part({ type: 'tool-input-delta', id: 'a', delta: 'cx","content":"' })).toEqual({
      id: 'a',
      name: 'create_file',
      filename: 'informe "Q3".pdf',
      format: 'docx',
    });
    // Both known: the rest of the payload is not scanned anymore.
    expect(tr.part({ type: 'tool-input-delta', id: 'a', delta: 'long essay…' })).toBeNull();
  });
});

describe('stream-only endpoints (ChatGPT/Codex backend)', () => {
  const textStream = (text: string) => ({
    stream: convertArrayToReadableStream([
      { type: 'stream-start' as const, warnings: [] },
      { type: 'text-start' as const, id: 't1' },
      { type: 'text-delta' as const, id: 't1', delta: text },
      { type: 'text-end' as const, id: 't1' },
      finish('stop', 3, 2),
    ]),
  });
  const base = (model: MockLanguageModelV4) => ({
    providerId: 'openai',
    model,
    request: { model: 'gpt-x', messages: [{ role: 'user' as const, content: 'hola' }] },
    targetModalities: ['text' as const],
    streamOnly: true,
  });

  it('runChat streams and collects instead of a non-streamed call', async () => {
    const model = new MockLanguageModelV4({
      doStream: textStream('Propuesta'),
      doGenerate: async () => {
        throw new Error('Stream must be set to true');
      },
    });
    const res = await runChat(base(model) as never);
    expect(res.content).toBe('Propuesta');
    expect(model.doStreamCalls).toHaveLength(1);
    expect(model.doGenerateCalls).toHaveLength(0);
  });

  it('runStructured also streams', async () => {
    const model = new MockLanguageModelV4({
      doStream: textStream('{"ok":true}'),
      doGenerate: async () => {
        throw new Error('Stream must be set to true');
      },
    });
    const res = await runStructured(base(model) as never, z.object({ ok: z.boolean() }));
    expect(res.object).toEqual({ ok: true });
    expect(model.doGenerateCalls).toHaveLength(0);
  });
});
