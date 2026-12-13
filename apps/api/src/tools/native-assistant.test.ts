import { describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@chat/db';
import {
  createMemoryAgendaRepository,
  createMemoryTodoRepository,
} from '../assistant/testing/memory-agenda';
import { createMemoryTasksRepository } from '../assistant/testing/memory-repository';
import { createMemoryContactsRepository } from '../assistant/testing/memory-contacts';
import { decideApproval } from '../lib/mcp/approvals';
import { createRemindersModule } from './assistant-tasks';
import { buildChatTools, createToolContext, type ChatMode, type ToolEvent } from './index';
import {
  AGENDA_CAPABILITY,
  createAgendaModule,
  createTasksModule,
  NATIVE_TOOL_NAMES,
  nativeAssistantContributor,
} from './native-assistant';
import { composeToolGuidance } from './prompt';
import { buildChatSystemMessages, PROMPT_CONTRIBUTORS } from './prompt-contributors';
import { TOOL_MODULES } from './index';

type Executable = { execute: (args: unknown, opts: unknown) => Promise<unknown> };
const execOpts = { toolCallId: 't1', messages: [] };
const silentLogger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const NOW = new Date('2026-11-08T15:00:00Z'); // Sunday 10:00 in Guayaquil

function setup(
  opts: {
    mode?: ChatMode;
    userId?: string;
    conversationId?: string;
    interactive?: boolean;
    shared?: ReturnType<typeof stores>;
  } = {}
) {
  const s = opts.shared ?? stores();
  const events: ToolEvent[] = [];
  const deps = {
    agenda: () => s.agenda,
    todo: () => s.todo,
    reminders: () => s.reminders,
    contacts: () => s.contacts,
    now: () => NOW,
    deliveryEnabled: () => true,
  };
  const ctx = createToolContext({
    userId: opts.userId ?? 'user-a',
    mode: opts.mode ?? 'single',
    conversationId: opts.conversationId,
    abortSignal: new AbortController().signal,
    preferences: { timezone: 'America/Guayaquil' },
    prisma: {} as PrismaClient,
    logger: silentLogger,
    emit: opts.interactive === false ? undefined : (e) => events.push(e),
  });
  const kit = buildChatTools(ctx, [
    createAgendaModule(deps),
    createTasksModule(deps),
    createRemindersModule({
      repository: () => s.reminders,
      now: () => NOW,
      deliveryEnabled: () => true,
    }),
  ]);
  const run = (name: string, args: unknown) =>
    (kit.tools[name] as unknown as Executable).execute(args, execOpts);
  return { ...s, kit, run, events };
}

function stores() {
  return {
    agenda: createMemoryAgendaRepository(),
    todo: createMemoryTodoRepository(),
    reminders: createMemoryTasksRepository(),
    contacts: createMemoryContactsRepository(),
  };
}

describe('native assistant tool modules', () => {
  it('are always offered in single mode, with no external connection, and registered', () => {
    const { kit } = setup();
    for (const name of NATIVE_TOOL_NAMES) expect(kit.tools[name]).toBeDefined();
    expect(kit.activeModules).toEqual(expect.arrayContaining(['agenda', 'tasks']));
    expect(TOOL_MODULES.map((m) => m.id)).toEqual(expect.arrayContaining(['agenda', 'tasks']));
    // Council / Mixin run models in parallel: they would duplicate writes.
    expect(Object.keys(setup({ mode: 'council' }).kit.tools)).toEqual([]);
  });

  it('agenda_create_event creates in the user timezone; asks when the time was assumed', async () => {
    const { run, agenda } = setup({ conversationId: 'conv-1' });
    const assumed = await run('agenda_create_event', {
      title: 'Dentista',
      start: '2026-11-13T10:00',
      timeFromUser: false,
    });
    expect(assumed).toMatchObject({ status: 'needs_clarification' });
    const res = await run('agenda_create_event', {
      title: 'Reunión con el proveedor',
      start: '2026-11-12T10:00',
      durationMinutes: 60,
      timeFromUser: true,
    });
    expect(res).toMatchObject({
      status: 'created',
      event: { startLocal: '2026-11-12 10:00', endLocal: '2026-11-12 11:00' },
    });
    expect(agenda.events[0]).toMatchObject({ userId: 'user-a', conversationId: 'conv-1' });
  });

  it('incognito (no conversation) still creates, without a link back', async () => {
    const { run, agenda, todo } = setup();
    await run('agenda_create_event', { title: 'x', start: '2026-11-12T10:00', timeFromUser: true });
    await run('task_add', { items: [{ title: 'y' }] });
    expect(agenda.events[0]?.conversationId).toBeNull();
    expect(todo.tasks[0]?.conversationId).toBeNull();
  });

  it('one agenda_list call answers «¿qué tengo mañana?» with events, tasks and reminders', async () => {
    const { run } = setup();
    await run('agenda_create_event', {
      title: 'Equipo',
      start: '2026-11-09T09:00',
      repeat: { freq: 'weekly', byDay: ['MO'] },
      timeFromUser: true,
    });
    await run('task_add', { items: [{ title: 'Pagar luz', due: '2026-11-09' }] });
    await run('create_reminder', { text: 'Llamar', when: '2026-11-09T16:00', timeFromUser: true });
    const res = await run('agenda_list', { from: '2026-11-09' });
    expect(res).toMatchObject({
      status: 'ok',
      days: [
        {
          day: '2026-11-09',
          events: [{ title: 'Equipo' }],
          tasks: [{ title: 'Pagar luz' }],
          reminders: [{ text: 'Llamar' }],
        },
      ],
    });
  });

  it("another user's ids are not found", async () => {
    const shared = stores();
    const a = setup({ shared });
    const b = setup({ shared, userId: 'user-b' });
    const made = (await a.run('agenda_create_event', {
      title: 'Privado',
      start: '2026-11-12T10:00',
      timeFromUser: true,
    })) as { event: { id: string } };
    expect(await b.run('agenda_cancel_event', { id: made.event.id, scope: 'one' })).toMatchObject({
      status: 'not_found',
    });
    expect(await b.run('agenda_list', { from: '2026-11-12' })).toMatchObject({ days: [] });
    const task = (await a.run('task_add', { items: [{ title: 'Mía' }] })) as {
      tasks: Array<{ id: string }>;
    };
    expect(await b.run('task_complete', { ids: [task.tasks[0]!.id] })).toMatchObject({
      status: 'not_found',
    });
  });

  it('cancelling one occurrence needs no approval; deleting a recurring series asks Permitir / Denegar', async () => {
    const t = setup({ conversationId: 'conv-1' });
    const made = (await t.run('agenda_create_event', {
      title: 'Equipo',
      start: '2026-11-09T09:00',
      repeat: { freq: 'weekly', byDay: ['MO'] },
      timeFromUser: true,
    })) as { event: { id: string } };
    const id = made.event.id;
    expect(
      await t.run('agenda_cancel_event', { id, scope: 'one', occurrence: '2026-11-16' })
    ).toMatchObject({
      status: 'cancelled',
      scope: 'one',
    });
    expect(t.events).toEqual([]);

    // Denied: nothing is deleted.
    const denied = t.run('agenda_cancel_event', { id, scope: 'series' });
    await vi.waitFor(() => expect(t.events.some((e) => e.name === 'approval.request')).toBe(true));
    const req = t.events.find((e) => e.name === 'approval.request')!;
    expect(req).toMatchObject({
      tool: 'agenda',
      data: { toolName: 'agenda_cancel_event', conversationId: 'conv-1', destructive: true },
    });
    const callId = (req.data as { callId: string }).callId;
    expect(
      decideApproval({ userId: 'user-a', conversationId: 'conv-1', callId, approved: false })
    ).toBe(true);
    expect(await denied).toMatchObject({ status: 'denied', denied: true });
    expect(t.agenda.events[0]?.status).toBe('confirmed');

    // Allowed: the series is cancelled.
    t.events.length = 0;
    const allowed = t.run('agenda_cancel_event', { id, scope: 'series' });
    await vi.waitFor(() => expect(t.events.some((e) => e.name === 'approval.request')).toBe(true));
    const callId2 = (
      t.events.find((e) => e.name === 'approval.request')!.data as { callId: string }
    ).callId;
    decideApproval({ userId: 'user-a', conversationId: 'conv-1', callId: callId2, approved: true });
    expect(await allowed).toMatchObject({ status: 'cancelled', scope: 'series' });
    expect(t.events.map((e) => e.name)).toEqual(['approval.request', 'approval.resolved']);
    expect(t.agenda.events[0]?.status).toBe('cancelled');
  });

  it('a one-off event is cancelled without approval', async () => {
    const t = setup();
    const made = (await t.run('agenda_create_event', {
      title: 'Dentista',
      start: '2026-11-12T10:00',
      timeFromUser: true,
    })) as { event: { id: string } };
    expect(
      await t.run('agenda_cancel_event', { id: made.event.id, scope: 'series' })
    ).toMatchObject({
      status: 'cancelled',
    });
    expect(t.events).toEqual([]);
  });

  it('without a live stream a series is never deleted (nobody to ask)', async () => {
    const t = setup({ interactive: false });
    const made = (await t.run('agenda_create_event', {
      title: 'Equipo',
      start: '2026-11-09T09:00',
      repeat: { freq: 'daily' },
      timeFromUser: true,
    })) as { event: { id: string } };
    expect(
      await t.run('agenda_cancel_event', { id: made.event.id, scope: 'series' })
    ).toMatchObject({
      status: 'denied',
    });
    expect(t.agenda.events[0]?.status).toBe('confirmed');
  });

  it('agenda_free_slots answers from native events', async () => {
    const t = setup();
    await t.run('agenda_create_event', {
      title: 'A',
      start: '2026-11-12T09:00',
      end: '2026-11-12T12:00',
      timeFromUser: true,
    });
    expect(await t.run('agenda_free_slots', { day: '2026-11-12', minMinutes: 60 })).toMatchObject({
      status: 'ok',
      days: [
        {
          slots: [
            { from: '08:00', to: '09:00' },
            { from: '12:00', to: '18:00' },
          ],
        },
      ],
    });
  });

  it('task_add / task_list / task_complete / task_update work with lists by name', async () => {
    const t = setup();
    expect(
      await t.run('task_add', { items: [{ title: 'pan' }, { title: 'leche' }], list: 'compras' })
    ).toMatchObject({
      status: 'created',
      list: { name: 'Compras', created: true },
      tasks: [{ title: 'Pan' }, { title: 'Leche' }],
    });
    const listed = (await t.run('task_list', { list: 'Compras' })) as {
      items: Array<{ id: string }>;
      lists: Array<{ name: string }>;
    };
    expect(listed.items).toHaveLength(2);
    expect(listed.lists).toEqual([expect.objectContaining({ name: 'Compras', pending: 2 })]);
    expect(await t.run('task_complete', { ids: [listed.items[0]!.id] })).toMatchObject({
      tasks: [{ status: 'done' }],
    });
    expect(
      await t.run('task_update', { id: listed.items[1]!.id, due: '2026-11-10' })
    ).toMatchObject({
      task: { dueLocal: '2026-11-10' },
    });
  });

  it('reminders gain repeat, update and snooze', async () => {
    const t = setup();
    const made = (await t.run('create_reminder', {
      text: 'Pastilla',
      when: '2026-11-08T21:00',
      repeat: { freq: 'daily' },
      timeFromUser: true,
    })) as { reminder: { id: string; repeat: unknown } };
    expect(made.reminder.repeat).toMatchObject({ freq: 'daily' });
    expect(
      await t.run('update_reminder', { id: made.reminder.id, text: 'Pastilla azul' })
    ).toMatchObject({
      status: 'updated',
      reminder: { text: 'Pastilla azul' },
    });
    expect(await t.run('snooze_reminder', { id: made.reminder.id, minutes: 10 })).toMatchObject({
      status: 'snoozed',
    });
    expect(
      await t.run('update_reminder', {
        id: made.reminder.id,
        when: '2026-11-09T08:00',
        timeFromUser: false,
      })
    ).toMatchObject({ status: 'needs_clarification' });
  });

  it('soft-fails when a store throws', async () => {
    const s = stores();
    s.agenda.findEventsInRange = () => Promise.reject(new Error('db down'));
    const t = setup({ shared: s });
    expect(await t.run('agenda_list', {})).toEqual({
      status: 'error',
      error: 'The agenda is temporarily unavailable.',
    });
  });
});

describe('native assistant prompt guidance', () => {
  const kit = () => setup().kit;

  it('calls it «tu agenda», never mentions Google, one agenda_list call, ask_user, approval', () => {
    const text = composeToolGuidance(kit().guidance) ?? '';
    expect(text).toContain(AGENDA_CAPABILITY);
    const block = nativeAssistantContributor.contribute({
      mode: 'single',
      now: NOW,
      toolGuidance: kit().guidance,
      memories: [],
    })!;
    expect(block).toMatch(/tu agenda/i);
    expect(block).toMatch(/UNA sola llamada a `agenda_list`/);
    expect(block).toMatch(/Nunca digas que no tienes agenda/);
    expect(block).toMatch(/no menciones Google/i);
    expect(block).toContain('`ask_user`');
    expect(block).toMatch(/aprobación/);
    expect(block).not.toMatch(/vos |tenés|querés|podés/);
  });

  it('is only added when the agenda tools are active, and is registered', () => {
    expect(
      nativeAssistantContributor.contribute({
        mode: 'single',
        now: NOW,
        toolGuidance: [],
        memories: [],
      })
    ).toBeNull();
    expect(PROMPT_CONTRIBUTORS).toContain(nativeAssistantContributor);
    const msgs = buildChatSystemMessages({ mode: 'single', toolGuidance: kit().guidance });
    expect(msgs.some((m) => String(m.content).includes('agenda_list'))).toBe(true);
  });
});
