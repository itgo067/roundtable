import type {
  AgendaEvent,
  AgendaRepository,
  EventOverride,
  EventPatch,
  TodoRepository,
} from '../domain/agenda-types';
import {
  addDays,
  dayBounds,
  DEFAULT_WORK_END,
  DEFAULT_WORK_START,
  findConflicts,
  freeSlots,
  parseDay,
} from '../domain/availability';
import { eventOccurrences, type Occurrence } from '../domain/occurrences';
import {
  expandOccurrences,
  formatRRule,
  repeatView,
  ruleFromRepeat,
  type RepeatInput,
  type RepeatView,
} from '../domain/recurrence';
import { dayKey, formatLocal, localParts, resolveWhen } from '../domain/time';
import type { TasksRepository } from '../domain/types';
import { toTaskView, type TaskView } from './todo';
import { toReminderView, type ReminderView } from './tasks';
import { birthdaysInRange, type BirthdayView } from './contacts';
import type { ContactsRepository } from '../domain/contacts';

/**
 * Native agenda use cases: create / list / move / cancel events, free slots
 * and conflicts. Shared by the agent tools and the REST routes. Times from
 * the model are local wall-clock strings resolved in the user's timezone;
 * results echo UTC instants plus local `YYYY-MM-DD HH:mm` strings.
 */

export const MAX_EVENT_TITLE = 300;
export const MAX_EVENT_NOTES = 4000;
export const MAX_LOCATION = 300;
/** Longest range one `listAgenda` call covers. */
export const MAX_AGENDA_DAYS = 62;
export const MAX_ALERT_MINUTES = 7 * 24 * 60;
/** Alert for timed events when the caller does not say otherwise. */
export const DEFAULT_ALERTS_MIN = [10];
const DAY_MS = 86_400_000;

export interface AgendaCtx {
  userId: string;
  timezone: string;
  now: Date;
  /** Mesa of the turn; undefined/null in incognito (never linked). */
  conversationId?: string | null;
}

export interface EventView {
  id: string;
  title: string;
  /** UTC ISO start/end of this occurrence. */
  start: string;
  end: string | null;
  /** `YYYY-MM-DD HH:mm` (all-day: `YYYY-MM-DD`) in the event's timezone. */
  startLocal: string;
  endLocal: string | null;
  day: string;
  allDay: boolean;
  timezone: string;
  location: string | null;
  notes: string | null;
  repeat: RepeatView | null;
  recurring: boolean;
  alertsMin: number[];
  /** Original start of this occurrence (pass it back to act on just this one). */
  occurrenceStart: string;
  moved: boolean;
  source: string;
}

function occurrenceView(o: Occurrence): EventView {
  const e = o.event;
  const tz = e.timezone;
  const local = (d: Date) => (e.allDay ? dayKey(d, tz) : formatLocal(d, tz));
  // All-day ends are exclusive midnights: show the last day, not the next one.
  const end = o.hasEnd ? (e.allDay ? new Date(o.end.getTime() - 1) : o.end) : null;
  return {
    id: e.id,
    title: o.title,
    start: o.start.toISOString(),
    end: o.hasEnd ? o.end.toISOString() : null,
    startLocal: local(o.start),
    endLocal: end ? local(end) : null,
    day: dayKey(o.start, tz),
    allDay: e.allDay,
    timezone: tz,
    location: e.location,
    notes: e.notes,
    repeat: repeatView(e.rrule, tz),
    recurring: Boolean(e.rrule),
    alertsMin: e.alertsMin,
    occurrenceStart: o.originalStart.toISOString(),
    moved: o.moved,
    source: e.source,
  };
}

type Clarify = { status: 'needs_clarification'; message: string; options?: string[] };
type NotFound = { status: 'not_found'; message: string };

const TIME_HELP =
  'The user did not give an exact start time. Do not choose one: ask the user (ask_user with a few time options), then call again with a local YYYY-MM-DDTHH:mm. For an all-day event pass a YYYY-MM-DD date and allDay true.';

interface TimeRange {
  start: Date;
  end: Date | null;
  allDay: boolean;
}

