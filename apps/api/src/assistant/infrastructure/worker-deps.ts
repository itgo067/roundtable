import type { PrismaClient } from '@chat/db';
import type { ToolLogger } from '../../tools/types';
import type { BriefingDeps } from '../application/daily-briefing';
import type { DeliverDueRemindersDeps } from '../application/deliver-due-reminders';
import type { DeliverEventAlertsDeps } from '../application/deliver-event-alerts';
import { withPush, type PushInput } from '../application/deliver-push';
import { birthdaysInRange } from '../application/contacts';
import { addDays, dayBounds } from '../domain/availability';
import { eventOccurrences } from '../domain/occurrences';
import { dayKey, pickTimezone } from '../domain/time';
import { createPrismaAgendaRepository } from './prisma-agenda';
import { generateBriefingConversation, type BriefingChatDeps } from './briefing-chat';
import { createPrismaNotificationsRepository } from './prisma-repositories';
import { createPrismaContactsRepository } from './prisma-contacts';
import { createPushChannel } from './push';

/**
 * Prisma wiring for the worker use cases. Cross-user scans (`findDue`,
 * `listEnabled`) are the only queries without a `userId` filter: they are the
 * scheduler's job. Every write that follows targets the row's own `userId`.
 *
 * Browser notifications: every inbox row that is JUST created also goes to
 * the user's browsers when the instance has VAPID keys (`push`, defaults to
 * `createPushChannel`; null = inbox only). The push title is short: the
 * reminder's text, the event's title, the briefing's title.
 */

type PushChannel = ((input: PushInput) => Promise<unknown>) | null;

export function reminderDeliveryDeps(
  prisma: PrismaClient,
  push: PushChannel = createPushChannel(prisma)
): DeliverDueRemindersDeps {
  const notifications = createPrismaNotificationsRepository(prisma);
  return {
    findDue: (now, limit) =>
      prisma.reminder.findMany({
        where: {
          status: 'pending',
          OR: [{ dueAt: { lte: now } }, { snoozedUntil: { lte: now } }],
        },
        orderBy: { dueAt: 'asc' },
        take: limit,
        select: {
          id: true,
          userId: true,
          text: true,
          attempts: true,
          dueAt: true,
          timezone: true,
          rrule: true,
          exdates: true,
          snoozedUntil: true,
        },
      }),
    createNotification: withPush(
      (input) =>
        notifications.create({
          userId: input.userId,
          kind: 'reminder',
          title: input.title,
          body: input.body,
          reminderId: input.reminderId,
          dedupeKey: input.dedupeKey,
        }),
      push,
      (input) => input.body
    ),
    markDelivered: async (id, at) => {
      await prisma.reminder.updateMany({
        where: { id, status: 'pending' },
        data: { status: 'delivered', deliveredAt: at, snoozedUntil: null },
      });
    },
    reschedule: async (id, input) => {
      // Conditional on the dueAt read: a concurrent worker that already moved
      // it makes this a no-op (its notification was deduplicated anyway).
      await prisma.reminder.updateMany({
        where: { id, status: 'pending', dueAt: input.expectedDueAt },
        data: {
          deliveredAt: input.at,
          attempts: 0,
          ...(input.dueAt ? { dueAt: input.dueAt } : {}),
          ...(input.rrule ? { rrule: input.rrule } : {}),
          ...(input.clearSnooze ? { snoozedUntil: null } : {}),
        },
      });
    },
    markAttemptFailed: async (id, error, giveUp) => {
      await prisma.reminder.updateMany({
        where: { id, status: 'pending' },
        data: {
          attempts: { increment: 1 },
          lastError: error,
          ...(giveUp ? { status: 'failed' } : {}),
        },
      });
    },
  };
}

export function eventAlertDeps(
  prisma: PrismaClient,
  push: PushChannel = createPushChannel(prisma)
): DeliverEventAlertsDeps {
  const notifications = createPrismaNotificationsRepository(prisma);
  return {
    findCandidates: async (from, to) => {
      const events = await prisma.event.findMany({
        where: {
          status: 'confirmed',
          NOT: { alertsMin: { isEmpty: true } },
          start: { lt: to },
          OR: [{ rrule: { not: null } }, { start: { gte: new Date(from.getTime() - 86_400_000) } }],
        },
        take: 2000,
      });
      const recurring = events.filter((e) => e.rrule).map((e) => e.id);
      const overrides = recurring.length
        ? await prisma.eventOverride.findMany({
            where: { eventId: { in: recurring } },
            select: { eventId: true, originalStart: true, start: true, end: true, title: true },
          })
        : [];
      return { events, overrides };
    },
    createNotification: withPush(
      (input) =>
        notifications.create({
          userId: input.userId,
          kind: input.kind,
          title: input.title,
          body: input.body,
          dedupeKey: input.dedupeKey,
        }),
      push,
      (input) => input.title
    ),
  };
}

