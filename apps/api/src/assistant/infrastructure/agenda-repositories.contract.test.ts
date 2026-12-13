import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { PrismaClient } from '@chat/db';
import type { AgendaRepository, NewEvent, NewTask, TodoRepository } from '../domain/agenda-types';
import { createMemoryAgendaRepository, createMemoryTodoRepository } from '../testing/memory-agenda';
import { createPrismaAgendaRepository, createPrismaTodoRepository } from './prisma-agenda';

/**
 * One contract, two adapters: the in-memory repositories (always) and the
 * Prisma ones against a real PostgreSQL when NATIVE_ASSISTANT_TEST_DATABASE_URL
 * points at a migrated, disposable database (never the dev data). Every case
 * checks that a second user can neither see nor change the first user's rows.
 */

const A = 'contract-user-a';
const B = 'contract-user-b';
const T0 = new Date('2026-11-12T15:00:00Z');
const H = 3_600_000;

const event = (over: Partial<NewEvent> = {}): NewEvent => ({
  userId: A,
  title: 'Proveedor',
  notes: null,
  location: null,
  start: T0,
  end: new Date(T0.getTime() + H),
  allDay: false,
  timezone: 'America/Guayaquil',
  rrule: null,
  alertsMin: [10],
  conversationId: null,
  ...over,
});

const task = (over: Partial<NewTask> = {}): NewTask => ({
  userId: A,
  listId: null,
  parentId: null,
  title: 'Pan',
  notes: null,
  dueAt: null,
  dueAllDay: false,
  timezone: null,
  priority: 0,
  conversationId: null,
  ...over,
});

