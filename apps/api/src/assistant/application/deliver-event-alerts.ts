import type { AgendaEvent, EventOverride } from '../domain/agenda-types';
import { eventOccurrences } from '../domain/occurrences';
import { dayKey, formatLocal } from '../domain/time';

/**
 * Worker use case: event alerts («10 min antes»). For every confirmed event
 * with alerts, each occurrence (recurrence, exceptions and moved occurrences
 * applied through the one expansion) yields an alert at `start - offset`.
 * An alert is sent when its time is in `(now - lookback, now]`, so a worker
 * outage never floods stale alerts. Idempotent per occurrence and offset:
 * the notification's dedupe key is `event:<id>:<occurrence ISO>:<offset>`.
 */

export const DEFAULT_ALERT_LOOKBACK_MS = 10 * 60_000;

export interface DeliverEventAlertsDeps {
  /** Events with alerts that may have an occurrence in `[from, to)`, with their overrides. */
  findCandidates(
    from: Date,
    to: Date
  ): Promise<{ events: AgendaEvent[]; overrides: EventOverride[] }>;
  createNotification(input: {
    userId: string;
    kind: 'event';
    title: string;
    body: string;
    dedupeKey: string;
  }): Promise<{ id: string; created: boolean }>;
}

export function eventAlertDedupeKey(eventId: string, occurrence: Date, offset: number): string {
  return `event:${eventId}:${occurrence.toISOString()}:${offset}`;
}

export async function deliverEventAlerts(
  input: { now?: Date; lookbackMs?: number },
  deps: DeliverEventAlertsDeps
): Promise<{ scanned: number; sent: number; failed: number }> {
  const now = input.now ?? new Date();
  const lookback = input.lookbackMs ?? DEFAULT_ALERT_LOOKBACK_MS;
  const { events, overrides } = await deps.findCandidates(
    new Date(now.getTime() - lookback),
    new Date(now.getTime() + 7 * 86_400_000 + lookback)
  );
  let sent = 0;
  let failed = 0;
  for (const event of events) {
    if (!event.alertsMin.length) continue;
    const maxOffset = Math.max(...event.alertsMin) * 60_000;
    const occurrences = eventOccurrences(
      event,
      overrides,
      new Date(now.getTime() - lookback),
      new Date(now.getTime() + maxOffset + lookback)
    );
    for (const occ of occurrences) {
      for (const offset of event.alertsMin) {
        const alertAt = occ.start.getTime() - offset * 60_000;
        if (alertAt > now.getTime() || alertAt <= now.getTime() - lookback) continue;
        const when = event.allDay
          ? dayKey(occ.start, event.timezone)
          : formatLocal(occ.start, event.timezone);
        try {
          await deps.createNotification({
            userId: event.userId,
            kind: 'event',
            title: occ.title.slice(0, 200),
            body: event.location ? `${when} · ${event.location}` : when,
            dedupeKey: eventAlertDedupeKey(event.id, occ.start, offset),
          });
          sent += 1;
        } catch {
          failed += 1;
        }
      }
    }
  }
  return { scanned: events.length, sent, failed };
}
