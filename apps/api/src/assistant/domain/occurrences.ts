import type { AgendaEvent, EventOverride } from './agenda-types';
import { expandOccurrences } from './recurrence';

/**
 * Concrete occurrences of agenda events in a window, with moved occurrences
 * (overrides) applied. Built on `expandOccurrences`, the one expansion.
 */

/** Length assumed for an event saved without an end (busy time, alerts). */
export const DEFAULT_EVENT_MINUTES = 60;
const DAY_MS = 86_400_000;

export interface Occurrence {
  event: AgendaEvent;
  /** Start of the occurrence as the rule generates it (key for exceptions). */
  originalStart: Date;
  start: Date;
  end: Date;
  /** False when the event has no end and `end` is the default duration. */
  hasEnd: boolean;
  title: string;
  moved: boolean;
}

export function eventDurationMs(event: Pick<AgendaEvent, 'start' | 'end' | 'allDay'>): number {
  if (event.end && event.end.getTime() > event.start.getTime())
    return event.end.getTime() - event.start.getTime();
  return event.allDay ? DAY_MS : DEFAULT_EVENT_MINUTES * 60_000;
}

/** Occurrences overlapping `[from, to)`, ascending by start. */
export function eventOccurrences(
  event: AgendaEvent,
  overrides: readonly EventOverride[],
  from: Date,
  to: Date
): Occurrence[] {
  if (event.status === 'cancelled') return [];
  const duration = eventDurationMs(event);
  const mine = overrides.filter((o) => o.eventId === event.id);
  const moved = new Map(mine.map((o) => [o.originalStart.getTime(), o]));
  // Widen the expansion: occurrences that started before the window may still
  // overlap it, and an override can move an occurrence across the boundary.
  const margin = mine.length > 0 ? 45 * DAY_MS : 0;
  const starts = expandOccurrences(
    { start: event.start, timezone: event.timezone, rrule: event.rrule, exdates: event.exdates },
    new Date(from.getTime() - duration - margin),
    new Date(to.getTime() + margin)
  );
  const out: Occurrence[] = [];
  for (const originalStart of starts) {
    const o = moved.get(originalStart.getTime());
    const start = o ? o.start : originalStart;
    const end = o?.end ?? new Date(start.getTime() + duration);
    const overlaps =
      start.getTime() < to.getTime() &&
      (end.getTime() > from.getTime() || start.getTime() >= from.getTime());
    if (!overlaps) continue;
    out.push({
      event,
      originalStart,
      start,
      end,
      hasEnd: Boolean(o?.end ?? event.end) || event.allDay,
      title: o?.title ?? event.title,
      moved: Boolean(o),
    });
  }
  return out.sort((a, b) => a.start.getTime() - b.start.getTime());
}
