import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@chat/db';
import { encrypt } from '@chat/crypto';
import { startFixtureServer, type FixtureServer } from '../lib/mcp/__fixtures__/mcp-server';
import {
  buildChatTools,
  buildChatToolsAsync,
  createToolContext,
  prepareChatTools,
  type ToolContext,
  type ToolModule,
} from './index';
import { mcpModule } from './mcp';
import { decideApproval, openApproval, pendingApprovalCount } from '../lib/mcp/approvals';

process.env.ENCRYPTION_SECRET = 'test-encryption-secret-at-least-32-chars';
process.env.ENCRYPTION_SALT = 'test-salt-16-chars-min';

const silentLogger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
type Executable = { execute: (args: unknown, opts: unknown) => Promise<unknown> };
const execOpts = { toolCallId: 't1', messages: [] };

const CACHE = [
  { name: 'echo', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } },
  { name: 'write_note', inputSchema: { type: 'object' } },
  { name: 'big', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } },
];

function row(url: string, overrides: Record<string, unknown> = {}) {
  return {
    id: 'srv-1',
    userId: 'user-1',
    name: 'Fixture',
    slug: 'fixture',
    url,
    transport: 'auto',
    authType: 'bearer',
    authHeaderName: null,
    encryptedSecret: encrypt('tok-123'),
    toolsCache: CACHE,
    disabledTools: ['big'],
    autoApprovedTools: [],
    ...overrides,
  };
}

function ctxWith(rows: unknown[], overrides: Partial<ToolContext> = {}) {
  const findMany = vi.fn().mockResolvedValue(rows);
  const prisma = { mcpServer: { findMany } } as unknown as PrismaClient;
  const ctx = createToolContext({
    userId: 'user-1',
    mode: 'single',
    abortSignal: new AbortController().signal,
    prisma,
    logger: silentLogger,
    services: { sandboxRunner: undefined },
  });
  // Default: a live stream is attached (approval cards can be shown).
  return { ctx: { ...ctx, interactive: true, ...overrides }, findMany };
}

