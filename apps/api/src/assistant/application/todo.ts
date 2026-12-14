import type { Task, TaskList, TodoRepository } from '../domain/agenda-types';
import { addDays, dayBounds, parseDay } from '../domain/availability';
import { dayKey, formatLocal, resolveWhen } from '../domain/time';

/**
 * Tasks and lists use cases (native assistant). Shared by the agent tools and
 * the REST routes; results are plain JSON. Every repository call carries the
 * caller's userId.
 */

export const MAX_TASK_TITLE = 300;
export const MAX_TASK_NOTES = 4000;
export const MAX_LIST_NAME = 80;
export const MAX_TASKS_PER_CALL = 50;

export interface TodoCtx {
  userId: string;
  timezone: string;
  now: Date;
  /** Mesa of the turn; undefined/null for incognito (never linked). */
  conversationId?: string | null;
}

export interface TaskView {
  id: string;
  title: string;
  notes: string | null;
  list: { id: string; name: string } | null;
  parentId: string | null;
  /** UTC ISO instant, or null. */
  due: string | null;
  /** `YYYY-MM-DD` (all-day) or `YYYY-MM-DD HH:mm`, in the task's timezone. */
  dueLocal: string | null;
  dueAllDay: boolean;
  priority: number;
  status: string;
  completedAt: string | null;
  overdue: boolean;
}

export function toTaskView(
  t: Task,
  ctx: Pick<TodoCtx, 'timezone' | 'now'>,
  lists: ReadonlyMap<string, TaskList | { id: string; name: string }> = new Map()
): TaskView {
  const tz = t.timezone ?? ctx.timezone;
  const list = t.listId ? lists.get(t.listId) : undefined;
  let overdue = false;
  if (t.status === 'pending' && t.dueAt) {
    overdue = t.dueAllDay
      ? dayKey(t.dueAt, tz) < dayKey(ctx.now, tz)
      : t.dueAt.getTime() < ctx.now.getTime();
  }
  return {
    id: t.id,
    title: t.title,
    notes: t.notes,
    list: list ? { id: list.id, name: list.name } : null,
    parentId: t.parentId,
    due: t.dueAt ? t.dueAt.toISOString() : null,
    dueLocal: t.dueAt ? (t.dueAllDay ? dayKey(t.dueAt, tz) : formatLocal(t.dueAt, tz)) : null,
    dueAllDay: t.dueAllDay,
    priority: t.priority,
    status: t.status,
    completedAt: t.completedAt ? t.completedAt.toISOString() : null,
    overdue,
  };
}

