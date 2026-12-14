import { describe, expect, it } from 'vitest';
import i18n from '../i18n';
import {
  addDays,
  dayLabel,
  monthGrid,
  repeatLabel,
  shiftMonth,
  timeOf,
  weekDays,
  weekStart,
} from './agenda-format';

const es = i18n.getFixedT('es') as never;
const en = i18n.getFixedT('en') as never;

describe('agenda calendar helpers', () => {
  it('walks days, weeks (Monday first) and months', () => {
    expect(addDays('2026-11-30', 1)).toBe('2026-12-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(weekStart('2026-11-08')).toBe('2026-11-02'); // Sunday → previous Monday
    expect(weekStart('2026-11-09')).toBe('2026-11-09');
    expect(weekDays('2026-11-12')).toEqual([
      '2026-11-09',
      '2026-11-10',
      '2026-11-11',
      '2026-11-12',
      '2026-11-13',
      '2026-11-14',
      '2026-11-15',
    ]);
    const grid = monthGrid('2026-11-20');
    expect(grid).toHaveLength(42);
    expect(grid[0]).toBe('2026-10-26');
    expect(grid).toContain('2026-11-30');
    expect(shiftMonth('2026-12-15', 1)).toBe('2027-01-01');
    expect(shiftMonth('2026-01-31', -1)).toBe('2025-12-01');
  });

  it('formats labels without time zone shifts', () => {
    expect(dayLabel('2026-11-09', 'es')).toMatch(/lun.*9.*nov/i);
    expect(timeOf('2026-11-09 09:30')).toBe('09:30');
    expect(timeOf('2026-11-09')).toBe('');
  });

  it('describes repetitions in neutral Spanish and in English', () => {
    expect(repeatLabel({ freq: 'weekly', interval: 1, byDay: ['TH', 'MO'] }, es, 'es')).toBe(
      'Cada lunes y jueves'
    );
    expect(repeatLabel({ freq: 'daily', interval: 1 }, en, 'en')).toBe('Every day');
    expect(repeatLabel({ freq: 'daily', interval: 2, count: 5 }, es, 'es')).toBe(
      'Cada 2 días · 5 veces'
    );
    expect(repeatLabel({ freq: 'monthly', interval: 1, byMonthDay: [-1] }, es, 'es')).toBe(
      'Cada mes, el último día'
    );
    expect(repeatLabel({ freq: 'yearly', interval: 1, until: '2030-01-01' }, en, 'en')).toMatch(
      /^Every year · until Jan 1/
    );
    expect(repeatLabel(null, es, 'es')).toBeNull();
  });
});