/** Resolves start/end/duration input into a range, or a clarification. */
function resolveRange(
  input: { start: string; end?: string; durationMinutes?: number; allDay?: boolean },
  tz: string,
  now: Date
): TimeRange | Clarify {
  const raw = (input.start ?? '').trim();
  if (input.allDay) {
    const firstDay = parseDay(raw.slice(0, 10));
    if (!firstDay)
      return { status: 'needs_clarification', message: 'Pass the all-day date as YYYY-MM-DD.' };
    const start = dayBounds(raw.slice(0, 10), tz).start;
    let end: Date | null = null;
    if (input.end?.trim()) {
      const lastDay = input.end.trim().slice(0, 10);
      if (!parseDay(lastDay) || lastDay < raw.slice(0, 10))
        return {
          status: 'needs_clarification',
          message: 'Pass the last day as YYYY-MM-DD, on or after the first.',
        };
      end = dayBounds(lastDay, tz).end;
    }
    return { start, end, allDay: true };
  }
  if (parseDay(raw)) return { status: 'needs_clarification', message: TIME_HELP };
  const resolved = resolveWhen(raw, tz, now);
  if (!resolved.ok) return { status: 'needs_clarification', message: TIME_HELP };
  let end: Date | null = null;
  if (input.end?.trim()) {
    const e = resolveWhen(input.end, tz, now);
    if (!e.ok || e.date.getTime() <= resolved.date.getTime())
      return {
        status: 'needs_clarification',
        message: 'The end must be a local date-time after the start.',
      };
    end = e.date;
  } else if (input.durationMinutes !== undefined) {
    const minutes = Math.trunc(input.durationMinutes);
    if (!Number.isFinite(minutes) || minutes < 1 || minutes > 14 * 24 * 60)
      return {
        status: 'needs_clarification',
        message: 'The duration must be between 1 minute and 14 days.',
      };
    end = new Date(resolved.date.getTime() + minutes * 60_000);
  }
  return { start: resolved.date, end, allDay: false };
}

function cleanAlerts(alerts: number[] | undefined, allDay: boolean): number[] {
  if (alerts === undefined) return allDay ? [] : DEFAULT_ALERTS_MIN;
  return [...new Set(alerts.map((a) => Math.trunc(a)))]
    .filter((a) => Number.isFinite(a) && a >= 0 && a <= MAX_ALERT_MINUTES)
    .sort((a, b) => a - b)
    .slice(0, 5);
}

const text = (v: string | undefined | null, max: number) => {
  const t = v?.trim();
  return t ? t.slice(0, max) : null;
};

/** Occurrences of the user's events overlapping `[from, to)`, ascending. */
async function occurrencesIn(
  userId: string,
  from: Date,
  to: Date,
  repo: AgendaRepository
): Promise<Occurrence[]> {
  const events = await repo.findEventsInRange(userId, from, to);
  const recurring = events.filter((e) => e.rrule).map((e) => e.id);
  const overrides = recurring.length ? await repo.listOverrides(userId, recurring) : [];
  return events
    .flatMap((e) => eventOccurrences(e, overrides, from, to))
    .sort((a, b) => a.start.getTime() - b.start.getTime());
}

async function conflictsFor(
  userId: string,
  range: TimeRange,
  repo: AgendaRepository,
  excludeId?: string
): Promise<EventView[]> {
  if (range.allDay) return [];
  const end = range.end ?? new Date(range.start.getTime() + 60 * 60_000);
  const busy = (await occurrencesIn(userId, range.start, end, repo))
    .filter((o) => o.event.id !== excludeId)
    .map((o) => ({ ...o, allDay: o.event.allDay }));
  return findConflicts({ start: range.start, end }, busy).map(occurrenceView);
}

function conflictResult(conflicts: EventView[]) {
  return {
    status: 'conflict' as const,
    conflicts,
    message:
      'Not saved: it overlaps the events in `conflicts`. Tell the user in one line and ask (ask_user) whether to keep both, move it or cancel. If they keep both, call again with allowConflict true.',
  };
}

export interface CreateEventInput {
  title: string;
  /** Local `YYYY-MM-DDTHH:mm` (or `YYYY-MM-DD` with allDay). */
  start: string;
  end?: string;
  durationMinutes?: number;
  allDay?: boolean;
  location?: string;
  notes?: string;
  repeat?: RepeatInput;
  alertsMin?: number[];
  allowConflict?: boolean;
}

export type CreateEventResult =
  | { status: 'created'; event: EventView }
  | ReturnType<typeof conflictResult>
  | Clarify;

