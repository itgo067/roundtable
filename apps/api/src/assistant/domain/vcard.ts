import { NO_YEAR, cleanValues, parseBirthday, type Contact } from './contacts';

/**
 * Contacts as vCard files for Ajustes → Datos. Export writes vCard 3.0 (what
 * Google Contacts and Apple import); a birthday without a year uses Apple's
 * `BDAY;X-APPLE-OMIT-YEAR=1604:1604-MM-DD`. Import reads 2.1 / 3.0 / 4.0:
 * folded lines, `item1.` groups, bare 2.1 params, quoted-printable values.
 * Pure functions, no dependencies.
 */

export const MAX_IMPORT_CONTACTS = 5000;

export interface ImportedContact {
  name: string;
  aliases: string[];
  phones: string[];
  emails: string[];
  /** `YYYY-MM-DD`, `--MM-DD` or null. */
  birthday: string | null;
  notes: string | null;
}

/** Escapes a vCard / iCalendar TEXT value. */
export function escapeText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r\n|\r|\n/g, '\\n');
}

/** Reverses `escapeText`. */
export function unescapeText(value: string): string {
  return value.replace(/\\([\\;,nN])/g, (_, c: string) => (c === 'n' || c === 'N' ? '\n' : c));
}

/** Folds a content line at 75 octets (continuation lines start with a space). */
export function foldLine(line: string): string {
  if (Buffer.byteLength(line) <= 75) return line;
  const out: string[] = [];
  let cur = '';
  let bytes = 0;
  let limit = 75;
  for (const ch of line) {
    const n = Buffer.byteLength(ch);
    if (bytes + n > limit) {
      out.push(cur);
      cur = ' ';
      bytes = 1;
      limit = 75;
    }
    cur += ch;
    bytes += n;
  }
  out.push(cur);
  return out.join('\r\n');
}

/** Unfolds content lines (CRLF or LF followed by a space or tab). */
export function unfoldLines(text: string): string[] {
  return text
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .replace(/\n[ \t]/g, '')
    .split('\n');
}

export interface ContentLine {
  name: string;
  params: Record<string, string[]>;
  value: string;
}

/** Splits `GROUP.NAME;P=a,"b";BARE:value` (group dropped, names upper-cased). */
export function parseContentLine(line: string): ContentLine | null {
  let i = 0;
  let inQuote = false;
  for (; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') inQuote = !inQuote;
    else if (ch === ':' && !inQuote) break;
  }
  if (i >= line.length) return null;
  const head = line.slice(0, i);
  const value = line.slice(i + 1);
  const parts: string[] = [];
  let cur = '';
  inQuote = false;
  for (const ch of head) {
    if (ch === '"') inQuote = !inQuote;
    if (ch === ';' && !inQuote) {
      parts.push(cur);
      cur = '';
    } else cur += ch;
  }
  parts.push(cur);
  const name = parts
    .shift()!
    .replace(/^[^.]*\./, '')
    .toUpperCase();
  if (!name) return null;
  const params: Record<string, string[]> = {};
  for (const p of parts) {
    const eq = p.indexOf('=');
    const key = (eq < 0 ? 'TYPE' : p.slice(0, eq)).toUpperCase();
    const raw = eq < 0 ? p : p.slice(eq + 1);
    const values = raw.split(',').map((v) => v.replace(/^"|"$/g, ''));
    (params[key] ??= []).push(...values);
  }
  return { name, params, value };
}

function decodeQuotedPrintable(value: string): string {
  const bytes: number[] = [];
  const src = value.replace(/=\r?\n/g, '');
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (ch === '=' && /^[0-9A-Fa-f]{2}$/.test(src.slice(i + 1, i + 3))) {
      bytes.push(parseInt(src.slice(i + 1, i + 3), 16));
      i += 2;
    } else bytes.push(...Buffer.from(ch));
  }
  return Buffer.from(bytes).toString('utf8');
}

function splitName(name: string): [string, string] {
  const at = name.lastIndexOf(' ');
  return at < 0 ? ['', name] : [name.slice(at + 1), name.slice(0, at)];
}

