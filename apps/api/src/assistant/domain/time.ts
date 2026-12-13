/**
 * Timezone helpers for the assistant (reminders, daily briefing).
 *
 * Everything is stored in UTC. User-facing times are resolved in the user's
 * IANA timezone with `Intl` only (no date library): the conversion from a
 * local wall-clock time to UTC computes the zone offset at that instant and
 * re-checks it once, which is correct across DST transitions except for the
 * non-existent hour of a spring-forward gap (shifted forward, like most apps).
 */

export const DEFAULT_TIMEZONE = 'UTC';

/** True when `tz` is an IANA zone name this runtime understands. */
export function isValidTimezone(tz: string | null | undefined): tz is string {
  if (!tz || typeof tz !== 'string') return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Returns `tz` when valid, else the first valid fallback, else UTC. */
export function pickTimezone(...candidates: Array<string | null | undefined>): string {
  for (const tz of candidates) if (isValidTimezone(tz)) return tz;
  return DEFAULT_TIMEZONE;
}

export interface LocalParts {
  year: number;
  month: number; // 1-12
  day: number;
  hour: number; // 0-23
  minute: number;
  second: number;
  /** 0 = Sunday … 6 = Saturday */
  weekday: number;
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** Wall-clock parts of `date` in `timezone`. */
export function localParts(date: Date, timezone: string): LocalParts {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    weekday: 'short',
  });
  const map: Record<string, string> = {};
  for (const part of fmt.formatToParts(date)) map[part.type] = part.value;
  return {
    year: Number(map.year),
    month: Number(map.month),
    day: Number(map.day),
    hour: Number(map.hour) % 24,
    minute: Number(map.minute),
    second: Number(map.second),
    weekday: Math.max(0, WEEKDAYS.indexOf(map.weekday ?? 'Sun')),
  };
}

