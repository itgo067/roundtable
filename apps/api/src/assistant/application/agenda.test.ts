import { beforeEach, describe, expect, it } from 'vitest';
import { cancelEvent, createEvent, findFreeSlots, listAgenda, updateEvent } from './agenda';
import { addTasks } from './todo';
import { createReminder } from './tasks';
import { createMemoryAgendaRepository, createMemoryTodoRepository } from '../testing/memory-agenda';
import { createMemoryTasksRepository } from '../testing/memory-repository';
import { createMemoryContactsRepository } from '../testing/memory-contacts';
import { upsertContact } from './contacts';

const tz = 'America/Guayaquil';
// Sunday 2026-11-08 10:00 local.
const NOW = new Date('2026-11-08T15:00:00Z');
const A = { userId: 'user-a', timezone: tz, now: NOW, conversationId: 'conv-1' };
const B = { ...A, userId: 'user-b', conversationId: null };

let agenda: ReturnType<typeof createMemoryAgendaRepository>;
let todo: ReturnType<typeof createMemoryTodoRepository>;
let reminders: ReturnType<typeof createMemoryTasksRepository>;
const deps = () => ({ agenda, todo, reminders });

beforeEach(() => {
  agenda = createMemoryAgendaRepository();
  todo = createMemoryTodoRepository();
  reminders = createMemoryTasksRepository();
});

describe('createEvent', () => {
  it('creates a timed event in the user timezone («el jueves a las 10 por una hora»)', async () => {
    const res = await createEvent(
      { title: 'Reunión con el proveedor', start: '2026-11-12T10:00', durationMinutes: 60 },
      A,
      agenda
    );
    expect(res.status).toBe('created');
    if (res.status !== 'created') return;
    expect(res.event).toMatchObject({
      title: 'Reunión con el proveedor',
      start: '2026-11-12T15:00:00.000Z',
      end: '2026-11-12T16:00:00.000Z',
      startLocal: '2026-11-12 10:00',
      endLocal: '2026-11-12 11:00',
      day: '2026-11-12',
      allDay: false,
      recurring: false,
      repeat: null,
      alertsMin: [10],
    });
    expect(agenda.events[0]).toMatchObject({ userId: 'user-a', conversationId: 'conv-1' });
  });

  it('asks instead of assuming when the time is missing', async () => {
    for (const start of ['2026-11-13', 'viernes', 'mañana']) {
      const res = await createEvent({ title: 'Dentista', start }, A, agenda);
      expect(res.status).toBe('needs_clarification');
    }
    expect(agenda.events).toHaveLength(0);
  });

  it('creates all-day events from a date', async () => {
    const res = await createEvent(
      { title: 'Feriado', start: '2026-11-13', allDay: true },
      A,
      agenda
    );
    expect(res).toMatchObject({
      status: 'created',
      event: { allDay: true, day: '2026-11-13', start: '2026-11-13T05:00:00.000Z', alertsMin: [] },
    });
  });

  it('rejects past one-off times and empty titles', async () => {
    expect((await createEvent({ title: 'x', start: '2026-11-07T10:00' }, A, agenda)).status).toBe(
      'needs_clarification'
    );
    expect((await createEvent({ title: ' ', start: '2026-11-12T10:00' }, A, agenda)).status).toBe(
      'needs_clarification'
    );
  });

  it('reports a conflict instead of creating, and creates when the user keeps both', async () => {
    await createEvent(
      { title: 'Proveedor', start: '2026-11-12T10:00', durationMinutes: 60 },
      A,
      agenda
    );
    const res = await createEvent({ title: 'Dentista', start: '2026-11-12T10:30' }, A, agenda);
    expect(res).toMatchObject({
      status: 'conflict',
      conflicts: [expect.objectContaining({ title: 'Proveedor', startLocal: '2026-11-12 10:00' })],
    });
    expect(agenda.events).toHaveLength(1);
    const kept = await createEvent(
      { title: 'Dentista', start: '2026-11-12T10:30', allowConflict: true },
      A,
      agenda
    );
    expect(kept.status).toBe('created');
    // Another user's agenda never conflicts.
    const other = await createEvent({ title: 'Otro', start: '2026-11-12T10:30' }, B, agenda);
    expect(other.status).toBe('created');
  });

  it('creates one recurring event («todos los lunes a las 9») that every future Monday lists', async () => {
    const res = await createEvent(
      {
        title: 'Reunión de equipo',
        start: '2026-11-09T09:00',
        repeat: { freq: 'weekly', byDay: ['MO'] },
      },
      A,
      agenda
    );
    expect(res).toMatchObject({
      status: 'created',
      event: { recurring: true, repeat: { freq: 'weekly', interval: 1, byDay: ['MO'] } },
    });
    expect(agenda.events).toHaveLength(1);
    for (const day of ['2026-11-16', '2027-03-15', '2027-11-08']) {
      const list = await listAgenda({ from: day }, A, deps());
      expect(list.days[0]?.events.map((e) => e.title)).toEqual(['Reunión de equipo']);
      expect(list.days[0]?.events[0]?.startLocal).toBe(`${day} 09:00`);
    }
    // Not on a Tuesday.
    expect((await listAgenda({ from: '2026-11-17' }, A, deps())).days).toEqual([]);
  });

  it('starts a weekly series on the first matching day', async () => {
    // Sunday start, but «todos los lunes»: the first occurrence is Monday.
    const res = await createEvent(
      { title: 'Equipo', start: '2026-11-08T21:00', repeat: { freq: 'weekly', byDay: ['MO'] } },
      A,
      agenda
    );
    expect(res).toMatchObject({ status: 'created', event: { startLocal: '2026-11-09 21:00' } });
  });

  it('rejects an invalid repeat', async () => {
    const res = await createEvent(
      { title: 'x', start: '2026-11-09T09:00', repeat: { freq: 'hourly' } },
      A,
      agenda
    );
    expect(res.status).toBe('needs_clarification');
  });

  it('never links an incognito event to a conversation', async () => {
    await createEvent(
      { title: 'Privado', start: '2026-11-12T08:00' },
      { ...A, conversationId: undefined },
      agenda
    );
    expect(agenda.events[0]?.conversationId).toBeNull();
  });
});

