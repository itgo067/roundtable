import {
  expandOccurrences,
  formatRRule,
  nextOccurrence,
  repeatView,
  ruleFromRepeat,
  type RepeatInput,
  type RepeatView,
} from '../domain/recurrence';
import { formatLocal, resolveWhen } from '../domain/time';
import { normalizeName, type Contact, type ContactsRepository } from '../domain/contacts';
import {
  REMINDER_STATUSES,
  type Note,
  type Reminder,
  type ReminderStatus,
  type TasksRepository,
} from '../domain/types';

/**
 * Reminders and notes use cases. Pure orchestration over `TasksRepository`:
 * validation and time resolution live here so the tool layer, the REST routes
 * and the tests share one behaviour. Results are plain JSON (they are returned
 * to the model as tool results and rendered by the web tool cards).
 */

export const MAX_REMINDER_TEXT = 500;
export const MAX_NOTE_CONTENT = 4000;
/** Reminders further than this in the future are rejected (likely a parse slip). */
export const MAX_REMINDER_HORIZON_MS = 5 * 365 * 86_400_000;

export interface ReminderView {
  id: string;
  text: string;
  /** UTC ISO instant. */
  dueAt: string;
  /** `YYYY-MM-DD HH:mm` in the user's timezone. */
  dueAtLocal: string;
  timezone: string;
  status: string;
  /** Recurrence, when the reminder repeats. */
  repeat: RepeatView | null;
  /** UTC ISO instant of a pending «Posponer», if any. */
  snoozedUntil: string | null;
  /** The person it is about, with a phone to call (phase 2). */
  contact?: ReminderContact | null;
}

export interface ReminderContact {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
}

export interface NoteView {
  id: string;
  content: string;
  createdAt: string;
  updatedAt: string | null;
  reminderId: string | null;
  tags: string[];
}

/** The short form of a contact a reminder card shows. */
export function reminderContact(
  c: Pick<Contact, 'id' | 'name' | 'phones' | 'emails'>
): ReminderContact {
  return { id: c.id, name: c.name, phone: c.phones[0] ?? null, email: c.emails[0] ?? null };
}

export function toReminderView(
  r: Reminder,
  timezone: string,
  contact?: ReminderContact | null
): ReminderView {
  const tz = r.timezone ?? timezone;
  return {
    id: r.id,
    text: r.text,
    dueAt: r.dueAt.toISOString(),
    dueAtLocal: formatLocal(r.dueAt, tz),
    timezone: tz,
    status: r.status,
    repeat: repeatView(r.rrule, tz),
    snoozedUntil: r.snoozedUntil ? r.snoozedUntil.toISOString() : null,
    ...(contact ? { contact } : r.contactId ? { contact: null } : {}),
  };
}

export function toNoteView(n: Note): NoteView {
  return {
    id: n.id,
    content: n.content,
    createdAt: n.createdAt.toISOString(),
    updatedAt: n.updatedAt ? n.updatedAt.toISOString() : null,
    reminderId: n.reminderId,
    tags: n.tags ?? [],
  };
}

export const MAX_NOTE_TAGS = 10;
export const MAX_TAG_LENGTH = 40;

