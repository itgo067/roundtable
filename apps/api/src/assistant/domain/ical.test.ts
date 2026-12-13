import { describe, expect, it } from 'vitest';
import type { AgendaEvent, EventOverride } from './agenda-types';
import { dayBounds } from './availability';
import { exportIcs, parseIcs } from './ical';
import { zonedTimeToUtc } from './time';

const NOW = new Date('2026-11-09T12:00:00Z');
const MAD = 'Europe/Madrid';
const at = (tz: string, y: number, mo: number, d: number, h: number, mi = 0) =>
  zonedTimeToUtc({ year: y, month: mo, day: d, hour: h, minute: mi }, tz);

const event = (over: Partial<AgendaEvent> = {}): AgendaEvent => ({
  id: 'e1',
  userId: 'u1',
  title: 'Equipo',
  notes: null,
  location: null,
  start: at(MAD, 2026, 10, 19, 9),
  end: at(MAD, 2026, 10, 19, 10),
  allDay: false,
  timezone: MAD,
  rrule: null,
  exdates: [],
  alertsMin: [],
  conversationId: null,
  source: 'native',
  status: 'confirmed',
  createdAt: NOW,
  ...over,
});

const lines = (ics: string) => ics.split('\r\n');

describe('exportIcs', () => {
  it('writes a calendar with VTIMEZONE, local times, RRULE, EXDATE, overrides and alarms', () => {
    const weekly = event({
      rrule: 'FREQ=WEEKLY;BYDAY=MO;COUNT=4',
      exdates: [at(MAD, 2026, 10, 26, 9)],
      alertsMin: [10, 1440],
      location: 'Sala 2',
      notes: 'Traer números',
    });
    const overrides: EventOverride[] = [
      {
        eventId: 'e1',
        originalStart: at(MAD, 2026, 11, 2, 9),
        start: at(MAD, 2026, 11, 2, 10),
        end: at(MAD, 2026, 11, 2, 11),
        title: 'Equipo (movida)',
      },
    ];
    const ics = exportIcs([weekly], overrides, { now: NOW });
    const l = lines(ics);
    expect(l[0]).toBe('BEGIN:VCALENDAR');
    expect(l).toContain('VERSION:2.0');
    expect(l).toContain('PRODID:-//Roundtable//Agenda//ES');
    expect(l).toContain('TZID:Europe/Madrid');
    expect(l).toContain('UID:e1@roundtable');
    expect(l).toContain('DTSTAMP:20261109T120000Z');
    expect(l).toContain('DTSTART;TZID=Europe/Madrid:20261019T090000');
    expect(l).toContain('DTEND;TZID=Europe/Madrid:20261019T100000');
    expect(l).toContain('RRULE:FREQ=WEEKLY;BYDAY=MO;COUNT=4');
    expect(l).toContain('EXDATE;TZID=Europe/Madrid:20261026T090000');
    expect(l).toContain('RECURRENCE-ID;TZID=Europe/Madrid:20261102T090000');
    expect(l).toContain('DTSTART;TZID=Europe/Madrid:20261102T100000');
    expect(l).toContain('SUMMARY:Equipo (movida)');
    expect(l).toContain('TRIGGER:-PT10M');
    expect(l).toContain('TRIGGER:-PT1440M');
    expect(l).toContain('LOCATION:Sala 2');
    expect(l).toContain('DESCRIPTION:Traer números');
    expect(l[l.length - 2]).toBe('END:VCALENDAR');
    expect(ics.endsWith('\r\n')).toBe(true);
  });

  it('builds VTIMEZONE from the real transitions', () => {
    const madrid = exportIcs([event()], [], { now: NOW });
    expect(madrid).toContain(
      'BEGIN:DAYLIGHT\r\nTZOFFSETFROM:+0100\r\nTZOFFSETTO:+0200\r\nTZNAME:CEST\r\nDTSTART:'
    );
    expect(madrid).toMatch(/BEGIN:DAYLIGHT[\s\S]*20260329T020000[\s\S]*END:DAYLIGHT/);
    expect(madrid).toMatch(/BEGIN:STANDARD[\s\S]*TZOFFSETFROM:\+0200\r\nTZOFFSETTO:\+0100/);
    expect(madrid).toMatch(/BEGIN:STANDARD[\s\S]*20261025T030000[\s\S]*END:STANDARD/);

    const ny = exportIcs([event({ timezone: 'America/New_York' })], [], { now: NOW });
    expect(ny).toMatch(/TZOFFSETFROM:-0500\r\nTZOFFSETTO:-0400/);
    expect(ny).toMatch(/BEGIN:DAYLIGHT[\s\S]*20260308T020000/);
    expect(ny).toMatch(/BEGIN:STANDARD[\s\S]*20261101T020000/);

    const gye = exportIcs([event({ timezone: 'America/Guayaquil' })], [], { now: NOW });
    expect(gye).toContain(
      'BEGIN:STANDARD\r\nTZOFFSETFROM:-0500\r\nTZOFFSETTO:-0500\r\nTZNAME:-05\r\nDTSTART:19700101T000000\r\nEND:STANDARD'
    );
    expect(gye).not.toContain('BEGIN:DAYLIGHT');
  });

  it('writes a date-only UNTIL of a timed series as the UTC end of that local day', () => {
    const ics = exportIcs([event({ rrule: 'FREQ=WEEKLY;BYDAY=MO;UNTIL=20261130' })], [], {
      now: NOW,
    });
    expect(lines(ics)).toContain('RRULE:FREQ=WEEKLY;BYDAY=MO;UNTIL=20261130T225959Z');
  });

  it('writes all-day events as dates with an exclusive end, UTC events with Z', () => {
    const allDay = event({
      id: 'a',
      allDay: true,
      start: dayBounds('2026-12-24', MAD).start,
      end: null,
      exdates: [],
    });
    const multi = event({
      id: 'b',
      allDay: true,
      start: dayBounds('2026-12-24', MAD).start,
      end: dayBounds('2026-12-26', MAD).end,
    });
    const utc = event({
      id: 'c',
      timezone: 'UTC',
      start: new Date('2026-11-10T15:00:00Z'),
      end: null,
    });
    const l = lines(exportIcs([allDay, multi, utc], [], { now: NOW }));
    expect(l).toContain('DTSTART;VALUE=DATE:20261224');
    expect(l).toContain('DTEND;VALUE=DATE:20261225');
    expect(l).toContain('DTEND;VALUE=DATE:20261227');
    expect(l).toContain('DTSTART:20261110T150000Z');
    expect(l.filter((x) => x === 'TZID:UTC')).toEqual([]);
  });

  it('skips cancelled events, escapes and folds at 75 octets', () => {
    const title = 'Reunión, sí; con \\ barra ' + '会議'.repeat(40);
    const ics = exportIcs(
      [
        event({ title, notes: 'línea 1\nlínea 2' }),
        event({ id: 'x', title: 'Borrado', status: 'cancelled' }),
      ],
      [],
      { now: NOW }
    );
    expect(ics).not.toContain('Borrado');
    expect(ics).toContain('SUMMARY:Reunión\\, sí\\; con \\\\ barra ');
    expect(ics).toContain('DESCRIPTION:línea 1\\nlínea 2');
    for (const line of lines(ics)) expect(Buffer.byteLength(line)).toBeLessThanOrEqual(75);
    const back = parseIcs(ics, 'UTC').events[0]!;
    expect(back.title).toBe(title);
    expect(back.notes).toBe('línea 1\nlínea 2');
  });
});

