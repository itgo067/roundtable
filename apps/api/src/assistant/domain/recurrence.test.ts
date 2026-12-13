import { describe, expect, it } from 'vitest';
import {
  expandOccurrences,
  formatRRule,
  nextOccurrence,
  parseRRule,
  ruleFromRepeat,
  type Series,
} from './recurrence';
import { zonedTimeToUtc } from './time';

const iso = (d: Date) => d.toISOString();
const at = (tz: string, y: number, mo: number, d: number, h = 9, mi = 0) =>
  zonedTimeToUtc({ year: y, month: mo, day: d, hour: h, minute: mi }, tz);

describe('RRULE subset: parse and format', () => {
  it('round-trips the supported parts', () => {
    const rule = parseRRule('FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;COUNT=10');
    expect(rule).toEqual({ freq: 'WEEKLY', interval: 2, byDay: ['MO', 'WE'], count: 10 });
    expect(formatRRule(rule!)).toBe('FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;COUNT=10');
  });

  it('accepts the RRULE: prefix, UNTIL as a UTC instant or a date, BYMONTHDAY', () => {
    expect(parseRRule('RRULE:FREQ=MONTHLY;BYMONTHDAY=31,-1;UNTIL=20271231T235959Z')).toEqual({
      freq: 'MONTHLY',
      interval: 1,
      byMonthDay: [31, -1],
      until: new Date('2027-12-31T23:59:59Z'),
    });
    expect(parseRRule('FREQ=DAILY;UNTIL=20261130')).toEqual({
      freq: 'DAILY',
      interval: 1,
      untilDay: '2026-11-30',
    });
  });

  it('rejects anything outside the subset', () => {
    expect(parseRRule('')).toBeNull();
    expect(parseRRule('FREQ=HOURLY')).toBeNull();
    expect(parseRRule('FREQ=WEEKLY;BYDAY=XX')).toBeNull();
    expect(parseRRule('FREQ=WEEKLY;BYSETPOS=1')).toBeNull();
    expect(parseRRule('FREQ=DAILY;COUNT=0')).toBeNull();
    expect(parseRRule('FREQ=DAILY;INTERVAL=-1')).toBeNull();
    expect(parseRRule('FREQ=DAILY;COUNT=2;UNTIL=20261130')).toBeNull();
  });

  it('builds a rule from the structured repeat the tools receive', () => {
    expect(ruleFromRepeat({ freq: 'weekly', byDay: ['mo'] }, 'America/Guayaquil')).toEqual({
      freq: 'WEEKLY',
      interval: 1,
      byDay: ['MO'],
    });
    // A date-only end is the end of that local day.
    expect(
      ruleFromRepeat({ freq: 'daily', interval: 2, until: '2026-11-30' }, 'America/Guayaquil')
    ).toEqual({
      freq: 'DAILY',
      interval: 2,
      until: new Date('2026-12-01T04:59:59Z'),
    });
    expect(ruleFromRepeat({ freq: 'monthly', count: 3, until: '2026-12-01' }, 'UTC')).toBeNull();
  });
});

