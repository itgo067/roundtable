import type { AgendaEvent, EventOverride } from './agenda-types';
import { addDays, dayBounds } from './availability';
import { formatRRule, parseRRule, type RecurrenceRule } from './recurrence';
import { dayKey, isValidTimezone, localParts, timezoneOffsetMs, zonedTimeToUtc } from './time';
import { escapeText, foldLine, parseContentLine, unescapeText, unfoldLines } from './vcard';

/**
 * The agenda as iCalendar (RFC 5545) for Ajustes → Datos. Pure functions, no
 * dependencies.
 *
 * Export: one VEVENT per event (UID `<id>@roundtable`) with local times in its
 * IANA zone and a VTIMEZONE built from the zone's real transitions (Intl), so
 * a weekly 09:00 stays 09:00 across DST in any client; RRULE (our subset),
 * EXDATE, one VALARM per alert, and one extra VEVENT with RECURRENCE-ID per
 * moved occurrence. All-day events are DATE values with an exclusive DTEND.
 *
 * Import: Google / Apple / Outlook files. TZIDs must be IANA names (unknown
 * ones, e.g. Windows names, fall back to the user's zone with a warning);
 * floating and UTC times take the user's zone as the event zone. A rule
 * outside the supported subset imports the first occurrence only (warning).
 * Cancelled occurrences become exceptions; moved ones become overrides.
 *
 * All-day convention (same as application/agenda.ts): `start` is local
 * midnight of the first day; `end` is null for a single day, else the
 * exclusive local midnight after the last day.
 */

export const MAX_IMPORT_EVENTS = 5000;
const MAX_ALERT_MINUTES = 7 * 24 * 60;
const DEFAULT_TITLE = '(sin título)';

export interface ImportedOverride {
  originalStart: Date;
  start: Date;
  end: Date | null;
  title: string | null;
}

export interface ImportedEvent {
  uid: string;
  title: string;
  notes: string | null;
  location: string | null;
  start: Date;
  end: Date | null;
  allDay: boolean;
  timezone: string;
  rrule: string | null;
  exdates: Date[];
  alertsMin: number[];
  overrides: ImportedOverride[];
}

// ── Formatting helpers ─────────────────────────────────────────────────────

const pad = (n: number, w = 2) => String(Math.abs(n)).padStart(w, '0');
const isUtc = (tz: string) => tz === 'UTC' || tz === 'Etc/UTC';

function utcStamp(d: Date): string {
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
}

function localStamp(d: Date, tz: string): string {
  const p = localParts(d, tz);
  return `${p.year}${pad(p.month)}${pad(p.day)}T${pad(p.hour)}${pad(p.minute)}${pad(p.second)}`;
}

const dateStamp = (day: string) => day.replace(/-/g, '');

/** `;TZID=…:local` or `:…Z` for a timed instant. */
function timed(name: string, d: Date, tz: string): string {
  return isUtc(tz) ? `${name}:${utcStamp(d)}` : `${name};TZID=${tz}:${localStamp(d, tz)}`;
}

function offsetText(ms: number): string {
  const total = Math.round(ms / 1000);
  const sign = total < 0 ? '-' : '+';
  const abs = Math.abs(total);
  const h = Math.floor(abs / 3600);
  const m = Math.floor((abs % 3600) / 60);
  const s = abs % 60;
  return `${sign}${pad(h)}${pad(m)}${s ? pad(s) : ''}`;
}

function tzName(at: Date, tz: string, offset: number): string {
  for (const locale of ['en-US', 'en-GB']) {
    try {
      const name = new Intl.DateTimeFormat(locale, { timeZone: tz, timeZoneName: 'short' })
        .formatToParts(at)
        .find((p) => p.type === 'timeZoneName')?.value;
      if (name && /^[A-Za-z]{2,6}$/.test(name)) return name;
    } catch {
      // fall through
    }
  }
  const o = offsetText(offset);
  return o.endsWith('00') && o.length === 5 ? o.slice(0, 3) : o;
}

interface Transition {
  at: Date;
  from: number;
  to: number;
}

/** Offset changes of `tz` between two instants (weekly scan, then refined to the second). */
function transitions(tz: string, from: Date, to: Date): Transition[] {
  const WEEK = 7 * 86_400_000;
  const out: Transition[] = [];
  let t = from.getTime();
  let prev = timezoneOffsetMs(from, tz);
  while (t < to.getTime()) {
    const next = Math.min(t + WEEK, to.getTime());
    const off = timezoneOffsetMs(new Date(next), tz);
    if (off !== prev) {
      let lo = t;
      let hi = next;
      while (hi - lo > 1000) {
        const mid = lo + Math.floor((hi - lo) / 2000) * 1000;
        if (timezoneOffsetMs(new Date(mid), tz) === prev) lo = mid;
        else hi = mid;
      }
      out.push({ at: new Date(hi), from: prev, to: off });
      prev = off;
    }
    t = next;
  }
  return out;
}

