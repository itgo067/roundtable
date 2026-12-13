import type { AgendaRepository, NewTask, TodoRepository } from '../domain/agenda-types';
import { normalizeName, type ContactsRepository } from '../domain/contacts';
import { exportIcs, MAX_IMPORT_EVENTS, parseIcs } from '../domain/ical';
import {
  exportNotesCsv,
  exportNotesMarkdown,
  exportTasksCsv,
  exportTasksMarkdown,
  parseNotesCsv,
  parseNotesMarkdown,
  parseTasksCsv,
  parseTasksMarkdown,
  type PlainTask,
} from '../domain/plain-formats';
import { formatLocal } from '../domain/time';
import type { TasksRepository } from '../domain/types';
import { exportVcf, MAX_IMPORT_CONTACTS, parseVcf } from '../domain/vcard';
import { MAX_CONTACTS_SCAN } from './contacts';
import { cleanTags, MAX_NOTE_CONTENT, NOTE_SEARCH_SCAN } from './tasks';
import { MAX_LIST_NAME, MAX_TASK_NOTES, MAX_TASK_TITLE, parseDue, toTaskView } from './todo';

/**
 * Ajustes → Datos: leave with your data, or bring it (phase 2 of
 * openspec/changes/native-assistant). Agenda ⇄ `.ics`, contacts ⇄ `.vcf`,
 * tasks and notes ⇄ Markdown / CSV. Everything is read and written for
 * `ctx.userId` only; imported items never link to a mesa. Re-importing the
 * same `.ics` skips events already imported (`externalId = ics:<UID>`) and
 * contacts whose name already exists are skipped, so a second import does not
 * duplicate.
 */

export const DATA_KINDS = ['agenda', 'contacts', 'tasks', 'notes'] as const;
export type DataKind = (typeof DATA_KINDS)[number];
export type DataFormat = 'ics' | 'vcf' | 'md' | 'csv';

/** Formats each kind supports; the first one is the default. */
export const KIND_FORMATS: Record<DataKind, readonly DataFormat[]> = {
  agenda: ['ics'],
  contacts: ['vcf'],
  tasks: ['md', 'csv'],
  notes: ['md', 'csv'],
};

/** Largest file the import accepts (characters). */
export const MAX_IMPORT_CHARS = 5_000_000;
const MAX_EXPORT_ROWS = 10_000;

export interface DataCtx {
  userId: string;
  timezone: string;
  now: Date;
  /** `es` / `en`: titles inside Markdown files and file names. */
  locale?: string;
}

export interface DataDeps {
  agenda: AgendaRepository;
  todo: TodoRepository;
  notes: TasksRepository;
  contacts: ContactsRepository;
}

export interface ExportedFile {
  filename: string;
  contentType: string;
  body: string;
}

const en = (ctx: DataCtx) => (ctx.locale ?? 'es').toLowerCase().startsWith('en');

const NAMES: Record<DataKind, { es: string; en: string }> = {
  agenda: { es: 'agenda', en: 'agenda' },
  contacts: { es: 'contactos', en: 'contacts' },
  tasks: { es: 'tareas', en: 'tasks' },
  notes: { es: 'notas', en: 'notes' },
};

const CONTENT_TYPES: Record<DataFormat, string> = {
  ics: 'text/calendar; charset=utf-8',
  vcf: 'text/vcard; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
  csv: 'text/csv; charset=utf-8',
};

export function isDataKind(value: unknown): value is DataKind {
  return typeof value === 'string' && (DATA_KINDS as readonly string[]).includes(value);
}

/** The requested format when the kind supports it, else the kind's default. */
export function formatFor(kind: DataKind, requested: unknown): DataFormat {
  const formats = KIND_FORMATS[kind];
  return formats.includes(requested as DataFormat) ? (requested as DataFormat) : formats[0]!;
}

async function plainTasks(ctx: DataCtx, todo: TodoRepository): Promise<PlainTask[]> {
  const [tasks, lists] = await Promise.all([
    todo.listTasks(ctx.userId, { status: 'all', limit: MAX_EXPORT_ROWS }),
    todo.listLists(ctx.userId),
  ]);
  const names = new Map(lists.map((l) => [l.id, l]));
  return tasks.map((t) => {
    const view = toTaskView(t, ctx, names);
    return {
      title: t.title,
      notes: t.notes,
      list: view.list?.name ?? null,
      due: view.dueLocal,
      priority: t.priority,
      done: t.status === 'done',
    };
  });
}