describe('expandOccurrences', () => {
  const tz = 'America/Guayaquil';

  it('expands a daily rule inside the window [from, to)', () => {
    const s: Series = { start: at(tz, 2026, 11, 9), timezone: tz, rrule: 'FREQ=DAILY' };
    const out = expandOccurrences(s, at(tz, 2026, 11, 10, 0), at(tz, 2026, 11, 13, 0));
    expect(out.map(iso)).toEqual([
      '2026-11-10T14:00:00.000Z',
      '2026-11-11T14:00:00.000Z',
      '2026-11-12T14:00:00.000Z',
    ]);
  });

  it('returns the single start for a one-off item, only when in the window', () => {
    const s: Series = { start: at(tz, 2026, 11, 12, 10), timezone: tz };
    expect(expandOccurrences(s, at(tz, 2026, 11, 12, 0), at(tz, 2026, 11, 13, 0))).toHaveLength(1);
    expect(expandOccurrences(s, at(tz, 2026, 11, 13, 0), at(tz, 2026, 11, 14, 0))).toHaveLength(0);
  });

  it('weekly on several weekdays, with an interval', () => {
    // Monday 2026-11-09.
    const s: Series = {
      start: at(tz, 2026, 11, 9),
      timezone: tz,
      rrule: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,TH',
    };
    const out = expandOccurrences(s, at(tz, 2026, 11, 1, 0), at(tz, 2026, 12, 1, 0));
    expect(out.map((d) => iso(d).slice(0, 10))).toEqual([
      '2026-11-09',
      '2026-11-12',
      '2026-11-23',
      '2026-11-26',
    ]);
  });

  it('weekly without BYDAY repeats on the weekday of the start', () => {
    const s: Series = { start: at(tz, 2026, 11, 11), timezone: tz, rrule: 'FREQ=WEEKLY' };
    const out = expandOccurrences(s, at(tz, 2026, 11, 1, 0), at(tz, 2026, 11, 30, 0));
    expect(out.map((d) => iso(d).slice(0, 10))).toEqual(['2026-11-11', '2026-11-18', '2026-11-25']);
  });

  it('monthly by day of month skips months without that day; -1 is the last day', () => {
    const s: Series = { start: at(tz, 2027, 1, 31), timezone: tz, rrule: 'FREQ=MONTHLY' };
    const out = expandOccurrences(s, at(tz, 2027, 1, 1, 0), at(tz, 2027, 6, 1, 0));
    expect(out.map((d) => iso(d).slice(0, 10))).toEqual(['2027-01-31', '2027-03-31', '2027-05-31']);
    const last: Series = {
      start: at(tz, 2027, 1, 31),
      timezone: tz,
      rrule: 'FREQ=MONTHLY;BYMONTHDAY=-1',
    };
    const out2 = expandOccurrences(last, at(tz, 2027, 1, 1, 0), at(tz, 2027, 4, 1, 0));
    expect(out2.map((d) => iso(d).slice(0, 10))).toEqual([
      '2027-01-31',
      '2027-02-28',
      '2027-03-31',
    ]);
  });

  it('yearly on 29 February only happens in leap years', () => {
    const s: Series = { start: at(tz, 2028, 2, 29), timezone: tz, rrule: 'FREQ=YEARLY' };
    const out = expandOccurrences(s, at(tz, 2028, 1, 1, 0), at(tz, 2037, 1, 1, 0));
    expect(out.map((d) => iso(d).slice(0, 10))).toEqual(['2028-02-29', '2032-02-29', '2036-02-29']);
  });

  it('stops at UNTIL (inclusive) and at COUNT', () => {
    const until: Series = {
      start: at(tz, 2026, 11, 9),
      timezone: tz,
      rrule: formatRRule({ freq: 'DAILY', interval: 1, until: at(tz, 2026, 11, 11) }),
    };
    expect(expandOccurrences(until, at(tz, 2026, 11, 1), at(tz, 2026, 12, 1))).toHaveLength(3);
    const count: Series = { start: at(tz, 2026, 11, 9), timezone: tz, rrule: 'FREQ=DAILY;COUNT=4' };
    expect(expandOccurrences(count, at(tz, 2026, 11, 1), at(tz, 2026, 12, 1))).toHaveLength(4);
    // COUNT counts from the start, even when the window begins later.
    expect(expandOccurrences(count, at(tz, 2026, 11, 11, 0), at(tz, 2026, 12, 1))).toHaveLength(2);
    const day: Series = {
      start: at(tz, 2026, 11, 9),
      timezone: tz,
      rrule: 'FREQ=DAILY;UNTIL=20261110',
    };
    expect(expandOccurrences(day, at(tz, 2026, 11, 1), at(tz, 2026, 12, 1))).toHaveLength(2);
  });

  it('skips EXDATE occurrences (they still count for COUNT)', () => {
    const s: Series = {
      start: at(tz, 2026, 11, 9),
      timezone: tz,
      rrule: 'FREQ=WEEKLY;COUNT=3',
      exdates: [at(tz, 2026, 11, 16)],
    };
    const out = expandOccurrences(s, at(tz, 2026, 11, 1), at(tz, 2027, 1, 1));
    expect(out.map((d) => iso(d).slice(0, 10))).toEqual(['2026-11-09', '2026-11-23']);
  });

  it('honours a limit and stays fast for far windows', () => {
    const s: Series = { start: at(tz, 2026, 1, 1), timezone: tz, rrule: 'FREQ=DAILY' };
    const t0 = Date.now();
    const out = expandOccurrences(s, at(tz, 2036, 1, 1, 0), at(tz, 2036, 12, 31), { limit: 5 });
    expect(out).toHaveLength(5);
    expect(iso(out[0]!).slice(0, 10)).toBe('2036-01-01');
    expect(Date.now() - t0).toBeLessThan(200);
  });
});

