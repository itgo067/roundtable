import type { RepeatView } from './assistant-api';

type T = (key: string, options?: Record<string, unknown>) => string;

/**
 * Calendar helpers for the native agenda UI. Days are local `YYYY-MM-DD`
 * strings (the API speaks the same), so no time zone math happens here: the
 * API already resolved every occurrence in the user's zone.
 */

/** Today's local day in the browser zone (or `timeZone`). */
export function localDayKey(date: Date = new Date(), timeZone?: string): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(date);
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

const toUtc = (day: string) => {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, d!));
};
const fromUtc = (d: Date) => d.toISOString().slice(0, 10);

export function addDays(day: string, n: number): string {
  const d = toUtc(day);
  d.setUTCDate(d.getUTCDate() + n);
  return fromUtc(d);
}

/** Monday of the week that contains `day`. */
export function weekStart(day: string): string {
  const dow = (toUtc(day).getUTCDay() + 6) % 7;
  return addDays(day, -dow);
}

/** The 7 days of the week that contains `day`, Monday first. */
export function weekDays(day: string): string[] {
  const start = weekStart(day);
  return Array.from({ length: 7 }, (_, i) => addDays(start, i));
}

/** 6 × 7 grid (Monday first) covering the month of `day`. */
export function monthGrid(day: string): string[] {
  const first = `${day.slice(0, 7)}-01`;
  const start = weekStart(first);
  return Array.from({ length: 42 }, (_, i) => addDays(start, i));
}

/** First day of the month `delta` months away from `day`'s month. */
export function shiftMonth(day: string, delta: number): string {
  const d = toUtc(`${day.slice(0, 7)}-01`);
  d.setUTCMonth(d.getUTCMonth() + delta);
  return fromUtc(d);
}

/** «lun 9 nov» / «Mon, Nov 9». */
export function dayLabel(
  day: string,
  lang: string,
  opts: Intl.DateTimeFormatOptions = { weekday: 'short', day: 'numeric', month: 'short' }
): string {
  try {
    return new Intl.DateTimeFormat(lang, { ...opts, timeZone: 'UTC' })
      .format(toUtc(day))
      .replace(/\./g, '');
  } catch {
    return day;
  }
}

/** «noviembre de 2026» / «November 2026». */
export function monthLabel(day: string, lang: string): string {
  return dayLabel(day, lang, { month: 'long', year: 'numeric' });
}

/** `HH:mm` from a `YYYY-MM-DD HH:mm` local string (empty for all-day). */
export function timeOf(local: string | null | undefined): string {
  return local && local.length >= 16 ? local.slice(11, 16) : '';
}

/**
 * A local `YYYY-MM-DD[ HH:mm]` in words: «Hoy · 16:00», «Mañana», «vie 13 nov
 * · 09:30» (the year only when it is not this one). `today` is the local day
 * key (defaults to the browser's).
 */
export function whenLabel(
  local: string | null | undefined,
  lang: string,
  t: T,
  today: string = localDayKey()
): string {
  if (!local || !/^\d{4}-\d{2}-\d{2}/.test(local)) return local ?? '';
  const day = local.slice(0, 10);
  const word =
    day === today
      ? t('agenda.when.today')
      : day === addDays(today, 1)
        ? t('agenda.when.tomorrow')
        : day === addDays(today, -1)
          ? t('agenda.when.yesterday')
          : dayLabel(day, lang, {
              weekday: 'short',
              day: 'numeric',
              month: 'short',
              ...(day.slice(0, 4) !== today.slice(0, 4) ? { year: 'numeric' } : {}),
            });
  const time = timeOf(local);
  return time ? `${word} · ${time}` : word;
}

/** «America/Guayaquil» → «Guayaquil (GMT-5)»: the city in words and its offset. */
export function zoneLabel(zone: string, lang: string): string {
  const city = (zone.split('/').pop() ?? zone).replace(/_/g, ' ');
  try {
    const offset = new Intl.DateTimeFormat(lang, { timeZone: zone, timeZoneName: 'shortOffset' })
      .formatToParts(new Date())
      .find((p) => p.type === 'timeZoneName')?.value;
    return offset && offset !== city ? `${city} (${offset})` : city;
  } catch {
    return city;
  }
}

const WEEKDAY_INDEX: Record<string, number> = { MO: 0, TU: 1, WE: 2, TH: 3, FR: 4, SA: 5, SU: 6 };

function weekdayNames(days: readonly string[], lang: string): string {
  // 2024-01-01 was a Monday.
  const names = days
    .filter((d) => d in WEEKDAY_INDEX)
    .sort((a, b) => WEEKDAY_INDEX[a]! - WEEKDAY_INDEX[b]!)
    .map((d) => dayLabel(addDays('2024-01-01', WEEKDAY_INDEX[d]!), lang, { weekday: 'long' }));
  try {
    return new Intl.ListFormat(lang, { style: 'long', type: 'conjunction' }).format(names);
  } catch {
    return names.join(', ');
  }
}

/** «Cada lunes y jueves», «Cada mes, el día 15», «Cada día · hasta el 30 nov». */
export function repeatLabel(
  repeat: RepeatView | null | undefined,
  t: T,
  lang: string
): string | null {
  if (!repeat) return null;
  const n = repeat.interval ?? 1;
  let base: string;
  switch (repeat.freq) {
    case 'daily':
      base = n > 1 ? t('agenda.repeat.dailyN', { count: n }) : t('agenda.repeat.daily');
      break;
    case 'weekly': {
      const days = repeat.byDay?.length ? weekdayNames(repeat.byDay, lang) : '';
      if (n > 1)
        base = days
          ? t('agenda.repeat.weeklyNOn', { count: n, days })
          : t('agenda.repeat.weeklyN', { count: n });
      else base = days ? t('agenda.repeat.weeklyOn', { days }) : t('agenda.repeat.weekly');
      break;
    }
    case 'monthly':
      if (repeat.byMonthDay?.length === 1 && repeat.byMonthDay[0] === -1)
        base = t('agenda.repeat.monthlyLast');
      else if (repeat.byMonthDay?.length)
        base = t('agenda.repeat.monthlyOn', { days: repeat.byMonthDay.join(', ') });
      else base = n > 1 ? t('agenda.repeat.monthlyN', { count: n }) : t('agenda.repeat.monthly');
      break;
    default:
      base = t('agenda.repeat.yearly');
  }
  if (repeat.until)
    return `${base} · ${t('agenda.repeat.until', { day: dayLabel(repeat.until, lang, { day: 'numeric', month: 'short' }) })}`;
  if (repeat.count) return `${base} · ${t('agenda.repeat.times', { count: repeat.count })}`;
  return base;
}