describe('mcp tool module', () => {
  let server: FixtureServer;
  beforeAll(async () => {
    process.env.MCP_ALLOW_PRIVATE_NETWORKS = 'true';
    server = await startFixtureServer('streamable');
  });
  afterAll(async () => {
    delete process.env.MCP_ALLOW_PRIVATE_NETWORKS;
    await server.close();
  });

  it('loads only the authenticated user enabled servers', async () => {
    const { ctx, findMany } = ctxWith([]);
    await prepareChatTools(ctx, [mcpModule as ToolModule]);
    expect(findMany).toHaveBeenCalledWith({
      where: { userId: 'user-1', enabled: true },
      orderBy: { createdAt: 'asc' },
    });
  });

  it('exposes enabled tools as mcp__<server>__<tool>, including write tools that need approval', async () => {
    const { ctx } = ctxWith([row(server.url)]);
    const kit = await buildChatToolsAsync(ctx, [mcpModule as ToolModule]);
    expect(Object.keys(kit.tools).sort()).toEqual([
      'mcp__fixture__echo',
      'mcp__fixture__write_note',
    ]);
    expect(kit.activeModules).toEqual(['mcp']);
    expect(kit.guidance[0]!.capability).toContain('"Fixture"');
    expect(kit.guidance[0]!.rules?.[0]).toMatch(/NO confiable/);
  });

  it('offers a write tool once the user auto-approves it', async () => {
    const { ctx } = ctxWith([row(server.url, { autoApprovedTools: ['write_note'] })]);
    const kit = await buildChatToolsAsync(ctx, [mcpModule as ToolModule]);
    expect(Object.keys(kit.tools).sort()).toEqual([
      'mcp__fixture__echo',
      'mcp__fixture__write_note',
    ]);
  });

  it('executes against the remote server with the decrypted token', async () => {
    const { ctx } = ctxWith([row(server.url)]);
    const kit = await buildChatToolsAsync(ctx, [mcpModule as ToolModule]);
    const result = await (kit.tools.mcp__fixture__echo as unknown as Executable).execute(
      { text: 'hola' },
      execOpts
    );
    expect(result).toEqual({
      server: 'Fixture',
      tool: 'echo',
      untrusted: true,
      content: 'echo: hola',
    });
    expect(server.lastHeaders().authorization).toBe('Bearer tok-123');
  });

  it('returns connection failures as tool results', async () => {
    const { ctx } = ctxWith([row('http://127.0.0.1:1/mcp')]);
    const kit = await buildChatToolsAsync(ctx, [mcpModule as ToolModule]);
    const result = await (kit.tools.mcp__fixture__echo as unknown as Executable).execute(
      { text: 'x' },
      execOpts
    );
    expect(result).toMatchObject({ server: 'Fixture', tool: 'echo', error: expect.any(String) });
  });

  it('is skipped by the sync builder and when disabled by flags or a failing load', async () => {
    const { ctx } = ctxWith([row(server.url)]);
    expect(buildChatTools(ctx, [mcpModule as ToolModule]).tools).toEqual({});

    const off = ctxWith([row(server.url)], { flags: { mcp: false } });
    expect((await buildChatToolsAsync(off.ctx, [mcpModule as ToolModule])).tools).toEqual({});

    const broken = ctxWith([]);
    (
      broken.ctx.prisma as unknown as { mcpServer: { findMany: ReturnType<typeof vi.fn> } }
    ).mcpServer.findMany.mockRejectedValue(new Error('db down'));
    const kit = await buildChatToolsAsync(broken.ctx, [mcpModule as ToolModule]);
    expect(kit.tools).toEqual({});
    expect(silentLogger.error).toHaveBeenCalled();
  });

  it('caps the number of tools offered per turn', async () => {
    process.env.MCP_MAX_TOOLS_PER_TURN = '1';
    try {
      const { ctx } = ctxWith([
        row(server.url, { disabledTools: [] }),
        row(server.url, { id: 'srv-2', slug: 'other', disabledTools: [] }),
      ]);
      const kit = await buildChatToolsAsync(ctx, [mcpModule as ToolModule]);
      expect(Object.keys(kit.tools)).toEqual(['mcp__fixture__echo']);
    } finally {
      delete process.env.MCP_MAX_TOOLS_PER_TURN;
    }
  });

  describe('per-call approval', () => {
    function withEvents(overrides: Partial<ToolContext> = {}) {
      const events: Array<{ name: string; data?: unknown }> = [];
      const built = ctxWith([row(server.url)], {
        conversationId: 'conv-1',
        emit: (e) => events.push(e),
        ...overrides,
      });
      return { ...built, events };
    }
    const callId = (events: Array<{ name: string; data?: unknown }>) =>
      (events.find((e) => e.name === 'approval.request')!.data as { callId: string }).callId;

    it('asks first, runs on Allow and returns the remote result', async () => {
      const { ctx, events } = withEvents();
      const kit = await buildChatToolsAsync(ctx, [mcpModule as ToolModule]);
      const run = (kit.tools.mcp__fixture__write_note as unknown as Executable).execute(
        { note: 'hola' },
        execOpts
      );
      await vi.waitFor(() => expect(events.length).toBe(1));
      expect(events[0]).toMatchObject({
        name: 'approval.request',
        data: {
          toolName: 'mcp__fixture__write_note',
          server: 'Fixture',
          tool: 'write_note',
          argsSummary: JSON.stringify({ note: 'hola' }, null, 2),
          conversationId: 'conv-1',
        },
      });
      expect(
        decideApproval({
          userId: 'user-1',
          conversationId: 'conv-1',
          callId: callId(events),
          approved: true,
        })
      ).toBe(true);
      expect(await run).toMatchObject({
        server: 'Fixture',
        tool: 'write_note',
        content: 'saved hola',
      });
      expect(events[1]).toMatchObject({ name: 'approval.resolved', data: { outcome: 'allowed' } });
    });

    it('does not execute on Deny and tells the model', async () => {
      const { ctx, events } = withEvents();
      const kit = await buildChatToolsAsync(ctx, [mcpModule as ToolModule]);
      const run = (kit.tools.mcp__fixture__write_note as unknown as Executable).execute(
        { note: 'x' },
        execOpts
      );
      await vi.waitFor(() => expect(events.length).toBe(1));
      decideApproval({
        userId: 'user-1',
        conversationId: 'conv-1',
        callId: callId(events),
        approved: false,
      });
      expect(await run).toMatchObject({ denied: true, error: 'The user denied this action' });
    });

    it('treats an aborted turn as denied and leaves nothing pending', async () => {
      const abort = new AbortController();
      const { ctx, events } = withEvents({ abortSignal: abort.signal });
      const kit = await buildChatToolsAsync(ctx, [mcpModule as ToolModule]);
      const run = (kit.tools.mcp__fixture__write_note as unknown as Executable).execute(
        { note: 'x' },
        execOpts
      );
      await vi.waitFor(() => expect(events.length).toBe(1));
      abort.abort();
      expect(await run).toMatchObject({ denied: true });
      expect(pendingApprovalCount()).toBe(0);
    });

    it('runs read-only and auto-approved tools without asking', async () => {
      const { ctx, events } = withEvents();
      const kit = await buildChatToolsAsync(ctx, [mcpModule as ToolModule]);
      await (kit.tools.mcp__fixture__echo as unknown as Executable).execute(
        { text: 'a' },
        execOpts
      );
      expect(events).toEqual([]);

      const auto = ctxWith([row(server.url, { autoApprovedTools: ['write_note'] })], {
        emit: (e) => events.push(e),
      });
      const kit2 = await buildChatToolsAsync(auto.ctx, [mcpModule as ToolModule]);
      const result = await (kit2.tools.mcp__fixture__write_note as unknown as Executable).execute(
        { note: 'b' },
        execOpts
      );
      expect(result).toMatchObject({ content: 'saved b' });
      expect(events).toEqual([]);
    });

    it('does not offer approval-gated tools outside single mode', async () => {
      const { ctx } = ctxWith([row(server.url)], { mode: 'council' });
      const kit = await buildChatToolsAsync(ctx, [mcpModule as ToolModule]);
      expect(Object.keys(kit.tools)).toEqual(['mcp__fixture__echo']);
    });
  });

  describe('security regressions', () => {
    const events: Array<{ name: string; data?: unknown }> = [];
    const gated = () =>
      ctxWith([row(server.url)], { conversationId: 'conv-1', emit: (e) => events.push(e) });

    it('gives the module a timeout that covers the approval wait', () => {
      expect(mcpModule.timeoutMs).toBeGreaterThan(5 * 60 * 1000);
    });

    it('a guard timeout settles the approval as denied, closes the card and never executes', async () => {
      events.length = 0;
      const { ctx } = gated();
      const kit = await buildChatToolsAsync(ctx, [{ ...mcpModule, timeoutMs: 40 } as ToolModule]);
      const result = await (kit.tools.mcp__fixture__write_note as unknown as Executable).execute(
        { note: 'late' },
        execOpts
      );
      expect(result).toMatchObject({ error: 'tool_timeout' });
      const req = events.find((e) => e.name === 'approval.request')!;
      const id = (req.data as { callId: string }).callId;
      await vi.waitFor(() =>
        expect(events.find((e) => e.name === 'approval.resolved')).toMatchObject({
          data: { callId: id, outcome: 'denied' },
        })
      );
      expect(pendingApprovalCount()).toBe(0);
      // A late Allow finds nothing to approve.
      expect(
        decideApproval({ userId: 'user-1', conversationId: 'conv-1', callId: id, approved: true })
      ).toBe(false);
    });

    it('does not run an Allow that arrives after the call was aborted', async () => {
      events.length = 0;
      const { ctx } = gated();
      const kit = await buildChatToolsAsync(ctx, [mcpModule as ToolModule]);
      const abort = new AbortController();
      const run = (kit.tools.mcp__fixture__write_note as unknown as Executable).execute(
        { note: 'x' },
        { ...execOpts, abortSignal: abort.signal }
      );
      await vi.waitFor(() => expect(events.length).toBe(1));
      abort.abort();
      expect(await run).toMatchObject({ denied: true });
    });

    it('does not offer approval-gated tools without a live stream (non-streaming chat)', async () => {
      const { ctx } = ctxWith([row(server.url)], { interactive: false });
      const kit = await buildChatToolsAsync(ctx, [mcpModule as ToolModule]);
      expect(Object.keys(kit.tools)).toEqual(['mcp__fixture__echo']);
      const auto = ctxWith([row(server.url, { autoApprovedTools: ['write_note'] })], {
        interactive: false,
      });
      const kit2 = await buildChatToolsAsync(auto.ctx, [mcpModule as ToolModule]);
      expect(Object.keys(kit2.tools)).toContain('mcp__fixture__write_note');
    });

    it('shows the full arguments and refuses oversized ones instead of asking', async () => {
      events.length = 0;
      const { ctx } = gated();
      const kit = await buildChatToolsAsync(ctx, [mcpModule as ToolModule]);
      const run = (kit.tools.mcp__fixture__write_note as unknown as Executable).execute(
        { note: 'a'.repeat(3000) + 'TAIL-MARKER' },
        execOpts
      );
      await vi.waitFor(() => expect(events.length).toBe(1));
      const shown = (events[0]!.data as { argsSummary: string }).argsSummary;
      expect(shown).toContain('TAIL-MARKER');
      decideApproval({
        userId: 'user-1',
        conversationId: 'conv-1',
        callId: (events[0]!.data as { callId: string }).callId,
        approved: false,
      });
      await run;
      events.length = 0;
      const big = await (kit.tools.mcp__fixture__write_note as unknown as Executable).execute(
        { note: 'a'.repeat(25_000) },
        execOpts
      );
      expect(big).toMatchObject({ error: expect.stringContaining('too large') });
      expect(events).toEqual([]);
      expect(pendingApprovalCount()).toBe(0);
    });

    it('offers only read-only MCP tools in unattended runs, even when auto-approved', async () => {
      const { ctx } = ctxWith([row(server.url, { autoApprovedTools: ['write_note'] })], {
        unattended: true,
      });
      const kit = await buildChatToolsAsync(ctx, [mcpModule as ToolModule]);
      expect(Object.keys(kit.tools)).toEqual(['mcp__fixture__echo']);
    });
  });

  it('expires unanswered approvals as denied', async () => {
    const req = openApproval({ userId: 'u', timeoutMs: 5 })!;
    await expect(req.outcome).resolves.toBe('expired');
    expect(decideApproval({ userId: 'u', callId: req.callId, approved: true })).toBe(false);
  });
});