/** Tags as stored: lower case, without «#», single words joined by «-», unique, at most 10. */
export function cleanTags(tags: readonly string[] | undefined | null): string[] {
  const out: string[] = [];
  for (const raw of tags ?? []) {
    const tag = String(raw ?? '')
      .trim()
      .replace(/^#+/, '')
      .toLowerCase()
      .replace(/\s+/g, '-')
      .slice(0, MAX_TAG_LENGTH);
    if (tag && !out.includes(tag)) out.push(tag);
    if (out.length >= MAX_NOTE_TAGS) break;
  }
  return out;
}

export type CreateReminderResult =
  | {
      status: 'created';
      reminder: ReminderView;
      /** Present when the server has no worker/Redis: nothing will fire. */
      warning?: string;
    }
  | { status: 'needs_clarification'; message: string };

export interface CreateReminderContext {
  userId: string;
  timezone: string;
  now?: Date;
  conversationId?: string | null;
  /** False when reminder delivery is not configured on this server. */
  deliveryEnabled: boolean;
}

export const DELIVERY_DISABLED_WARNING =
  'Reminder delivery is not configured on this server (no worker/Redis). The reminder is saved and listed in Tasks, but no notification will be sent. Tell the user.';

const REPEAT_HELP =
  'That repetition is not supported. Use freq daily, weekly (byDay MO..SU), monthly (byMonthDay) or yearly, with an optional interval and either until (YYYY-MM-DD) or count.';

/**
 * Validates `repeat` and returns the rule plus the first occurrence at or
 * after `start` that is still in the future (a past start of a recurring
 * reminder simply means «from the next one»).
 */
function firstReminderOccurrence(
  start: Date,
  repeat: RepeatInput,
  timezone: string,
  now: Date
): { rrule: string; dueAt: Date } | null {
  const rule = ruleFromRepeat(repeat, timezone);
  if (!rule) return null;
  const rrule = formatRRule(rule);
  const series = { start, timezone, rrule };
  const first = expandOccurrences(
    series,
    start,
    new Date(start.getTime() + 10 * 366 * 86_400_000),
    {
      limit: 1,
    }
  )[0];
  if (!first) return null;
  const dueAt = first.getTime() > now.getTime() ? first : nextOccurrence(series, now);
  return dueAt ? { rrule, dueAt } : null;
}

export async function createReminder(
  input: {
    text: string;
    when: string;
    repeat?: RepeatInput;
    /** Already resolved against the user's contacts (`resolveContact`). */
    contact?: Pick<Contact, 'id' | 'name' | 'phones' | 'emails'> | null;
  },
  ctx: CreateReminderContext,
  repo: TasksRepository
): Promise<CreateReminderResult> {
  const text = (input.text ?? '').trim();
  if (!text) {
    return { status: 'needs_clarification', message: 'What should the reminder say?' };
  }
  if (text.length > MAX_REMINDER_TEXT) {
    return {
      status: 'needs_clarification',
      message: `Reminder text is too long (max ${MAX_REMINDER_TEXT} characters).`,
    };
  }
  const now = ctx.now ?? new Date();
  const resolved = resolveWhen(input.when, ctx.timezone, now);
  if (!resolved.ok && resolved.reason === 'missing_time') {
    return {
      status: 'needs_clarification',
      message:
        'The user gave a day but no time. Do not choose a time yourself: ask the user for the exact time, then call create_reminder again.',
    };
  }
  if (!resolved.ok) {
    return {
      status: 'needs_clarification',
      message:
        'Could not understand the time. Ask the user for a concrete day and time, then pass it as local ISO (YYYY-MM-DDTHH:mm).',
    };
  }
  let dueAt = resolved.date;
  let rrule: string | null = null;
  if (input.repeat) {
    const first = firstReminderOccurrence(resolved.date, input.repeat, ctx.timezone, now);
    if (!first) return { status: 'needs_clarification', message: REPEAT_HELP };
    dueAt = first.dueAt;
    rrule = first.rrule;
  }
  if (dueAt.getTime() <= now.getTime()) {
    return {
      status: 'needs_clarification',
      message: `That time (${formatLocal(resolved.date, ctx.timezone)} ${ctx.timezone}) is in the past. Ask for a future time.`,
    };
  }
  if (dueAt.getTime() - now.getTime() > MAX_REMINDER_HORIZON_MS) {
    return {
      status: 'needs_clarification',
      message: 'That time is too far in the future (max 5 years).',
    };
  }
  const saved = await repo.createReminder({
    userId: ctx.userId,
    text,
    dueAt,
    timezone: ctx.timezone,
    conversationId: ctx.conversationId ?? null,
    rrule,
    contactId: input.contact?.id ?? null,
  });
  return {
    status: 'created',
    reminder: toReminderView(
      saved,
      ctx.timezone,
      input.contact ? reminderContact(input.contact) : null
    ),
    ...(ctx.deliveryEnabled ? {} : { warning: DELIVERY_DISABLED_WARNING }),
  };
}

export function parseReminderStatus(value: unknown): ReminderStatus | 'all' {
  if (value === 'all') return 'all';
  return typeof value === 'string' && (REMINDER_STATUSES as readonly string[]).includes(value)
    ? (value as ReminderStatus)
    : 'pending';
}

export function clampLimit(value: unknown, fallback = 20, max = 50): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(Math.trunc(n), 1), max);
}

