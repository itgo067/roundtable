import { randomUUID } from 'node:crypto';
import { XMLValidator } from 'fast-xml-parser';
import type { ContactSpec, EventSpec } from './spec';

/**
 * Small text formats: iCalendar (RFC 5545), vCard 4.0 (RFC 6350), XML and
 * YAML. Calendar times given with an IANA `timezone` are converted to UTC so
 * the file needs no VTIMEZONE block and opens the same in every client.
 */

export class DataFormatError extends Error {}

function icsEscape(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r?\n/g, '\\n');
}

/** Folds a content line at 75 octets (continuation lines start with a space). */
function fold(line: string): string {
  const bytes = Buffer.from(line, 'utf8');
  if (bytes.length <= 75) return line;
  const parts: string[] = [];
  let current = '';
  let size = 0;
  for (const ch of line) {
    const len = Buffer.byteLength(ch);
    if (size + len > (parts.length ? 74 : 75)) {
      parts.push(current);
      current = '';
      size = 0;
    }
    current += ch;
    size += len;
  }
  parts.push(current);
  return parts.join('\r\n ');
}

/** Offset (minutes) of `timeZone` at the instant `date`. */
function tzOffset(date: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(date);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const asUtc = Date.UTC(
    get('year'),
    get('month') - 1,
    get('day'),
    get('hour'),
    get('minute'),
    get('second')
  );
  return (asUtc - date.getTime()) / 60_000;
}

