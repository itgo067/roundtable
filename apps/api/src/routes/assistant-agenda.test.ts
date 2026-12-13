import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

process.env.JWT_SECRET = 'test-jwt-secret-at-least-32-chars-long';

const tokenFor = (userId: string) => ({
  Authorization: `Bearer ${jwt.sign({ userId }, process.env.JWT_SECRET!)}`,
});
const A = tokenFor('user-a');
const B = tokenFor('user-b');

const stores = vi.hoisted(() => ({ current: null as null | Record<string, unknown> }));

const mockPrisma = vi.hoisted(() => ({
  user: { findUnique: vi.fn().mockResolvedValue({ timezone: 'America/Guayaquil' }) },
}));
vi.mock('../lib/db', () => ({ prisma: mockPrisma }));
vi.mock('../assistant/infrastructure/prisma-agenda', () => ({
  createPrismaAgendaRepository: () => stores.current!.agenda,
  createPrismaTodoRepository: () => stores.current!.todo,
}));
vi.mock('../assistant/infrastructure/prisma-repositories', () => ({
  createPrismaTasksRepository: () => stores.current!.reminders,
  createPrismaNotificationsRepository: () => ({}),
}));
vi.mock('../assistant/infrastructure/prisma-contacts', () => ({
  createPrismaContactsRepository: () => stores.current!.contacts,
}));

const { createMemoryAgendaRepository, createMemoryTodoRepository } =
  await import('../assistant/testing/memory-agenda');
const { createMemoryTasksRepository } = await import('../assistant/testing/memory-repository');
const { createMemoryContactsRepository } = await import('../assistant/testing/memory-contacts');
const { default: assistantRoutes } = await import('./assistant');

const app = express();
app.use(express.json());
app.use('/assistant', assistantRoutes);

const TZ = '?tz=America/Guayaquil';

beforeEach(() => {
  stores.current = {
    agenda: createMemoryAgendaRepository(),
    todo: createMemoryTodoRepository(),
    reminders: createMemoryTasksRepository(),
    contacts: createMemoryContactsRepository(),
  };
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-08T15:00:00Z'));
});

describe('agenda REST', () => {
  it('requires authentication', async () => {
    expect((await request(app).get('/assistant/agenda')).status).toBe(401);
    expect((await request(app).post('/assistant/events').send({})).status).toBe(401);
  });

  it('creates an event, lists it in its day, and keeps it from other users', async () => {
    const created = await request(app)
      .post(`/assistant/events${TZ}`)
      .set(A)
      .send({ title: 'Proveedor', start: '2026-11-12T10:00', durationMinutes: 60 });
    expect(created.status).toBe(201);
    expect(created.body.event).toMatchObject({ startLocal: '2026-11-12 10:00' });

    const mine = await request(app)
      .get(`/assistant/agenda${TZ}&from=2026-11-09&to=2026-11-15`)
      .set(A);
    expect(mine.status).toBe(200);
    expect(mine.body.days).toEqual([
      expect.objectContaining({
        day: '2026-11-12',
        events: [expect.objectContaining({ title: 'Proveedor' })],
      }),
    ]);
    const theirs = await request(app)
      .get(`/assistant/agenda${TZ}&from=2026-11-09&to=2026-11-15`)
      .set(B);
    expect(theirs.body.days).toEqual([]);
    const id = created.body.event.id;
    expect(
      (await request(app).post(`/assistant/events/${id}/cancel`).set(B).send({ scope: 'one' }))
        .status
    ).toBe(404);
    expect(
      (await request(app).patch(`/assistant/events/${id}`).set(B).send({ title: 'x' })).status
    ).toBe(404);
  });

  it('validates input and answers 409 on a conflict, 422 when a detail is missing', async () => {
    expect((await request(app).post('/assistant/events').set(A).send({ title: 'x' })).status).toBe(
      400
    );
    expect(
      (
        await request(app)
          .post('/assistant/events')
          .set(A)
          .send({ title: 'x', start: '2026-11-12', alertsMin: 'no' })
      ).status
    ).toBe(400);
    await request(app)
      .post(`/assistant/events${TZ}`)
      .set(A)
      .send({ title: 'A', start: '2026-11-12T10:00' });
    const clash = await request(app)
      .post(`/assistant/events${TZ}`)
      .set(A)
      .send({ title: 'B', start: '2026-11-12T10:30' });
    expect(clash.status).toBe(409);
    expect(clash.body.conflicts).toHaveLength(1);
    const missing = await request(app)
      .post(`/assistant/events${TZ}`)
      .set(A)
      .send({ title: 'C', start: '2026-11-13' });
    expect(missing.status).toBe(422);
    expect((await request(app).get('/assistant/agenda?from=lunes').set(A)).status).toBe(422);
  });

  it('moves and cancels one occurrence or the whole series', async () => {
    const created = await request(app)
      .post(`/assistant/events${TZ}`)
      .set(A)
      .send({
        title: 'Equipo',
        start: '2026-11-09T09:00',
        repeat: { freq: 'weekly', byDay: ['MO'] },
      });
    const id = created.body.event.id;
    const moved = await request(app)
      .patch(`/assistant/events/${id}${TZ}`)
      .set(A)
      .send({ scope: 'one', occurrence: '2026-11-16', start: '2026-11-16T11:00' });
    expect(moved.status).toBe(200);
    expect(moved.body.event).toMatchObject({ startLocal: '2026-11-16 11:00', moved: true });
    const one = await request(app)
      .post(`/assistant/events/${id}/cancel${TZ}`)
      .set(A)
      .send({ scope: 'one', occurrence: '2026-11-23' });
    expect(one.body).toMatchObject({ status: 'cancelled', scope: 'one' });
    const all = await request(app)
      .post(`/assistant/events/${id}/cancel${TZ}`)
      .set(A)
      .send({ scope: 'series' });
    expect(all.body).toMatchObject({ status: 'cancelled', scope: 'series' });
    const after = await request(app).get(`/assistant/agenda${TZ}&from=2026-11-30`).set(A);
    expect(after.body.days).toEqual([]);
  });
});

