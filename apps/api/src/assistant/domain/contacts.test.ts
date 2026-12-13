import { describe, expect, it } from 'vitest';
import {
  birthdayInYear,
  birthdaysBetween,
  cleanValues,
  findMatches,
  matchContact,
  normalizeName,
  parseBirthday,
} from './contacts';

const c = (
  name: string,
  over: { aliases?: string[]; phones?: string[]; emails?: string[] } = {}
) => ({
  name,
  aliases: over.aliases ?? [],
  phones: over.phones ?? [],
  emails: over.emails ?? [],
});

describe('contacts domain', () => {
  it('normalizes names: case, accents and spacing never matter', () => {
    expect(normalizeName('  Martá   PÉREZ ')).toBe('marta perez');
    expect(normalizeName('José-Luis')).toBe('jose luis');
  });

  it('parses birthdays with or without the year', () => {
    expect(parseBirthday('1990-03-15')).toBe('1990-03-15');
    expect(parseBirthday('19900315')).toBe('1990-03-15');
    expect(parseBirthday('--03-15')).toBe('--03-15');
    expect(parseBirthday('--0315')).toBe('--03-15');
    expect(parseBirthday('03-15')).toBe('--03-15');
    expect(parseBirthday('1604-03-15')).toBe('--03-15');
    expect(parseBirthday('1990-02-30')).toBeNull();
    expect(parseBirthday('1991-02-29')).toBeNull();
    expect(parseBirthday('--02-29')).toBe('--02-29');
    expect(parseBirthday('mañana')).toBeNull();
    expect(parseBirthday('')).toBeNull();
  });

  it('places a 29 February birthday on the 28th in common years', () => {
    expect(birthdayInYear('--02-29', 2027)).toBe('2027-02-28');
    expect(birthdayInYear('--02-29', 2028)).toBe('2028-02-29');
  });

  it('lists birthdays in a range with the age turned when the year is known', () => {
    const people = [
      { name: 'Marta', birthday: '1990-11-12' },
      { name: 'Ana', birthday: '--11-14' },
      { name: 'Luis', birthday: '1985-01-02' },
      { name: 'Sin fecha', birthday: null },
    ];
    expect(
      birthdaysBetween(people, '2026-11-10', '2026-11-16').map((b) => [
        b.contact.name,
        b.day,
        b.age,
      ])
    ).toEqual([
      ['Marta', '2026-11-12', 36],
      ['Ana', '2026-11-14', null],
    ]);
    // A range across new year.
    expect(birthdaysBetween(people, '2026-12-30', '2027-01-05').map((b) => b.day)).toEqual([
      '2027-01-02',
    ]);
  });

  it('matches by exact name, alias, first name, prefix, phone or email', () => {
    const marta = c('Marta Pérez', {
      aliases: ['la jefa'],
      phones: ['+593 99 123 4567'],
      emails: ['marta@example.com'],
    });
    expect(matchContact(marta, 'marta perez')).toBe('exact');
    expect(matchContact(marta, 'La Jefa')).toBe('alias');
    expect(matchContact(marta, 'Marta')).toBe('first');
    expect(matchContact(marta, 'Pérez')).toBe('first');
    expect(matchContact(marta, 'Mar')).toBe('partial');
    expect(matchContact(marta, '0991234567')).toBeNull(); // local form differs
    expect(matchContact(marta, '991234567')).toBe('contact');
    expect(matchContact(marta, 'MARTA@example.com')).toBe('contact');
    expect(matchContact(marta, 'Lucía')).toBeNull();
  });

  it('returns every Marta for «Marta», and only the exact one for «Marta Pérez»', () => {
    const book = [c('Marta Pérez'), c('Marta Gil'), c('Martín López'), c('Ana')];
    expect(findMatches(book, 'Marta').map((h) => h.contact.name)).toEqual([
      'Marta Gil',
      'Marta Pérez',
    ]);
    expect(findMatches(book, 'marta pérez').map((h) => h.contact.name)).toEqual(['Marta Pérez']);
    expect(findMatches(book, 'Mart').map((h) => h.contact.name)).toEqual([
      'Marta Gil',
      'Marta Pérez',
      'Martín López',
    ]);
    expect(findMatches(book, 'Zoe')).toEqual([]);
  });

  it('cleans list values: trims, drops empties and duplicates, caps the count', () => {
    expect(cleanValues([' a ', '', 'A', 'b'])).toEqual(['a', 'b']);
    expect(cleanValues(Array.from({ length: 20 }, (_, i) => `v${i}`))).toHaveLength(10);
    expect(cleanValues(undefined)).toEqual([]);
  });
});