describe('cancelEvent / updateEvent', () => {
  async function weekly() {
    const res = await createEvent(
      {
        title: 'Equipo',
        start: '2026-11-09T09:00',
        durationMinutes: 60,
        repeat: { freq: 'weekly', byDay: ['MO'] },
      },
      A,
      agenda
    );
    if (res.status !== 'created') throw new Error('not created');
    return res.event.id;
  }

  it('cancels only one occurrence («cancela la reunión de este lunes»)', async () => {
    const id = await weekly();
    const res = await cancelEvent({ id, scope: 'one', occurrence: '2026-11-16' }, A, agenda);
    expect(res).toMatchObject({
      status: 'cancelled',
      scope: 'one',
      occurrenceLocal: '2026-11-16 09:00',
    });
    expect((await listAgenda({ from: '2026-11-16' }, A, deps())).days).toEqual([]);
    expect((await listAgenda({ from: '2026-11-23' }, A, deps())).days[0]?.events).toHaveLength(1);
  });

  it('asks which occurrence when scope one has none, and says when the day has none', async () => {
    const id = await weekly();
    expect((await cancelEvent({ id, scope: 'one' }, A, agenda)).status).toBe('needs_clarification');
    expect(
      (await cancelEvent({ id, scope: 'one', occurrence: '2026-11-17' }, A, agenda)).status
    ).toBe('not_found');
  });

  it('cancels a whole series', async () => {
    const id = await weekly();
    expect(await cancelEvent({ id, scope: 'series' }, A, agenda)).toMatchObject({
      status: 'cancelled',
      scope: 'series',
    });
    expect((await listAgenda({ from: '2026-11-16' }, A, deps())).days).toEqual([]);
  });

  it("never touches another user's event", async () => {
    const id = await weekly();
    expect((await cancelEvent({ id, scope: 'series' }, B, agenda)).status).toBe('not_found');
    expect((await updateEvent({ id, scope: 'series', title: 'x' }, B, agenda)).status).toBe(
      'not_found'
    );
    expect((await listAgenda({ from: '2026-11-16' }, B, deps())).days).toEqual([]);
    expect(agenda.events[0]?.status).toBe('confirmed');
  });

  it('moves one occurrence and keeps the rest of the series', async () => {
    const id = await weekly();
    const res = await updateEvent(
      { id, scope: 'one', occurrence: '2026-11-16', start: '2026-11-17T11:00' },
      A,
      agenda
    );
    expect(res).toMatchObject({
      status: 'updated',
      event: { startLocal: '2026-11-17 11:00', moved: true },
    });
    expect((await listAgenda({ from: '2026-11-16' }, A, deps())).days).toEqual([]);
    expect((await listAgenda({ from: '2026-11-17' }, A, deps())).days[0]?.events[0]).toMatchObject({
      title: 'Equipo',
      endLocal: '2026-11-17 12:00',
    });
    expect((await listAgenda({ from: '2026-11-23' }, A, deps())).days[0]?.events).toHaveLength(1);
  });

  it('updates a series (title, time) and a one-off event', async () => {
    const id = await weekly();
    const res = await updateEvent(
      { id, scope: 'series', title: 'Equipo B', start: '2026-11-09T10:00' },
      A,
      agenda
    );
    expect(res).toMatchObject({
      status: 'updated',
      event: { title: 'Equipo B', startLocal: '2026-11-09 10:00' },
    });
    expect(
      (await listAgenda({ from: '2026-11-30' }, A, deps())).days[0]?.events[0]?.startLocal
    ).toBe('2026-11-30 10:00');
    const one = await createEvent({ title: 'Dentista', start: '2026-11-13T15:00' }, A, agenda);
    if (one.status !== 'created') throw new Error();
    const moved = await updateEvent(
      { id: one.event.id, scope: 'one', start: '2026-11-13T16:00', location: 'Centro' },
      A,
      agenda
    );
    expect(moved).toMatchObject({
      status: 'updated',
      event: { startLocal: '2026-11-13 16:00', location: 'Centro' },
    });
  });
});