/** Today's events and tasks for the briefing (user-scoped). */
async function agendaContext(prisma: PrismaClient, userId: string, now: Date) {
  const user = await prisma.briefingSettings.findUnique({
    where: { userId },
    select: { timezone: true },
  });
  const tz = pickTimezone(user?.timezone);
  const today = dayKey(now, tz);
  const { start, end } = dayBounds(today, tz);
  const yesterday = dayBounds(addDays(today, -1), tz).start;
  const agenda = createPrismaAgendaRepository(prisma);
  const [events, tasks, birthdays] = await Promise.all([
    agenda.findEventsInRange(userId, start, end),
    prisma.task.findMany({
      where: { userId, status: 'pending', dueAt: { lt: end } },
      orderBy: { dueAt: 'asc' },
      take: 30,
      select: { title: true, dueAt: true, list: { select: { name: true } } },
    }),
    birthdaysInRange(today, today, { userId }, createPrismaContactsRepository(prisma)),
  ]);
  const recurring = events.filter((e) => e.rrule).map((e) => e.id);
  const overrides = await agenda.listOverrides(userId, recurring);
  const occurrences = events
    .flatMap((e) => eventOccurrences(e, overrides, start, end))
    .sort((a, b) => a.start.getTime() - b.start.getTime())
    .slice(0, 20)
    .map((o) => ({
      title: o.title,
      start: o.start,
      allDay: o.event.allDay,
      location: o.event.location,
    }));
  const view = (t: (typeof tasks)[number]) => ({ title: t.title, list: t.list?.name ?? null });
  return {
    birthdays: birthdays.map((b) => ({ name: b.name, turns: b.turns })),
    events: occurrences,
    tasksDue: tasks.filter((t) => t.dueAt! >= start).map(view),
    yesterdayPending: tasks.filter((t) => t.dueAt! >= yesterday && t.dueAt! < start).map(view),
    overdueTasks: tasks
      .filter((t) => t.dueAt! < yesterday)
      .slice(0, 10)
      .map((t) => ({ ...view(t), dueDay: dayKey(t.dueAt!, tz) })),
  };
}

export function briefingDeps(
  prisma: PrismaClient,
  logger: ToolLogger,
  chat: Partial<BriefingChatDeps> = {},
  push: PushChannel = createPushChannel(prisma)
): BriefingDeps {
  const notifications = createPrismaNotificationsRepository(prisma);
  const notify = withPush(
    (input: Parameters<typeof notifications.create>[0]) => notifications.create(input),
    push,
    (input) => input.title
  );
  return {
    listEnabled: () =>
      prisma.briefingSettings.findMany({
        where: { enabled: true },
        select: {
          userId: true,
          enabled: true,
          time: true,
          timezone: true,
          providerId: true,
          modelId: true,
          lastSentDay: true,
          lastError: true,
        },
      }),
    claimDay: async (userId, day) => {
      const res = await prisma.briefingSettings.updateMany({
        where: {
          userId,
          enabled: true,
          OR: [{ lastSentDay: null }, { lastSentDay: { not: day } }],
        },
        data: { lastSentDay: day },
      });
      return res.count > 0;
    },
    loadContext: async (userId, now) => {
      const in24h = new Date(now.getTime() + 86_400_000);
      const [reminders, overdue, notes] = await Promise.all([
        prisma.reminder.findMany({
          where: { userId, status: 'pending', dueAt: { gt: now, lte: in24h } },
          orderBy: { dueAt: 'asc' },
          take: 10,
          select: { text: true, dueAt: true },
        }),
        prisma.reminder.findMany({
          where: { userId, status: { in: ['pending', 'failed'] }, dueAt: { lte: now } },
          orderBy: { dueAt: 'desc' },
          take: 5,
          select: { text: true, dueAt: true },
        }),
        prisma.note.findMany({
          where: { userId },
          orderBy: { createdAt: 'desc' },
          take: 5,
          select: { content: true, createdAt: true },
        }),
      ]);
      return { reminders, overdue, notes, ...(await agendaContext(prisma, userId, now)) };
    },
    userLanguage: async (userId) => {
      const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { language: true },
      });
      return user?.language ?? null;
    },
    generate: (input) => generateBriefingConversation(input, { prisma, logger, ...chat }),
    notify: async (input) => {
      await notify({
        userId: input.userId,
        kind: input.kind,
        title: input.title,
        body: input.body,
        conversationId: input.conversationId ?? null,
        dedupeKey: input.dedupeKey,
      });
    },
    recordError: async (userId, error) => {
      await prisma.briefingSettings.updateMany({ where: { userId }, data: { lastError: error } });
    },
  };
}
