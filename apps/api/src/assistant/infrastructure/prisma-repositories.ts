import type { PrismaClient } from '@chat/db';
import type { NotificationKind, NotificationsRepository, TasksRepository } from '../domain/types';

/**
 * Prisma adapters for the assistant ports. Every query is scoped by `userId`
 * (multi-tenant rule): reads use `where: { userId }`, mutations use
 * `updateMany` / `deleteMany` with `{ id, userId }` so a foreign id is a no-op.
 */

type AssistantPrisma = Pick<PrismaClient, 'reminder' | 'note' | 'notification'>;

export function createPrismaTasksRepository(prisma: AssistantPrisma): TasksRepository {
  return {
    async createReminder(input) {
      return prisma.reminder.create({
        data: {
          userId: input.userId,
          text: input.text,
          dueAt: input.dueAt,
          timezone: input.timezone,
          conversationId: input.conversationId,
          rrule: input.rrule ?? null,
          contactId: input.contactId ?? null,
        },
      });
    },

    async getReminder(userId, id) {
      return prisma.reminder.findFirst({ where: { id, userId } });
    },

    async updateReminder(userId, id, patch) {
      const res = await prisma.reminder.updateMany({ where: { id, userId }, data: patch });
      if (res.count === 0) return null;
      return prisma.reminder.findFirst({ where: { id, userId } });
    },

    async listReminders(userId, filter) {
      return prisma.reminder.findMany({
        where: filter.status === 'all' ? { userId } : { userId, status: filter.status },
        // Pending: soonest first. History: most recent first.
        orderBy: { dueAt: filter.status === 'pending' ? 'asc' : 'desc' },
        take: filter.limit,
      });
    },

    async cancelReminder(userId, id) {
      const res = await prisma.reminder.updateMany({
        where: { id, userId, status: 'pending' },
        data: { status: 'cancelled' },
      });
      if (res.count > 0) return { outcome: 'cancelled' };
      const row = await prisma.reminder.findFirst({
        where: { id, userId },
        select: { status: true },
      });
      return row ? { outcome: 'not_pending', status: row.status } : { outcome: 'not_found' };
    },

    async createNote(input) {
      return prisma.note.create({
        data: {
          userId: input.userId,
          content: input.content,
          reminderId: input.reminderId,
          tags: input.tags ?? [],
        },
      });
    },

    async getNote(userId, id) {
      return prisma.note.findFirst({ where: { id, userId } });
    },

    async updateNote(userId, id, patch) {
      const res = await prisma.note.updateMany({ where: { id, userId }, data: patch });
      if (res.count === 0) return null;
      return prisma.note.findFirst({ where: { id, userId } });
    },

    async listNotes(userId, filter) {
      return prisma.note.findMany({
        where: {
          userId,
          ...(filter.query ? { content: { contains: filter.query, mode: 'insensitive' } } : {}),
          ...(filter.tag ? { tags: { has: filter.tag } } : {}),
        },
        orderBy: { createdAt: 'desc' },
        take: filter.limit,
      });
    },

    async deleteNote(userId, id) {
      const res = await prisma.note.deleteMany({ where: { id, userId } });
      return res.count > 0;
    },
  };
}

function isUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === 'P2002';
}

export function createPrismaNotificationsRepository(
  prisma: Pick<PrismaClient, 'notification'>
): NotificationsRepository {
  return {
    async create(input) {
      try {
        const row = await prisma.notification.create({
          data: {
            userId: input.userId,
            kind: input.kind as NotificationKind,
            title: input.title.slice(0, 200),
            body: input.body.slice(0, 2000),
            reminderId: input.reminderId ?? null,
            conversationId: input.conversationId ?? null,
            dedupeKey: input.dedupeKey ?? null,
          },
          select: { id: true },
        });
        return { id: row.id, created: true };
      } catch (err) {
        if (input.dedupeKey && isUniqueViolation(err)) {
          const existing = await prisma.notification.findFirst({
            where: { dedupeKey: input.dedupeKey, userId: input.userId },
            select: { id: true },
          });
          if (existing) return { id: existing.id, created: false };
        }
        throw err;
      }
    },
  };
}