export async function listReminders(
  input: { status?: unknown; limit?: unknown },
  ctx: { userId: string; timezone: string },
  repo: TasksRepository,
  /** When given, linked contacts are shown on each reminder (phone to call). */
  contacts?: Pick<ContactsRepository, 'getMany'>
): Promise<{ items: ReminderView[] }> {
  const rows = await repo.listReminders(ctx.userId, {
    status: parseReminderStatus(input.status),
    limit: clampLimit(input.limit),
  });
  const ids = [...new Set(rows.map((r) => r.contactId).filter((id): id is string => !!id))];
  const people = new Map(
    (contacts && ids.length ? await contacts.getMany(ctx.userId, ids) : []).map((c) => [
      c.id,
      reminderContact(c),
    ])
  );
  return {
    items: rows.map((r) =>
      toReminderView(r, ctx.timezone, r.contactId ? people.get(r.contactId) : null)
    ),
  };
}

export type CancelReminderResult =
  | { status: 'cancelled'; id: string }
  | { status: 'not_found'; message: string }
  | { status: 'not_pending'; message: string; currentStatus: string };

export async function cancelReminder(
  input: { id: string },
  ctx: { userId: string },
  repo: TasksRepository
): Promise<CancelReminderResult> {
  const id = (input.id ?? '').trim();
  if (!id) return { status: 'not_found', message: 'A reminder id is required.' };
  const res = await repo.cancelReminder(ctx.userId, id);
  if (res.outcome === 'cancelled') return { status: 'cancelled', id };
  if (res.outcome === 'not_pending') {
    return {
      status: 'not_pending',
      message: `That reminder is already ${res.status}.`,
      currentStatus: res.status ?? 'unknown',
    };
  }
  return { status: 'not_found', message: 'No reminder with that id for this user.' };
}

export type CreateNoteResult =
  | {
      status: 'created';
      note: NoteView;
      reminder?: CreateReminderResult;
    }
  | { status: 'needs_clarification'; message: string };

export async function createNote(
  input: { content: string; remindAt?: string; tags?: string[] },
  ctx: CreateReminderContext,
  repo: TasksRepository
): Promise<CreateNoteResult> {
  const content = (input.content ?? '').trim();
  if (!content) return { status: 'needs_clarification', message: 'What should the note say?' };
  if (content.length > MAX_NOTE_CONTENT) {
    return {
      status: 'needs_clarification',
      message: `Note is too long (max ${MAX_NOTE_CONTENT} characters).`,
    };
  }
  let reminder: CreateReminderResult | undefined;
  if (input.remindAt?.trim()) {
    reminder = await createReminder(
      { text: content.slice(0, MAX_REMINDER_TEXT), when: input.remindAt },
      ctx,
      repo
    );
  }
  const saved = await repo.createNote({
    userId: ctx.userId,
    content,
    reminderId: reminder?.status === 'created' ? reminder.reminder.id : null,
    tags: cleanTags(input.tags),
  });
  return { status: 'created', note: toNoteView(saved), ...(reminder ? { reminder } : {}) };
}

export async function listNotes(
  input: { limit?: unknown; query?: unknown },
  ctx: { userId: string },
  repo: TasksRepository
): Promise<{ items: NoteView[] }> {
  const query =
    typeof input.query === 'string' && input.query.trim() ? input.query.trim() : undefined;
  const rows = await repo.listNotes(ctx.userId, { limit: clampLimit(input.limit), query });
  return { items: rows.map(toNoteView) };
}

export type UpdateNoteResult =
  | { status: 'updated'; note: NoteView; previous: string }
  | { status: 'not_found'; message: string }
  | { status: 'needs_clarification'; message: string };

/**
 * Edits a note: new content and/or tags (`tags` replaces them; `addTags` /
 * `removeTags` adjust them). `previous` is the content before the edit (the
 * «Nota editada» card shows what changed).
 */