describe('tasks and lists REST', () => {
  it('adds to a list by name, lists, completes, edits and deletes', async () => {
    const added = await request(app)
      .post(`/assistant/tasks${TZ}`)
      .set(A)
      .send({ items: [{ title: 'pan' }, { title: 'leche' }], list: 'compras' });
    expect(added.status).toBe(201);
    expect(added.body.list).toMatchObject({ name: 'Compras', created: true });

    const lists = await request(app).get('/assistant/lists').set(A);
    expect(lists.body.lists).toEqual([expect.objectContaining({ name: 'Compras', pending: 2 })]);
    expect((await request(app).get('/assistant/lists').set(B)).body.lists).toEqual([]);

    const listId = lists.body.lists[0].id;
    const tasks = await request(app).get(`/assistant/tasks${TZ}&listId=${listId}`).set(A);
    expect(tasks.body.items.map((t: { title: string }) => t.title)).toEqual(['Pan', 'Leche']);
    const [pan, leche] = tasks.body.items;

    const done = await request(app)
      .patch(`/assistant/tasks/${pan.id}${TZ}`)
      .set(A)
      .send({ done: true });
    expect(done.body.task).toMatchObject({ status: 'done' });
    const edited = await request(app)
      .patch(`/assistant/tasks/${leche.id}${TZ}`)
      .set(A)
      .send({ title: 'Leche de avena', due: '2026-11-10' });
    expect(edited.body.task).toMatchObject({ title: 'Leche de avena', dueLocal: '2026-11-10' });
    expect(
      (await request(app).patch(`/assistant/tasks/${leche.id}`).set(B).send({ done: true })).status
    ).toBe(404);
    expect((await request(app).delete(`/assistant/tasks/${leche.id}`).set(B)).status).toBe(404);
    expect((await request(app).delete(`/assistant/tasks/${leche.id}`).set(A)).status).toBe(204);

    const all = await request(app).get(`/assistant/tasks${TZ}&status=all`).set(A);
    expect(all.body.items).toHaveLength(1);
  });

  it('creates and deletes lists (own only), asks on ambiguous names', async () => {
    const made = await request(app).post('/assistant/lists').set(A).send({ name: 'Compras casa' });
    expect(made.status).toBe(201);
    await request(app).post('/assistant/lists').set(A).send({ name: 'Compras oficina' });
    const ambiguous = await request(app)
      .post(`/assistant/tasks${TZ}`)
      .set(A)
      .send({ items: [{ title: 'Café' }], list: 'compras' });
    expect(ambiguous.status).toBe(422);
    expect(ambiguous.body.options).toEqual(['Compras casa', 'Compras oficina']);
    expect((await request(app).delete(`/assistant/lists/${made.body.list.id}`).set(B)).status).toBe(
      404
    );
    expect((await request(app).delete(`/assistant/lists/${made.body.list.id}`).set(A)).status).toBe(
      204
    );
    expect((await request(app).post('/assistant/lists').set(A).send({ name: '' })).status).toBe(
      400
    );
  });
});

describe('reminder snooze and done REST', () => {
  it('snoozes and marks done, only own', async () => {
    const reminders = stores.current!.reminders as ReturnType<typeof createMemoryTasksRepository>;
    const r = await reminders.createReminder({
      userId: 'user-a',
      text: 'Agua',
      dueAt: new Date('2026-11-08T14:00:00Z'),
      timezone: 'America/Guayaquil',
      conversationId: null,
    });
    r.status = 'delivered';
    expect(
      (await request(app).post(`/assistant/reminders/${r.id}/snooze`).set(B).send({ minutes: 10 }))
        .status
    ).toBe(404);
    const snoozed = await request(app)
      .post(`/assistant/reminders/${r.id}/snooze${TZ}`)
      .set(A)
      .send({ minutes: 10 });
    expect(snoozed.body).toMatchObject({ status: 'snoozed', until: '2026-11-08T15:10:00.000Z' });
    expect(
      (await request(app).post(`/assistant/reminders/${r.id}/snooze`).set(A).send({ minutes: 0 }))
        .status
    ).toBe(400);
    const done = await request(app).post(`/assistant/reminders/${r.id}/done`).set(A).send({});
    expect(done.body).toMatchObject({ status: 'done' });
    expect(reminders.reminders[0]).toMatchObject({ status: 'delivered', snoozedUntil: null });
  });
});
