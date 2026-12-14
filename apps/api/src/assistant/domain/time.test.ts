import { describe, expect, it } from 'vitest';
import {
  dayKey,
  formatLocal,
  isValidTimezone,
  parseClock,
  pickTimezone,
  resolveWhen,
  zonedTimeToUtc,
} from './time';

const GYE = 'America/Guayaquil'; // UTC-5, no DST
const NY = 'America/New_York'; // DST
// Sunday 2026-11-08 10:00 in Guayaquil.
const NOW = new Date('2026-11-08T15:00:00Z');

function ok(input: string, tz = GYE, now = NOW): string {
  const r = resolveWhen(input, tz, now);
  if (!r.ok) throw new Error(`unparsed: ${input}`);
  return r.date.toISOString();
}

describe('timezone helpers', () => {
  it('validates IANA zones and falls back to UTC', () => {
    expect(isValidTimezone(GYE)).toBe(true);
    expect(isValidTimezone('Mars/Olympus')).toBe(false);
    expect(isValidTimezone(undefined)).toBe(false);
    expect(pickTimezone('nope', GYE)).toBe(GYE);
    expect(pickTimezone(null)).toBe('UTC');
  });

  it('converts wall-clock time to UTC across DST', () => {
    // EDT (UTC-4) in summer, EST (UTC-5) in winter.
    expect(
      zonedTimeToUtc({ year: 2026, month: 7, day: 1, hour: 9, minute: 0 }, NY).toISOString()
    ).toBe('2026-07-01T13:00:00.000Z');
    expect(
      zonedTimeToUtc({ year: 2026, month: 12, day: 1, hour: 9, minute: 0 }, NY).toISOString()
    ).toBe('2026-12-01T14:00:00.000Z');
  });

  it('moves a wall time inside the spring-forward gap forward, and resolves the hour after it', () => {
    // 2026-03-08 02:30 does not exist in New York: it becomes 03:30 EDT.
    expect(
      zonedTimeToUtc({ year: 2026, month: 3, day: 8, hour: 2, minute: 30 }, NY).toISOString()
    ).toBe('2026-03-08T07:30:00.000Z');
    expect(
      zonedTimeToUtc({ year: 2026, month: 3, day: 8, hour: 3, minute: 30 }, NY).toISOString()
    ).toBe('2026-03-08T07:30:00.000Z');
  });

  it('formats local day keys and times', () => {
    expect(dayKey(new Date('2026-11-09T03:00:00Z'), GYE)).toBe('2026-11-08');
    expect(formatLocal(NOW, GYE)).toBe('2026-11-08 10:00');
  });

  it('parses HH:mm clocks', () => {
    expect(parseClock('08:30')).toBe(510);
    expect(parseClock('7:05')).toBe(425);
    expect(parseClock('24:00')).toBeNull();
    expect(parseClock('8am')).toBeNull();
  });
});

describe('resolveWhen', () => {
  it('accepts ISO with an offset as an absolute instant', () => {
    expect(ok('2026-11-08T19:00:00-05:00')).toBe('2026-11-09T00:00:00.000Z');
    expect(ok('2026-11-08T19:00:00Z')).toBe('2026-11-08T19:00:00.000Z');
  });

  it('interprets ISO without offset in the user timezone', () => {
    expect(ok('2026-11-08T19:00')).toBe('2026-11-09T00:00:00.000Z');
    expect(ok('2026-11-08 19:00', 'UTC')).toBe('2026-11-08T19:00:00.000Z');
  });

  it('resolves relative expressions in English and Spanish', () => {
    expect(ok('in 10 minutes')).toBe('2026-11-08T15:10:00.000Z');
    expect(ok('en 2 horas')).toBe('2026-11-08T17:00:00.000Z');
    expect(ok('dentro de un día')).toBe('2026-11-09T15:00:00.000Z');
    expect(ok('in an hour')).toBe('2026-11-08T16:00:00.000Z');
  });

  it('resolves day words with a time', () => {
    expect(ok('tomorrow at 9am')).toBe('2026-11-09T14:00:00.000Z');
    expect(ok('mañana a las 8:30')).toBe('2026-11-09T13:30:00.000Z');
    expect(ok('hoy 19:00')).toBe('2026-11-09T00:00:00.000Z');
    expect(ok('pasado mañana 10:00')).toBe('2026-11-10T15:00:00.000Z');
  });

  it('never picks a default hour for a day without a time', () => {
    for (const input of ['tomorrow', 'mañana', 'pasado mañana', 'hoy']) {
      expect(resolveWhen(input, 'America/Guayaquil', NOW)).toEqual({
        ok: false,
        reason: 'missing_time',
      });
    }
  });

  it('rolls a bare past time over to tomorrow', () => {
    expect(ok('7pm')).toBe('2026-11-09T00:00:00.000Z');
    expect(ok('a las 8')).toBe('2026-11-09T13:00:00.000Z');
  });

  it('rejects empty and unparseable input', () => {
    expect(resolveWhen('', GYE, NOW)).toEqual({ ok: false, reason: 'empty' });
    expect(resolveWhen('next blue moon', GYE, NOW)).toEqual({ ok: false, reason: 'unparseable' });
    expect(resolveWhen('in 0 minutes', GYE, NOW).ok).toBe(false);
    expect(resolveWhen('25:00', GYE, NOW).ok).toBe(false);
  });
});
