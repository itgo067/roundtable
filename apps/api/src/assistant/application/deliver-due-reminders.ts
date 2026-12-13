import { formatRRule, nextOccurrence, parseRRule } from '../domain/recurrence';
import { DEFAULT_TIMEZONE } from '../domain/time';

/**
 * Worker use case: turn due reminders into in-app notifications.
 *
 * Idempotent per occurrence: every notification carries a unique dedupe key
 * (`reminder:<id>` for a one-off, `reminder:<id>:<occurrence ISO>` for a
 * recurring one, `reminder:<id>:snooze:<ISO>` for a «Posponer»), so two
 * workers racing on the same row produce one notification. A one-off reminder
 * moves pending → delivered once; a recurring one moves `dueAt` to its next
 * occurrence (missed occurrences after an outage are skipped, one notice);
 * the state change is conditional on the `dueAt` it read. A failure leaves
 * the reminder pending and counts an attempt; after `maxAttempts` it is
 * marked failed.
 */

export interface DueReminder {
  id: string;
  userId: string;
  text: string;
  attempts: number;
  dueAt?: Date;
  timezone?: string | null;
  rrule?: string | null;
  exdates?: Date[];
  snoozedUntil?: Date | null;
}

export interface RescheduleInput {
  /** Only applies while `dueAt` is still this value (another worker may have moved it). */
  expectedDueAt: Date;
  /** Next occurrence. */
  dueAt?: Date;
  rrule?: string;
  /** The snooze was delivered. */
  clearSnooze?: boolean;
  at: Date;
}

export interface DeliverDueRemindersDeps {
  /** Pending reminders whose `dueAt` or `snoozedUntil` is at or before `now`. */
  findDue(now: Date, limit: number): Promise<DueReminder[]>;
  createNotification(input: {
    userId: string;
    reminderId: string;
    title: string;
    body: string;
    dedupeKey: string;
  }): Promise<{ id: string; created: boolean }>;
  /** pending → delivered (and clears a snooze). */
  markDelivered(id: string, at: Date): Promise<void>;
  /** Recurring: move to the next occurrence and/or clear the delivered snooze. */
  reschedule(id: string, input: RescheduleInput): Promise<void>;
  markAttemptFailed(id: string, error: string, giveUp: boolean): Promise<void>;
}

export interface DeliverDueRemindersResult {
  scanned: number;
  delivered: number;
  failed: number;
}

export const REMINDER_NOTIFICATION_TITLE = 'Reminder';

export function reminderDedupeKey(reminderId: string, occurrence?: Date): string {
  return occurrence
    ? `reminder:${reminderId}:${occurrence.toISOString()}`
    : `reminder:${reminderId}`;
}

export function snoozeDedupeKey(reminderId: string, at: Date): string {
  return `reminder:${reminderId}:snooze:${at.toISOString()}`;
}

/** Next occurrence after delivering `dueAt`, with COUNT counted down. */
function advance(rem: DueReminder, now: Date): { dueAt: Date; rrule: string } | null {
  const rule = parseRRule(rem.rrule);
  if (!rule || !rem.dueAt) return null;
  if (rule.count !== undefined && rule.count <= 1) return null;
  const after = rem.dueAt.getTime() > now.getTime() ? rem.dueAt : now;
  const next = nextOccurrence(
    {
      start: rem.dueAt,
      timezone: rem.timezone ?? DEFAULT_TIMEZONE,
      rrule: rem.rrule,
      exdates: rem.exdates,
    },
    after
  );
  if (!next) return null;
  const rrule =
    rule.count !== undefined ? formatRRule({ ...rule, count: rule.count - 1 }) : rem.rrule!;
  return { dueAt: next, rrule };
}

export async function deliverDueReminders(
  input: { now?: Date; limit?: number; maxAttempts?: number },
  deps: DeliverDueRemindersDeps
): Promise<DeliverDueRemindersResult> {
  const now = input.now ?? new Date();
  const maxAttempts = input.maxAttempts ?? 5;
  const due = await deps.findDue(now, input.limit ?? 100);
  let delivered = 0;
  let failed = 0;

  const notify = async (rem: DueReminder, dedupeKey: string) => {
    await deps.createNotification({
      userId: rem.userId,
      reminderId: rem.id,
      title: REMINDER_NOTIFICATION_TITLE,
      body: rem.text,
      dedupeKey,
    });
  };

  for (const rem of due) {
    try {
      const recurring = parseRRule(rem.rrule) !== null;
      const snoozeDue = rem.snoozedUntil && rem.snoozedUntil.getTime() <= now.getTime();
      if (snoozeDue) {
        await notify(rem, snoozeDedupeKey(rem.id, rem.snoozedUntil!));
        if (recurring) {
          await deps.reschedule(rem.id, { expectedDueAt: rem.dueAt!, clearSnooze: true, at: now });
        } else {
          await deps.markDelivered(rem.id, now);
        }
      }
      const occurrenceDue = rem.dueAt === undefined || rem.dueAt.getTime() <= now.getTime();
      if (recurring && occurrenceDue) {
        await notify(rem, reminderDedupeKey(rem.id, rem.dueAt));
        const next = advance(rem, now);
        if (next) {
          await deps.reschedule(rem.id, {
            expectedDueAt: rem.dueAt!,
            dueAt: next.dueAt,
            rrule: next.rrule,
            at: now,
          });
        } else {
          await deps.markDelivered(rem.id, now);
        }
      } else if (!recurring && !snoozeDue) {
        await notify(rem, reminderDedupeKey(rem.id));
        await deps.markDelivered(rem.id, now);
      }
      delivered += 1;
    } catch (err) {
      failed += 1;
      const message = err instanceof Error ? err.message : String(err);
      await deps.markAttemptFailed(rem.id, message.slice(0, 500), rem.attempts + 1 >= maxAttempts);
    }
  }

  return { scanned: due.length, delivered, failed };
}