/** Offset (ms) of `timezone` from UTC at instant `date`. */
export function timezoneOffsetMs(date: Date, timezone: string): number {
  const p = localParts(date, timezone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - (date.getTime() - date.getUTCMilliseconds());
}

/** Converts a wall-clock time in `timezone` to the UTC instant. */
export function zonedTimeToUtc(
  wall: { year: number; month: number; day: number; hour: number; minute: number; second?: number },
  timezone: string
): Date {
  const guess = Date.UTC(
    wall.year,
    wall.month - 1,
    wall.day,
    wall.hour,
    wall.minute,
    wall.second ?? 0
  );
  const first = timezoneOffsetMs(new Date(guess), timezone);
  let ts = guess - first;
  const second = timezoneOffsetMs(new Date(ts), timezone);
  if (second !== first) {
    // Use the other offset only when it is self-consistent; otherwise the wall
    // time falls in a spring-forward gap and `ts` (one hour later) is kept.
    const alt = guess - second;
    if (timezoneOffsetMs(new Date(alt), timezone) === second) ts = alt;
  }
  return new Date(ts);
}

/** `YYYY-MM-DD` of `date` in `timezone`. */
export function dayKey(date: Date, timezone: string): string {
  const p = localParts(date, timezone);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

/** `YYYY-MM-DD HH:mm` of `date` in `timezone` (for tool results / prompts). */
export function formatLocal(date: Date, timezone: string): string {
  const p = localParts(date, timezone);
  return `${dayKey(date, timezone)} ${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
}

/** Parses `HH:mm` (24h). Returns minutes since midnight or null. */
export function parseClock(value: string): number | null {
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(value.trim());
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

export type ResolveWhenResult =
  | { ok: true; date: Date }
  | { ok: false; reason: 'empty' | 'unparseable' | 'missing_time' };

const ISO_WITH_OFFSET =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:?\d{2})$/i;
const ISO_LOCAL = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{1,2}):(\d{2})(?::(\d{2}))?$/;

const UNIT_MS: Array<[RegExp, number]> = [
  [/^(m|min|mins|minute|minutes|minuto|minutos)$/, 60_000],
  [/^(h|hr|hrs|hour|hours|hora|horas)$/, 3_600_000],
  [/^(d|day|days|dia|dias)$/, 86_400_000],
  [/^(w|week|weeks|semana|semanas)$/, 7 * 86_400_000],
];

const ONE_WORDS = new Set(['a', 'an', 'one', 'un', 'una', 'uno']);

function stripAccents(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '');
}

/** "7", "7:30", "7pm", "19:00", "7:30 am" → minutes since midnight. */
function parseTimeOfDay(raw: string): number | null {
  const m = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?$/.exec(raw.trim());
  if (!m) return null;
  let hour = Number(m[1]);
  const minute = m[2] ? Number(m[2]) : 0;
  const suffix = m[3]?.replace(/\./g, '');
  if (minute > 59) return null;
  if (suffix) {
    if (hour < 1 || hour > 12) return null;
    if (suffix === 'pm' && hour !== 12) hour += 12;
    if (suffix === 'am' && hour === 12) hour = 0;
  } else if (hour > 23) {
    return null;
  }
  return hour * 60 + minute;
}

/**
 * Resolves a "when" expression to a UTC instant, interpreting wall-clock times
 * in `timezone`. Accepted forms (the model is told to prefer the first two):
 *
 * - ISO 8601 with offset or `Z`: `2026-11-08T19:00:00-05:00`
 * - local ISO without offset: `2026-11-08T19:00` (in the user's timezone)
 * - relative: `in 10 minutes`, `en 2 horas`, `dentro de 1 día`
 * - day + time: `today 19:00`, `tomorrow at 9am`, `mañana a las 8:30`,
 *   `pasado mañana 10:00`
 * - time only: `19:00`, `7pm`, `a las 7` (today, or tomorrow if already past)
 *
 * A day without a time (`tomorrow`, `mañana`) returns `missing_time`.
 */
export function resolveWhen(input: string, timezone: string, now: Date): ResolveWhenResult {
  const raw = (input ?? '').trim();
  if (!raw) return { ok: false, reason: 'empty' };

  if (ISO_WITH_OFFSET.test(raw)) {
    const d = new Date(raw);
    return Number.isNaN(d.getTime()) ? { ok: false, reason: 'unparseable' } : { ok: true, date: d };
  }

  const local = ISO_LOCAL.exec(raw);
  if (local) {
    const [, y, mo, d, h, mi, s] = local;
    const wall = {
      year: Number(y),
      month: Number(mo),
      day: Number(d),
      hour: Number(h),
      minute: Number(mi),
      second: s ? Number(s) : 0,
    };
    if (wall.month < 1 || wall.month > 12 || wall.day < 1 || wall.day > 31 || wall.hour > 23) {
      return { ok: false, reason: 'unparseable' };
    }
    return { ok: true, date: zonedTimeToUtc(wall, timezone) };
  }

  const text = stripAccents(raw.toLowerCase()).replace(/\s+/g, ' ');

  const rel = /^(?:in|en|dentro de) (\d+|[a-z]+) ([a-z]+)$/.exec(text);
  if (rel) {
    const amount = /^\d+$/.test(rel[1]!) ? Number(rel[1]) : ONE_WORDS.has(rel[1]!) ? 1 : NaN;
    const unit = UNIT_MS.find(([re]) => re.test(rel[2]!));
    if (!Number.isFinite(amount) || !unit || amount <= 0) {
      return { ok: false, reason: 'unparseable' };
    }
    return { ok: true, date: new Date(now.getTime() + amount * unit[1]) };
  }

  const dayWords: Array<[RegExp, number]> = [
    [/^(pasado manana|day after tomorrow)\b/, 2],
    [/^(tomorrow|manana)\b/, 1],
    [/^(today|hoy|tonight|esta noche)\b/, 0],
  ];
  let offsetDays: number | null = null;
  let rest = text;
  for (const [re, days] of dayWords) {
    const m = re.exec(rest);
    if (m) {
      offsetDays = days;
      rest = rest.slice(m[0].length).trim();
      break;
    }
  }
  rest = rest.replace(/^(at|a las|a la|alle|@)\s*/, '').trim();

  let minutes: number | null;
  if (rest === '') {
    if (offsetDays === null) return { ok: false, reason: 'unparseable' };
    // A day without a time ("tomorrow") is ambiguous: never pick a default
    // hour, the model must ask the user.
    return { ok: false, reason: 'missing_time' };
  } else {
    minutes = parseTimeOfDay(rest);
    if (minutes === null) return { ok: false, reason: 'unparseable' };
  }

  const today = localParts(now, timezone);
  const base = new Date(Date.UTC(today.year, today.month - 1, today.day + (offsetDays ?? 0)));
  let date = zonedTimeToUtc(
    {
      year: base.getUTCFullYear(),
      month: base.getUTCMonth() + 1,
      day: base.getUTCDate(),
      hour: Math.floor(minutes / 60),
      minute: minutes % 60,
    },
    timezone
  );
  if (offsetDays === null && date.getTime() <= now.getTime()) {
    const next = new Date(base.getTime() + 86_400_000);
    date = zonedTimeToUtc(
      {
        year: next.getUTCFullYear(),
        month: next.getUTCMonth() + 1,
        day: next.getUTCDate(),
        hour: Math.floor(minutes / 60),
        minute: minutes % 60,
      },
      timezone
    );
  }
  return { ok: true, date };
}