export async function createEvent(
  input: CreateEventInput,
  ctx: AgendaCtx,
  repo: AgendaRepository
): Promise<CreateEventResult> {
  const title = (input.title ?? '').trim();
  if (!title || title.length > MAX_EVENT_TITLE)
    return { status: 'needs_clarification', message: 'What is the event called?' };
  const range = resolveRange(input, ctx.timezone, ctx.now);
  if ('status' in range) return range;

  let rrule: string | null = null;
  if (input.repeat) {
    const rule = ruleFromRepeat(input.repeat, ctx.timezone);
    if (!rule)
      return {
        status: 'needs_clarification',
        message:
          'That repetition is not supported. Use freq daily, weekly (byDay MO..SU), monthly (byMonthDay) or yearly, an optional interval, and until (YYYY-MM-DD) or count.',
      };
    rrule = formatRRule(rule);
    // Align the stored start with the first real occurrence («todos los lunes»
    // said on a Sunday starts tomorrow), keeping the duration.
    const first = expandOccurrences(
      { start: range.start, timezone: ctx.timezone, rrule },
      range.start,
      new Date(range.start.getTime() + 10 * 366 * DAY_MS),
      { limit: 1 }
    )[0];
    if (!first)
      return { status: 'needs_clarification', message: 'That repetition has no occurrence.' };
    if (range.end)
      range.end = new Date(range.end.getTime() + (first.getTime() - range.start.getTime()));
    range.start = first;
  } else {
    const startsAt = range.allDay ? dayKey(range.start, ctx.timezone) : null;
    const past = range.allDay
      ? startsAt! < dayKey(ctx.now, ctx.timezone)
      : range.start.getTime() <= ctx.now.getTime();
    if (past)
      return {
        status: 'needs_clarification',
        message: `That time (${formatLocal(range.start, ctx.timezone)} ${ctx.timezone}) is in the past. Ask for a future time.`,
      };
  }

  if (!input.allowConflict) {
    const conflicts = await conflictsFor(ctx.userId, range, repo);
    if (conflicts.length > 0) return conflictResult(conflicts);
  }

  const saved = await repo.createEvent({
    userId: ctx.userId,
    title,
    notes: text(input.notes, MAX_EVENT_NOTES),
    location: text(input.location, MAX_LOCATION),
    start: range.start,
    end: range.end,
    allDay: range.allDay,
    timezone: ctx.timezone,
    rrule,
    alertsMin: cleanAlerts(input.alertsMin, range.allDay),
    conversationId: ctx.conversationId ?? null,
  });
  const first = eventOccurrences(
    saved,
    [],
    saved.start,
    new Date(saved.start.getTime() + DAY_MS)
  )[0];
  return { status: 'created', event: occurrenceView(first ?? fallbackOccurrence(saved)) };
}

function fallbackOccurrence(e: AgendaEvent, override?: EventOverride): Occurrence {
  const start = override?.start ?? e.start;
  return {
    event: e,
    originalStart: override?.originalStart ?? e.start,
    start,
    end: override?.end ?? e.end ?? new Date(start.getTime() + 60 * 60_000),
    hasEnd: Boolean(override?.end ?? e.end) || e.allDay,
    title: override?.title ?? e.title,
    moved: Boolean(override),
  };
}

/**
 * The occurrence of a recurring event a user means: `occurrence` is a local
 * day (`YYYY-MM-DD`) or the `occurrenceStart` ISO from `agenda_list`.
 */
async function findOccurrence(
  event: AgendaEvent,
  occurrence: string,
  userId: string,
  repo: AgendaRepository
): Promise<Occurrence | null> {
  const overrides = await repo.listOverrides(userId, [event.id]);
  const raw = occurrence.trim();
  let from: Date;
  let to: Date;
  if (parseDay(raw)) {
    ({ start: from, end: to } = dayBounds(raw, event.timezone));
  } else {
    const t = new Date(raw);
    if (Number.isNaN(t.getTime())) return null;
    ({ start: from, end: to } = dayBounds(dayKey(t, event.timezone), event.timezone));
    const exact = eventOccurrences(event, overrides, from, to).find(
      (o) => o.originalStart.getTime() === t.getTime() || o.start.getTime() === t.getTime()
    );
    if (exact) return exact;
  }
  return eventOccurrences(event, overrides, from, to)[0] ?? null;
}

export type Scope = 'one' | 'series';