export async function exportData(
  kind: DataKind,
  requested: unknown,
  ctx: DataCtx,
  deps: DataDeps
): Promise<ExportedFile> {
  const format = formatFor(kind, requested);
  const filename = `${NAMES[kind][en(ctx) ? 'en' : 'es']}.${format}`;
  const file = (body: string): ExportedFile => ({
    filename,
    contentType: CONTENT_TYPES[format],
    body,
  });
  if (kind === 'agenda') {
    const events = await deps.agenda.allEvents(ctx.userId, MAX_IMPORT_EVENTS);
    const recurring = events.filter((e) => e.rrule).map((e) => e.id);
    const overrides = await deps.agenda.listOverrides(ctx.userId, recurring);
    return file(exportIcs(events, overrides, { now: ctx.now }));
  }
  if (kind === 'contacts')
    return file(exportVcf(await deps.contacts.list(ctx.userId, MAX_CONTACTS_SCAN)));
  if (kind === 'tasks') {
    const tasks = await plainTasks(ctx, deps.todo);
    const title = en(ctx) ? 'Tasks' : 'Tareas';
    return file(format === 'csv' ? exportTasksCsv(tasks) : exportTasksMarkdown(tasks, { title }));
  }
  const notes = (await deps.notes.listNotes(ctx.userId, { limit: NOTE_SEARCH_SCAN }))
    .reverse()
    .map((n) => ({
      content: n.content,
      tags: n.tags ?? [],
      createdAt: formatLocal(n.createdAt, ctx.timezone),
    }));
  const title = en(ctx) ? 'Notes' : 'Notas';
  return file(format === 'csv' ? exportNotesCsv(notes) : exportNotesMarkdown(notes, { title }));
}

export interface ImportResult {
  /** `empty` when nothing usable was found in the file. */
  status: 'imported' | 'empty';
  imported: number;
  skipped: number;
  warnings: string[];
}

const result = (imported: number, skipped: number, warnings: string[]): ImportResult => ({
  status: imported + skipped > 0 ? 'imported' : 'empty',
  imported,
  skipped,
  warnings: warnings.slice(0, 20),
});

async function importAgenda(text: string, ctx: DataCtx, repo: AgendaRepository) {
  const { events, warnings } = parseIcs(text, ctx.timezone);
  const ids = events.map((e) => `ics:${e.uid}`.slice(0, 500));
  const existing = new Set(await repo.existingExternalIds(ctx.userId, ids));
  let imported = 0;
  let skipped = 0;
  for (const [i, e] of events.entries()) {
    if (existing.has(ids[i]!)) {
      skipped += 1;
      continue;
    }
    existing.add(ids[i]!);
    const saved = await repo.createEvent({
      userId: ctx.userId,
      title: e.title.slice(0, 300),
      notes: e.notes?.slice(0, 4000) ?? null,
      location: e.location?.slice(0, 300) ?? null,
      start: e.start,
      end: e.end,
      allDay: e.allDay,
      timezone: e.timezone,
      rrule: e.rrule,
      exdates: e.exdates,
      alertsMin: e.alertsMin,
      conversationId: null,
      externalId: ids[i]!,
    });
    for (const o of e.overrides) await repo.upsertOverride(ctx.userId, { eventId: saved.id, ...o });
    imported += 1;
  }
  return result(imported, skipped, warnings);
}

async function importContacts(text: string, ctx: DataCtx, repo: ContactsRepository) {
  const { contacts, warnings } = parseVcf(text);
  const known = new Set(
    (await repo.list(ctx.userId, MAX_CONTACTS_SCAN)).map((c) => normalizeName(c.name))
  );
  const fresh = [];
  let skipped = 0;
  for (const c of contacts.slice(0, MAX_IMPORT_CONTACTS)) {
    const key = normalizeName(c.name);
    if (known.has(key)) {
      skipped += 1;
      continue;
    }
    known.add(key);
    fresh.push({
      userId: ctx.userId,
      name: c.name.slice(0, 200),
      aliases: c.aliases,
      phones: c.phones,
      emails: c.emails,
      birthday: c.birthday,
      notes: c.notes?.slice(0, 4000) ?? null,
      conversationId: null,
    });
  }
  const imported = await repo.createMany(fresh);
  return result(imported, skipped, warnings);
}

