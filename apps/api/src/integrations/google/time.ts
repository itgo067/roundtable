/**
 * Timezone helpers for the calendar tools. Models reason in the user's local
 * wall-clock time ("tomorrow at 10"), so the tools accept local date-times and
 * resolve them in the user's IANA timezone with `Intl` (no tz database dep).
 */

const LOCAL_RE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?$/;
const OFFSET_RE = /(?:Z|[+-]\d{2}:?\d{2})$/i;

export function isValidTimeZone(tz: string | undefined | null): tz is string {
  if (!tz) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Offset (ms) of `timeZone` from UTC at the given instant. */
export function timeZoneOffsetMs(instant: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(instant));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const asUtc = Date.UTC(
    get('year'),
    get('month') - 1,
    get('day'),
    get('hour'),
    get('minute'),
    get('second')
  );
  return asUtc - Math.floor(instant / 1000) * 1000;
}

export function hasExplicitOffset(value: string): boolean {
  return OFFSET_RE.test(value.trim()) && value.includes('T');
}

/**
 * Parses a date-time into an epoch instant. A value with an explicit offset
 * (`…Z`, `…-05:00`) is absolute; a local one (`2026-11-09T10:00`, or a bare
 * date = midnight) is interpreted in `timeZone`. Returns null when invalid.
 */
export function toInstant(value: string, timeZone: string): number | null {
  const v = value.trim();
  if (hasExplicitOffset(v)) {
    const t = Date.parse(v);
    return Number.isNaN(t) ? null : t;
  }
  const m = LOCAL_RE.exec(v);
  if (!m) return null;
  const [, y, mo, d, h = '0', mi = '0', s = '0'] = m;
  const wall = Date.UTC(+y!, +mo! - 1, +d!, +h, +mi, +s);
  const check = new Date(wall);
  if (check.getUTCMonth() !== +mo! - 1 || check.getUTCDate() !== +d! || +h > 23 || +mi > 59) {
    return null;
  }
  // Two passes handle DST transitions (the offset at the guess may differ).
  let t = wall - timeZoneOffsetMs(wall, timeZone);
  const second = wall - timeZoneOffsetMs(t, timeZone);
  if (second !== t) t = second;
  return t;
}

/** Normalizes a local date-time to `YYYY-MM-DDTHH:mm:ss` (what Calendar wants with a timeZone). */
export function normalizeLocalDateTime(value: string): string | null {
  const m = LOCAL_RE.exec(value.trim());
  if (!m) return null;
  const [, y, mo, d, h = '00', mi = '00', s = '00'] = m;
  return `${y}-${mo}-${d}T${h}:${mi}:${s}`;
}