export interface UpdateEventInput {
  id: string;
  scope: Scope;
  occurrence?: string;
  title?: string;
  start?: string;
  end?: string;
  durationMinutes?: number;
  location?: string | null;
  notes?: string | null;
  repeat?: RepeatInput | null;
  alertsMin?: number[];
  allowConflict?: boolean;
}

export async function updateEvent(
  input: UpdateEventInput,
  ctx: AgendaCtx,
  repo: AgendaRepository
): Promise<
  | { status: 'updated'; scope: Scope; event: EventView }
  | ReturnType<typeof conflictResult>
  | Clarify
  | NotFound
> {
  const event = await repo.getEvent(ctx.userId, (input.id ?? '').trim());
  if (!event || event.status === 'cancelled')
    return { status: 'not_found', message: 'No event with that id for this user.' };
  const tz = event.timezone;
  const title = input.title?.trim();
  if (input.title !== undefined && (!title || title.length > MAX_EVENT_TITLE))
    return { status: 'needs_clarification', message: 'What is the event called?' };

  // One occurrence of a series: an override (time and/or title).
  if (event.rrule && input.scope === 'one') {
    if (!input.occurrence)
      return {
        status: 'needs_clarification',
        message:
          'Which occurrence? Pass occurrence as its local day (YYYY-MM-DD) or occurrenceStart from agenda_list.',
      };
    const occ = await findOccurrence(event, input.occurrence, ctx.userId, repo);
    if (!occ) return { status: 'not_found', message: 'That event has no occurrence on that day.' };
    let range: TimeRange = {
      start: occ.start,
      end: occ.hasEnd ? occ.end : null,
      allDay: event.allDay,
    };
    if (input.start) {
      const next = resolveRange(
        {
          start: input.start,
          end: input.end,
          durationMinutes:
            input.durationMinutes ??
            (occ.hasEnd ? (occ.end.getTime() - occ.start.getTime()) / 60_000 : undefined),
          allDay: event.allDay,
        },
        tz,
        ctx.now
      );
      if ('status' in next) return next;
      range = next;
    }
    if (!input.allowConflict) {
      const conflicts = await conflictsFor(ctx.userId, range, repo, event.id);
      if (conflicts.length > 0) return conflictResult(conflicts);
    }
    const override: EventOverride = {
      eventId: event.id,
      originalStart: occ.originalStart,
      start: range.start,
      end: range.end,
      title: title ?? (occ.moved ? occ.title : null),
    };
    await repo.upsertOverride(ctx.userId, override);
    return {
      status: 'updated',
      scope: 'one',
      event: occurrenceView(fallbackOccurrence(event, override)),
    };
  }

  // The whole series, or a one-off event.
  const patch: EventPatch = {};
  if (title) patch.title = title;
  if (input.location !== undefined) patch.location = text(input.location, MAX_LOCATION);
  if (input.notes !== undefined) patch.notes = text(input.notes, MAX_EVENT_NOTES);
  if (input.alertsMin !== undefined) patch.alertsMin = cleanAlerts(input.alertsMin, event.allDay);
  let range: TimeRange = { start: event.start, end: event.end, allDay: event.allDay };
  if (input.start) {
    const keep = event.end ? (event.end.getTime() - event.start.getTime()) / 60_000 : undefined;
    const next = resolveRange(
      {
        start: input.start,
        end: input.end,
        durationMinutes: input.durationMinutes ?? (event.allDay ? undefined : keep),
        allDay: event.allDay,
      },
      tz,
      ctx.now
    );
    if ('status' in next) return next;
    range = next;
    patch.start = range.start;
    patch.end = range.end;
  } else if (input.durationMinutes !== undefined && !event.allDay) {
    patch.end = new Date(event.start.getTime() + Math.trunc(input.durationMinutes) * 60_000);
    range.end = patch.end;
  }
  if (input.repeat !== undefined) {
    if (input.repeat === null) patch.rrule = null;
    else {
      const rule = ruleFromRepeat(input.repeat, tz);
      if (!rule)
        return { status: 'needs_clarification', message: 'That repetition is not supported.' };
      patch.rrule = formatRRule(rule);
    }
  }
  if (
    input.start &&
    !event.rrule &&
    !patch.rrule &&
    range.start.getTime() <= ctx.now.getTime() &&
    !event.allDay
  )
    return {
      status: 'needs_clarification',
      message: 'That time is in the past. Ask for a future time.',
    };
  if (input.start && !input.allowConflict && !event.rrule) {
    const conflicts = await conflictsFor(ctx.userId, range, repo, event.id);
    if (conflicts.length > 0) return conflictResult(conflicts);
  }
  const saved = await repo.updateEvent(ctx.userId, event.id, patch);
  if (!saved) return { status: 'not_found', message: 'No event with that id for this user.' };
  return {
    status: 'updated',
    scope: event.rrule ? 'series' : 'one',
    event: occurrenceView(fallbackOccurrence(saved)),
  };
}