/** Lowercase, no accents, single spaces: how list names are compared. */
export function normalizeName(name: string): string {
  return name.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

function capitalize(text: string): string {
  const t = text.trim().replace(/\s+/g, ' ');
  return t.charAt(0).toLocaleUpperCase('es') + t.slice(1);
}

type Clarify = { status: 'needs_clarification'; message: string; options?: string[] };
type NotFound = { status: 'not_found'; message: string };

/**
 * Finds the user's list by name: exact (accent/case-insensitive) first, then
 * the only list containing the name (or contained by it). Several candidates
 * → ask. None → `missing` (the caller decides whether to create it).
 */
export async function resolveList(
  name: string,
  ctx: Pick<TodoCtx, 'userId'>,
  repo: TodoRepository
): Promise<{ status: 'found'; list: TaskList } | { status: 'missing' } | Clarify> {
  const wanted = normalizeName(name);
  const lists = await repo.listLists(ctx.userId);
  const exact = lists.find((l) => normalizeName(l.name) === wanted);
  if (exact) return { status: 'found', list: exact };
  const partial = lists.filter((l) => {
    const n = normalizeName(l.name);
    return n.includes(wanted) || wanted.includes(n);
  });
  if (partial.length === 1) return { status: 'found', list: partial[0]! };
  if (partial.length > 1) {
    return {
      status: 'needs_clarification',
      message: `Several lists match «${name}». Ask the user which one (use ask_user with these options), then call again with the exact list name.`,
      options: partial.map((l) => l.name),
    };
  }
  return { status: 'missing' };
}

/** `YYYY-MM-DD` → all-day; anything else through `resolveWhen` (local time). */
export function parseDue(
  value: string,
  timezone: string,
  now: Date
): { ok: true; dueAt: Date; allDay: boolean } | { ok: false } {
  const day = parseDay(value);
  if (day) return { ok: true, dueAt: dayBounds(value.trim(), timezone).start, allDay: true };
  const resolved = resolveWhen(value, timezone, now);
  if (!resolved.ok) return { ok: false };
  return { ok: true, dueAt: resolved.date, allDay: false };
}

const DUE_HELP =
  'Could not understand the due date. Pass YYYY-MM-DD for a day, or YYYY-MM-DDTHH:mm for a day and time, resolved from the current date in the system context.';

export interface AddTasksInput {
  items: Array<{ title: string; notes?: string; due?: string; priority?: number }>;
  /** List name; created when the user has no matching list. */
  list?: string;
  parentId?: string;
}

export type AddTasksResult =
  | {
      status: 'created';
      list: { id: string; name: string; created: boolean } | null;
      tasks: TaskView[];
    }
  | Clarify
  | NotFound;

export async function addTasks(
  input: AddTasksInput,
  ctx: TodoCtx,
  repo: TodoRepository
): Promise<AddTasksResult> {
  const items = (input.items ?? []).map((i) => ({ ...i, title: (i.title ?? '').trim() }));
  if (items.length === 0 || items.some((i) => !i.title)) {
    return { status: 'needs_clarification', message: 'What should the task say?' };
  }
  if (items.length > MAX_TASKS_PER_CALL) {
    return {
      status: 'needs_clarification',
      message: `Too many tasks in one call (max ${MAX_TASKS_PER_CALL}).`,
    };
  }
  if (
    items.some((i) => i.title.length > MAX_TASK_TITLE || (i.notes?.length ?? 0) > MAX_TASK_NOTES)
  ) {
    return { status: 'needs_clarification', message: 'A task title or note is too long.' };
  }

  const parsed: Array<{ dueAt: Date | null; allDay: boolean }> = [];
  for (const item of items) {
    if (!item.due?.trim()) {
      parsed.push({ dueAt: null, allDay: false });
      continue;
    }
    const due = parseDue(item.due, ctx.timezone, ctx.now);
    if (!due.ok) return { status: 'needs_clarification', message: DUE_HELP };
    parsed.push({ dueAt: due.dueAt, allDay: due.allDay });
  }

  let parentListId: string | null = null;
  if (input.parentId) {
    const [parent] = await repo.getTasks(ctx.userId, [input.parentId]);
    if (!parent)
      return { status: 'not_found', message: 'No parent task with that id for this user.' };
    parentListId = parent.listId;
  }

  let list: { id: string; name: string; created: boolean } | null = null;
  const listName = input.list?.trim();
  if (listName) {
    if (listName.length > MAX_LIST_NAME) {
      return { status: 'needs_clarification', message: 'That list name is too long.' };
    }
    const found = await resolveList(listName, ctx, repo);
    if (found.status === 'needs_clarification') return found;
    if (found.status === 'found') {
      list = { id: found.list.id, name: found.list.name, created: false };
    } else {
      const made = await repo.createList(ctx.userId, capitalize(listName));
      list = { id: made.list.id, name: made.list.name, created: made.created };
    }
  } else if (parentListId) {
    const parentList = await repo.getList(ctx.userId, parentListId);
    if (parentList) list = { id: parentList.id, name: parentList.name, created: false };
  }

  const rows = await repo.createTasks(
    items.map((item, i) => ({
      userId: ctx.userId,
      listId: list?.id ?? null,
      parentId: input.parentId ?? null,
      title: capitalize(item.title),
      notes: item.notes?.trim() || null,
      dueAt: parsed[i]!.dueAt,
      dueAllDay: parsed[i]!.allDay,
      timezone: parsed[i]!.dueAt ? ctx.timezone : null,
      priority: clampPriority(item.priority),
      conversationId: ctx.conversationId ?? null,
    }))
  );
  const names = new Map(list ? [[list.id, list]] : []);
  return { status: 'created', list, tasks: rows.map((r) => toTaskView(r, ctx, names)) };
}

function clampPriority(p: unknown): number {
  const n = typeof p === 'number' && Number.isFinite(p) ? Math.trunc(p) : 0;
  return Math.min(Math.max(n, 0), 3);
}

async function listNames(userId: string, repo: TodoRepository): Promise<Map<string, TaskList>> {
  return new Map((await repo.listLists(userId)).map((l) => [l.id, l]));
}

export interface ListTasksInput {
  list?: string;
  status?: 'pending' | 'done' | 'all';
  /** today = due by end of today (incl. overdue); week = next 7 days (incl. overdue). */
  due?: 'today' | 'week' | 'overdue';
  limit?: number;
}

export async function listTasks(
  input: ListTasksInput,
  ctx: TodoCtx,
  repo: TodoRepository
): Promise<{ status: 'ok'; items: TaskView[] } | NotFound | Clarify> {
  let listId: string | undefined;
  if (input.list?.trim()) {
    const found = await resolveList(input.list, ctx, repo);
    if (found.status === 'needs_clarification') return found;
    if (found.status === 'missing')
      return { status: 'not_found', message: `The user has no list named «${input.list}».` };
    listId = found.list.id;
  }
  const today = dayKey(ctx.now, ctx.timezone);
  let dueBefore: Date | undefined;
  if (input.due === 'today') dueBefore = dayBounds(today, ctx.timezone).end;
  else if (input.due === 'week') dueBefore = dayBounds(addDays(today, 6), ctx.timezone).end;
  else if (input.due === 'overdue') dueBefore = dayBounds(today, ctx.timezone).start;
  const limit = Math.min(Math.max(Math.trunc(input.limit ?? 50), 1), 200);
  const rows = await repo.listTasks(ctx.userId, {
    status: input.status ?? 'pending',
    listId,
    dueBefore,
    limit,
  });
  const names = await listNames(ctx.userId, repo);
  return { status: 'ok', items: rows.map((r) => toTaskView(r, ctx, names)) };
}

export async function completeTasks(
  input: { ids: string[]; done?: boolean },
  ctx: TodoCtx,
  repo: TodoRepository
): Promise<{ status: 'updated'; tasks: TaskView[]; notFound: string[] } | NotFound> {
  const ids = [...new Set((input.ids ?? []).map((i) => i.trim()).filter(Boolean))];
  if (ids.length === 0) return { status: 'not_found', message: 'Task ids are required.' };
  const done = input.done !== false;
  const updated: Task[] = [];
  const notFound: string[] = [];
  for (const id of ids) {
    const row = await repo.updateTask(ctx.userId, id, {
      status: done ? 'done' : 'pending',
      completedAt: done ? ctx.now : null,
    });
    if (row) updated.push(row);
    else notFound.push(id);
  }
  if (updated.length === 0)
    return { status: 'not_found', message: 'No task with those ids for this user.' };
  const names = await listNames(ctx.userId, repo);
  return { status: 'updated', tasks: updated.map((r) => toTaskView(r, ctx, names)), notFound };
}

export interface UpdateTaskInput {
  id: string;
  title?: string;
  notes?: string | null;
  /** New due (YYYY-MM-DD or local date-time); null clears it. */
  due?: string | null;
  priority?: number;
  /** Move to this list (created if missing). */
  list?: string;
}

export async function updateTask(
  input: UpdateTaskInput,
  ctx: TodoCtx,
  repo: TodoRepository
): Promise<{ status: 'updated'; task: TaskView } | NotFound | Clarify> {
  const [current] = await repo.getTasks(ctx.userId, [input.id]);
  if (!current) return { status: 'not_found', message: 'No task with that id for this user.' };
  const patch: Parameters<TodoRepository['updateTask']>[2] = {};
  if (input.title !== undefined) {
    const title = input.title.trim();
    if (!title || title.length > MAX_TASK_TITLE)
      return { status: 'needs_clarification', message: 'What should the task say?' };
    patch.title = capitalize(title);
  }
  if (input.notes !== undefined) patch.notes = input.notes?.trim() || null;
  if (input.priority !== undefined) patch.priority = clampPriority(input.priority);
  if (input.due === null) {
    Object.assign(patch, { dueAt: null, dueAllDay: false, timezone: null });
  } else if (input.due !== undefined) {
    const due = parseDue(input.due, ctx.timezone, ctx.now);
    if (!due.ok) return { status: 'needs_clarification', message: DUE_HELP };
    Object.assign(patch, { dueAt: due.dueAt, dueAllDay: due.allDay, timezone: ctx.timezone });
  }
  if (input.list?.trim()) {
    const found = await resolveList(input.list, ctx, repo);
    if (found.status === 'needs_clarification') return found;
    patch.listId =
      found.status === 'found'
        ? found.list.id
        : (await repo.createList(ctx.userId, capitalize(input.list))).list.id;
  }
  const row = await repo.updateTask(ctx.userId, input.id, patch);
  if (!row) return { status: 'not_found', message: 'No task with that id for this user.' };
  const names = await listNames(ctx.userId, repo);
  return { status: 'updated', task: toTaskView(row, ctx, names) };
}

export async function listLists(
  ctx: Pick<TodoCtx, 'userId'>,
  repo: TodoRepository
): Promise<{ lists: Array<{ id: string; name: string; pending: number; done: number }> }> {
  const rows = await repo.listLists(ctx.userId);
  return { lists: rows.map(({ id, name, pending, done }) => ({ id, name, pending, done })) };
}
