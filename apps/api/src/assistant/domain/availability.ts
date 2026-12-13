import { parseClock, zonedTimeToUtc } from './time';

/**
 * Free time and conflicts for the native agenda. Pure: callers pass the
 * day's occurrences (already expanded by `recurrence.ts`).
 *
 * Free slots = working hours of the day (user preference, default
 * 08:00–18:00, local) minus timed events. All-day events (birthdays,
 * holidays, «vacaciones») do not block time, like most calendars.
 */

export const DEFAULT_WORK_START = '08:00';
export const DEFAULT_WORK_END = '18:00';

export interface Interval {
  start: Date;
  end: Date;
  allDay?: boolean;
}

/** `YYYY-MM-DD` → parts, or null when it is not a real date. */
export function parseDay(value: string): { year: number; month: number; day: number } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec((value ?? '').trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const d = new Date(Date.UTC(year, month - 1, day));
  if (d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return null;
  return { year, month, day };
}

/** `YYYY-MM-DD` shifted by `days`. */
export function addDays(day: string, days: number): string {
  const p = parseDay(day)!;
  const d = new Date(Date.UTC(p.year, p.month - 1, p.day + days));
  return d.toISOString().slice(0, 10);
}

/** The local day `[start, end)` as UTC instants (23 or 25 hours on DST days). */
export function dayBounds(day: string, timezone: string): { start: Date; end: Date } {
  const p = parseDay(day);
  if (!p) throw new Error(`invalid day: ${day}`);
  const next = parseDay(addDays(day, 1))!;
  return {
    start: zonedTimeToUtc({ ...p, hour: 0, minute: 0 }, timezone),
    end: zonedTimeToUtc({ ...next, hour: 0, minute: 0 }, timezone),
  };
}

export interface FreeSlotsInput {
  day: string;
  timezone: string;
  busy: readonly Interval[];
  workStart?: string;
  workEnd?: string;
  /** Shortest slot worth offering (default 30). */
  minMinutes?: number;
  /** Nothing before this instant (now, for today). */
  notBefore?: Date;
}

export interface FreeSlot {
  start: Date;
  end: Date;
  minutes: number;
}

export function freeSlots(input: FreeSlotsInput): FreeSlot[] {
  const p = parseDay(input.day);
  const ws = parseClock(input.workStart ?? DEFAULT_WORK_START);
  const we = parseClock(input.workEnd ?? DEFAULT_WORK_END);
  if (!p || ws === null || we === null || we <= ws) return [];
  let from = zonedTimeToUtc(
    { ...p, hour: Math.floor(ws / 60), minute: ws % 60 },
    input.timezone
  ).getTime();
  const to = zonedTimeToUtc(
    { ...p, hour: Math.floor(we / 60), minute: we % 60 },
    input.timezone
  ).getTime();
  if (input.notBefore) from = Math.max(from, input.notBefore.getTime());
  const min = (input.minMinutes ?? 30) * 60_000;

  const busy = input.busy
    .filter((b) => !b.allDay)
    .map((b) => [b.start.getTime(), b.end.getTime()] as const)
    .filter(([s, e]) => e > from && s < to)
    .sort((a, b) => a[0] - b[0]);

  const slots: FreeSlot[] = [];
  let cursor = from;
  const push = (s: number, e: number) => {
    if (e - s >= min)
      slots.push({ start: new Date(s), end: new Date(e), minutes: (e - s) / 60_000 });
  };
  for (const [s, e] of busy) {
    if (s > cursor) push(cursor, Math.min(s, to));
    cursor = Math.max(cursor, e);
    if (cursor >= to) break;
  }
  if (cursor < to) push(cursor, to);
  return slots;
}

/** Timed items overlapping `[range.start, range.end)`; all-day items never conflict. */
export function findConflicts<T extends Interval>(range: Interval, items: readonly T[]): T[] {
  const s = range.start.getTime();
  const e = range.end.getTime();
  return items.filter((it) => !it.allDay && it.start.getTime() < e && it.end.getTime() > s);
}
