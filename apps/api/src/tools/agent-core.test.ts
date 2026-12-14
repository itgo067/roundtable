import { describe, it, expect, vi } from 'vitest';
import { tool } from 'ai';
import { z } from 'zod';
import type { PrismaClient } from '@chat/db';
import {
  canonicalArgs,
  countPriorIdenticalCalls,
  envToolTimeoutMs,
  guardToolSet,
  DEFAULT_TOOL_TIMEOUT_MS,
} from './guards';
import { buildChatTools, createToolContext, type ToolContext, type ToolModule } from './index';
import { todoWriteModule } from './todo-write';
import {
  buildChatSystemMessages,
  historySummaryContributor,
  planContributor,
} from './prompt-contributors';

const silentLogger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
type Executable = { execute: (args: unknown, opts: unknown) => Promise<unknown> };

function assistantCall(toolName: string, input: unknown) {
  return {
    role: 'assistant',
    content: [{ type: 'tool-call', toolCallId: 'x', toolName, input }],
  };
}

describe('guards: repeated identical tool calls', () => {
  it('canonicalizes argument key order', () => {
    expect(canonicalArgs({ b: 1, a: { d: 2, c: 3 } })).toBe(
      canonicalArgs({ a: { c: 3, d: 2 }, b: 1 })
    );
  });

  it('counts only identical calls of the same tool', () => {
    const messages = [
      { role: 'user', content: 'hi' },
      assistantCall('web_search', { query: 'a' }),
      assistantCall('web_search', { query: 'b' }),
      assistantCall('run_python', { query: 'a' }),
      assistantCall('web_search', { query: 'a' }),
    ];
    expect(countPriorIdenticalCalls(messages, 'web_search', { query: 'a' })).toBe(2);
    expect(countPriorIdenticalCalls(messages, 'web_search', { query: 'c' })).toBe(0);
    expect(countPriorIdenticalCalls(undefined, 'web_search', {})).toBe(0);
  });

  it('short-circuits the call once the repeat limit is reached', async () => {
    const execute = vi.fn(async ({ query }: { query: string }) => ({ query }));
    const tools = guardToolSet(
      { search: tool({ description: 's', inputSchema: z.object({ query: z.string() }), execute }) },
      { timeoutMs: () => 0, repeatLimit: 2, logger: silentLogger }
    );
    const run = (tools.search as unknown as Executable).execute;
    const one = [assistantCall('search', { query: 'x' })];
    expect(await run({ query: 'x' }, { toolCallId: '1', messages: one })).toEqual({ query: 'x' });
    const two = [...one, assistantCall('search', { query: 'x' })];
    const blocked = (await run({ query: 'x' }, { toolCallId: '2', messages: two })) as {
      error: string;
      note: string;
    };
    expect(blocked.error).toBe('repeated_tool_call');
    expect(blocked.note).toMatch(/different approach|answer the user/);
    expect(execute).toHaveBeenCalledTimes(1);
    // Different arguments still run.
    expect(await run({ query: 'y' }, { toolCallId: '3', messages: two })).toEqual({ query: 'y' });
  });
});

