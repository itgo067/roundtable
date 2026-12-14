import { describe, expect, it } from 'vitest';
import type { AgendaEvent, EventOverride } from './agenda-types';
import { DEFAULT_EVENT_MINUTES, eventOccurrences } from './occurrences';
import { zonedTimeToUtc } from './time';

const tz = 'America/Guayaquil';
const at = (d: number, h = 9, mi = 0) =>
  zonedTimeToUtc({ year: 2026, month: 11, day: d, hour: h, minute: mi }, tz);

function ev(over: Partial<AgendaEvent> = {}): AgendaEvent {
  return {
    id: 'e1',
    userId: 'u1',
    title: 'Equipo',
    notes: null,
    location: null,
    start: at(9),
    end: at(9, 10),
    allDay: false,
    timezone: tz,
    rrule: 'FREQ=WEEKLY;BYDAY=MO',
    exdates: [],
    alertsMin: [],
    conversationId: null,
    source: 'native',
    status: 'confirmed',
    createdAt: at(1),
    ...over,
  };
}

describe('eventOccurrences', () => {
  it('expands a weekly event and keeps its duration', () => {
    const out = eventOccurrences(ev(), [], at(1, 0), at(30, 23));
    expect(out.map((o) => o.start.toISOString().slice(0, 10))).toEqual([
      '2026-11-09',
      '2026-11-16',
      '2026-11-23',
      '2026-11-30',
    ]);
    expect(out.every((o) => o.end.getTime() - o.start.getTime() === 3_600_000)).toBe(true);
    expect(out[0]).toMatchObject({ title: 'Equipo', moved: false, hasEnd: true });
  });

  it('applies a moved occurrence (override) and keeps its original start as the key', () => {
    const overrides: EventOverride[] = [
      {
        eventId: 'e1',
        originalStart: at(16),
        start: at(17, 11),
        end: null,
        title: 'Equipo (movida)',
      },
    ];
    const out = eventOccurrences(ev(), overrides, at(15, 0), at(18, 0));
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ title: 'Equipo (movida)', moved: true });
    expect(out[0]!.originalStart.toISOString()).toBe(at(16).toISOString());
    expect(out[0]!.start.toISOString()).toBe(at(17, 11).toISOString());
    expect(out[0]!.end.getTime() - out[0]!.start.getTime()).toBe(3_600_000);
  });

  it('an occurrence moved out of the window leaves it; one moved into it enters', () => {
    const overrides: EventOverride[] = [
      { eventId: 'e1', originalStart: at(16), start: at(18, 9), end: at(18, 10), title: null },
    ];
    expect(eventOccurrences(ev(), overrides, at(16, 0), at(17, 0))).toHaveLength(0);
    expect(eventOccurrences(ev(), overrides, at(18, 0), at(19, 0))).toHaveLength(1);
  });

  it('a one-off event without end lasts the default duration; overlapping ones are included', () => {
    const one = ev({ rrule: null, end: null, start: at(12, 23, 30) });
    const out = eventOccurrences(one, [], at(13, 0), at(14, 0));
    expect(out).toHaveLength(1);
    expect(out[0]!.hasEnd).toBe(false);
    expect(out[0]!.end.getTime() - out[0]!.start.getTime()).toBe(DEFAULT_EVENT_MINUTES * 60_000);
  });

  it('all-day events cover their whole local day', () => {
    const day = ev({ rrule: null, allDay: true, start: at(12, 0), end: null });
    expect(eventOccurrences(day, [], at(12, 0), at(13, 0))).toHaveLength(1);
    expect(eventOccurrences(day, [], at(13, 0), at(14, 0))).toHaveLength(0);
    expect(eventOccurrences(day, [], at(11, 0), at(12, 0))).toHaveLength(0);
  });

  it('cancelled events have no occurrences', () => {
    expect(eventOccurrences(ev({ status: 'cancelled' }), [], at(1, 0), at(30, 0))).toEqual([]);
  });
});
