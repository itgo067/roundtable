import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PrismaClient } from '@chat/db';
import { deliverDueReminders } from '../application/deliver-due-reminders';
import { deliverEventAlerts } from '../application/deliver-event-alerts';
import { briefingDeps, eventAlertDeps, reminderDeliveryDeps } from './worker-deps';

/**
 * Worker wiring against a real PostgreSQL (NATIVE_ASSISTANT_TEST_DATABASE_URL,
 * a migrated disposable database; skipped otherwise): due items are
 * delivered once per occurrence even when two ticks race.
 */

const DB_URL = process.env.NATIVE_ASSISTANT_TEST_DATABASE_URL;
const U = 'worker-db-user';
const tz = 'America/Guayaquil';
const NOW = new Date('2026-11-12T14:50:00Z'); // Thu 09:50 local
const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

(DB_URL ? describe : describe.skip)('worker deps (PostgreSQL)', () => {
  // Built only when the suite runs (describe bodies run even when skipped).
  const prisma = DB_URL
    ? new PrismaClient({ datasources: { db: { url: DB_URL } } })
    : (undefined as unknown as PrismaClient);

  beforeEach(async () => {
    await prisma.notification.deleteMany({ where: { userId: U } });
    await prisma.user.deleteMany({ where: { id: U } });
    await prisma.user.create({ data: { id: U, email: `${U}@test.local` } });
  });
  afterAll(async () => {
    await prisma.notification.deleteMany({ where: { userId: U } });
    await prisma.user.deleteMany({ where: { id: U } });
    await prisma.$disconnect();
  });

  it('a recurring reminder fires once per occurrence and moves to the next one', async () => {
    const rem = await prisma.reminder.create({
      data: {
        userId: U,
        text: 'Pastilla',
        dueAt: new Date('2026-11-12T14:00:00Z'),
        timezone: tz,
        rrule: 'FREQ=DAILY',
      },
    });
    const deps = reminderDeliveryDeps(prisma);
    // Two racing ticks over the same row.
    await Promise.all([
      deliverDueReminders({ now: NOW }, deps),
      deliverDueReminders({ now: NOW }, deps),
    ]);
    const notes = await prisma.notification.findMany({ where: { userId: U } });
    expect(notes).toHaveLength(1);
    expect(notes[0]?.dedupeKey).toBe(`reminder:${rem.id}:2026-11-12T14:00:00.000Z`);
    const after = await prisma.reminder.findUniqueOrThrow({ where: { id: rem.id } });
    expect(after).toMatchObject({ status: 'pending', dueAt: new Date('2026-11-13T14:00:00Z') });
  });

  it('a snoozed one-off reminder fires again once', async () => {
    const at = new Date('2026-11-12T14:45:00Z');
    const rem = await prisma.reminder.create({
      data: { userId: U, text: 'Agua', dueAt: at, snoozedUntil: at, timezone: tz },
    });
    const deps = reminderDeliveryDeps(prisma);
    await deliverDueReminders({ now: NOW }, deps);
    await deliverDueReminders({ now: NOW }, deps);
    expect(await prisma.notification.count({ where: { userId: U } })).toBe(1);
    expect(await prisma.reminder.findUniqueOrThrow({ where: { id: rem.id } })).toMatchObject({
      status: 'delivered',
      snoozedUntil: null,
    });
  });

  it('event alerts are idempotent per occurrence and offset', async () => {
    await prisma.event.create({
      data: {
        userId: U,
        title: 'Proveedor',
        start: new Date('2026-11-05T15:00:00Z'),
        end: new Date('2026-11-05T16:00:00Z'),
        timezone: tz,
        rrule: 'FREQ=WEEKLY',
        alertsMin: [10],
      },
    });
    await prisma.event.create({
      data: {
        userId: U,
        title: 'Sin aviso',
        start: new Date('2026-11-12T15:00:00Z'),
        timezone: tz,
      },
    });
    const deps = eventAlertDeps(prisma);
    const first = await deliverEventAlerts({ now: NOW }, deps);
    await deliverEventAlerts({ now: new Date(NOW.getTime() + 15_000) }, deps);
    expect(first.sent).toBe(1);
    const rows = await prisma.notification.findMany({ where: { userId: U } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: 'event', title: 'Proveedor', body: '2026-11-12 10:00' });
  });

  it('the briefing context includes today, tasks due, yesterday and overdue', async () => {
    await prisma.briefingSettings.create({ data: { userId: U, enabled: true, timezone: tz } });
    await prisma.event.create({
      data: {
        userId: U,
        title: 'Proveedor',
        start: new Date('2026-11-12T15:00:00Z'),
        timezone: tz,
      },
    });
    const list = await prisma.taskList.create({ data: { userId: U, name: 'Trabajo' } });
    await prisma.task.createMany({
      data: [
        {
          userId: U,
          title: 'Hoy',
          dueAt: new Date('2026-11-12T05:00:00Z'),
          dueAllDay: true,
          listId: list.id,
        },
        { userId: U, title: 'Ayer', dueAt: new Date('2026-11-11T05:00:00Z'), dueAllDay: true },
        { userId: U, title: 'Vieja', dueAt: new Date('2026-11-02T05:00:00Z'), dueAllDay: true },
      ],
    });
    const ctx = await briefingDeps(prisma, logger).loadContext(U, NOW);
    expect(ctx.events?.map((e) => e.title)).toEqual(['Proveedor']);
    expect(ctx.tasksDue).toEqual([{ title: 'Hoy', list: 'Trabajo' }]);
    expect(ctx.yesterdayPending).toEqual([{ title: 'Ayer', list: null }]);
    expect(ctx.overdueTasks).toEqual([{ title: 'Vieja', list: null, dueDay: '2026-11-02' }]);
  });

  it("the briefing context lists today's birthdays (phase 2)", async () => {
    await prisma.briefingSettings.create({ data: { userId: U, enabled: true, timezone: tz } });
    await prisma.contact.createMany({
      data: [
        { userId: U, name: 'Marta Pérez', birthday: new Date('1990-11-12T00:00:00Z') },
        { userId: U, name: 'Ana', birthday: new Date('1604-11-12T00:00:00Z') },
        { userId: U, name: 'Luis', birthday: new Date('1985-11-13T00:00:00Z') },
      ],
    });
    const ctx = await briefingDeps(prisma, logger, {}, null).loadContext(U, NOW);
    expect(ctx.birthdays).toEqual([
      { name: 'Ana', turns: null },
      { name: 'Marta Pérez', turns: 36 },
    ]);
  });

  it('pushes a due reminder to the browser once, even when two ticks race (phase 2)', async () => {
    await prisma.reminder.create({
      data: {
        userId: U,
        text: 'Llamar a Marta',
        dueAt: new Date('2026-11-12T14:45:00Z'),
        timezone: tz,
      },
    });
    const push = vi.fn().mockResolvedValue(undefined);
    const deps = reminderDeliveryDeps(prisma, push);
    await Promise.all([
      deliverDueReminders({ now: NOW }, deps),
      deliverDueReminders({ now: NOW }, deps),
    ]);
    const rows = await prisma.notification.findMany({ where: { userId: U } });
    expect(rows).toHaveLength(1);
    expect(push).toHaveBeenCalledTimes(1);
    expect(push).toHaveBeenCalledWith({
      userId: U,
      title: 'Llamar a Marta',
      notificationId: rows[0]!.id,
    });
  });
});
