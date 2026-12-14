import { dayKey, localParts, zonedTimeToUtc } from './time';

/**
 * Recurrence for the native assistant (events and reminders).
 *
 * Our own subset of RFC 5545 RRULE, no dependency: FREQ (DAILY, WEEKLY,
 * MONTHLY, YEARLY), INTERVAL, BYDAY (plain weekdays), BYMONTHDAY (1..31 and
 * -1..-31), UNTIL (UTC instant or a date) and COUNT (not both). EXDATE lives
 * beside the rule as `exdates` (original occurrence starts).
 *
 * `expandOccurrences` is THE one expansion used everywhere (agenda, alerts,
 * free slots, daily briefing, reminders, future .ics export). Occurrences are
 * generated as local wall-clock times in the item's IANA timezone and turned
 * into UTC instants one by one, so a 09:00 meeting stays at 09:00 across DST
 * changes. A wall time that does not exist (spring-forward gap) moves forward.
 */

export const FREQS = ['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'] as const;
export type Freq = (typeof FREQS)[number];
export const WEEKDAYS = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'] as const;
export type Weekday = (typeof WEEKDAYS)[number];

export interface RecurrenceRule {
  freq: Freq;
  interval: number;
  byDay?: Weekday[];
  byMonthDay?: number[];
  /** Last allowed occurrence start (inclusive), as a UTC instant. */
  until?: Date;
  /** Last allowed local day (`UNTIL=YYYYMMDD`), inclusive. */
  untilDay?: string;
  count?: number;
}

/** A recurring (or one-off) item: the first occurrence and its rule. */
export interface Series {
  start: Date;
  timezone: string;
  rrule?: string | null;
  exdates?: readonly Date[];
}

/** Upper bounds that keep a bad rule from spinning (and keep stored rules sane). */
export const MAX_INTERVAL = 365;
export const MAX_COUNT = 1000;
const MAX_STEPS = 20_000;

function parseUntil(value: string): Pick<RecurrenceRule, 'until' | 'untilDay'> | null {
  const date = /^(\d{4})(\d{2})(\d{2})$/.exec(value);
  if (date) return { untilDay: `${date[1]}-${date[2]}-${date[3]}` };
  const instant = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(value);
  if (!instant) return null;
  const [, y, mo, d, h, mi, s] = instant.map(Number) as number[];
  const until = new Date(Date.UTC(y!, mo! - 1, d!, h!, mi!, s!));
  return Number.isNaN(until.getTime()) ? null : { until };
}

/** Parses a rule of the supported subset; anything else returns null. */
export function parseRRule(raw: string | null | undefined): RecurrenceRule | null {
  const text = (raw ?? '').trim().replace(/^RRULE:/i, '');
  if (!text) return null;
  const parts = new Map<string, string>();
  for (const piece of text.split(';')) {
    const [k, v] = piece.split('=');
    if (!k || v === undefined || parts.has(k.toUpperCase())) return null;
    parts.set(k.toUpperCase(), v.toUpperCase());
  }
  const freq = parts.get('FREQ') as Freq | undefined;
  if (!freq || !FREQS.includes(freq)) return null;
  const rule: RecurrenceRule = { freq, interval: 1 };
  for (const [key, value] of parts) {
    if (key === 'FREQ') continue;
    if (key === 'INTERVAL') {
      const n = Number(value);
      if (!Number.isInteger(n) || n < 1 || n > MAX_INTERVAL) return null;
      rule.interval = n;
    } else if (key === 'COUNT') {
      const n = Number(value);
      if (!Number.isInteger(n) || n < 1 || n > MAX_COUNT) return null;
      rule.count = n;
    } else if (key === 'BYDAY') {
      const days = value.split(',');
      if (!days.every((d) => (WEEKDAYS as readonly string[]).includes(d))) return null;
      rule.byDay = days as Weekday[];
    } else if (key === 'BYMONTHDAY') {
      const days = value.split(',').map(Number);
      if (!days.every((d) => Number.isInteger(d) && d !== 0 && d >= -31 && d <= 31)) return null;
      rule.byMonthDay = days;
    } else if (key === 'UNTIL') {
      const until = parseUntil(value);
      if (!until) return null;
      Object.assign(rule, until);
    } else if (key !== 'WKST' || value !== 'MO') {
      return null;
    }
  }
  if (rule.count !== undefined && (rule.until || rule.untilDay)) return null;
  return rule;
}

const pad = (n: number, w = 2) => String(n).padStart(w, '0');

function formatUntil(d: Date): string {
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
}

/** Canonical text form (what is stored in `rrule`). */
export function formatRRule(rule: RecurrenceRule): string {
  const parts = [`FREQ=${rule.freq}`];
  if (rule.interval !== 1) parts.push(`INTERVAL=${rule.interval}`);
  if (rule.byDay?.length) parts.push(`BYDAY=${rule.byDay.join(',')}`);
  if (rule.byMonthDay?.length) parts.push(`BYMONTHDAY=${rule.byMonthDay.join(',')}`);
  if (rule.until) parts.push(`UNTIL=${formatUntil(rule.until)}`);
  else if (rule.untilDay) parts.push(`UNTIL=${rule.untilDay.replace(/-/g, '')}`);
  if (rule.count !== undefined) parts.push(`COUNT=${rule.count}`);
  return parts.join(';');
}

