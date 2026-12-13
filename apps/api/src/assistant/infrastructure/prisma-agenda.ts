import type { PrismaClient } from '@chat/db';
import type { AgendaRepository, TaskListSummary, TodoRepository } from '../domain/agenda-types';

/**
 * Prisma adapters for the native agenda and to-dos. Every query filters by
 * `userId`; mutations use `updateMany` / `deleteMany` with `{ id, userId }`
 * (a foreign id is a no-op) and re-read the row scoped the same way.
 * Overrides have no userId column: they are reached only through an event
 * owned by the user.
 */

type AgendaPrisma = Pick<PrismaClient, 'event' | 'eventOverride'>;
type TodoPrisma = Pick<PrismaClient, 'task' | 'taskList' | '$transaction'>;

const DAY_MS = 86_400_000;

function isUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === 'P2002';
}

export function createPrismaAgendaRepository(prisma: AgendaPrisma): AgendaRepository {
  return {
    async createEvent(input) {
      return prisma.event.create({ data: { ...input } });
    },

    async getEvent(userId, id) {
      return prisma.event.findFirst({ where: { id, userId } });
    },

    async findEventsInRange(userId, from, to) {
      return prisma.event.findMany({
        where: {
          userId,
          status: 'confirmed',
          start: { lt: to },
          OR: [
            { rrule: { not: null } },
            { end: { gt: from } },
            // No end: all-day (1 day) or the default duration; trimmed later.
            { end: null, start: { gt: new Date(from.getTime() - DAY_MS) } },
          ],
        },
        orderBy: { start: 'asc' },
        take: 500,
      });
    },

    async updateEvent(userId, id, patch) {
      const res = await prisma.event.updateMany({ where: { id, userId }, data: patch });
      if (res.count === 0) return null;
      return prisma.event.findFirst({ where: { id, userId } });
    },

    async listOverrides(userId, eventIds) {
      if (eventIds.length === 0) return [];
      return prisma.eventOverride.findMany({
        where: { eventId: { in: [...eventIds] }, event: { userId } },
        select: { eventId: true, originalStart: true, start: true, end: true, title: true },
      });
    },

    async upsertOverride(userId, o) {
      const owned = await prisma.event.findFirst({
        where: { id: o.eventId, userId },
        select: { id: true },
      });
      if (!owned) return false;
      await prisma.eventOverride.upsert({
        where: { eventId_originalStart: { eventId: o.eventId, originalStart: o.originalStart } },
        create: {
          eventId: o.eventId,
          originalStart: o.originalStart,
          start: o.start,
          end: o.end,
          title: o.title,
        },
        update: { start: o.start, end: o.end, title: o.title },
      });
      return true;
    },

    async allEvents(userId, limit) {
      return prisma.event.findMany({
        where: { userId, status: 'confirmed' },
        orderBy: { start: 'asc' },
        take: limit,
      });
    },

    async existingExternalIds(userId, externalIds) {
      if (externalIds.length === 0) return [];
      const rows = await prisma.event.findMany({
        where: { userId, externalId: { in: [...externalIds] } },
        select: { externalId: true },
      });
      return rows.map((r) => r.externalId!).filter(Boolean);
    },
  };
}

export function createPrismaTodoRepository(prisma: TodoPrisma): TodoRepository {
  return {
    async listLists(userId) {
      const [lists, counts] = await Promise.all([
        prisma.taskList.findMany({ where: { userId }, orderBy: { createdAt: 'asc' } }),
        prisma.task.groupBy({
          by: ['listId', 'status'],
          where: { userId, listId: { not: null } },
          _count: { _all: true },
        }),
      ]);
      return lists.map((l): TaskListSummary => {
        const of = (status: string) =>
          counts.find((c) => c.listId === l.id && c.status === status)?._count._all ?? 0;
        return { ...l, pending: of('pending'), done: of('done') };
      });
    },

    async getList(userId, id) {
      return prisma.taskList.findFirst({ where: { id, userId } });
    },

    async createList(userId, name) {
      const existing = await prisma.taskList.findFirst({ where: { userId, name } });
      if (existing) return { list: existing, created: false };
      try {
        return { list: await prisma.taskList.create({ data: { userId, name } }), created: true };
      } catch (err) {
        if (!isUniqueViolation(err)) throw err;
        const raced = await prisma.taskList.findFirst({ where: { userId, name } });
        if (!raced) throw err;
        return { list: raced, created: false };
      }
    },

    async deleteList(userId, id) {
      const res = await prisma.taskList.deleteMany({ where: { id, userId } });
      return res.count > 0;
    },

    async createTasks(inputs) {
      // Sequential inside a transaction: ids and order are kept, all or nothing.
      return prisma.$transaction(inputs.map((data) => prisma.task.create({ data: { ...data } })));
    },

    async listTasks(userId, f) {
      return prisma.task.findMany({
        where: {
          userId,
          ...(f.status === 'all' ? {} : { status: f.status }),
          ...(f.listId !== undefined ? { listId: f.listId } : {}),
          ...(f.dueBefore || f.dueFrom
            ? {
                dueAt: {
                  ...(f.dueBefore ? { lt: f.dueBefore } : {}),
                  ...(f.dueFrom ? { gte: f.dueFrom } : {}),
                },
              }
            : {}),
        },
        orderBy: [{ dueAt: { sort: 'asc', nulls: 'last' } }, { createdAt: 'asc' }],
        take: f.limit,
      });
    },

    async getTasks(userId, ids) {
      if (ids.length === 0) return [];
      return prisma.task.findMany({ where: { userId, id: { in: [...ids] } } });
    },

    async updateTask(userId, id, patch) {
      const res = await prisma.task.updateMany({ where: { id, userId }, data: patch });
      if (res.count === 0) return null;
      return prisma.task.findFirst({ where: { id, userId } });
    },

    async deleteTask(userId, id) {
      const res = await prisma.task.deleteMany({ where: { id, userId } });
      return res.count > 0;
    },
  };
}