async function importTasks(text: string, format: DataFormat, ctx: DataCtx, todo: TodoRepository) {
  const parsed =
    format === 'csv' ? parseTasksCsv(text) : { tasks: parseTasksMarkdown(text), warnings: [] };
  const warnings = [...parsed.warnings];
  const lists = await todo.listLists(ctx.userId);
  const listIds = new Map(lists.map((l) => [normalizeName(l.name), l.id]));
  const listFor = async (name: string | null) => {
    const clean = name?.trim().slice(0, MAX_LIST_NAME);
    if (!clean) return null;
    const key = normalizeName(clean);
    if (!listIds.has(key)) listIds.set(key, (await todo.createList(ctx.userId, clean)).list.id);
    return listIds.get(key)!;
  };
  const rows: Array<{ task: NewTask; done: boolean }> = [];
  let badDue = 0;
  for (const t of parsed.tasks) {
    const title = t.title.trim().slice(0, MAX_TASK_TITLE);
    if (!title) continue;
    let dueAt: Date | null = null;
    let dueAllDay = false;
    if (t.due) {
      const due = parseDue(t.due.replace(' ', 'T'), ctx.timezone, ctx.now);
      if (due.ok) ({ dueAt, allDay: dueAllDay } = due);
      else badDue += 1;
    }
    rows.push({
      done: t.done,
      task: {
        userId: ctx.userId,
        listId: await listFor(t.list),
        parentId: null,
        title,
        notes: t.notes?.slice(0, MAX_TASK_NOTES) ?? null,
        dueAt,
        dueAllDay,
        timezone: ctx.timezone,
        priority: Math.min(Math.max(Math.trunc(t.priority) || 0, 0), 3),
        conversationId: null,
      },
    });
  }
  if (badDue) warnings.push(`${badDue} due date(s) could not be read and were left empty.`);
  const created = rows.length ? await todo.createTasks(rows.map((r) => r.task)) : [];
  for (const [i, task] of created.entries()) {
    if (rows[i]!.done)
      await todo.updateTask(ctx.userId, task.id, { status: 'done', completedAt: ctx.now });
  }
  return result(created.length, 0, warnings);
}

async function importNotes(text: string, format: DataFormat, ctx: DataCtx, repo: TasksRepository) {
  const parsed =
    format === 'csv' ? parseNotesCsv(text) : { notes: parseNotesMarkdown(text), warnings: [] };
  const warnings = [...parsed.warnings];
  let imported = 0;
  let cut = 0;
  for (const n of parsed.notes) {
    const content = n.content.trim();
    if (!content) continue;
    if (content.length > MAX_NOTE_CONTENT) cut += 1;
    await repo.createNote({
      userId: ctx.userId,
      content: content.slice(0, MAX_NOTE_CONTENT),
      reminderId: null,
      tags: cleanTags(n.tags),
    });
    imported += 1;
  }
  if (cut)
    warnings.push(`${cut} note(s) were longer than ${MAX_NOTE_CONTENT} characters and were cut.`);
  return result(imported, 0, warnings);
}

/** Reads a file of `kind` (format from the file name / the request) into the user's data. */
export async function importData(
  kind: DataKind,
  text: string,
  ctx: DataCtx,
  deps: DataDeps,
  requested?: unknown
): Promise<ImportResult> {
  const body = text.slice(0, MAX_IMPORT_CHARS);
  const format = formatFor(kind, requested);
  if (kind === 'agenda') return importAgenda(body, ctx, deps.agenda);
  if (kind === 'contacts') return importContacts(body, ctx, deps.contacts);
  if (kind === 'tasks') return importTasks(body, format, ctx, deps.todo);
  return importNotes(body, format, ctx, deps.notes);
}