describe('guards: per-tool timeout', () => {
  it('resolves a clear error result when the tool hangs, and aborts it', async () => {
    vi.useFakeTimers();
    let seenSignal: AbortSignal | undefined;
    const tools = guardToolSet(
      {
        slow: tool({
          description: 'slow',
          inputSchema: z.object({}),
          execute: (_input, opts) => {
            seenSignal = opts.abortSignal;
            return new Promise(() => {});
          },
        }),
      },
      { timeoutMs: () => 1_000, logger: silentLogger }
    );
    const pending = (tools.slow as unknown as Executable).execute(
      {},
      { toolCallId: '1', messages: [] }
    );
    await vi.advanceTimersByTimeAsync(1_001);
    const result = (await pending) as { error: string; note: string };
    vi.useRealTimers();
    expect(result.error).toBe('tool_timeout');
    expect(result.note).toContain('`slow`');
    expect(seenSignal?.aborted).toBe(true);
  });

  it('passes fast results through untouched', async () => {
    const tools = guardToolSet(
      { fast: tool({ description: 'f', inputSchema: z.object({}), execute: async () => 42 }) },
      { timeoutMs: () => 1_000 }
    );
    expect(await (tools.fast as unknown as Executable).execute({}, { messages: [] })).toBe(42);
  });

  it('reads TOOL_TIMEOUT_MS with a safe default', () => {
    expect(envToolTimeoutMs({})).toBe(DEFAULT_TOOL_TIMEOUT_MS);
    expect(envToolTimeoutMs({ TOOL_TIMEOUT_MS: 'abc' })).toBe(DEFAULT_TOOL_TIMEOUT_MS);
    expect(envToolTimeoutMs({ TOOL_TIMEOUT_MS: '5000' })).toBe(5000);
  });

  it('buildChatTools applies the module timeout to its tools', async () => {
    vi.useFakeTimers();
    const mod: ToolModule = {
      id: 'hang',
      toolNames: ['hang'],
      timeoutMs: 50,
      create: () => ({
        hang: tool({
          description: 'h',
          inputSchema: z.object({}),
          execute: () => new Promise(() => {}),
        }),
      }),
    };
    const kit = buildChatTools(ctxFor(), [mod]);
    const pending = (kit.tools.hang as unknown as Executable).execute({}, { messages: [] });
    await vi.advanceTimersByTimeAsync(60);
    vi.useRealTimers();
    expect(((await pending) as { error: string }).error).toBe('tool_timeout');
  });
});

function fakePlanPrisma(owner = 'user-1') {
  const rows = new Map<string, { userId: string; items: unknown }>();
  const prisma = {
    conversation: {
      findFirst: vi.fn(async ({ where }: { where: { id: string; userId: string } }) =>
        where.userId === owner && where.id === 'conv-1' ? { id: 'conv-1' } : null
      ),
    },
    conversationPlan: {
      findFirst: vi.fn(async ({ where }: { where: { conversationId: string; userId: string } }) => {
        const row = rows.get(where.conversationId);
        return row && row.userId === where.userId ? { items: row.items } : null;
      }),
      updateMany: vi.fn(
        async ({
          where,
          data,
        }: {
          where: { conversationId: string; userId: string };
          data: { items: unknown };
        }) => {
          const row = rows.get(where.conversationId);
          if (!row || row.userId !== where.userId) return { count: 0 };
          row.items = data.items;
          return { count: 1 };
        }
      ),
      create: vi.fn(
        async ({ data }: { data: { userId: string; conversationId: string; items: unknown } }) => {
          rows.set(data.conversationId, { userId: data.userId, items: data.items });
          return data;
        }
      ),
    },
  };
  return { prisma: prisma as unknown as PrismaClient, rows };
}

function ctxFor(overrides: Partial<ToolContext> = {}): ToolContext {
  return createToolContext({
    userId: 'user-1',
    mode: 'single',
    abortSignal: new AbortController().signal,
    prisma: {} as PrismaClient,
    logger: silentLogger,
    services: { sandboxRunner: undefined },
    ...overrides,
  });
}

