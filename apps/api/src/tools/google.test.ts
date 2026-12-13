import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@chat/db';
import { buildChatTools, createToolContext, type ChatMode, type ToolContext } from './index';
import { composeToolGuidance } from './prompt';

const ENV_KEYS = [
  'GOOGLE_INTEGRATION_ENABLED',
  'GOOGLE_GMAIL_ENABLED',
  'GOOGLE_CLIENT_ID',
  'GOOGLE_CLIENT_SECRET',
] as const;
const saved: Record<string, string | undefined> = {};
const silentLogger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

function makePrisma(row: unknown = null) {
  return {
    googleConnection: {
      findUnique: vi.fn(async () => row),
      update: vi.fn(),
      deleteMany: vi.fn(),
    },
    user: { findUnique: vi.fn(async () => ({ timezone: 'America/Guayaquil' })) },
  };
}

function ctx(mode: ChatMode, prisma = makePrisma(), extra: Partial<ToolContext> = {}): ToolContext {
  return {
    ...createToolContext({
      userId: 'user-1',
      mode,
      abortSignal: new AbortController().signal,
      prisma: prisma as unknown as PrismaClient,
      logger: silentLogger,
      services: { sandboxRunner: undefined },
    }),
    ...extra,
  };
}

const googleTools = (c: ToolContext) =>
  Object.keys(buildChatTools(c).tools).filter((n) =>
    ['list_calendar_events', 'create_calendar_event', 'read_email'].includes(n)
  );

type Executable = { execute: (args: unknown, opts: unknown) => Promise<unknown> };
const execOpts = { toolCallId: 't1', messages: [] };

describe('Google tool modules', () => {
  beforeEach(() => {
    for (const k of ENV_KEYS) saved[k] = process.env[k];
    process.env.GOOGLE_CLIENT_ID = 'cid';
    process.env.GOOGLE_CLIENT_SECRET = 'secret';
  });
  afterEach(() => {
    for (const k of ENV_KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  it('are hidden while the integration is not enabled', () => {
    expect(googleTools(ctx('single'))).toEqual([]);
  });

  it('offers Calendar tools when enabled; Gmail needs its own flag', () => {
    process.env.GOOGLE_INTEGRATION_ENABLED = 'true';
    expect(googleTools(ctx('single'))).toEqual(['list_calendar_events', 'create_calendar_event']);
    process.env.GOOGLE_GMAIL_ENABLED = 'true';
    expect(googleTools(ctx('single'))).toContain('read_email');
  });

  it('only creates events from a single assistant (no duplicates from Council/Mixin)', () => {
    process.env.GOOGLE_INTEGRATION_ENABLED = 'true';
    expect(googleTools(ctx('council'))).toEqual(['list_calendar_events']);
    expect(googleTools(ctx('mixin'))).toEqual(['list_calendar_events']);
  });

  it('can be switched off per turn through preferences.tools', () => {
    process.env.GOOGLE_INTEGRATION_ENABLED = 'true';
    const c = ctx('single', makePrisma(), { flags: { google_calendar_create: false } });
    expect(googleTools(c)).toEqual(['list_calendar_events']);
  });

  it('adds the untrusted-data rule once to the prompt guidance', () => {
    process.env.GOOGLE_INTEGRATION_ENABLED = 'true';
    process.env.GOOGLE_GMAIL_ENABLED = 'true';
    const text = composeToolGuidance(buildChatTools(ctx('single')).guidance) ?? '';
    expect(text.match(/DATO NO CONFIABLE/g)).toHaveLength(1);
    expect(text).toContain('detailsFromUser');
  });

  it('looks the connection up for ctx.userId only and asks to connect when missing', async () => {
    process.env.GOOGLE_INTEGRATION_ENABLED = 'true';
    const prisma = makePrisma(null);
    const kit = buildChatTools(ctx('single', prisma));
    const result = await (kit.tools.list_calendar_events as unknown as Executable).execute(
      {},
      execOpts
    );
    expect(result).toMatchObject({ status: 'needs_google', reason: 'not_connected' });
    expect(prisma.googleConnection.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: 'user-1' } })
    );
    // Falls back to the profile timezone when the browser sent none.
    expect(prisma.user.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'user-1' } })
    );
  });

  it('create_calendar_event asks instead of creating when the user did not give the details', async () => {
    process.env.GOOGLE_INTEGRATION_ENABLED = 'true';
    const prisma = makePrisma(null);
    const kit = buildChatTools(ctx('single', prisma));
    const exec = kit.tools.create_calendar_event as unknown as Executable;
    const result = await exec.execute(
      {
        detailsFromUser: false,
        summary: 'Dentist',
        start: '2026-11-09T10:00',
        end: '2026-11-09T11:00',
      },
      execOpts
    );
    expect(result).toMatchObject({ status: 'needs_clarification' });
    expect((result as { message: string }).message).toContain('Ask the user');
    // Nothing was looked up or created.
    expect(prisma.googleConnection.findUnique).not.toHaveBeenCalled();
  });

  it('create_calendar_event requires detailsFromUser in its schema', () => {
    process.env.GOOGLE_INTEGRATION_ENABLED = 'true';
    const kit = buildChatTools(ctx('single'));
    const schema = (
      kit.tools.create_calendar_event as unknown as {
        inputSchema: { safeParse: (v: unknown) => { success: boolean } };
      }
    ).inputSchema;
    expect(
      schema.safeParse({ summary: 'x', start: '2026-11-09T10:00', end: '2026-11-09T11:00' }).success
    ).toBe(false);
  });

  it('create_calendar_event proceeds (and needs Google) once the user gave the details', async () => {
    process.env.GOOGLE_INTEGRATION_ENABLED = 'true';
    const kit = buildChatTools(ctx('single', makePrisma(null)));
    const result = await (kit.tools.create_calendar_event as unknown as Executable).execute(
      {
        detailsFromUser: true,
        summary: 'Dentist',
        start: '2026-11-09T10:00',
        end: '2026-11-09T11:00',
      },
      execOpts
    );
    expect(result).toMatchObject({ status: 'needs_google', reason: 'not_connected' });
  });
});