export async function updateNote(
  input: {
    id: string;
    content?: string;
    tags?: string[];
    addTags?: string[];
    removeTags?: string[];
  },
  ctx: { userId: string },
  repo: TasksRepository
): Promise<UpdateNoteResult> {
  const current = await repo.getNote(ctx.userId, (input.id ?? '').trim());
  if (!current) return { status: 'not_found', message: 'No note with that id for this user.' };
  const patch: { content?: string; tags?: string[] } = {};
  if (input.content !== undefined) {
    const content = input.content.trim();
    if (!content || content.length > MAX_NOTE_CONTENT)
      return {
        status: 'needs_clarification',
        message: `What should the note say? (1-${MAX_NOTE_CONTENT} characters)`,
      };
    patch.content = content;
  }
  if (input.tags !== undefined || input.addTags?.length || input.removeTags?.length) {
    const remove = new Set(cleanTags(input.removeTags));
    const base = input.tags !== undefined ? cleanTags(input.tags) : (current.tags ?? []);
    patch.tags = cleanTags([...base, ...cleanTags(input.addTags)]).filter((t) => !remove.has(t));
  }
  if (patch.content === undefined && patch.tags === undefined)
    return {
      status: 'needs_clarification',
      message: 'Nothing to change: pass the new content and/or tags.',
    };
  const previous = current.content;
  const row = await repo.updateNote(ctx.userId, current.id, patch);
  if (!row) return { status: 'not_found', message: 'No note with that id for this user.' };
  return { status: 'updated', note: toNoteView(row), previous };
}

/** Notes the text search looks through (the user's most recent ones). */
export const NOTE_SEARCH_SCAN = 5000;

/**
 * «¿Qué anoté del wifi?»: notes containing EVERY word of `query` (in the
 * content or as a tag; case and accents ignored), optionally with `tag`,
 * newest first. Matching happens here (not in SQL) so it ignores accents the
 * same way on every adapter.
 */
export async function searchNotes(
  input: { query?: unknown; tag?: unknown; limit?: unknown },
  ctx: { userId: string },
  repo: TasksRepository
): Promise<{ status: 'ok' | 'needs_clarification'; items: NoteView[]; message?: string }> {
  const query = typeof input.query === 'string' ? input.query.trim() : '';
  const tag = typeof input.tag === 'string' ? cleanTags([input.tag])[0] : undefined;
  if (!query && !tag)
    return {
      status: 'needs_clarification',
      items: [],
      message: 'Pass words to look for or a tag.',
    };
  const words = normalizeName(query).split(' ').filter(Boolean);
  const rows = await repo.listNotes(ctx.userId, { limit: NOTE_SEARCH_SCAN, tag });
  const limit = clampLimit(input.limit);
  const items = rows
    .filter((n) => {
      const hay = normalizeName(`${n.content} ${(n.tags ?? []).join(' ')}`);
      return words.every((w) => hay.includes(w));
    })
    .slice(0, limit)
    .map(toNoteView);
  return { status: 'ok', items };
}

export type DeleteNoteResult =
  | { status: 'deleted'; id: string }
  | { status: 'not_found'; message: string };

export async function deleteNote(
  input: { id: string },
  ctx: { userId: string },
  repo: TasksRepository
): Promise<DeleteNoteResult> {
  const id = (input.id ?? '').trim();
  if (!id) return { status: 'not_found', message: 'A note id is required.' };
  return (await repo.deleteNote(ctx.userId, id))
    ? { status: 'deleted', id }
    : { status: 'not_found', message: 'No note with that id for this user.' };
}

export type UpdateReminderResult =
  | { status: 'updated'; reminder: ReminderView }
  | { status: 'not_found'; message: string }
  | { status: 'needs_clarification'; message: string };

/**
 * Edits a reminder's text, time and/or repetition (`repeat: null` stops it
 * repeating). Any time change re-opens it as pending and clears a snooze.
 */
