import { describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@chat/db';
import { createMemoryContactsRepository } from '../assistant/testing/memory-contacts';
import {
  createMemoryAgendaRepository,
  createMemoryTodoRepository,
} from '../assistant/testing/memory-agenda';
import { createMemoryTasksRepository } from '../assistant/testing/memory-repository';
import { createNotesModule, createRemindersModule } from './assistant-tasks';
import { CONTACT_TOOL_NAMES, createContactsModule } from './contacts';
import { buildChatTools, createToolContext, TOOL_MODULES, type ChatMode } from './index';
import { createAgendaModule, nativeAssistantContributor } from './native-assistant';

type Executable = { execute: (args: unknown, opts: unknown) => Promise<unknown> };
const execOpts = { toolCallId: 't1', messages: [] };
const silentLogger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const NOW = new Date('2026-11-09T15:00:00Z'); // Monday 10:00 in Guayaquil

function stores() {
  return {
    contacts: createMemoryContactsRepository(),
    reminders: createMemoryTasksRepository(),
    agenda: createMemoryAgendaRepository(),
    todo: createMemoryTodoRepository(),
  };
}

function setup(
  opts: {
    userId?: string;
    conversationId?: string;
    mode?: ChatMode;
    shared?: ReturnType<typeof stores>;
  } = {}
) {
  const s = opts.shared ?? stores();
  const ctx = createToolContext({
    userId: opts.userId ?? 'user-a',
    mode: opts.mode ?? 'single',
    conversationId: opts.conversationId,
    abortSignal: new AbortController().signal,
    preferences: { timezone: 'America/Guayaquil' },
    prisma: {} as PrismaClient,
    logger: silentLogger,
    emit: () => undefined,
  });
  const common = { now: () => NOW, deliveryEnabled: () => true };
  const kit = buildChatTools(ctx, [
    createAgendaModule({
      agenda: () => s.agenda,
      todo: () => s.todo,
      reminders: () => s.reminders,
      contacts: () => s.contacts,
      now: () => NOW,
    }),
    createContactsModule({ contacts: () => s.contacts, now: () => NOW }),
    createRemindersModule({
      ...common,
      repository: () => s.reminders,
      contacts: () => s.contacts,
    }),
    createNotesModule({ ...common, repository: () => s.reminders }),
  ]);
  const run = (name: string, args: unknown) =>
    (kit.tools[name] as unknown as Executable).execute(args, execOpts);
  return { ...s, kit, run };
}

describe('contacts tools', () => {
  it('are offered in single mode only, and registered', () => {
    const { kit } = setup();
    for (const name of CONTACT_TOOL_NAMES) expect(kit.tools[name]).toBeDefined();
    expect(Object.keys(setup({ mode: 'council' }).kit.tools)).toEqual([]);
    expect(TOOL_MODULES.some((m) => m.id === 'contacts')).toBe(true);
  });

  it('contact_upsert saves a person (mesa link; incognito without) and contact_find finds it', async () => {
    const s = setup({ conversationId: 'm-1' });
    const res = await s.run('contact_upsert', {
      name: 'Marta Pérez',
      phones: ['+593 99 123 4567'],
      birthday: '1990-11-12',
    });
    expect(res).toMatchObject({ status: 'created', contact: { name: 'Marta Pérez' } });
    expect(s.contacts.contacts[0]!.conversationId).toBe('m-1');
    await setup({ shared: s }).run('contact_upsert', { name: 'Marta Gil' });
    expect(s.contacts.contacts[1]!.conversationId).toBeNull();
    const found = await s.run('contact_find', { query: 'marta' });
    expect(found).toMatchObject({ status: 'ok', total: 2 });
  });

  it("another user's contacts are never found nor editable", async () => {
    const shared = stores();
    const a = setup({ shared });
    const made = (await a.run('contact_upsert', { name: 'Marta Pérez' })) as {
      contact: { id: string };
    };
    const b = setup({ shared, userId: 'user-b' });
    expect(await b.run('contact_find', { query: 'Marta' })).toMatchObject({ contacts: [] });
    expect(await b.run('contact_upsert', { id: made.contact.id, name: 'Robada' })).toMatchObject({
      status: 'not_found',
    });
  });

  it('«recuérdame llamar a Marta mañana a las 10» links the contact and carries its phone', async () => {
    const s = setup();
    await s.run('contact_upsert', { name: 'Marta Pérez', phones: ['+593 99 123 4567'] });
    const res = await s.run('create_reminder', {
      text: 'Llamar a Marta',
      when: '2026-11-10T10:00',
      contact: 'Marta',
      timeFromUser: true,
    });
    expect(res).toMatchObject({
      status: 'created',
      reminder: { contact: { name: 'Marta Pérez', phone: '+593 99 123 4567' } },
    });
  });

  it('two Martas: the reminder is not created and the options come back for ask_user', async () => {
    const s = setup();
    await s.run('contact_upsert', { name: 'Marta Pérez' });
    await s.run('contact_upsert', { name: 'Marta Gil' });
    const res = await s.run('create_reminder', {
      text: 'Llamar a Marta',
      when: '2026-11-10T10:00',
      contact: 'Marta',
      timeFromUser: true,
    });
    expect(res).toMatchObject({
      status: 'needs_clarification',
      options: ['Marta Gil', 'Marta Pérez'],
    });
    expect(s.reminders.reminders).toHaveLength(0);
    // The user picked one: the full name resolves.
    expect(
      await s.run('create_reminder', {
        text: 'Llamar a Marta',
        when: '2026-11-10T10:00',
        contact: 'Marta Gil',
        timeFromUser: true,
      })
    ).toMatchObject({ status: 'created', reminder: { contact: { name: 'Marta Gil' } } });
  });

  it('an unknown person: asks whether to save the contact; nothing created', async () => {
    const s = setup();
    const res = await s.run('create_reminder', {
      text: 'Llamar a Zoe',
      when: '2026-11-10T10:00',
      contact: 'Zoe',
      timeFromUser: true,
    });
    expect(res).toMatchObject({ status: 'needs_clarification' });
    expect(s.reminders.reminders).toHaveLength(0);
  });

  it('agenda_list includes birthdays', async () => {
    const s = setup();
    await s.run('contact_upsert', { name: 'Marta Pérez', birthday: '1990-11-12' });
    const res = (await s.run('agenda_list', { from: '2026-11-09', to: '2026-11-15' })) as {
      days: Array<{ day: string; birthdays: Array<{ name: string; turns: number }> }>;
    };
    expect(res.days).toEqual([
      expect.objectContaining({
        day: '2026-11-12',
        birthdays: [expect.objectContaining({ name: 'Marta Pérez', turns: 36 })],
      }),
    ]);
  });

  it('soft-fails when the store throws', async () => {
    const s = setup();
    s.contacts.list = () => Promise.reject(new Error('db down'));
    expect(await s.run('contact_find', { query: 'x' })).toMatchObject({ status: 'error' });
  });
});

describe('notes tools: update_note, search_notes, tags', () => {
  it('create_note with tags, search_notes finds it («¿qué anoté del wifi?»), update_note edits it', async () => {
    const s = setup();
    const made = (await s.run('create_note', {
      content: 'Contraseña del wifi de la oficina: R8e-2026',
      tags: ['oficina'],
    })) as { note: { id: string; tags: string[] } };
    expect(made.note.tags).toEqual(['oficina']);
    const found = await s.run('search_notes', { query: 'wifi' });
    expect(found).toMatchObject({
      status: 'ok',
      items: [expect.objectContaining({ id: made.note.id })],
    });
    const edited = await s.run('update_note', {
      id: made.note.id,
      content: 'Contraseña del wifi de la oficina: R8e-2027',
      addTags: ['wifi'],
    });
    expect(edited).toMatchObject({
      status: 'updated',
      note: { tags: ['oficina', 'wifi'] },
      previous: 'Contraseña del wifi de la oficina: R8e-2026',
    });
    const other = setup({ shared: s, userId: 'user-b' });
    expect(await other.run('update_note', { id: made.note.id, content: 'x' })).toMatchObject({
      status: 'not_found',
    });
    expect(await other.run('search_notes', { query: 'wifi' })).toMatchObject({ items: [] });
  });
});

describe('native assistant prompt: contacts and notes', () => {
  it('tells the agent to resolve people with contact_find and ask when several match', () => {
    const block = nativeAssistantContributor.contribute({
      mode: 'single',
      now: NOW,
      toolGuidance: setup().kit.guidance,
      memories: [],
    })!;
    expect(block).toContain('`contact_find`');
    expect(block).toMatch(/varios|varias/);
    expect(block).toContain('`search_notes`');
    expect(block).not.toMatch(/vos |tenés|querés|podés/);
  });
});