/** Structured repeat the agent tools and the REST API receive. */
export interface RepeatInput {
  freq: 'daily' | 'weekly' | 'monthly' | 'yearly' | Lowercase<Freq> | string;
  interval?: number;
  byDay?: string[];
  byMonthDay?: number[];
  /** Last day, `YYYY-MM-DD` (inclusive, in the item's timezone). */
  until?: string;
  count?: number;
}

/**
 * `RepeatInput` → rule, validated. A date-only `until` becomes the end of
 * that local day in `timezone`. Returns null for anything invalid.
 */
export function ruleFromRepeat(input: RepeatInput, timezone: string): RecurrenceRule | null {
  const freq = String(input.freq ?? '').toUpperCase() as Freq;
  if (!FREQS.includes(freq)) return null;
  const rule: RecurrenceRule = { freq, interval: input.interval ?? 1 };
  if (!Number.isInteger(rule.interval) || rule.interval < 1 || rule.interval > MAX_INTERVAL)
    return null;
  if (input.byDay?.length) {
    const days = [...new Set(input.byDay.map((d) => d.trim().toUpperCase().slice(0, 2)))];
    if (!days.every((d) => (WEEKDAYS as readonly string[]).includes(d))) return null;
    rule.byDay = days.sort(
      (a, b) => WEEKDAYS.indexOf(a as Weekday) - WEEKDAYS.indexOf(b as Weekday)
    ) as Weekday[];
  }
  if (input.byMonthDay?.length) {
    if (!input.byMonthDay.every((d) => Number.isInteger(d) && d !== 0 && d >= -31 && d <= 31))
      return null;
    rule.byMonthDay = [...new Set(input.byMonthDay)];
  }
  if (input.count !== undefined && input.until) return null;
  if (input.count !== undefined) {
    if (!Number.isInteger(input.count) || input.count < 1 || input.count > MAX_COUNT) return null;
    rule.count = input.count;
  }
  if (input.until) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(input.until.trim());
    if (!m) return null;
    const next = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + 1));
    const endOfDay = zonedTimeToUtc(
      {
        year: next.getUTCFullYear(),
        month: next.getUTCMonth() + 1,
        day: next.getUTCDate(),
        hour: 0,
        minute: 0,
      },
      timezone
    );
    rule.until = new Date(endOfDay.getTime() - 1000);
  }
  return rule;
}

// ── Calendar-day arithmetic (pure, on UTC dates standing for local days) ──

interface Day {
  y: number;
  m: number; // 1-12
  d: number;
}

const DAY_MS = 86_400_000;
const toNum = (day: Day) => Date.UTC(day.y, day.m - 1, day.d) / DAY_MS;
const fromNum = (n: number): Day => {
  const dt = new Date(n * DAY_MS);
  return { y: dt.getUTCFullYear(), m: dt.getUTCMonth() + 1, d: dt.getUTCDate() };
};
const daysInMonth = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
/** 0 = Monday … 6 = Sunday. */
const mondayIndex = (n: number) => (((n + 3) % 7) + 7) % 7;
const keyOf = (day: Day) => `${day.y}-${pad(day.m)}-${pad(day.d)}`;

/** Candidate local days of period `k` (sorted). */
function periodDays(rule: RecurrenceRule, base: Day, k: number): Day[] {
  const step = k * rule.interval;
  switch (rule.freq) {
    case 'DAILY': {
      const day = fromNum(toNum(base) + step);
      if (rule.byDay && !rule.byDay.includes(WEEKDAYS[mondayIndex(toNum(day))]!)) return [];
      return [day];
    }
    case 'WEEKLY': {
      const baseNum = toNum(base);
      const weekStart = baseNum - mondayIndex(baseNum) + step * 7;
      const days = rule.byDay?.length
        ? rule.byDay.map((d) => WEEKDAYS.indexOf(d))
        : [mondayIndex(baseNum)];
      return [...new Set(days)].sort((a, b) => a - b).map((i) => fromNum(weekStart + i));
    }
    case 'MONTHLY': {
      const total = base.y * 12 + (base.m - 1) + step;
      const y = Math.floor(total / 12);
      const m = (total % 12) + 1;
      const dim = daysInMonth(y, m);
      const wanted = rule.byMonthDay?.length ? rule.byMonthDay : [base.d];
      const days = wanted.map((d) => (d < 0 ? dim + d + 1 : d)).filter((d) => d >= 1 && d <= dim);
      return [...new Set(days)].sort((a, b) => a - b).map((d) => ({ y, m, d }));
    }
    case 'YEARLY': {
      const y = base.y + step;
      return base.d <= daysInMonth(y, base.m) ? [{ y, m: base.m, d: base.d }] : [];
    }
  }
}