const pad = (n: number, w = 2) => String(n).padStart(w, '0');
const utcStamp = (d: Date) =>
  `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;

/** ISO local / zoned date-time → ICS value (UTC when zone or offset known, floating otherwise). */
export function icsDateTime(value: string, timeZone?: string): { value: string; date: Date } {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(Z|[+-]\d{2}:?\d{2})?$/.exec(
    value.trim()
  );
  if (!m)
    throw new DataFormatError(`invalid date-time "${value}" (use ISO 8601, e.g. 2026-12-01T10:00)`);
  const [, y, mo, d, h, mi, s = '00', zone] = m;
  const naive = Date.UTC(+y!, +mo! - 1, +d!, +h!, +mi!, +s);
  if (zone) {
    const offset =
      zone === 'Z' ? 0 : (zone[0] === '-' ? -1 : 1) * (+zone.slice(1, 3) * 60 + +zone.slice(-2));
    const date = new Date(naive - offset * 60_000);
    return { value: utcStamp(date), date };
  }
  if (timeZone) {
    try {
      let guess = naive - tzOffset(new Date(naive), timeZone) * 60_000;
      guess = naive - tzOffset(new Date(guess), timeZone) * 60_000;
      const date = new Date(guess);
      return { value: utcStamp(date), date };
    } catch {
      throw new DataFormatError(`unknown time zone "${timeZone}"`);
    }
  }
  return { value: `${y}${mo}${d}T${h}${mi}${s}`, date: new Date(naive) };
}

function icsDate(value: string): { value: string; date: Date } {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!m) throw new DataFormatError(`invalid date "${value}" (use YYYY-MM-DD for all-day events)`);
  return { value: `${m[1]}${m[2]}${m[3]}`, date: new Date(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!)) };
}

export function renderIcs(
  events: EventSpec[],
  opts: { timezone?: string; now?: Date } = {}
): Buffer {
  if (events.length === 0)
    throw new DataFormatError('an .ics file needs at least one event in `events`');
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Roundtable//Deliverables//ES',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
  ];
  for (const ev of events) {
    const allDay = ev.allDay ?? /^\d{4}-\d{2}-\d{2}$/.test(ev.start.trim());
    const tz = ev.timezone ?? opts.timezone;
    lines.push(
      'BEGIN:VEVENT',
      `UID:${randomUUID()}@roundtable`,
      `DTSTAMP:${utcStamp(opts.now ?? new Date())}`
    );
    if (allDay) {
      const start = icsDate(ev.start.slice(0, 10));
      const end = ev.end ? icsDate(ev.end.slice(0, 10)) : undefined;
      const endValue =
        end && end.date > start.date
          ? end.value
          : icsDate(new Date(start.date.getTime() + 86_400_000).toISOString().slice(0, 10)).value;
      lines.push(`DTSTART;VALUE=DATE:${start.value}`, `DTEND;VALUE=DATE:${endValue}`);
    } else {
      const start = icsDateTime(ev.start, tz);
      lines.push(`DTSTART:${start.value}`);
      if (ev.end) {
        const end = icsDateTime(ev.end, tz);
        if (end.date <= start.date) throw new DataFormatError('the event ends before it starts');
        lines.push(`DTEND:${end.value}`);
      } else lines.push('DURATION:PT1H');
    }
    lines.push(`SUMMARY:${icsEscape(ev.title)}`);
    if (ev.location) lines.push(`LOCATION:${icsEscape(ev.location)}`);
    if (ev.description) lines.push(`DESCRIPTION:${icsEscape(ev.description)}`);
    if (ev.url && /^https?:\/\//i.test(ev.url)) lines.push(`URL:${ev.url}`);
    if (ev.reminderMinutes !== undefined) {
      lines.push(
        'BEGIN:VALARM',
        'ACTION:DISPLAY',
        `DESCRIPTION:${icsEscape(ev.title)}`,
        `TRIGGER:-PT${ev.reminderMinutes}M`,
        'END:VALARM'
      );
    }
    lines.push('END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return Buffer.from(`${lines.map(fold).join('\r\n')}\r\n`, 'utf8');
}

function vcfEscape(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/,/g, '\\,')
    .replace(/;/g, '\\;')
    .replace(/\r?\n/g, '\\n');
}

export function renderVcf(contacts: ContactSpec[]): Buffer {
  if (contacts.length === 0)
    throw new DataFormatError('a .vcf file needs at least one contact in `contacts`');
  const lines: string[] = [];
  for (const c of contacts) {
    const words = c.name.trim().split(/\s+/);
    const family = words.length > 1 ? words[words.length - 1]! : '';
    const given = words.length > 1 ? words.slice(0, -1).join(' ') : words[0]!;
    lines.push(
      'BEGIN:VCARD',
      'VERSION:4.0',
      `FN:${vcfEscape(c.name.trim())}`,
      `N:${vcfEscape(family)};${vcfEscape(given)};;;`
    );
    if (c.organization) lines.push(`ORG:${vcfEscape(c.organization)}`);
    if (c.jobTitle) lines.push(`TITLE:${vcfEscape(c.jobTitle)}`);
    for (const e of c.emails ?? []) lines.push(`EMAIL;TYPE=work:${vcfEscape(e.trim())}`);
    for (const p of c.phones ?? [])
      lines.push(`TEL;VALUE=uri;TYPE=voice:tel:${p.trim().replace(/[^\d+]/g, '')}`);
    if (c.address)
      lines.push(
        `ADR;LABEL="${c.address.replace(/"/g, "'").replace(/\r?\n/g, ', ')}":;;${vcfEscape(c.address)};;;;`
      );
    if (c.url && /^https?:\/\//i.test(c.url)) lines.push(`URL:${c.url}`);
    if (c.note) lines.push(`NOTE:${vcfEscape(c.note)}`);
    lines.push('END:VCARD');
  }
  return Buffer.from(`${lines.map(fold).join('\r\n')}\r\n`, 'utf8');
}

export function renderXml(content: string): Buffer {
  const text = content.replace(/^\uFEFF/, '').trim();
  const result = XMLValidator.validate(text);
  if (result !== true) {
    throw new DataFormatError(
      `content is not well-formed XML: ${result.err.msg} (line ${result.err.line})`
    );
  }
  const withDecl = text.startsWith('<?xml')
    ? text
    : `<?xml version="1.0" encoding="UTF-8"?>\n${text}`;
  return Buffer.from(`${withDecl}\n`, 'utf8');
}

export function renderYaml(content: string): Buffer {
  const text = content.replace(/^\uFEFF/, '');
  const tabbed = text.split('\n').findIndex((l) => /^\t+/.test(l));
  if (tabbed >= 0)
    throw new DataFormatError(`YAML does not allow tabs for indentation (line ${tabbed + 1})`);
  return Buffer.from(text.endsWith('\n') ? text : `${text}\n`, 'utf8');
}
