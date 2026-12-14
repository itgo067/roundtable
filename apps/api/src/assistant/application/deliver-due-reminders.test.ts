import { describe, expect, it, vi } from 'vitest';
import { deliverDueReminders, reminderDedupeKey, type DueReminder } from './deliver-due-reminders';

function deps(due: DueReminder[]) {
  return {
    findDue: vi.fn().mockResolvedValue(due),
    createNotification: vi.fn().mockResolvedValue({ id: 'n1', created: true }),
    markDelivered: vi.fn().mockResolvedValue(undefined),
    reschedule: vi.fn().mockResolvedValue(undefined),
    markAttemptFailed: vi.fn().mockResolvedValue(undefined),
  };
}

describe('deliverDueReminders', () => {
  const now = new Date('2026-11-08T15:00:00Z');

  it('creates one idempotent notification per due reminder and marks it delivered', async () => {
    const d = deps([
      { id: 'r1', userId: 'u1', text: 'Pay rent', attempts: 0 },
      { id: 'r2', userId: 'u2', text: 'Stretch', attempts: 0 },
    ]);
    const res = await deliverDueReminders({ now }, d);
    expect(res).toEqual({ scanned: 2, delivered: 2, failed: 0 });
    expect(d.createNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'u1',
        reminderId: 'r1',
        body: 'Pay rent',
        dedupeKey: 'reminder:r1',
      })
    );
    expect(d.markDelivered).toHaveBeenCalledWith('r1', now);
    expect(reminderDedupeKey('r2')).toBe('reminder:r2');
  });

  it('records a failed attempt and gives up after maxAttempts', async () => {
    const d = deps([
      { id: 'r1', userId: 'u1', text: 'a', attempts: 0 },
      { id: 'r2', userId: 'u1', text: 'b', attempts: 4 },
    ]);
    d.createNotification.mockRejectedValue(new Error('db down'));
    const res = await deliverDueReminders({ now, maxAttempts: 5 }, d);
    expect(res).toEqual({ scanned: 2, delivered: 0, failed: 2 });
    expect(d.markAttemptFailed).toHaveBeenCalledWith('r1', 'db down', false);
    expect(d.markAttemptFailed).toHaveBeenCalledWith('r2', 'db down', true);
    expect(d.markDelivered).not.toHaveBeenCalled();
  });

  it('a recurring reminder: one notification per occurrence, then moves to the next one', async () => {
    const dueAt = new Date('2026-11-08T14:59:50Z');
    const rem: DueReminder = {
      id: 'r1',
      userId: 'u1',
      text: 'Pastilla',
      attempts: 0,
      dueAt,
      timezone: 'America/Guayaquil',
      rrule: 'FREQ=DAILY',
      exdates: [],
      snoozedUntil: null,
    };
    const d = deps([rem]);
    await deliverDueReminders({ now }, d);
    expect(d.createNotification).toHaveBeenCalledWith(
      expect.objectContaining({ dedupeKey: 'reminder:r1:2026-11-08T14:59:50.000Z' })
    );
    expect(d.reschedule).toHaveBeenCalledWith('r1', {
      expectedDueAt: dueAt,
      dueAt: new Date('2026-11-09T14:59:50Z'),
      rrule: 'FREQ=DAILY',
      at: now,
    });
    expect(d.markDelivered).not.toHaveBeenCalled();

    // Delivering the same occurrence twice (two workers) reuses the key.
    await deliverDueReminders({ now }, d);
    const keys = d.createNotification.mock.calls.map((c) => c[0].dedupeKey);
    expect(new Set(keys).size).toBe(1);
  });

  it('skips missed occurrences after an outage (one notice, next in the future)', async () => {
    const rem: DueReminder = {
      id: 'r1',
      userId: 'u1',
      text: 'Pastilla',
      attempts: 0,
      dueAt: new Date('2026-11-01T13:00:00Z'),
      timezone: 'America/Guayaquil',
      rrule: 'FREQ=DAILY',
    };
    const d = deps([rem]);
    await deliverDueReminders({ now }, d);
    expect(d.createNotification).toHaveBeenCalledTimes(1);
    expect(d.reschedule.mock.calls[0]![1].dueAt).toEqual(new Date('2026-11-09T13:00:00Z'));
  });

  it('counts down COUNT and closes the series after the last occurrence', async () => {
    const base = { id: 'r1', userId: 'u1', text: 'x', attempts: 0, timezone: 'UTC' };
    const d = deps([
      { ...base, dueAt: new Date('2026-11-08T14:00:00Z'), rrule: 'FREQ=DAILY;COUNT=3' },
    ]);
    await deliverDueReminders({ now }, d);
    expect(d.reschedule.mock.calls[0]![1]).toMatchObject({ rrule: 'FREQ=DAILY;COUNT=2' });
    const last = deps([
      { ...base, dueAt: new Date('2026-11-08T14:00:00Z'), rrule: 'FREQ=DAILY;COUNT=1' },
    ]);
    await deliverDueReminders({ now }, last);
    expect(last.markDelivered).toHaveBeenCalledWith('r1', now);
    expect(last.reschedule).not.toHaveBeenCalled();
  });

  it('a snoozed reminder is delivered again once, with its own key', async () => {
    const snoozedUntil = new Date('2026-11-08T14:59:00Z');
    const oneOff: DueReminder = {
      id: 'r1',
      userId: 'u1',
      text: 'Agua',
      attempts: 0,
      dueAt: snoozedUntil,
      snoozedUntil,
    };
    const d = deps([oneOff]);
    await deliverDueReminders({ now }, d);
    expect(d.createNotification).toHaveBeenCalledWith(
      expect.objectContaining({ dedupeKey: 'reminder:r1:snooze:2026-11-08T14:59:00.000Z' })
    );
    expect(d.markDelivered).toHaveBeenCalledWith('r1', now);

    // Recurring: the snooze fires, the next occurrence stays.
    const recurring = deps([
      {
        ...oneOff,
        id: 'r2',
        rrule: 'FREQ=DAILY',
        timezone: 'UTC',
        dueAt: new Date('2026-11-09T09:00:00Z'),
      },
    ]);
    await deliverDueReminders({ now }, recurring);
    expect(recurring.createNotification).toHaveBeenCalledTimes(1);
    expect(recurring.reschedule).toHaveBeenCalledWith('r2', {
      expectedDueAt: new Date('2026-11-09T09:00:00Z'),
      clearSnooze: true,
      at: now,
    });
    expect(recurring.markDelivered).not.toHaveBeenCalled();
  });
});
