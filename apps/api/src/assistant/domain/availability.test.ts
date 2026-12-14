import { describe, expect, it } from 'vitest';
import { dayBounds, findConflicts, freeSlots, parseDay } from './availability';
import { zonedTimeToUtc } from './time';

const tz = 'America/Guayaquil';
const at = (h: number, mi = 0, d = 12) =>
  zonedTimeToUtc({ year: 2026, month: 11, day: d, hour: h, minute: mi }, tz);
const fmt = (slots: Array<{ start: Date; end: Date }>) =>
  slots.map((s) => `${s.start.toISOString().slice(11, 16)}-${s.end.toISOString().slice(11, 16)}`);

describe('parseDay / dayBounds', () => {
  it('accepts YYYY-MM-DD only and gives the local day as UTC instants', () => {
    expect(parseDay('2026-11-12')).toEqual({ year: 2026, month: 11, day: 12 });
    expect(parseDay('2026-13-01')).toBeNull();
    expect(parseDay('mañana')).toBeNull();
    const b = dayBounds('2026-11-12', tz);
    expect(b.start.toISOString()).toBe('2026-11-12T05:00:00.000Z');
    expect(b.end.toISOString()).toBe('2026-11-13T05:00:00.000Z');
  });
});

describe('freeSlots', () => {
  it('is the working day minus busy time (default 08:00–18:00)', () => {
    const slots = freeSlots({
      day: '2026-11-12',
      timezone: tz,
      busy: [
        { start: at(9), end: at(12) },
        { start: at(14), end: at(15) },
      ],
    });
    // 08-09, 12-14, 15-18 local = 13-14Z, 17-19Z, 20-23Z
    expect(fmt(slots)).toEqual(['13:00-14:00', '17:00-19:00', '20:00-23:00']);
    expect(slots.map((s) => s.minutes)).toEqual([60, 120, 180]);
  });

  it('merges overlapping events and honours a minimum length', () => {
    const slots = freeSlots({
      day: '2026-11-12',
      timezone: tz,
      busy: [
        { start: at(8, 30), end: at(10) },
        { start: at(9, 30), end: at(11) },
        { start: at(11, 20), end: at(17) },
      ],
      minMinutes: 60,
    });
    // 08:00-08:30 and 11:00-11:20 are too short; 17:00-18:00 is the only hour.
    expect(fmt(slots)).toEqual(['22:00-23:00']);
    const short = freeSlots({
      day: '2026-11-12',
      timezone: tz,
      busy: [{ start: at(8, 30), end: at(17, 30) }],
      minMinutes: 30,
    });
    expect(fmt(short)).toEqual(['13:00-13:30', '22:30-23:00']);
  });

  it('uses custom working hours', () => {
    const slots = freeSlots({
      day: '2026-11-12',
      timezone: tz,
      workStart: '10:00',
      workEnd: '12:00',
      busy: [],
    });
    expect(fmt(slots)).toEqual(['15:00-17:00']);
  });

  it('all-day events do not block time', () => {
    const slots = freeSlots({
      day: '2026-11-12',
      timezone: tz,
      busy: [{ start: at(0), end: at(0, 0, 13), allDay: true }],
    });
    expect(fmt(slots)).toEqual(['13:00-23:00']);
  });

  it('never offers time already past', () => {
    const slots = freeSlots({ day: '2026-11-12', timezone: tz, busy: [], notBefore: at(15, 10) });
    expect(fmt(slots)).toEqual(['20:10-23:00']);
  });

  it('returns nothing for an invalid day or inverted hours', () => {
    expect(freeSlots({ day: 'x', timezone: tz, busy: [] })).toEqual([]);
    expect(
      freeSlots({ day: '2026-11-12', timezone: tz, workStart: '18:00', workEnd: '08:00', busy: [] })
    ).toEqual([]);
  });
});

describe('findConflicts', () => {
  it('finds timed events that overlap the new range (touching ends do not count)', () => {
    const busy = [
      { id: 'a', start: at(10), end: at(11) },
      { id: 'b', start: at(11), end: at(12) },
      { id: 'c', start: at(0), end: at(0, 0, 13), allDay: true },
    ];
    expect(findConflicts({ start: at(10, 30), end: at(11, 30) }, busy).map((c) => c.id)).toEqual([
      'a',
      'b',
    ]);
    expect(findConflicts({ start: at(9), end: at(10) }, busy)).toEqual([]);
  });
});