describe('expandOccurrences across DST: same local time on both sides', () => {
  it('America/New_York (DST ends 2026-11-01)', () => {
    const tz = 'America/New_York';
    const s: Series = { start: at(tz, 2026, 10, 26), timezone: tz, rrule: 'FREQ=WEEKLY;BYDAY=MO' };
    const out = expandOccurrences(s, at(tz, 2026, 10, 25, 0), at(tz, 2026, 11, 10, 0));
    expect(out.map(iso)).toEqual([
      '2026-10-26T13:00:00.000Z',
      '2026-11-02T14:00:00.000Z',
      '2026-11-09T14:00:00.000Z',
    ]);
  });

  it('America/New_York (DST starts 2026-03-08): 02:30 does not exist, it moves forward', () => {
    const tz = 'America/New_York';
    const s: Series = { start: at(tz, 2026, 3, 7, 2, 30), timezone: tz, rrule: 'FREQ=DAILY' };
    const out = expandOccurrences(s, at(tz, 2026, 3, 7, 0), at(tz, 2026, 3, 10, 0));
    expect(out.map(iso)).toEqual([
      '2026-03-07T07:30:00.000Z',
      '2026-03-08T07:30:00.000Z', // 03:30 EDT
      '2026-03-09T06:30:00.000Z',
    ]);
  });

  it('Europe/Madrid (DST ends 2026-10-25)', () => {
    const tz = 'Europe/Madrid';
    const s: Series = { start: at(tz, 2026, 10, 23), timezone: tz, rrule: 'FREQ=DAILY' };
    const out = expandOccurrences(s, at(tz, 2026, 10, 24, 0), at(tz, 2026, 10, 27, 0));
    expect(out.map(iso)).toEqual([
      '2026-10-24T07:00:00.000Z',
      '2026-10-25T08:00:00.000Z',
      '2026-10-26T08:00:00.000Z',
    ]);
  });

  it('America/Guayaquil (no DST) keeps the same UTC hour all year', () => {
    const tz = 'America/Guayaquil';
    const s: Series = { start: at(tz, 2026, 1, 5), timezone: tz, rrule: 'FREQ=MONTHLY' };
    const out = expandOccurrences(s, at(tz, 2026, 1, 1), at(tz, 2027, 1, 1));
    expect(out).toHaveLength(12);
    expect(new Set(out.map((d) => d.getUTCHours()))).toEqual(new Set([14]));
  });
});

describe('nextOccurrence', () => {
  const tz = 'Europe/Madrid';
  it('finds the first occurrence strictly after an instant', () => {
    const s: Series = { start: at(tz, 2026, 10, 19), timezone: tz, rrule: 'FREQ=WEEKLY;BYDAY=MO' };
    expect(iso(nextOccurrence(s, at(tz, 2026, 10, 19))!)).toBe('2026-10-26T08:00:00.000Z');
    expect(iso(nextOccurrence(s, at(tz, 2026, 10, 18))!)).toBe('2026-10-19T07:00:00.000Z');
  });

  it('returns null when the series has ended', () => {
    const s: Series = { start: at(tz, 2026, 10, 19), timezone: tz, rrule: 'FREQ=DAILY;COUNT=2' };
    expect(nextOccurrence(s, at(tz, 2026, 10, 20))).toBeNull();
    expect(
      nextOccurrence({ start: at(tz, 2026, 10, 19), timezone: tz }, at(tz, 2026, 10, 19))
    ).toBeNull();
  });
});
