import type { PrismaClient } from '@chat/db';

/**
 * The live checklist ("plan") a model keeps with the `todo_write` tool while
 * it works through a multi-step task. One list per conversation, replaced as a
 * whole on every write (last write wins). Persisted in `ConversationPlan`;
 * every query filters by the authenticated userId.
 */
export type TodoStatus = 'pending' | 'in_progress' | 'done';

export interface TodoItem {
  id: string;
  content: string;
  status: TodoStatus;
}

export const TODO_STATUSES: readonly TodoStatus[] = ['pending', 'in_progress', 'done'];
export const MAX_TODO_ITEMS = 30;
export const MAX_TODO_CONTENT = 300;

export type NormalizeResult = { ok: true; items: TodoItem[] } | { ok: false; error: string };

/**
 * Validates and canonicalizes a model-written list: trimmed non-empty content
 * (capped), unique ids, unique content, at most one `in_progress` item and at
 * most `MAX_TODO_ITEMS` items. Accepts `completed` as an alias of `done`
 * because models trained on other harnesses emit it.
 */
export function normalizeTodos(raw: unknown): NormalizeResult {
  if (!Array.isArray(raw)) return { ok: false, error: '`todos` must be an array' };
  if (raw.length > MAX_TODO_ITEMS) {
    return { ok: false, error: `at most ${MAX_TODO_ITEMS} todos are allowed` };
  }
  const items: TodoItem[] = [];
  const ids = new Set<string>();
  const contents = new Set<string>();
  let active = 0;
  for (const [i, entry] of raw.entries()) {
    const e = (entry ?? {}) as Record<string, unknown>;
    const content = typeof e.content === 'string' ? e.content.trim() : '';
    if (!content) return { ok: false, error: `todo #${i + 1}: content must be a non-empty string` };
    const rawStatus = e.status === 'completed' ? 'done' : e.status;
    if (!TODO_STATUSES.includes(rawStatus as TodoStatus)) {
      return { ok: false, error: `todo #${i + 1}: status must be pending, in_progress or done` };
    }
    const status = rawStatus as TodoStatus;
    const id =
      typeof e.id === 'string' && e.id.trim()
        ? e.id.trim().slice(0, 64)
        : typeof e.id === 'number'
          ? String(e.id)
          : String(i + 1);
    if (ids.has(id)) return { ok: false, error: `duplicate todo id "${id}"` };
    const key = content.toLowerCase();
    if (contents.has(key)) return { ok: false, error: `duplicate todo "${content}"` };
    ids.add(id);
    contents.add(key);
    if (status === 'in_progress') active++;
    items.push({ id, content: content.slice(0, MAX_TODO_CONTENT), status });
  }
  if (active > 1) {
    return { ok: false, error: `only one todo may be in_progress at a time (got ${active})` };
  }
  return { ok: true, items };
}

/** Reads a persisted `items` JSON value defensively (bad rows read as empty). */
export function parseStoredTodos(value: unknown): TodoItem[] {
  const res = normalizeTodos(value);
  return res.ok ? res.items : [];
}

export function planProgress(items: readonly TodoItem[]): { done: number; total: number } {
  return { done: items.filter((t) => t.status === 'done').length, total: items.length };
}

export function hasOpenTodos(items: readonly TodoItem[]): boolean {
  return items.some((t) => t.status !== 'done');
}

type PlanPrisma = Pick<PrismaClient, 'conversation' | 'conversationPlan'>;

/** Loads the conversation's plan for `userId` (empty when none / not owned). */
export async function loadPlan(
  prisma: PlanPrisma,
  userId: string,
  conversationId: string | undefined
): Promise<TodoItem[]> {
  if (!conversationId) return [];
  const row = await prisma.conversationPlan.findFirst({
    where: { conversationId, userId },
    select: { items: true },
  });
  return row ? parseStoredTodos(row.items) : [];
}

/**
 * Replaces the conversation's plan. Ownership is re-checked here (defense in
 * depth: the route already verified it). Returns false when the conversation
 * is not the user's.
 */
export async function savePlan(
  prisma: PlanPrisma,
  userId: string,
  conversationId: string,
  items: TodoItem[]
): Promise<boolean> {
  const owned = await prisma.conversation.findFirst({
    where: { id: conversationId, userId },
    select: { id: true },
  });
  if (!owned) return false;
  const updated = await prisma.conversationPlan.updateMany({
    where: { conversationId, userId },
    data: { items: items as unknown as object },
  });
  if (updated.count === 0) {
    await prisma.conversationPlan.create({
      data: { userId, conversationId, items: items as unknown as object },
    });
  }
  return true;
}
