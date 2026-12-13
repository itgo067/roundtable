import { describe, expect, it } from 'vitest';
import { createMemoryTasksRepository } from '../testing/memory-repository';
import {
  cancelReminder,
  createNote,
  createReminder,
  DELIVERY_DISABLED_WARNING,
  deleteNote,
  listNotes,
  listReminders,
  markReminderDone,
  searchNotes,
  snoozeReminder,
  updateNote,
  updateReminder,
} from './tasks';

const NOW = new Date('2026-11-08T15:00:00Z');
const ctx = {
  userId: 'user-a',
  timezone: 'America/Guayaquil',
  now: NOW,
  conversationId: 'conv-1',
  deliveryEnabled: true,
};

describe('reminders use cases', () => {
  it('creates a reminder stored in UTC with the local time echoed back', async () => {
    const repo = createMemoryTasksRepository();
    const res = await createReminder({ text: ' Pay rent ', when: 'tomorrow 9am' }, ctx, repo);
    expect(res).toEqual({
      status: 'created',
      reminder: expect.objectContaining({
        text: 'Pay rent',
        dueAt: '2026-11-09T14:00:00.000Z',
        dueAtLocal: '2026-11-09 09:00',
        timezone: 'America/Guayaquil',
        status: 'pending',
      }),
    });
    expect(repo.reminders[0]).toMatchObject({ userId: 'user-a', conversationId: 'conv-1' });
  });

  it('asks for clarification on past, unparseable or empty input', async () => {
    const repo = createMemoryTasksRepository();
    for (const input of [
      { text: 'x', when: '2026-11-08T09:00' },
      { text: 'x', when: 'someday' },
      { text: '  ', when: 'in 5 minutes' },
      { text: 'x', when: '2040-01-01T00:00' },
    ]) {
      const res = await createReminder(input, ctx, repo);
      expect(res.status).toBe('needs_clarification');
    }
    expect(repo.reminders).toHaveLength(0);
  });

  it('warns the model when delivery is not configured', async () => {
    const repo = createMemoryTasksRepository();
    const res = await createReminder(
      { text: 'x', when: 'in 5 minutes' },
      { ...ctx, deliveryEnabled: false },
      repo
    );
    expect(res).toMatchObject({ status: 'created', warning: DELIVERY_DISABLED_WARNING });
  });

  it("lists and cancels only the user's own reminders", async () => {
    const repo = createMemoryTasksRepository();
    await createReminder({ text: 'mine', when: 'in 1 hour' }, ctx, repo);
    await createReminder({ text: 'theirs', when: 'in 1 hour' }, { ...ctx, userId: 'user-b' }, repo);
    const mine = await listReminders({}, ctx, repo);
    expect(mine.items.map((r) => r.text)).toEqual(['mine']);

    const foreign = repo.reminders.find((r) => r.userId === 'user-b')!;
    expect((await cancelReminder({ id: foreign.id }, ctx, repo)).status).toBe('not_found');
    expect(foreign.status).toBe('pending');

    const own = mine.items[0]!.id;
    expect(await cancelReminder({ id: own }, ctx, repo)).toEqual({ status: 'cancelled', id: own });
    expect((await cancelReminder({ id: own }, ctx, repo)).status).toBe('not_pending');
    expect((await listReminders({ status: 'cancelled' }, ctx, repo)).items).toHaveLength(1);
  });
});

describe('notes use cases', () => {
  it('creates a note, optionally with a linked reminder', async () => {
    const repo = createMemoryTasksRepository();
    const plain = await createNote({ content: 'API needs a token' }, ctx, repo);
    expect(plain).toMatchObject({ status: 'created', note: { content: 'API needs a token' } });

    const linked = await createNote({ content: 'Call mom', remindAt: 'in 2 hours' }, ctx, repo);
    expect(linked.status).toBe('created');
    if (linked.status !== 'created') return;
    expect(linked.reminder?.status).toBe('created');
    expect(linked.note.reminderId).toBe(repo.reminders[0]!.id);
  });

  it('keeps the note when the reminder time is invalid', async () => {
    const repo = createMemoryTasksRepository();
    const res = await createNote({ content: 'x', remindAt: 'whenever' }, ctx, repo);
    expect(res).toMatchObject({
      status: 'created',
      note: { reminderId: null },
      reminder: { status: 'needs_clarification' },
    });
  });

  it('lists with a filter and deletes only own notes', async () => {
    const repo = createMemoryTasksRepository();
    await createNote({ content: 'Groceries: milk' }, ctx, repo);
    await createNote({ content: 'Other' }, ctx, repo);
    await createNote({ content: 'Groceries: theirs' }, { ...ctx, userId: 'user-b' }, repo);
    const found = await listNotes({ query: 'groceries' }, ctx, repo);
    expect(found.items.map((n) => n.content)).toEqual(['Groceries: milk']);

    const foreign = repo.notes.find((n) => n.userId === 'user-b')!;
    expect((await deleteNote({ id: foreign.id }, ctx, repo)).status).toBe('not_found');
    expect((await deleteNote({ id: found.items[0]!.id }, ctx, repo)).status).toBe('deleted');
    expect(repo.notes).toHaveLength(2);
  });
});