/** Contacts → vCard 3.0 text. */
export function exportVcf(contacts: Contact[]): string {
  const lines: string[] = [];
  for (const c of contacts) {
    const [family, given] = splitName(c.name);
    lines.push('BEGIN:VCARD', 'VERSION:3.0', `UID:${escapeText(c.id)}@roundtable`);
    lines.push(`FN:${escapeText(c.name)}`, `N:${escapeText(family)};${escapeText(given)};;;`);
    if (c.aliases.length) lines.push(`NICKNAME:${c.aliases.map(escapeText).join(',')}`);
    for (const p of c.phones) lines.push(`TEL;TYPE=CELL:${escapeText(p)}`);
    for (const e of c.emails) lines.push(`EMAIL;TYPE=INTERNET:${escapeText(e)}`);
    const bday = parseBirthday(c.birthday);
    if (bday)
      lines.push(
        bday.startsWith('--')
          ? `BDAY;X-APPLE-OMIT-YEAR=${NO_YEAR}:${NO_YEAR}-${bday.slice(2)}`
          : `BDAY:${bday}`
      );
    if (c.notes) lines.push(`NOTE:${escapeText(c.notes)}`);
    lines.push('END:VCARD');
  }
  return lines.map((l) => foldLine(l) + '\r\n').join('');
}

/** Splits a structured value on unescaped `sep`. */
function splitEscaped(value: string, sep: ',' | ';'): string[] {
  const out: string[] = [];
  let cur = '';
  for (let i = 0; i < value.length; i++) {
    const ch = value[i]!;
    if (ch === '\\' && i + 1 < value.length) {
      cur += ch + value[i + 1];
      i += 1;
    } else if (ch === sep) {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

/** vCard text (2.1 / 3.0 / 4.0) → contacts. Never throws; problems become warnings. */
export function parseVcf(text: string): { contacts: ImportedContact[]; warnings: string[] } {
  // Quoted-printable soft breaks (`=` at the end of a line) join before unfolding.
  const lines = unfoldLines(
    text.replace(/=\r?\n(?=[^\r\n]*)/g, (m, off: number, s: string) => {
      const lineStart = s.lastIndexOf('\n', off) + 1;
      return /QUOTED-PRINTABLE/i.test(s.slice(lineStart, off)) ? '' : m;
    })
  );
  const contacts: ImportedContact[] = [];
  const warnings: string[] = [];
  let card: ContentLine[] | null = null;
  let skipped = 0;
  for (const raw of lines) {
    const line = raw.trim() ? raw : '';
    if (!line) continue;
    if (/^BEGIN:VCARD$/i.test(line.trim())) {
      card = [];
      continue;
    }
    if (/^END:VCARD$/i.test(line.trim())) {
      if (card) {
        const c = toContact(card);
        if (c) {
          if (contacts.length < MAX_IMPORT_CONTACTS) contacts.push(c);
        } else skipped += 1;
      }
      card = null;
      continue;
    }
    const parsed = card ? parseContentLine(line) : null;
    if (parsed && card) card.push(parsed);
  }
  if (skipped) warnings.push(`${skipped} card(s) without a name were skipped.`);
  if (contacts.length >= MAX_IMPORT_CONTACTS)
    warnings.push(`Only the first ${MAX_IMPORT_CONTACTS} contacts were read.`);
  return { contacts, warnings };
}

function valueOf(l: ContentLine): string {
  const qp = (l.params.ENCODING ?? []).some((e) => e.toUpperCase() === 'QUOTED-PRINTABLE');
  return qp ? decodeQuotedPrintable(l.value) : l.value;
}

function toContact(lines: ContentLine[]): ImportedContact | null {
  const first = (name: string) => lines.find((l) => l.name === name);
  const all = (name: string) => lines.filter((l) => l.name === name);
  let name = '';
  const fn = first('FN');
  if (fn) name = unescapeText(valueOf(fn)).trim();
  if (!name) {
    const n = first('N');
    if (n) {
      const [family = '', given = '', middle = ''] = splitEscaped(valueOf(n), ';').map((p) =>
        unescapeText(p).trim()
      );
      name = [given, middle, family].filter(Boolean).join(' ');
    }
  }
  name = name.replace(/\s+/g, ' ').trim();
  if (!name) return null;
  const aliases = all('NICKNAME').flatMap((l) =>
    splitEscaped(valueOf(l), ',').map((v) => unescapeText(v))
  );
  const phones = all('TEL').map((l) => unescapeText(valueOf(l)).replace(/^tel:/i, ''));
  const emails = all('EMAIL').map((l) => unescapeText(valueOf(l)).replace(/^mailto:/i, ''));
  const bday = first('BDAY');
  const note = first('NOTE');
  const notes = note ? unescapeText(valueOf(note)).replace(/\r\n?/g, '\n').trim() : '';
  return {
    name,
    aliases: cleanValues(aliases),
    phones: cleanValues(phones),
    emails: cleanValues(emails),
    birthday: bday ? parseBirthday(valueOf(bday).trim()) : null,
    notes: notes || null,
  };
}