export async function cancelEvent(
  input: { id: string; scope: Scope; occurrence?: string },
  ctx: AgendaCtx,
  repo: AgendaRepository
): Promise<
  | { status: 'cancelled'; scope: Scope; id: string; title: string; occurrenceLocal?: string }
  | Clarify
  | NotFound
> {
  const event = await repo.getEvent(ctx.userId, (input.id ?? '').trim());
  if (!event || event.status === 'cancelled')
    return { status: 'not_found', message: 'No active event with that id for this user.' };
  if (event.rrule && input.scope === 'one') {
    if (!input.occurrence)
      return {
        status: 'needs_clarification',
        message:
          'Which occurrence? Pass occurrence as its local day (YYYY-MM-DD) or occurrenceStart from agenda_list.',
      };
    const occ = await findOccurrence(event, input.occurrence, ctx.userId, repo);
    if (!occ) return { status: 'not_found', message: 'That event has no occurrence on that day.' };
    await repo.updateEvent(ctx.userId, event.id, {
      exdates: [...event.exdates, occ.originalStart],
    });
    return {
      status: 'cancelled',
      scope: 'one',
      id: event.id,
      title: occ.title,
      occurrenceLocal: event.allDay
        ? dayKey(occ.start, event.timezone)
        : formatLocal(occ.start, event.timezone),
    };
  }
  await repo.updateEvent(ctx.userId, event.id, { status: 'cancelled' });
  return {
    status: 'cancelled',
    scope: event.rrule ? 'series' : 'one',
    id: event.id,
    title: event.title,
  };
}

export interface AgendaDay {
  day: string;
  events: EventView[];
  tasks: TaskView[];
  reminders: ReminderView[];
  /** Contacts whose birthday falls on this day (phase 2). */
  birthdays: BirthdayView[];
}

export interface AgendaDeps {
  agenda: AgendaRepository;
  todo: TodoRepository;
  reminders: TasksRepository;
  /** Birthdays come from the user's contacts; omitted = none. */
  contacts?: ContactsRepository;
}

/**
 * Everything the user has between two local days (inclusive): event
 * occurrences, tasks due, pending reminders (recurring ones expanded),
 * contacts' birthdays,
 * grouped by day, plus overdue tasks when the range includes today. One call
 * answers «¿qué tengo…?».
 */
export async function listAgenda(
  input: { from?: string; to?: string },
  ctx: AgendaCtx,
  deps: AgendaDeps
): Promise<
  | {
      status: 'ok';
      from: string;
      to: string;
      timezone: string;
      days: AgendaDay[];
      overdueTasks: TaskView[];
    }
  | Clarify