describe('recurring, snoozed and edited reminders', () => {
  it('creates a recurring reminder whose dueAt is the first occurrence', async () => {
    const repo = createMemoryTasksRepository();
    const res = await createReminder(
      { text: 'Pastilla', when: '2026-11-08T21:00', repeat: { freq: 'daily' } },
      ctx,
      repo
    );
    expect(res).toMatchObject({
      status: 'created',
      reminder: { dueAtLocal: '2026-11-08 21:00', repeat: { freq: 'daily', interval: 1 } },
    });
    expect(repo.reminders[0]?.rrule).toBe('FREQ=DAILY');
    // A weekly rule on another weekday starts on its first matching day.
    const weekly = await createReminder(
      { text: 'Basura', when: '2026-11-08T20:00', repeat: { freq: 'weekly', byDay: ['TU'] } },
      ctx,
      repo
    );
    expect(weekly).toMatchObject({ reminder: { dueAtLocal: '2026-11-10 20:00' } });
    const bad = await createReminder(
      { text: 'x', when: '2026-11-08T20:00', repeat: { freq: 'secondly' } },
      ctx,
      repo
    );
    expect(bad.status).toBe('needs_clarification');
  });

  it('updates text, time and repeat; only own pending reminders', async () => {
    const repo = createMemoryTasksRepository();
    const made = await createReminder({ text: 'Llamar', when: 'tomorrow 9am' }, ctx, repo);
    if (made.status !== 'created') throw new Error();
    const id = made.reminder.id;
    const res = await updateReminder(
      { id, text: 'Llamar a Ana', when: '2026-11-09T10:30', repeat: { freq: 'weekly' } },
      ctx,
      repo
    );
    expect(res).toMatchObject({
      status: 'updated',
      reminder: {
        text: 'Llamar a Ana',
        dueAtLocal: '2026-11-09 10:30',
        repeat: { freq: 'weekly' },
      },
    });
    const noRepeat = await updateReminder({ id, repeat: null }, ctx, repo);
    expect(noRepeat).toMatchObject({ status: 'updated', reminder: { repeat: null } });
    expect(
      (await updateReminder({ id, text: 'x' }, { ...ctx, userId: 'user-b' }, repo)).status
    ).toBe('not_found');
    expect((await updateReminder({ id, when: 'someday' }, ctx, repo)).status).toBe(
      'needs_clarification'
    );
  });

  it('snoozes: a delivered one-off reminder comes back once, N minutes later', async () => {
    const repo = createMemoryTasksRepository();
    const made = await createReminder({ text: 'Agua', when: 'in 5 minutes' }, ctx, repo);
    if (made.status !== 'created') throw new Error();
    repo.reminders[0]!.status = 'delivered';
    const res = await snoozeReminder({ id: made.reminder.id, minutes: 10 }, ctx, repo);
    expect(res).toMatchObject({ status: 'snoozed', until: '2026-11-08T15:10:00.000Z' });
    expect(repo.reminders[0]).toMatchObject({
      status: 'pending',
      snoozedUntil: new Date('2026-11-08T15:10:00Z'),
      dueAt: new Date('2026-11-08T15:10:00Z'),
    });
    expect((await snoozeReminder({ id: made.reminder.id, minutes: 0 }, ctx, repo)).status).toBe(
      'needs_clarification'
    );
    expect(
      (
        await snoozeReminder(
          { id: made.reminder.id, minutes: 10 },
          { ...ctx, userId: 'user-b' },
          repo
        )
      ).status
    ).toBe('not_found');
  });

  it('snoozing a recurring reminder keeps its next occurrence', async () => {
    const repo = createMemoryTasksRepository();
    const made = await createReminder(
      { text: 'Pastilla', when: '2026-11-09T08:00', repeat: { freq: 'daily' } },
      ctx,
      repo
    );
    if (made.status !== 'created') throw new Error();
    await snoozeReminder({ id: made.reminder.id, minutes: 15 }, ctx, repo);
    expect(repo.reminders[0]).toMatchObject({
      dueAt: new Date('2026-11-09T13:00:00Z'),
      snoozedUntil: new Date('2026-11-08T15:15:00Z'),
      status: 'pending',
    });
  });

  it('«Hecho» clears a snooze and closes a one-off reminder', async () => {
    const repo = createMemoryTasksRepository();
    const made = await createReminder({ text: 'Agua', when: 'in 5 minutes' }, ctx, repo);
    if (made.status !== 'created') throw new Error();
    await snoozeReminder({ id: made.reminder.id, minutes: 10 }, ctx, repo);
    const res = await markReminderDone({ id: made.reminder.id }, ctx, repo);
    expect(res).toMatchObject({ status: 'done' });
    expect(repo.reminders[0]).toMatchObject({ status: 'delivered', snoozedUntil: null });
  });
});