/** VTIMEZONE lines for `tz` over the given years (inclusive). */
export function vtimezone(tz: string, fromYear: number, toYear: number): string[] {
  const start = new Date(Date.UTC(fromYear - 1, 0, 1));
  const end = new Date(Date.UTC(toYear + 1, 0, 1));
  const changes = transitions(tz, start, end);
  const lines = ['BEGIN:VTIMEZONE', `TZID:${tz}`];
  if (changes.length === 0) {
    const off = timezoneOffsetMs(end, tz);
    const o = offsetText(off);
    lines.push(
      'BEGIN:STANDARD',
      `TZOFFSETFROM:${o}`,
      `TZOFFSETTO:${o}`,
      `TZNAME:${tzName(end, tz, off)}`,
      'DTSTART:19700101T000000',
      'END:STANDARD'
    );
  } else {
    // One observance per (kind, from, to); first onset is DTSTART, the rest RDATEs.
    const groups = new Map<string, Transition[]>();
    for (const c of changes) {
      const key = `${c.to > c.from ? 'DAYLIGHT' : 'STANDARD'}|${c.from}|${c.to}`;
      const list = groups.get(key) ?? [];
      list.push(c);
      groups.set(key, list);
    }
    for (const [key, list] of groups) {
      const kind = key.split('|')[0]!;
      // Onset in the local time in effect BEFORE the change (UTC + from).
      const wall = (c: Transition) => utcStamp(new Date(c.at.getTime() + c.from)).slice(0, -1);
      const first = list[0]!;
      lines.push(
        `BEGIN:${kind}`,
        `TZOFFSETFROM:${offsetText(first.from)}`,
        `TZOFFSETTO:${offsetText(first.to)}`,
        `TZNAME:${tzName(first.at, tz, first.to)}`,
        `DTSTART:${wall(first)}`,
        ...list.slice(1).map((c) => `RDATE:${wall(c)}`),
        `END:${kind}`
      );
    }
  }
  lines.push('END:VTIMEZONE');
  return lines;
}

/** The stored rule as RFC 5545 text for this event (UTC UNTIL for timed series). */
function exportRule(e: AgendaEvent): string | null {
  if (!e.rrule) return null;
  const rule = parseRRule(e.rrule);
  if (!rule) return e.rrule.replace(/^RRULE:/i, '');
  const out: RecurrenceRule = { ...rule };
  if (e.allDay && out.until) {
    out.untilDay = dayKey(out.until, e.timezone);
    delete out.until;
  } else if (!e.allDay && out.untilDay) {
    out.until = new Date(dayBounds(out.untilDay, e.timezone).end.getTime() - 1000);
    delete out.untilDay;
  }
  return formatRRule(out);
}

function eventLines(e: AgendaEvent, stamp: string): string[] {
  const tz = e.timezone;
  const out = ['BEGIN:VEVENT', `UID:${e.id}@roundtable`, `DTSTAMP:${stamp}`];
  if (e.allDay) {
    const first = dayKey(e.start, tz);
    const endDay = e.end ? dayKey(e.end, tz) : addDays(first, 1);
    out.push(`DTSTART;VALUE=DATE:${dateStamp(first)}`);
    out.push(`DTEND;VALUE=DATE:${dateStamp(endDay > first ? endDay : addDays(first, 1))}`);
  } else {
    out.push(timed('DTSTART', e.start, tz));
    if (e.end) out.push(timed('DTEND', e.end, tz));
  }
  out.push(`SUMMARY:${escapeText(e.title)}`);
  if (e.location) out.push(`LOCATION:${escapeText(e.location)}`);
  if (e.notes) out.push(`DESCRIPTION:${escapeText(e.notes)}`);
  const rule = exportRule(e);
  if (rule) out.push(`RRULE:${rule}`);
  for (const x of e.exdates)
    out.push(e.allDay ? `EXDATE;VALUE=DATE:${dateStamp(dayKey(x, tz))}` : timed('EXDATE', x, tz));
  for (const m of e.alertsMin)
    out.push(
      'BEGIN:VALARM',
      'ACTION:DISPLAY',
      `DESCRIPTION:${escapeText(e.title)}`,
      `TRIGGER:-PT${m}M`,
      'END:VALARM'
    );
  out.push('END:VEVENT');
  return out;
}