export async function updateReminder(
  input: { id: string; text?: string; when?: string; repeat?: RepeatInput | null },
  ctx: { userId: string; timezone: string; now?: Date },
  repo: TasksRepository
): Promise<UpdateReminderResult> {
  const current = await repo.getReminder(ctx.userId, (input.id ?? '').trim());
  if (!current) return { status: 'not_found', message: 'No reminder with that id for this user.' };
  const now = ctx.now ?? new Date();
  const tz = current.timezone ?? ctx.timezone;
  const patch: Parameters<TasksRepository['updateReminder']>[2] = {};
  if (input.text !== undefined) {
    const text = input.text.trim();
    if (!text || text.length > MAX_REMINDER_TEXT)
      return { status: 'needs_clarification', message: 'What should the reminder say?' };
    patch.text = text;
  }
  let start = current.dueAt;
  if (input.when !== undefined) {
    const resolved = resolveWhen(input.when, tz, now);
    if (!resolved.ok)
      return {
        status: 'needs_clarification',
        message:
          'Could not understand the new time. Ask the user for a concrete day and time, then pass it as local ISO (YYYY-MM-DDTHH:mm).',
      };
    start = resolved.date;
  }
  const repeat =
    input.repeat === undefined
      ? current.rrule
        ? repeatView(current.rrule, tz)
        : null
      : input.repeat;
  if (input.when !== undefined || input.repeat !== undefined) {
    let dueAt = start;
    let rrule: string | null = null;
    if (repeat) {
      const first = firstReminderOccurrence(start, repeat, tz, now);
      if (!first) return { status: 'needs_clarification', message: REPEAT_HELP };
      dueAt = first.dueAt;
      rrule = first.rrule;
    }
    if (dueAt.getTime() <= now.getTime())
      return {
        status: 'needs_clarification',
        message: 'That time is in the past. Ask for a future time.',
      };
    Object.assign(patch, { dueAt, rrule, status: 'pending', snoozedUntil: null });
  }
  const row = await repo.updateReminder(ctx.userId, current.id, patch);
  if (!row) return { status: 'not_found', message: 'No reminder with that id for this user.' };
  return { status: 'updated', reminder: toReminderView(row, ctx.timezone) };
}

export const MAX_SNOOZE_MINUTES = 7 * 24 * 60;

/**
 * «Posponer N min»: the reminder is delivered again once at now + N. A
 * one-off reminder moves its due time there; a recurring one keeps its next
 * occurrence and gets a separate snooze instant.
 */
export async function snoozeReminder(
  input: { id: string; minutes: number },
  ctx: { userId: string; timezone: string; now?: Date },
  repo: TasksRepository
): Promise<
  | { status: 'snoozed'; until: string; untilLocal: string; reminder: ReminderView }
  | { status: 'not_found'; message: string }
  | { status: 'needs_clarification'; message: string }
> {
  const minutes = Math.trunc(Number(input.minutes));
  if (!Number.isFinite(minutes) || minutes < 1 || minutes > MAX_SNOOZE_MINUTES)
    return { status: 'needs_clarification', message: 'Snooze between 1 minute and 7 days.' };
  const current = await repo.getReminder(ctx.userId, (input.id ?? '').trim());
  if (!current || current.status === 'cancelled')
    return { status: 'not_found', message: 'No active reminder with that id for this user.' };
  const now = ctx.now ?? new Date();
  const until = new Date(now.getTime() + minutes * 60_000);
  const recurring = Boolean(current.rrule) && current.status === 'pending';
  const row = await repo.updateReminder(ctx.userId, current.id, {
    status: 'pending',
    snoozedUntil: until,
    ...(recurring ? {} : { dueAt: until }),
  });
  if (!row) return { status: 'not_found', message: 'No reminder with that id for this user.' };
  const tz = row.timezone ?? ctx.timezone;
  return {
    status: 'snoozed',
    until: until.toISOString(),
    untilLocal: formatLocal(until, tz),
    reminder: toReminderView(row, ctx.timezone),
  };
}

/** «Hecho»: clears a pending snooze; a one-off reminder is closed (delivered). */
export async function markReminderDone(
  input: { id: string },
  ctx: { userId: string },
  repo: TasksRepository
): Promise<{ status: 'done'; id: string } | { status: 'not_found'; message: string }> {
  const current = await repo.getReminder(ctx.userId, (input.id ?? '').trim());
  if (!current) return { status: 'not_found', message: 'No reminder with that id for this user.' };
  await repo.updateReminder(ctx.userId, current.id, {
    snoozedUntil: null,
    ...(current.rrule || current.status === 'cancelled' ? {} : { status: 'delivered' }),
  });
  return { status: 'done', id: current.id };
}