describe('parseIcs', () => {
  it('round trips a Madrid weekly series across DST with exdates, overrides and alerts', () => {
    const weekly = event({
      rrule: 'FREQ=WEEKLY;BYDAY=MO;COUNT=4',
      exdates: [at(MAD, 2026, 10, 26, 9)],
      alertsMin: [1440, 10],
      location: 'Sala 2',
    });
    const override: EventOverride = {
      eventId: 'e1',
      originalStart: at(MAD, 2026, 11, 2, 9),
      start: at(MAD, 2026, 11, 2, 10),
      end: at(MAD, 2026, 11, 2, 11),
      title: 'Equipo (movida)',
    };
    const { events, warnings } = parseIcs(exportIcs([weekly], [override], { now: NOW }), 'UTC');
    expect(warnings).toEqual([]);
    expect(events).toEqual([
      {
        uid: 'e1@roundtable',
        title: 'Equipo',
        notes: null,
        location: 'Sala 2',
        start: weekly.start,
        end: weekly.end,
        allDay: false,
        timezone: MAD,
        rrule: 'FREQ=WEEKLY;BYDAY=MO;COUNT=4',
        exdates: weekly.exdates,
        alertsMin: [10, 1440],
        overrides: [
          {
            originalStart: override.originalStart,
            start: override.start,
            end: override.end,
            title: 'Equipo (movida)',
          },
        ],
      },
    ]);
  });

  it('round trips all-day and multi-day events', () => {
    const allDay = event({
      id: 'a',
      allDay: true,
      start: dayBounds('2026-12-24', MAD).start,
      end: null,
    });
    const multi = event({
      id: 'b',
      allDay: true,
      start: dayBounds('2026-12-24', MAD).start,
      end: dayBounds('2026-12-26', MAD).end,
      rrule: 'FREQ=YEARLY',
    });
    const [a, b] = parseIcs(exportIcs([allDay, multi], [], { now: NOW }), MAD).events;
    expect(a).toMatchObject({ allDay: true, start: allDay.start, end: null, timezone: MAD });
    expect(b).toMatchObject({
      allDay: true,
      start: multi.start,
      end: multi.end,
      rrule: 'FREQ=YEARLY',
    });
  });

  it('reads an Apple / Google style file', () => {
    const text = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Apple Inc.//macOS 14.0//EN',
      'BEGIN:VTIMEZONE',
      'TZID:America/New_York',
      'BEGIN:STANDARD',
      'DTSTART:20071104T020000',
      'TZOFFSETFROM:-0400',
      'TZOFFSETTO:-0500',
      'RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU',
      'END:STANDARD',
      'END:VTIMEZONE',
      'BEGIN:VEVENT',
      'UID:abc-123',
      'RECURRENCE-ID;TZID=America/New_York:20261203T140000',
      'DTSTART;TZID=America/New_York:20261203T150000',
      'DTEND;TZID=America/New_York:20261203T160000',
      'SUMMARY:Clase (tarde)',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:abc-123',
      'DTSTART;TZID="America/New_York":20261105T140000',
      'DURATION:PT1H30M',
      'RRULE:FREQ=WEEKLY;UNTIL=20261203T190000Z;BYDAY=TH;WKST=SU',
      'EXDATE;TZID=America/New_York:20261112T140000,20261119T140000',
      'SUMMARY:Clase de',
      '  inglés',
      'LOCATION:Aula 3\\, edificio B',
      'BEGIN:VALARM',
      'ACTION:DISPLAY',
      'TRIGGER;RELATED=START:-PT15M',
      'END:VALARM',
      'BEGIN:VALARM',
      'TRIGGER:-P1D',
      'END:VALARM',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:abc-123',
      'RECURRENCE-ID;TZID=America/New_York:20261126T140000',
      'STATUS:CANCELLED',
      'DTSTART;TZID=America/New_York:20261126T140000',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:gone',
      'STATUS:CANCELLED',
      'DTSTART:20261110T150000Z',
      'SUMMARY:Cancelado',
      'END:VEVENT',
      'BEGIN:VTODO',
      'SUMMARY:No soy evento',
      'END:VTODO',
      'END:VCALENDAR',
    ].join('\r\n');
    const { events, warnings } = parseIcs(text, 'UTC');
    expect(warnings).toEqual([]);
    expect(events).toHaveLength(1);
    const e = events[0]!;
    expect(e).toMatchObject({
      uid: 'abc-123',
      title: 'Clase de inglés',
      location: 'Aula 3, edificio B',
      timezone: 'America/New_York',
      start: new Date('2026-11-05T19:00:00Z'),
      end: new Date('2026-11-05T20:30:00Z'),
      allDay: false,
      rrule: 'FREQ=WEEKLY;BYDAY=TH;UNTIL=20261203T190000Z',
      alertsMin: [15, 1440],
    });
    expect(e.exdates).toEqual([
      new Date('2026-11-12T19:00:00Z'),
      new Date('2026-11-19T19:00:00Z'),
      new Date('2026-11-26T19:00:00Z'),
    ]);
    expect(e.overrides).toEqual([
      {
        originalStart: new Date('2026-12-03T19:00:00Z'),
        start: new Date('2026-12-03T20:00:00Z'),
        end: new Date('2026-12-03T21:00:00Z'),
        title: 'Clase (tarde)',
      },
    ]);
  });

  it('imports an unsupported rule as its first occurrence, with a warning', () => {
    const text =
      'BEGIN:VCALENDAR\nBEGIN:VEVENT\nUID:m\nDTSTART:20261102T150000Z\nRRULE:FREQ=MONTHLY;BYDAY=1MO\nSUMMARY:Junta mensual\nEND:VEVENT\nEND:VCALENDAR\n';
    const { events, warnings } = parseIcs(text, 'America/Guayaquil');
    expect(events[0]).toMatchObject({
      rrule: null,
      timezone: 'America/Guayaquil',
      start: new Date('2026-11-02T15:00:00Z'),
      end: null,
    });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('Junta mensual');
  });

  it('falls back to the given timezone for unknown TZIDs (warned once) and floating times', () => {
    const text = [
      'BEGIN:VCALENDAR',
      'BEGIN:VEVENT',
      'UID:w1',
      'DTSTART;TZID=Romance Standard Time:20261110T090000',
      'DTEND;TZID=Romance Standard Time:20261110T100000',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:w2',
      'DTSTART;TZID=Romance Standard Time:20261111T090000',
      'SUMMARY:Dos',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:f',
      'DTSTART:20261112T090000',
      'SUMMARY:Flotante',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:broken',
      'SUMMARY:Sin fecha',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\n');
    const { events, warnings } = parseIcs(text, MAD);
    expect(events.map((e) => [e.title, e.timezone, e.start])).toEqual([
      ['(sin título)', MAD, at(MAD, 2026, 11, 10, 9)],
      ['Dos', MAD, at(MAD, 2026, 11, 11, 9)],
      ['Flotante', MAD, at(MAD, 2026, 11, 12, 9)],
    ]);
    expect(warnings).toHaveLength(2);
    expect(warnings.some((w) => w.includes('Romance Standard Time'))).toBe(true);
    expect(warnings.some((w) => w.includes('Sin fecha'))).toBe(true);
  });
});
