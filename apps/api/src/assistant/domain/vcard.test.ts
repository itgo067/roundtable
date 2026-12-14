import { describe, expect, it } from 'vitest';
import type { Contact } from './contacts';
import { exportVcf, parseVcf } from './vcard';

const contact = (over: Partial<Contact> = {}): Contact => ({
  id: 'c1',
  userId: 'u1',
  name: 'Marta Pérez',
  aliases: [],
  phones: [],
  emails: [],
  birthday: null,
  notes: null,
  conversationId: null,
  createdAt: new Date('2026-11-01T00:00:00Z'),
  ...over,
});

describe('exportVcf', () => {
  it('writes vCard 3.0 with CRLF, escaping and the Apple no-year birthday', () => {
    const vcf = exportVcf([
      contact({
        aliases: ['la jefa', 'Martita'],
        phones: ['+593 99 123 4567'],
        emails: ['marta@example.com'],
        birthday: '--03-15',
        notes: 'Prefiere WhatsApp; no llamar, antes de las 9\nOficina 2',
      }),
      contact({ id: 'c2', name: 'Cher', birthday: '1990-02-28' }),
    ]);
    const lines = vcf.split('\r\n');
    expect(lines).toContain('BEGIN:VCARD');
    expect(lines).toContain('VERSION:3.0');
    expect(lines).toContain('UID:c1@roundtable');
    expect(lines).toContain('FN:Marta Pérez');
    expect(lines).toContain('N:Pérez;Marta;;;');
    expect(lines).toContain('NICKNAME:la jefa,Martita');
    expect(lines).toContain('TEL;TYPE=CELL:+593 99 123 4567');
    expect(lines).toContain('EMAIL;TYPE=INTERNET:marta@example.com');
    expect(lines).toContain('BDAY;X-APPLE-OMIT-YEAR=1604:1604-03-15');
    expect(lines).toContain('NOTE:Prefiere WhatsApp\\; no llamar\\, antes de las 9\\nOficina 2');
    expect(lines).toContain('N:;Cher;;;');
    expect(lines).toContain('BDAY:1990-02-28');
    expect(vcf.endsWith('END:VCARD\r\n')).toBe(true);
    expect(vcf.split('\n').every((l) => !l || l.endsWith('\r') || l === '')).toBe(true);
  });

  it('folds long lines at 75 octets without splitting characters', () => {
    const vcf = exportVcf([contact({ notes: 'ñ'.repeat(120) })]);
    for (const line of vcf.split('\r\n')) expect(Buffer.byteLength(line)).toBeLessThanOrEqual(75);
    expect(parseVcf(vcf).contacts[0]!.notes).toBe('ñ'.repeat(120));
  });
});

describe('parseVcf', () => {
  it('round trips', () => {
    const list = [
      contact({
        name: 'José, el de "Ventas"',
        aliases: ['Pepe'],
        phones: ['099 111', '02 222'],
        emails: ['jose@example.com'],
        birthday: '--12-01',
        notes: 'a;b,c\nd',
      }),
      contact({ id: 'c2', name: 'Ana', birthday: '1985-07-04' }),
    ];
    const { contacts, warnings } = parseVcf(exportVcf(list));
    expect(warnings).toEqual([]);
    expect(contacts).toEqual(
      list.map((c) => ({
        name: c.name,
        aliases: c.aliases,
        phones: c.phones,
        emails: c.emails,
        birthday: c.birthday,
        notes: c.notes,
      }))
    );
  });

  it('reads a Google Contacts 3.0 export', () => {
    const text = [
      'BEGIN:VCARD',
      'VERSION:3.0',
      'FN:Luis Gil',
      'N:Gil;Luis;;;',
      'EMAIL;TYPE=INTERNET;TYPE=HOME:luis@example.com',
      'TEL;TYPE=CELL:+34 600 000 000',
      'BDAY:19800521',
      'NOTE:Amigo de la uni',
      'END:VCARD',
    ].join('\n');
    expect(parseVcf(text).contacts).toEqual([
      {
        name: 'Luis Gil',
        aliases: [],
        phones: ['+34 600 000 000'],
        emails: ['luis@example.com'],
        birthday: '1980-05-21',
        notes: 'Amigo de la uni',
      },
    ]);
  });

  it('reads an iOS export with item groups, folding and X-APPLE-OMIT-YEAR', () => {
    const text = [
      'BEGIN:VCARD',
      'VERSION:3.0',
      'PRODID:-//Apple Inc.//iPhone OS 17.0//EN',
      'N:Pérez;Marta;;;',
      'FN:Marta Pérez',
      'NICKNAME:Marti',
      'item1.TEL;type=pref:tel:+593991234567',
      'item1.X-ABLabel:_$!<Mobile>!$_',
      'item2.EMAIL;type=INTERNET;type=pref:marta@',
      ' example.com',
      'BDAY;X-APPLE-OMIT-YEAR=1604:1604-03-15',
      'END:VCARD',
    ].join('\r\n');
    expect(parseVcf(text).contacts).toEqual([
      {
        name: 'Marta Pérez',
        aliases: ['Marti'],
        phones: ['+593991234567'],
        emails: ['marta@example.com'],
        birthday: '--03-15',
        notes: null,
      },
    ]);
  });

  it('reads vCard 2.1 quoted-printable and builds the name from N', () => {
    const text = [
      'BEGIN:VCARD',
      'VERSION:2.1',
      'N;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:Mu=C3=B1oz;Ra=C3=BAl;;;',
      'TEL;CELL:0991112222',
      'NOTE;ENCODING=QUOTED-PRINTABLE;CHARSET=UTF-8:L=C3=ADnea uno=0D=0Al=C3=ADnea =',
      'dos',
      'END:VCARD',
    ].join('\r\n');
    expect(parseVcf(text).contacts).toEqual([
      {
        name: 'Raúl Muñoz',
        aliases: [],
        phones: ['0991112222'],
        emails: [],
        birthday: null,
        notes: 'Línea uno\nlínea dos',
      },
    ]);
  });

  it('skips cards without a name with a warning, and vCard 4 --MMDD birthdays', () => {
    const text =
      'BEGIN:VCARD\nVERSION:4.0\nTEL:1\nEND:VCARD\nBEGIN:VCARD\nVERSION:4.0\nFN:Eva\nBDAY:--0229\nEND:VCARD\n';
    const r = parseVcf(text);
    expect(r.contacts).toEqual([
      { name: 'Eva', aliases: [], phones: [], emails: [], birthday: '--02-29', notes: null },
    ]);
    expect(r.warnings.length).toBe(1);
  });
});