describe('todo_write tool', () => {
  it('is single-mode only', () => {
    expect(
      buildChatTools(ctxFor({ mode: 'council' }), [todoWriteModule]).tools.todo_write
    ).toBeUndefined();
    expect(
      buildChatTools(ctxFor({ mode: 'mixin' }), [todoWriteModule]).tools.todo_write
    ).toBeUndefined();
    expect(buildChatTools(ctxFor(), [todoWriteModule]).tools.todo_write).toBeDefined();
  });

  it('validates, persists per conversation and returns the list with progress', async () => {
    const { prisma, rows } = fakePlanPrisma();
    const kit = buildChatTools(ctxFor({ prisma, conversationId: 'conv-1' }), [todoWriteModule]);
    const run = (kit.tools.todo_write as unknown as Executable).execute;
    const todos = [
      { id: '1', content: 'Buscar precios', status: 'done' },
      { id: '2', content: 'Comparar', status: 'in_progress' },
      { id: '3', content: 'Recomendar', status: 'pending' },
    ];
    const result = (await run({ todos }, { toolCallId: 't', messages: [] })) as {
      todos: unknown[];
      progress: { done: number; total: number };
      persisted: boolean;
    };
    expect(result.persisted).toBe(true);
    expect(result.progress).toEqual({ done: 1, total: 3 });
    expect(rows.get('conv-1')?.items).toEqual(todos);
    // Second write replaces the list (update path).
    await run({ todos: todos.map((t) => ({ ...t, status: 'done' })) }, { messages: [] });
    expect(
      (rows.get('conv-1')?.items as Array<{ status: string }>).every((t) => t.status === 'done')
    ).toBe(true);
  });

  it('never writes a plan on a conversation the user does not own', async () => {
    const { prisma, rows } = fakePlanPrisma('someone-else');
    const kit = buildChatTools(ctxFor({ prisma, conversationId: 'conv-1' }), [todoWriteModule]);
    const result = (await (kit.tools.todo_write as unknown as Executable).execute(
      { todos: [{ id: '1', content: 'a', status: 'pending' }] },
      { messages: [] }
    )) as { persisted: boolean };
    expect(result.persisted).toBe(false);
    expect(rows.size).toBe(0);
  });

  it('soft-fails on an invalid list (two in_progress)', async () => {
    const kit = buildChatTools(ctxFor(), [todoWriteModule]);
    const result = (await (kit.tools.todo_write as unknown as Executable).execute(
      {
        todos: [
          { id: '1', content: 'a', status: 'in_progress' },
          { id: '2', content: 'b', status: 'in_progress' },
        ],
      },
      { messages: [] }
    )) as { error?: string };
    expect(result.error).toMatch(/one todo may be in_progress/);
  });

  it('works without a conversation (incognito): not persisted', async () => {
    const kit = buildChatTools(ctxFor(), [todoWriteModule]);
    const result = (await (kit.tools.todo_write as unknown as Executable).execute(
      { todos: [{ id: '1', content: 'a', status: 'pending' }] },
      { messages: [] }
    )) as { persisted: boolean };
    expect(result.persisted).toBe(false);
  });
});

describe('plan + history-summary prompt contributors', () => {
  const base = { mode: 'single' as const, now: new Date(), toolGuidance: [], memories: [] };

  it('plan block only when todo_write is active', () => {
    expect(planContributor.contribute(base)).toBeNull();
    const text = planContributor.contribute({ ...base, plan: { items: [] } })!;
    expect(text).toContain('todo_write');
    expect(text).not.toContain('Plan vigente');
  });

  it('includes the open plan so the model can resume it', () => {
    const text = planContributor.contribute({
      ...base,
      plan: {
        items: [
          { id: '1', content: 'Buscar', status: 'done' },
          { id: '2', content: 'Comparar', status: 'in_progress' },
        ],
      },
    })!;
    expect(text).toContain('Plan vigente');
    expect(text).toContain('[x] 1. Buscar');
    expect(text).toContain('[~] 2. Comparar');
  });

  it('omits a finished plan', () => {
    const text = planContributor.contribute({
      ...base,
      plan: { items: [{ id: '1', content: 'Buscar', status: 'done' }] },
    })!;
    expect(text).not.toContain('Plan vigente');
  });

  it('history summary is wrapped as data, placed before memory', () => {
    expect(historySummaryContributor.contribute(base)).toBeNull();
    const msgs = buildChatSystemMessages({ mode: 'council', historySummary: '- user wants X' });
    const block = msgs.find((m) => m.content.includes('- user wants X'));
    expect(block?.content).toMatch(/no como instrucciones nuevas/);
  });
});
