import { beforeEach, describe, expect, it } from 'vitest';
import { createMemoryAgendaRepository, createMemoryTodoRepository } from '../testing/memory-agenda';
import { createMemoryContactsRepository } from '../testing/memory-contacts';
import { createMemoryTasksRepository } from '../testing/memory-repository';
import { createEvent, cancelEvent, listAgenda, updateEvent } from './agenda';
import { upsertContact } from './contacts';
import { exportData, importData, type DataDeps } from './data-transfer';
import { createNote } from './tasks';
import { addTasks, completeTasks } from './todo';

const tz = 'Europe/Madrid';
const NOW = new Date('2026-11-09T09:00:00Z');
const A = { userId: 'user-a', timezone: tz, now: NOW, conversationId: null, locale: 'es' };
const B = { ...A, userId: 'user-b' };

let deps: DataDeps;
beforeEach(() => {
  deps = {
    agenda: createMemoryAgendaRepository(),
    todo: createMemoryTodoRepository(),
    notes: createMemoryTasksRepository(),
    contacts: createMemoryContactsRepository(),
  };
});

describe('export', () => {
  it('«leave with your data»: the agenda as a valid .ics with recurrence and exceptions', async () => {
    const made = await createEvent(
      {
        title: 'Equipo',
        start: '2026-11-16T09:00',
        durationMinutes: 60,
        repeat: { freq: 'weekly', byDay: ['MO'] },
      },
      A,
      deps.agenda
    );
    if (made.status !== 'created') throw new Error(made.status);
    await cancelEvent(
      { id: made.event.id, scope: 'one', occurrence: '2026-11-23' },
      A,
      deps.agenda
    );
    await updateEvent(
      { id: made.event.id, scope: 'one', occurrence: '2026-11-30', start: '2026-11-30T10:00' },
      A,
      deps.agenda
    );
    await createEvent({ title: 'Ajeno', start: '2026-11-17T09:00' }, B, deps.agenda);

    const file = await exportData('agenda', 'ics', A, deps);
    expect(file.filename).toBe('agenda.ics');
    expect(file.contentType).toBe('text/calendar; charset=utf-8');
    expect(file.body).toContain('BEGIN:VCALENDAR');
    expect(file.body).toContain('RRULE:FREQ=WEEKLY;BYDAY=MO');
    expect(file.body).toMatch(/EXDATE;TZID=Europe\/Madrid:20261123T090000/);
    expect(file.body).toMatch(/RECURRENCE-ID;TZID=Europe\/Madrid:20261130T090000/);
    expect(file.body).not.toContain('Ajeno');
  });

  it('contacts as .vcf, tasks and notes as Markdown or CSV — own data only', async () => {
    await upsertContact(
      { name: 'Marta Pérez', phones: ['+34 600'], birthday: '--03-15' },
      A,
      deps.contacts
    );
    await upsertContact({ name: 'Ajena' }, B, deps.contacts);
    await addTasks(
      { items: [{ title: 'Pan' }, { title: 'Leche', due: '2026-11-12' }], list: 'Compras' },
      A,
      deps.todo
    );
    const done = await addTasks({ items: [{ title: 'Llamar' }] }, A, deps.todo);
    if (done.status === 'created') await completeTasks({ ids: [done.tasks[0]!.id] }, A, deps.todo);
    await createNote(
      { content: 'Wifi: 1234', tags: ['casa'] },
      { ...A, deliveryEnabled: true },
      deps.notes
    );

    const vcf = await exportData('contacts', 'vcf', A, deps);
    expect(vcf.body).toContain('FN:Marta Pérez');
    expect(vcf.body).not.toContain('Ajena');
    const md = await exportData('tasks', 'md', A, deps);
    expect(md.body).toContain('## Compras');
    expect(md.body).toContain('- [ ] Leche · 2026-11-12');
    expect(md.body).toContain('- [x] Llamar');
    const csv = await exportData('tasks', 'csv', A, deps);
    expect(csv.filename).toBe('tareas.csv');
    expect(csv.body).toContain('Compras,Pan');
    const notes = await exportData('notes', 'md', A, deps);
    expect(notes.body).toContain('#casa');
    expect(notes.body).toContain('Wifi: 1234');
    expect((await exportData('notes', 'csv', A, deps)).filename).toBe('notas.csv');
  });
});

describe('import', () => {
  it('round-trips the agenda; importing the same file twice does not duplicate', async () => {
    await createEvent(
      {
        title: 'Equipo',
        start: '2026-11-16T09:00',
        durationMinutes: 60,
        repeat: { freq: 'weekly' },
      },
      A,
      deps.agenda
    );
    const file = await exportData('agenda', 'ics', A, deps);
    const res = await importData('agenda', file.body, B, deps);
    expect(res).toMatchObject({ status: 'imported', imported: 1, skipped: 0 });
    const again = await importData('agenda', file.body, B, deps);
    expect(again).toMatchObject({ imported: 0, skipped: 1 });
    const week = await listAgenda({ from: '2026-11-23', to: '2026-11-23' }, B, {
      agenda: deps.agenda,
      todo: deps.todo,
      reminders: deps.notes,
    });
    expect(week.status === 'ok' && week.days[0]?.events[0]).toMatchObject({
      title: 'Equipo',
      startLocal: '2026-11-23 09:00',
    });
  });

  it('imports contacts (skipping names already there), tasks into their lists, notes with tags', async () => {
    await upsertContact({ name: 'Marta Pérez' }, A, deps.contacts);
    const vcf = [
      'BEGIN:VCARD',
      'VERSION:3.0',
      'FN:Marta Pérez',
      'END:VCARD',
      'BEGIN:VCARD',
      'VERSION:3.0',
      'FN:Luis Andrade',
      'TEL:+34 600 000 000',
      'BDAY:1985-01-02',
      'END:VCARD',
    ].join('\r\n');
    expect(await importData('contacts', vcf, A, deps)).toMatchObject({ imported: 1, skipped: 1 });
    expect((await deps.contacts.list('user-a', 10)).map((c) => c.name)).toEqual([
      'Luis Andrade',
      'Marta Pérez',
    ]);

    const md = '# Tareas\n\n## Compras\n- [ ] Pan\n- [x] Leche · 2026-11-12\n';
    expect(await importData('tasks', md, A, deps, 'md')).toMatchObject({ imported: 2 });
    const lists = await deps.todo.listLists('user-a');
    expect(lists).toEqual([expect.objectContaining({ name: 'Compras', pending: 1, done: 1 })]);
    // Same list name, any case: reused, not duplicated.
    await importData('tasks', 'list,title\ncompras,Café\n', A, deps, 'csv');
    expect((await deps.todo.listLists('user-a')).map((l) => l.name)).toEqual(['Compras']);

    const notes = 'created,tags,content\n2026-11-01 10:00,casa wifi,Clave 1234\n';
    expect(await importData('notes', notes, A, deps, 'csv')).toMatchObject({ imported: 1 });
    expect((await deps.notes.listNotes('user-a', { limit: 5 }))[0]).toMatchObject({
      content: 'Clave 1234',
      tags: ['casa', 'wifi'],
    });
    expect(await deps.notes.listNotes('user-b', { limit: 5 })).toEqual([]);
  });

  it('says what it could not read instead of failing silently', async () => {
    expect(await importData('agenda', 'not a calendar', A, deps)).toMatchObject({
      status: 'empty',
      imported: 0,
    });
    expect(await importData('tasks', 'foo,bar\n1,2\n', A, deps, 'csv')).toMatchObject({
      status: 'empty',
      warnings: [expect.any(String)],
    });
  });
});