function overrideLines(e: AgendaEvent, o: EventOverride, stamp: string): string[] {
  const tz = e.timezone;
  const out = ['BEGIN:VEVENT', `UID:${e.id}@roundtable`, `DTSTAMP:${stamp}`];
  if (e.allDay) {
    out.push(`RECURRENCE-ID;VALUE=DATE:${dateStamp(dayKey(o.originalStart, tz))}`);
    out.push(`DTSTART;VALUE=DATE:${dateStamp(dayKey(o.start, tz))}`);
  } else {
    out.push(timed('RECURRENCE-ID', o.originalStart, tz), timed('DTSTART', o.start, tz));
    if (o.end) out.push(timed('DTEND', o.end, tz));
  }
  out.push(`SUMMARY:${escapeText(o.title ?? e.title)}`);
  out.push('END:VEVENT');
  return out;
}

/** Events (and their moved occurrences) → `.ics` text. Cancelled events are left out. */
export function exportIcs(
  events: AgendaEvent[],
  overrides: EventOverride[],
  opts: { now: Date }
): string {
  const live = events.filter((e) => e.status !== 'cancelled');
  const stamp = utcStamp(opts.now);
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Roundtable//Agenda//ES',
    'CALSCALE:GREGORIAN',
  ];
  // Years each zone must describe: first event start → latest relevant date + 5.
  const years = new Map<string, [number, number]>();
  for (const e of live) {
    if (e.allDay || isUtc(e.timezone)) continue;
    const rule = parseRRule(e.rrule);
    const last = Math.max(
      opts.now.getUTCFullYear(),
      e.start.getUTCFullYear(),
      rule?.until?.getUTCFullYear() ?? 0,
      rule?.untilDay ? Number(rule.untilDay.slice(0, 4)) : 0
    );
    const prev = years.get(e.timezone);
    years.set(e.timezone, [
      Math.min(prev?.[0] ?? Infinity, e.start.getUTCFullYear()),
      Math.max(prev?.[1] ?? 0, last + 5),
    ]);
  }
  for (const [tz, [from, to]] of years) lines.push(...vtimezone(tz, from, Math.min(to, from + 60)));
  for (const e of live) {
    lines.push(...eventLines(e, stamp));
    for (const o of overrides.filter((x) => x.eventId === e.id))
      lines.push(...overrideLines(e, o, stamp));
  }
  lines.push('END:VCALENDAR');
  return lines.map((l) => foldLine(l) + '\r\n').join('');
}

// ── Import ─────────────────────────────────────────────────────────────────

type Params = Record<string, string[]>;
interface Prop {
  value: string;
  params: Params;
}

interface RawEvent {
  props: Map<string, Prop[]>;
  alarms: Prop[];
}

interface ParsedTime {
  date: Date;
  allDay: boolean;
  day?: string;
  /** IANA zone the value was written in (null for UTC / floating / dates). */
  tz: string | null;
}

const DURATION =
  /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/;

/** RFC 5545 duration → signed milliseconds, or null. */
function parseDuration(value: string): number | null {
  const m = DURATION.exec(value.trim().toUpperCase());
  if (!m || value.trim().toUpperCase().replace(/^[+-]/, '') === 'P') return null;
  const [, sign, w, d, h, mi, s] = m;
  const ms =
    (Number(w ?? 0) * 7 * 86_400 +
      Number(d ?? 0) * 86_400 +
      Number(h ?? 0) * 3600 +
      Number(mi ?? 0) * 60 +
      Number(s ?? 0)) *
    1000;
  return sign === '-' ? -ms : ms;
}