/** Whole periods between the base day and `day` (for skipping ahead). */
function periodsBetween(rule: RecurrenceRule, base: Day, day: Day): number {
  switch (rule.freq) {
    case 'DAILY':
      return toNum(day) - toNum(base);
    case 'WEEKLY': {
      const a = toNum(base) - mondayIndex(toNum(base));
      const b = toNum(day) - mondayIndex(toNum(day));
      return Math.floor((b - a) / 7);
    }
    case 'MONTHLY':
      return day.y * 12 + day.m - (base.y * 12 + base.m);
    case 'YEARLY':
      return day.y - base.y;
  }
}

export interface ExpandOptions {
  /** Stop after this many occurrences in the window. */
  limit?: number;
}

/**
 * Occurrence starts (UTC instants) of `series` with start in `[from, to)`,
 * ascending. A one-off item (no or invalid rule) yields its start when inside
 * the window. EXDATEs are removed after COUNT is applied (RFC 5545).
 */
export function expandOccurrences(
  series: Series,
  from: Date,
  to: Date,
  opts: ExpandOptions = {}
): Date[] {
  const limit = opts.limit ?? Number.POSITIVE_INFINITY;
  const inWindow = (t: number) => t >= from.getTime() && t < to.getTime();
  const rule = series.rrule ? parseRRule(series.rrule) : null;
  if (!rule) {
    const t = series.start.getTime();
    const skipped = series.exdates?.some((x) => x.getTime() === t);
    return inWindow(t) && !skipped && limit > 0 ? [series.start] : [];
  }
  if (from.getTime() >= to.getTime() || limit <= 0) return [];

  const tz = series.timezone;
  const p = localParts(series.start, tz);
  const base: Day = { y: p.year, m: p.month, d: p.day };
  const baseNum = toNum(base);
  const excluded = new Set((series.exdates ?? []).map((x) => x.getTime()));
  const out: Date[] = [];

  // Without COUNT nothing before the window matters: jump close to it.
  let k = 0;
  if (rule.count === undefined && from.getTime() > series.start.getTime()) {
    const fp = localParts(from, tz);
    const periods = periodsBetween(rule, base, { y: fp.year, m: fp.month, d: fp.day });
    k = Math.max(0, Math.floor(periods / rule.interval) - 1);
  }

  let produced = 0;
  for (let steps = 0; steps < MAX_STEPS; k++, steps++) {
    for (const day of periodDays(rule, base, k)) {
      if (toNum(day) < baseNum) continue;
      if (rule.untilDay && keyOf(day) > rule.untilDay) return out;
      const instant = zonedTimeToUtc(
        { year: day.y, month: day.m, day: day.d, hour: p.hour, minute: p.minute, second: p.second },
        tz
      );
      const t = instant.getTime();
      if (rule.until && t > rule.until.getTime()) return out;
      produced += 1;
      if (rule.count !== undefined && produced > rule.count) return out;
      if (t >= to.getTime()) return out;
      if (inWindow(t) && !excluded.has(t)) {
        out.push(instant);
        if (out.length >= limit) return out;
      }
    }
  }
  return out;
}

/** First occurrence strictly after `after`, or null when the series ended. */
export function nextOccurrence(series: Series, after: Date): Date | null {
  const from = new Date(after.getTime() + 1);
  // Far enough for a leap-day yearly rule; the expansion skips ahead.
  const to = new Date(after.getTime() + 10 * 366 * DAY_MS);
  return expandOccurrences(series, from, to, { limit: 1 })[0] ?? null;
}

/** True when `rrule` is a valid rule of the supported subset. */
export function isRecurring(rrule: string | null | undefined): boolean {
  return parseRRule(rrule) !== null;
}

/** Local `YYYY-MM-DD` of an occurrence (grouping helper). */
export function occurrenceDay(instant: Date, timezone: string): string {
  return dayKey(instant, timezone);
}

/** Structured view of a stored rule for tool results and the UI. */
export interface RepeatView {
  freq: Lowercase<Freq>;
  interval: number;
  byDay?: Weekday[];
  byMonthDay?: number[];
  until?: string;
  count?: number;
}

export function repeatView(rrule: string | null | undefined, timezone: string): RepeatView | null {
  const rule = parseRRule(rrule);
  if (!rule) return null;
  return {
    freq: rule.freq.toLowerCase() as Lowercase<Freq>,
    interval: rule.interval,
    ...(rule.byDay ? { byDay: rule.byDay } : {}),
    ...(rule.byMonthDay ? { byMonthDay: rule.byMonthDay } : {}),
    ...(rule.until
      ? { until: dayKey(rule.until, timezone) }
      : rule.untilDay
        ? { until: rule.untilDay }
        : {}),
    ...(rule.count !== undefined ? { count: rule.count } : {}),
  };
}