> {
  const tz = ctx.timezone;
  const today = dayKey(ctx.now, tz);
  const from = input.from?.trim() || today;
  let to = input.to?.trim() || from;
  if (!parseDay(from) || !parseDay(to) || to < from)
    return {
      status: 'needs_clarification',
      message:
        'Pass from/to as local days YYYY-MM-DD (to on or after from), resolved from the current date in the system context.',
    };
  if (to > addDays(from, MAX_AGENDA_DAYS - 1)) to = addDays(from, MAX_AGENDA_DAYS - 1);
  const start = dayBounds(from, tz).start;
  const end = dayBounds(to, tz).end;

  const [occurrences, tasks, pending, lists, birthdays] = await Promise.all([
    occurrencesIn(ctx.userId, start, end, deps.agenda),
    deps.todo.listTasks(ctx.userId, { status: 'pending', dueBefore: end, limit: 500 }),
    deps.reminders.listReminders(ctx.userId, { status: 'pending', limit: 500 }),
    deps.todo.listLists(ctx.userId),
    deps.contacts ? birthdaysInRange(from, to, ctx, deps.contacts) : Promise.resolve([]),
  ]);
  const names = new Map(lists.map((l) => [l.id, l]));
  const days = new Map<string, AgendaDay>();
  const bucket = (day: string) => {
    let d = days.get(day);
    if (!d) days.set(day, (d = { day, events: [], tasks: [], reminders: [], birthdays: [] }));
    return d;
  };

  for (const o of occurrences) {
    // An occurrence that started before the range belongs to its first day in it.
    const key = o.start.getTime() < start.getTime() ? from : dayKey(o.start, tz);
    bucket(key).events.push(occurrenceView(o));
  }
  const overdueTasks: TaskView[] = [];
  const includesToday = from <= today && today <= to;
  for (const t of tasks) {
    const view = toTaskView(t, ctx, names);
    if (t.dueAt && t.dueAt.getTime() >= start.getTime())
      bucket(view.dueLocal!.slice(0, 10)).tasks.push(view);
    else if (includesToday) overdueTasks.push(view);
  }
  for (const r of pending) {
    const rtz = r.timezone ?? tz;
    const instants = new Set<number>();
    for (const at of expandOccurrences(
      { start: r.dueAt, timezone: rtz, rrule: r.rrule, exdates: r.exdates },
      start,
      end,
      { limit: 100 }
    ))
      instants.add(at.getTime());
    if (r.snoozedUntil && r.snoozedUntil >= start && r.snoozedUntil < end)
      instants.add(r.snoozedUntil.getTime());
    for (const t of [...instants].sort((a, b) => a - b)) {
      const view = toReminderView({ ...r, dueAt: new Date(t) }, tz);
      bucket(dayKey(new Date(t), tz)).reminders.push(view);
    }
  }
  for (const b of birthdays) bucket(b.day).birthdays.push(b);
  for (const d of days.values()) {
    d.reminders.sort((a, b) => a.dueAt.localeCompare(b.dueAt));
    d.tasks.sort((a, b) => (a.due ?? '').localeCompare(b.due ?? ''));
  }
  return {
    status: 'ok',
    from,
    to,
    timezone: tz,
    days: [...days.values()].sort((a, b) => a.day.localeCompare(b.day)),
    overdueTasks,
  };
}

export interface FreeSlotsRequest {
  day: string;
  /** Last day (inclusive) for a range; max 7 days. */
  to?: string;
  minMinutes?: number;
  workStart?: string;
  workEnd?: string;
}

export async function findFreeSlots(
  input: FreeSlotsRequest,
  ctx: AgendaCtx,
  repo: AgendaRepository
): Promise<
  | {
      status: 'ok';
      workHours: string;
      days: Array<{ day: string; slots: Array<{ from: string; to: string; minutes: number }> }>;
    }
  | Clarify
> {
  const from = (input.day ?? '').trim();
  let to = input.to?.trim() || from;
  if (!parseDay(from) || !parseDay(to) || to < from)
    return { status: 'needs_clarification', message: 'Pass day (and optional to) as YYYY-MM-DD.' };
  if (to > addDays(from, 6)) to = addDays(from, 6);
  const workStart = input.workStart ?? DEFAULT_WORK_START;
  const workEnd = input.workEnd ?? DEFAULT_WORK_END;
  const tz = ctx.timezone;
  const occurrences = await occurrencesIn(
    ctx.userId,
    dayBounds(from, tz).start,
    dayBounds(to, tz).end,
    repo
  );
  const busy = occurrences.map((o) => ({ start: o.start, end: o.end, allDay: o.event.allDay }));
  const hhmm = (d: Date) => {
    const p = localParts(d, tz);
    return `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
  };
  const days: Array<{ day: string; slots: Array<{ from: string; to: string; minutes: number }> }> =
    [];
  for (let day = from; day <= to; day = addDays(day, 1)) {
    const slots = freeSlots({
      day,
      timezone: tz,
      busy,
      workStart,
      workEnd,
      minMinutes: input.minMinutes,
      notBefore: ctx.now,
    });
    days.push({
      day,
      slots: slots.map((s) => ({ from: hhmm(s.start), to: hhmm(s.end), minutes: s.minutes })),
    });
  }
  return { status: 'ok', workHours: `${workStart}-${workEnd}`, days };
}

/** Occurrence views of the user's events in `[from, to)` (UI week/month grids). */
export async function eventsBetween(
  ctx: Pick<AgendaCtx, 'userId'>,
  from: Date,
  to: Date,
  repo: AgendaRepository
): Promise<EventView[]> {
  return (await occurrencesIn(ctx.userId, from, to, repo)).map(occurrenceView);
}