describe('notes: tags, edit and search (phase 2)', () => {
  it('saves tags normalized (lower case, no «#», no duplicates)', async () => {
    const repo = createMemoryTasksRepository();
    const res = await createNote(
      { content: 'Wifi oficina: clave 1234', tags: ['#Oficina', 'oficina', ' Wifi '] },
      ctx,
      repo
    );
    expect(res).toMatchObject({ status: 'created', note: { tags: ['oficina', 'wifi'] } });
  });

  it('edits content and tags of an own note only', async () => {
    const repo = createMemoryTasksRepository();
    const created = await createNote({ content: 'Comprar pan' }, ctx, repo);
    const id = created.status === 'created' ? created.note.id : '';
    const edited = await updateNote(
      { id, content: 'Comprar pan integral', addTags: ['Compras'] },
      { userId: 'user-a' },
      repo
    );
    expect(edited).toMatchObject({
      status: 'updated',
      note: { content: 'Comprar pan integral', tags: ['compras'] },
      previous: 'Comprar pan',
    });
    const retagged = await updateNote(
      { id, tags: ['casa'], removeTags: ['compras'] },
      { userId: 'user-a' },
      repo
    );
    expect(retagged).toMatchObject({ status: 'updated', note: { tags: ['casa'] } });
    expect(await updateNote({ id, content: 'x' }, { userId: 'user-b' }, repo)).toMatchObject({
      status: 'not_found',
    });
    expect(await updateNote({ id }, { userId: 'user-a' }, repo)).toMatchObject({
      status: 'needs_clarification',
    });
    expect(await updateNote({ id, content: '  ' }, { userId: 'user-a' }, repo)).toMatchObject({
      status: 'needs_clarification',
    });
  });

  it('searches by every word (accents and case ignored) and by tag, own notes only', async () => {
    const repo = createMemoryTasksRepository();
    await createNote({ content: 'Contraseña del wifi de la oficina: R8e-2026' }, ctx, repo);
    await createNote({ content: 'Wifi de casa', tags: ['casa'] }, ctx, repo);
    await createNote({ content: 'Llamar al técnico', tags: ['oficina'] }, ctx, repo);
    await createNote({ content: 'wifi oficina ajena' }, { ...ctx, userId: 'user-b' }, repo);

    const wifi = await searchNotes({ query: 'WIFI oficina' }, { userId: 'user-a' }, repo);
    expect(wifi.items.map((n) => n.content)).toEqual([
      'Contraseña del wifi de la oficina: R8e-2026',
    ]);
    const accent = await searchNotes({ query: 'tecnico' }, { userId: 'user-a' }, repo);
    expect(accent.items).toHaveLength(1);
    const tagged = await searchNotes({ tag: '#Oficina' }, { userId: 'user-a' }, repo);
    expect(tagged.items.map((n) => n.content)).toEqual(['Llamar al técnico']);
    // A word can also match a tag.
    const byTagWord = await searchNotes({ query: 'casa' }, { userId: 'user-a' }, repo);
    expect(byTagWord.items.map((n) => n.content)).toEqual(['Wifi de casa']);
    expect(await searchNotes({}, { userId: 'user-a' }, repo)).toMatchObject({
      status: 'needs_clarification',
    });
  });
});

describe('reminders about a contact (phase 2)', () => {
  it('links the contact and shows its phone on the reminder', async () => {
    const repo = createMemoryTasksRepository();
    const res = await createReminder(
      {
        text: 'Llamar a Marta',
        when: '2026-11-09T10:00',
        contact: { id: 'c-1', name: 'Marta Pérez', phones: ['+593 99 123 4567'], emails: [] },
      },
      ctx,
      repo
    );
    expect(res).toMatchObject({
      status: 'created',
      reminder: { contact: { id: 'c-1', name: 'Marta Pérez', phone: '+593 99 123 4567' } },
    });
    expect(repo.reminders[0]).toMatchObject({ contactId: 'c-1' });
  });
});
