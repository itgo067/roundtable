import { describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@chat/db';
import { createMemoryTasksRepository } from '../assistant/testing/memory-repository';
import { createNotesModule, createRemindersModule } from './assistant-tasks';
import { buildChatTools, createToolContext, type ChatMode, type ToolContext } from './index';

type Executable = { execute: (args: unknown, opts: unknown) => Promise<unknown> };
const execOpts = { toolCallId: 't1', messages: [] };
const silentLogger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const NOW = new Date('2026-11-08T15:00:00Z');

function setup(opts: { mode?: ChatMode; timezone?: string; profileTz?: string | null } = {}) {
  const repo = createMemoryTasksRepository();
  const prisma = {
    user: { findUnique: vi.fn().mockResolvedValue({ timezone: opts.profileTz ?? null }) },
  } as unknown as PrismaClient;
  const deps = { repository: () => repo, deliveryEnabled: () => true, now: () => NOW };
  const ctx: ToolContext = createToolContext({
    userId: 'user-a',
    mode: opts.mode ?? 'single',
    conversationId: 'conv-1',
    abortSignal: new AbortController().signal,
    preferences: opts.timezone ? { timezone: opts.timezone } : {},
    prisma,
    logger: silentLogger,
    services: { sandboxRunner: undefined },
  });
  const kit = buildChatTools(ctx, [createRemindersModule(deps), createNotesModule(deps)]);
  const run = (name: string, args: unknown) =>
    (kit.tools[name] as unknown as Executable).execute(args, execOpts);
  return { repo, prisma, kit, run };
}

describe('reminders and notes tool modules', () => {
  it('offers the ten tools with guidance in single-model chats', () => {
    const { kit } = setup();
    expect(Object.keys(kit.tools).sort()).toEqual([
      'cancel_reminder',
      'create_note',
      'create_reminder',
      'delete_note',
      'list_notes',
      'list_reminders',
      'search_notes',
      'snooze_reminder',
      'update_note',
      'update_reminder',
    ]);
    expect(kit.activeModules).toEqual(['reminders', 'notes']);
    expect(kit.guidance.map((g) => g.capability).join('\n')).toContain('create_reminder');
  });

  it('is not offered to Council or Mixin (parallel models would duplicate writes)', () => {
    expect(Object.keys(setup({ mode: 'council' }).kit.tools)).toEqual([]);
    expect(Object.keys(setup({ mode: 'mixin' }).kit.tools)).toEqual([]);
  });

  it('can be switched off per turn with preferences.tools', () => {
    const repo = createMemoryTasksRepository();
    const ctx = createToolContext({
      userId: 'u',
      mode: 'single',
      abortSignal: new AbortController().signal,
      preferences: { tools: { reminders: false } },
      prisma: {} as PrismaClient,
      logger: silentLogger,
    });
    const kit = buildChatTools(ctx, [
      createRemindersModule({ repository: () => repo }),
      createNotesModule({ repository: () => repo }),
    ]);
    expect(kit.activeModules).toEqual(['notes']);
  });

  it('create_reminder resolves the time in the browser timezone and scopes to the user', async () => {
    const { run, repo, prisma } = setup({ timezone: 'America/Guayaquil' });
    const res = await run('create_reminder', {
      text: 'Call Ana',
      when: 'tomorrow 9am',
      timeFromUser: true,
    });
    expect(res).toMatchObject({
      status: 'created',
      reminder: { dueAt: '2026-11-09T14:00:00.000Z', dueAtLocal: '2026-11-09 09:00' },
    });
    expect(repo.reminders[0]).toMatchObject({ userId: 'user-a', conversationId: 'conv-1' });
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
  });

  it('asks instead of creating when the user did not state the time', async () => {
    const { run, repo } = setup({ timezone: 'America/Guayaquil' });
    const assumed = await run('create_reminder', {
      text: 'Meeting',
      when: '2026-11-09T09:00',
      timeFromUser: false,
    });
    expect(assumed).toMatchObject({ status: 'needs_clarification' });
    const dayOnly = await run('create_reminder', {
      text: 'Meeting',
      when: 'mañana',
      timeFromUser: true,
    });
    expect(dayOnly).toMatchObject({ status: 'needs_clarification' });
    const noteWithAssumedTime = await run('create_note', {
      content: 'Meeting notes',
      remindAt: 'tomorrow 9am',
    });
    expect(noteWithAssumedTime).toMatchObject({ status: 'needs_clarification' });
    expect(repo.reminders).toHaveLength(0);
  });

  it('falls back to the profile timezone, then UTC', async () => {
    const withProfile = setup({ profileTz: 'Europe/Madrid' });
    const res = (await withProfile.run('create_reminder', {
      text: 'x',
      when: '2026-11-08T20:00',
      timeFromUser: true,
    })) as { reminder: { dueAt: string; timezone: string } };
    expect(res.reminder).toMatchObject({
      dueAt: '2026-11-08T19:00:00.000Z',
      timezone: 'Europe/Madrid',
    });

    const utc = setup();
    const res2 = (await utc.run('create_reminder', {
      text: 'x',
      when: '2026-11-08T20:00',
      timeFromUser: true,
    })) as {
      reminder: { timezone: string };
    };
    expect(res2.reminder.timezone).toBe('UTC');
  });

  it('list / cancel / notes round-trip through the tools', async () => {
    const { run } = setup({ timezone: 'UTC' });
    await run('create_reminder', { text: 'A', when: 'in 1 hour', timeFromUser: true });
    const listed = (await run('list_reminders', {})) as { items: Array<{ id: string }> };
    expect(listed.items).toHaveLength(1);
    expect(await run('cancel_reminder', { id: listed.items[0]!.id })).toMatchObject({
      status: 'cancelled',
    });

    const note = (await run('create_note', { content: 'Remember the milk' })) as {
      note: { id: string };
    };
    expect(await run('list_notes', { query: 'milk' })).toMatchObject({
      items: [{ id: note.note.id }],
    });
    expect(await run('delete_note', { id: note.note.id })).toEqual({
      status: 'deleted',
      id: note.note.id,
    });
  });

  it('soft-fails when the store throws', async () => {
    const ctx = createToolContext({
      userId: 'u',
      mode: 'single',
      abortSignal: new AbortController().signal,
      preferences: { timezone: 'UTC' },
      prisma: {} as PrismaClient,
      logger: silentLogger,
    });
    const broken = createMemoryTasksRepository();
    broken.listNotes = () => Promise.reject(new Error('db down'));
    const kit = buildChatTools(ctx, [createNotesModule({ repository: () => broken })]);
    const res = await (kit.tools.list_notes as unknown as Executable).execute({}, execOpts);
    expect(res).toEqual({ status: 'error', error: 'The task store is temporarily unavailable.' });
  });
});