function contract(
  name: string,
  make: () => { agenda: AgendaRepository; todo: TodoRepository },
  reset?: () => Promise<void>
) {
  describe(`agenda/todo repositories: ${name}`, () => {
    if (reset) beforeEach(reset);
    it('events: create, range query, update, overrides — all scoped by user', async () => {
      const { agenda } = make();
      const one = await agenda.createEvent(event());
      const weekly = await agenda.createEvent(
        event({
          title: 'Equipo',
          start: new Date(T0.getTime() - 30 * 24 * H),
          rrule: 'FREQ=WEEKLY',
        })
      );
      await agenda.createEvent(event({ userId: B, title: 'De otro' }));

      const inRange = await agenda.findEventsInRange(
        A,
        new Date(T0.getTime() - H),
        new Date(T0.getTime() + 2 * H)
      );
      expect(inRange.map((e) => e.title).sort()).toEqual(['Equipo', 'Proveedor']);
      const later = await agenda.findEventsInRange(
        A,
        new Date(T0.getTime() + 5 * H),
        new Date(T0.getTime() + 6 * H)
      );
      expect(later.map((e) => e.title)).toEqual(['Equipo']);

      expect(await agenda.getEvent(B, one.id)).toBeNull();
      expect(await agenda.updateEvent(B, one.id, { title: 'robado' })).toBeNull();
      expect((await agenda.getEvent(A, one.id))?.title).toBe('Proveedor');
      const moved = await agenda.updateEvent(A, one.id, { title: 'Proveedor 2', exdates: [T0] });
      expect(moved).toMatchObject({ title: 'Proveedor 2' });
      expect(moved?.exdates.map((d) => d.getTime())).toEqual([T0.getTime()]);

      const o = {
        eventId: weekly.id,
        originalStart: weekly.start,
        start: T0,
        end: null,
        title: 'Movida',
      };
      expect(await agenda.upsertOverride(B, o)).toBe(false);
      expect(await agenda.upsertOverride(A, o)).toBe(true);
      expect(await agenda.upsertOverride(A, { ...o, title: 'Movida 2' })).toBe(true);
      expect(await agenda.listOverrides(B, [weekly.id])).toEqual([]);
      const mine = await agenda.listOverrides(A, [weekly.id]);
      expect(mine).toHaveLength(1);
      expect(mine[0]).toMatchObject({ title: 'Movida 2' });

      await agenda.updateEvent(A, weekly.id, { status: 'cancelled' });
      const after = await agenda.findEventsInRange(
        A,
        new Date(T0.getTime() + 5 * H),
        new Date(T0.getTime() + 6 * H)
      );
      expect(after).toEqual([]);
    });

    it('lists: idempotent by name, counts, delete only own', async () => {
      const { todo } = make();
      const first = await todo.createList(A, 'Compras');
      const again = await todo.createList(A, 'Compras');
      expect(first.created).toBe(true);
      expect(again).toMatchObject({ created: false, list: { id: first.list.id } });
      const other = await todo.createList(B, 'Compras');
      expect(other.created).toBe(true);
      expect(other.list.id).not.toBe(first.list.id);

      await todo.createTasks([
        task({ listId: first.list.id }),
        task({ listId: first.list.id, title: 'Leche' }),
      ]);
      const [t1] = await todo.listTasks(A, { status: 'pending', listId: first.list.id, limit: 10 });
      await todo.updateTask(A, t1!.id, { status: 'done', completedAt: T0 });
      const lists = await todo.listLists(A);
      expect(lists).toEqual([expect.objectContaining({ name: 'Compras', pending: 1, done: 1 })]);
      expect(await todo.listLists(B)).toEqual([expect.objectContaining({ pending: 0, done: 0 })]);

      expect(await todo.getList(B, first.list.id)).toBeNull();
      expect(await todo.deleteList(B, first.list.id)).toBe(false);
      expect(await todo.deleteList(A, first.list.id)).toBe(true);
      expect(await todo.listTasks(A, { status: 'all', limit: 10 })).toEqual([]);
    });

    it('tasks: create in order, filter by due window, update/delete only own', async () => {
      const { todo } = make();
      const rows = await todo.createTasks([
        task({ title: 'Sin fecha' }),
        task({ title: 'Mañana', dueAt: new Date(T0.getTime() + 24 * H) }),
        task({ title: 'Hoy', dueAt: T0 }),
      ]);
      expect(rows.map((r) => r.title)).toEqual(['Sin fecha', 'Mañana', 'Hoy']);
      await todo.createTasks([task({ userId: B, title: 'Ajena', dueAt: T0 })]);

      const all = await todo.listTasks(A, { status: 'pending', limit: 10 });
      expect(all.map((t) => t.title)).toEqual(['Hoy', 'Mañana', 'Sin fecha']);
      const today = await todo.listTasks(A, {
        status: 'pending',
        dueFrom: new Date(T0.getTime() - H),
        dueBefore: new Date(T0.getTime() + H),
        limit: 10,
      });
      expect(today.map((t) => t.title)).toEqual(['Hoy']);

      const ajena = (await todo.listTasks(B, { status: 'all', limit: 10 }))[0]!;
      expect(await todo.getTasks(A, [ajena.id, rows[0]!.id])).toHaveLength(1);
      expect(await todo.updateTask(A, ajena.id, { title: 'x' })).toBeNull();
      expect(await todo.deleteTask(A, ajena.id)).toBe(false);
      expect(await todo.deleteTask(A, rows[0]!.id)).toBe(true);
    });
  });
}

contract('memory', () => ({
  agenda: createMemoryAgendaRepository(),
  todo: createMemoryTodoRepository(),
}));

const DB_URL = process.env.NATIVE_ASSISTANT_TEST_DATABASE_URL;
if (DB_URL) {
  const prisma = new PrismaClient({ datasources: { db: { url: DB_URL } } });
  const reset = async () => {
    await prisma.user.deleteMany({ where: { id: { in: [A, B] } } });
    await prisma.user.createMany({
      data: [
        { id: A, email: `${A}@test.local` },
        { id: B, email: `${B}@test.local` },
      ],
    });
  };
  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: { in: [A, B] } } });
    await prisma.$disconnect();
  });
  // Each case starts from two fresh users (their rows cascade on delete).
  contract(
    'prisma (PostgreSQL)',
    () => ({
      agenda: createPrismaAgendaRepository(prisma),
      todo: createPrismaTodoRepository(prisma),
    }),
    reset
  );
} else {
  describe.skip('agenda/todo repositories: prisma (set NATIVE_ASSISTANT_TEST_DATABASE_URL)', () => {
    it('skipped', () => undefined);
  });
}