export function parseIcs(
  text: string,
  fallbackTimezone: string
): { events: ImportedEvent[]; warnings: string[] } {
  const warnings: string[] = [];
  const badZones = new Set<string>();
  const raw: RawEvent[] = [];
  const stack: string[] = [];
  let current: RawEvent | null = null;

  for (const line of unfoldLines(text)) {
    if (!line.trim()) continue;
    const cl = parseContentLine(line);
    if (!cl) continue;
    if (cl.name === 'BEGIN') {
      const comp = cl.value.trim().toUpperCase();
      stack.push(comp);
      if (comp === 'VEVENT' && stack.length === 2) current = { props: new Map(), alarms: [] };
      continue;
    }
    if (cl.name === 'END') {
      const comp = stack.pop();
      if (comp === 'VEVENT' && current) {
        raw.push(current);
        current = null;
      }
      continue;
    }
    if (!current) continue;
    const inAlarm = stack[stack.length - 1] === 'VALARM';
    if (inAlarm) {
      if (cl.name === 'TRIGGER') current.alarms.push({ value: cl.value, params: cl.params });
      continue;
    }
    if (stack[stack.length - 1] !== 'VEVENT') continue;
    const list = current.props.get(cl.name) ?? [];
    list.push({ value: cl.value, params: cl.params });
    current.props.set(cl.name, list);
  }

  /** IANA zone of a TZID param (Mozilla-style prefixes stripped), or null + warning. */
  const zoneOf = (params: Params): string | null => {
    const id = params.TZID?.[0]?.trim();
    if (!id) return null;
    // Annotated so the type guard does not narrow `id` to never below.
    const valid: boolean = isValidTimezone(id);
    if (valid) return id;
    const tail = id.split('/').slice(-2).join('/');
    if (id.startsWith('/') && isValidTimezone(tail)) return tail;
    if (!badZones.has(id)) {
      badZones.add(id);
      warnings.push(`Unknown time zone «${id}»: its events were read in ${fallbackTimezone}.`);
    }
    return null;
  };

  const parseTime = (value: string, params: Params, defaultTz: string): ParsedTime | null => {
    const v = value.trim();
    const isDate = params.VALUE?.[0]?.toUpperCase() === 'DATE' || /^\d{8}$/.test(v);
    if (isDate) {
      const m = /^(\d{4})(\d{2})(\d{2})/.exec(v);
      if (!m) return null;
      const day = `${m[1]}-${m[2]}-${m[3]}`;
      try {
        return { date: dayBounds(day, defaultTz).start, allDay: true, day, tz: null };
      } catch {
        return null;
      }
    }
    const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/.exec(v);
    if (!m) return null;
    const [year, month, day, hour, minute, second] = m.slice(1, 7).map(Number) as number[];
    if (m[7]) {
      const d = new Date(Date.UTC(year!, month! - 1, day!, hour!, minute!, second!));
      return Number.isNaN(d.getTime()) ? null : { date: d, allDay: false, tz: null };
    }
    const tz = zoneOf(params);
    const d = zonedTimeToUtc(
      { year: year!, month: month!, day: day!, hour: hour!, minute: minute!, second: second! },
      tz ?? defaultTz
    );
    return Number.isNaN(d.getTime()) ? null : { date: d, allDay: false, tz };
  };

  const textOf = (ev: RawEvent, name: string): string | null => {
    const p = ev.props.get(name)?.[0];
    if (!p) return null;
    const t = unescapeText(p.value).replace(/\r\n?/g, '\n').trim();
    return t || null;
  };

  /** A local datetime UNTIL (no Z) is read in the event zone; WKST is dropped. */
  const normalizeRule = (value: string, tz: string): string =>
    value
      .trim()
      .replace(/^RRULE:/i, '')
      .split(';')
      .filter((p) => !/^WKST=/i.test(p))
      .map((p) => {
        const m = /^UNTIL=(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})$/i.exec(p);
        if (!m) return p;
        const [y, mo, d, h, mi, s] = m.slice(1).map(Number) as number[];
        const at = zonedTimeToUtc(
          { year: y!, month: mo!, day: d!, hour: h!, minute: mi!, second: s! },
          tz
        );
        return `UNTIL=${utcStamp(at)}`;
      })
      .join(';');

  /** Exception instants of a master (EXDATE lists, DATE values on timed events). */
  const instantOf = (t: ParsedTime, master: { allDay: boolean; start: Date; timezone: string }) => {
    if (!t.allDay || master.allDay) return t.date;
    const p = localParts(master.start, master.timezone);
    const [y, mo, d] = t.day!.split('-').map(Number) as number[];
    return zonedTimeToUtc(
      { year: y!, month: mo!, day: d!, hour: p.hour, minute: p.minute, second: p.second },
      master.timezone
    );
  };

  const masters = new Map<string, ImportedEvent>();
  const out: ImportedEvent[] = [];
  const children: RawEvent[] = [];
  let capped = false;

  for (const ev of raw) {
    if (ev.props.has('RECURRENCE-ID')) {
      children.push(ev);
      continue;
    }
    const title = textOf(ev, 'SUMMARY') ?? DEFAULT_TITLE;
    if ((textOf(ev, 'STATUS') ?? '').toUpperCase() === 'CANCELLED') continue;
    const dt = ev.props.get('DTSTART')?.[0];
    const zone = dt ? (zoneOf(dt.params) ?? fallbackTimezone) : fallbackTimezone;
    const start = dt ? parseTime(dt.value, dt.params, zone) : null;
    if (!start) {
      warnings.push(`Skipped «${title}»: it has no valid start.`);
      continue;
    }
    if (out.length >= MAX_IMPORT_EVENTS) {
      capped = true;
      continue;
    }
    const timezone = start.tz ?? zone;
    let end: Date | null = null;
    const dtend = ev.props.get('DTEND')?.[0];
    const duration = ev.props.get('DURATION')?.[0];
    if (start.allDay) {
      let endDay: string | null = null;
      if (dtend)
        endDay =
          parseTime(dtend.value, { ...dtend.params, VALUE: ['DATE'] }, timezone)?.day ?? null;
      else if (duration) {
        const ms = parseDuration(duration.value);
        if (ms && ms > 0) endDay = addDays(start.day!, Math.max(1, Math.round(ms / 86_400_000)));
      }
      if (endDay && endDay > addDays(start.day!, 1)) end = dayBounds(endDay, timezone).start;
    } else {
      if (dtend) end = parseTime(dtend.value, dtend.params, timezone)?.date ?? null;
      else if (duration) {
        const ms = parseDuration(duration.value);
        if (ms !== null) end = new Date(start.date.getTime() + ms);
      }
      if (end && end.getTime() <= start.date.getTime()) end = null;
    }
    let rrule: string | null = null;
    const ruleProp = ev.props.get('RRULE')?.[0];
    if (ruleProp) {
      const rule = parseRRule(normalizeRule(ruleProp.value, timezone));
      if (rule) rrule = formatRRule(rule);
      else
        warnings.push(
          `«${title}» repeats in a way that is not supported: only its first occurrence was imported.`
        );
    }
    const master = { allDay: start.allDay, start: start.date, timezone };
    const exdates: Date[] = [];
    if (rrule)
      for (const p of ev.props.get('EXDATE') ?? [])
        for (const v of p.value.split(',')) {
          const t = parseTime(v, p.params, timezone);
          if (t) exdates.push(instantOf(t, master));
        }
    const alerts = new Set<number>();
    for (const a of ev.alarms) {
      if (a.params.VALUE?.[0]?.toUpperCase() === 'DATE-TIME') continue;
      const ms = parseDuration(a.value);
      if (ms === null || ms > 0) continue;
      const min = Math.round(-ms / 60_000);
      if (min <= MAX_ALERT_MINUTES) alerts.add(min);
    }
    const item: ImportedEvent = {
      uid: textOf(ev, 'UID') ?? `import-${out.length + 1}`,
      title,
      notes: textOf(ev, 'DESCRIPTION'),
      location: textOf(ev, 'LOCATION'),
      start: start.date,
      end,
      allDay: start.allDay,
      timezone,
      rrule,
      exdates,
      alertsMin: [...alerts].sort((a, b) => a - b).slice(0, 5),
      overrides: [],
    };
    out.push(item);
    if (!masters.has(item.uid)) masters.set(item.uid, item);
  }

  for (const ev of children) {
    const uid = textOf(ev, 'UID') ?? '';
    const master = masters.get(uid);
    const title = textOf(ev, 'SUMMARY');
    if (!master || !master.rrule) continue;
    const rid = ev.props.get('RECURRENCE-ID')![0]!;
    const ridTime = parseTime(rid.value, rid.params, master.timezone);
    if (!ridTime) continue;
    const originalStart = instantOf(ridTime, master);
    if ((textOf(ev, 'STATUS') ?? '').toUpperCase() === 'CANCELLED') {
      if (!master.exdates.some((d) => d.getTime() === originalStart.getTime()))
        master.exdates.push(originalStart);
      continue;
    }
    const dt = ev.props.get('DTSTART')?.[0];
    const start = dt ? parseTime(dt.value, dt.params, master.timezone) : null;
    if (!start) continue;
    let end: Date | null = null;
    const dtend = ev.props.get('DTEND')?.[0];
    const duration = ev.props.get('DURATION')?.[0];
    if (!master.allDay) {
      if (dtend) end = parseTime(dtend.value, dtend.params, master.timezone)?.date ?? null;
      else if (duration) {
        const ms = parseDuration(duration.value);
        if (ms !== null) end = new Date(start.date.getTime() + ms);
      }
      if (end && end.getTime() <= start.date.getTime()) end = null;
    }
    master.overrides.push({
      originalStart,
      start: start.date,
      end,
      title: title && title !== master.title ? title : null,
    });
  }
  for (const e of out) e.exdates.sort((a, b) => a.getTime() - b.getTime());
  if (capped) warnings.push(`Only the first ${MAX_IMPORT_EVENTS} events were imported.`);
  return { events: out, warnings };
}