describe('listAgenda', () => {
  it('answers «¿qué tengo?» in one call: events, tasks due, reminders and overdue, by day', async () => {
    await createEvent(
      { title: 'Proveedor', start: '2026-11-09T10:00', durationMinutes: 60 },
      A,
      agenda
    );
    await addTasks({ items: [{ title: 'Enviar factura', due: '2026-11-09' }] }, A, todo);
    await addTasks({ items: [{ title: 'Vencida', due: '2026-11-05' }] }, A, todo);
    await createReminder(
      { text: 'Llamar a Ana', when: '2026-11-09T16:00' },
      { ...A, deliveryEnabled: true },
      reminders
    );
    await createEvent({ title: 'Ajeno', start: '2026-11-09T10:00' }, B, agenda);

    const res = await listAgenda({ from: '2026-11-08', to: '2026-11-10' }, A, deps());
    expect(res.from).toBe('2026-11-08');
    expect(res.to).toBe('2026-11-10');
    expect(res.overdueTasks.map((t) => t.title)).toEqual(['Vencida']);
    expect(res.days).toHaveLength(1);
    expect(res.days[0]).toMatchObject({
      day: '2026-11-09',
      events: [expect.objectContaining({ title: 'Proveedor' })],
      tasks: [expect.objectContaining({ title: 'Enviar factura' })],
      reminders: [
        expect.objectContaining({ text: 'Llamar a Ana', dueAtLocal: '2026-11-09 16:00' }),
      ],
    });
  });

  it('defaults to today, expands recurring reminders and caps the range', async () => {
    await createReminder(
      { text: 'Pastilla', when: '2026-11-08T20:00', repeat: { freq: 'daily' } },
      { ...A, deliveryEnabled: true },
      reminders
    );
    const today = await listAgenda({}, A, deps());
    expect(today.from).toBe('2026-11-08');
    expect(today.days[0]?.reminders.map((r) => r.dueAtLocal)).toEqual(['2026-11-08 20:00']);
    const week = await listAgenda({ from: '2026-11-08', to: '2026-11-14' }, A, deps());
    expect(week.days).toHaveLength(7);
    const long = await listAgenda({ from: '2026-11-08', to: '2027-11-08' }, A, deps());
    expect(long.to).toBe('2027-01-08');
    expect((await listAgenda({ from: 'el lunes' }, A, deps())).status).toBe('needs_clarification');
  });
});

describe('listAgenda: birthdays (phase 2)', () => {
  it('shows contacts’ birthdays on their day, with the age, own contacts only', async () => {
    const contacts = createMemoryContactsRepository();
    await upsertContact(
      { name: 'Marta Pérez', birthday: '1990-11-12', phones: ['099'] },
      A,
      contacts
    );
    await upsertContact({ name: 'Ana', birthday: '--11-14' }, A, contacts);
    await upsertContact({ name: 'Ajena', birthday: '1990-11-12' }, B, contacts);
    const res = await listAgenda({ from: '2026-11-09', to: '2026-11-15' }, A, {
      ...deps(),
      contacts,
    });
    if (res.status !== 'ok') throw new Error(res.status);
    expect(res.days.map((d) => [d.day, d.birthdays.map((b) => b.name)])).toEqual([
      ['2026-11-12', ['Marta Pérez']],
      ['2026-11-14', ['Ana']],
    ]);
    expect(res.days[0]!.birthdays[0]).toMatchObject({ turns: 36, phone: '099' });
    expect(res.days[1]!.events).toEqual([]);
    // Without a contacts repository (older callers) there are simply none.
    const plain = await listAgenda({ from: '2026-11-12' }, A, deps());
    expect(plain.status === 'ok' && plain.days).toEqual([]);
  });
});

describe('findFreeSlots', () => {
  it('answers «¿cuándo tengo una hora libre el jueves?» from native events', async () => {
    await createEvent(
      { title: 'A', start: '2026-11-12T09:00', end: '2026-11-12T12:00' },
      A,
      agenda
    );
    await createEvent({ title: 'B', start: '2026-11-12T14:00', durationMinutes: 60 }, A, agenda);
    await createEvent(
      { title: 'Ajeno', start: '2026-11-12T08:00', end: '2026-11-12T18:00' },
      B,
      agenda
    );
    const res = await findFreeSlots({ day: '2026-11-12', minMinutes: 60 }, A, agenda);
    expect(res).toMatchObject({
      status: 'ok',
      workHours: '08:00-18:00',
      days: [
        {
          day: '2026-11-12',
          slots: [
            { from: '08:00', to: '09:00', minutes: 60 },
            { from: '12:00', to: '14:00', minutes: 120 },
            { from: '15:00', to: '18:00', minutes: 180 },
          ],
        },
      ],
    });
  });
});
