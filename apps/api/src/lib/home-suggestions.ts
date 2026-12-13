import type { PrismaClient } from '@chat/db';
import { formatLocal } from '../assistant/domain/time';
import { listConversationActivity, type ActivityItem } from './conversation-activity';

/**
 * Home suggestions: what to do next, built from the user's own data with a
 * deterministic ranking (no model call). Typed data only: the web writes the
 * copy (ES/EN). Every query is scoped to `userId`; incognito chats are never
 * persisted, so they can never appear here.
 *
 * Ranking (highest first), max `HOME_MAX`:
 *   approval waiting 100 · reminder overdue 95 · question waiting 90 ·
 *   failed run 80 · reminder due today 75 · calendar event today 70 ·
 *   unfinished mesa 60 · recent file to follow up 50.
 * With nothing worth suggesting (or everything dismissed/muted) the list is
 * EMPTY: the home stays clean; no filler or example suggestions.
 */
export const HOME_MAX = 3;

/** Kinds a user can mute from the home (Ajustes → Preferencias re-enables them). */
export const SUGGESTION_KINDS = [
  'needs_you',
  'reminder',
  'calendar',
  'continue',
  'followup',
  'starter',
] as const;
export type SuggestionKindKey = (typeof SUGGESTION_KINDS)[number];

/**
 * Stable key per suggestion: kind + entity, so a dismissal sticks to that
 * entity forever («followup:file:<id>», «needs_you:conversation:<id>»).
 */
export function suggestionKey(s: HomeSuggestion): string {
  switch (s.kind) {
    case 'needs_you':
      return `needs_you:conversation:${s.conversationId}`;
    case 'reminder':
      return `reminder:reminder:${s.reminderId}`;
    case 'calendar':
      return `calendar:event:${s.id.replace(/^event:/, '')}`;
    case 'continue':
      return `continue:conversation:${s.conversationId}`;
    case 'file':
      return `followup:file:${s.fileId}`;
    case 'starter':
      return `starter:${s.starter}`;
  }
}

/** The mutable kind a key belongs to («followup:file:x» → «followup»). */
export function keyKind(key: string): string {
  return key.split(':')[0] ?? key;
}

/** The mesa a suggestion is about, to never show two for the same mesa. */
function relatedMesa(s: HomeSuggestion): string | null {
  if (s.kind === 'needs_you' || s.kind === 'continue') return s.conversationId;
  if (s.kind === 'file' || s.kind === 'reminder') return s.conversationId ?? null;
  return null;
}

export interface SuggestionFilter {
  /** Dismissed keys, «kind:<kind>» mutes and «all». */
  dismissed: ReadonlySet<string>;
}

/**
 * Applies the user's dismissals and mutes and removes duplicates about the
 * same mesa (the higher-ranked one stays). Ranked input, ranked output.
 */
export function applyPreferences(
  ranked: readonly HomeSuggestion[],
  filter: SuggestionFilter
): HomeSuggestion[] {
  if (filter.dismissed.has('all')) return [];
  const seenMesas = new Set<string>();
  const out: HomeSuggestion[] = [];
  for (const s of ranked) {
    const key = suggestionKey(s);
    if (filter.dismissed.has(key) || filter.dismissed.has(`kind:${keyKind(key)}`)) continue;
    const mesa = relatedMesa(s);
    if (mesa) {
      if (seenMesas.has(mesa)) continue;
      seenMesas.add(mesa);
    }
    out.push(s);
  }
  return out;
}

export type HomeSuggestion =
  | {
      id: string;
      kind: 'needs_you';
      score: number;
      conversationId: string;
      title: string;
      need: 'approval' | 'question' | 'failed';
      question: string | null;
    }
  | {
      id: string;
      kind: 'reminder';
      score: number;
      reminderId: string;
      text: string;
      dueAt: string;
      dueAtLocal: string;
      overdue: boolean;
      conversationId: string | null;
    }
  | {
      id: string;
      kind: 'calendar';
      score: number;
      summary: string;
      start: string;
    }
  | {
      id: string;
      kind: 'continue';
      score: number;
      conversationId: string;
      title: string;
      done: number;
      total: number;
    }
  | {
      id: string;
      kind: 'file';
      score: number;
      fileId: string;
      filename: string;
      format: string;
      conversationId: string | null;
    }
  | { id: string; kind: 'starter'; score: number; starter: 'reminder' | 'research' | 'document' };

export interface HomeDeps {
  now: Date;
  timezone: string;
  isRunning: (conversationId: string) => boolean;
  pendingApprovals: ReadonlySet<string>;
  /** Today's calendar events; omitted / failing when Google is not connected. */
  todayEvents?: () => Promise<Array<{ id: string; summary: string; start: string }>>;
}

type HomePrisma = Pick<
  PrismaClient,
  'conversation' | 'reminder' | 'deliverable' | 'suggestionDismissal'
>;

export function rankSuggestions(
  input: {
    activity: readonly ActivityItem[];
    reminders: ReadonlyArray<{
      id: string;
      text: string;
      dueAt: Date;
      timezone: string | null;
      conversationId: string | null;
    }>;
    events: ReadonlyArray<{ id: string; summary: string; start: string }>;
    files: ReadonlyArray<{
      id: string;
      filename: string;
      format: string;
      conversationId: string | null;
    }>;
  },
  now: Date,
  timezone: string
): HomeSuggestion[] {
  const out: HomeSuggestion[] = [];
  const todayKey = formatLocal(now, timezone).slice(0, 10);
  for (const r of input.reminders) {
    const tz = r.timezone ?? timezone;
    const overdue = r.dueAt.getTime() < now.getTime();
    const today = formatLocal(r.dueAt, tz).slice(0, 10) === todayKey;
    if (!overdue && !today) continue;
    out.push({
      id: `reminder:${r.id}`,
      kind: 'reminder',
      score: overdue ? 95 : 75,
      reminderId: r.id,
      text: r.text,
      dueAt: r.dueAt.toISOString(),
      dueAtLocal: formatLocal(r.dueAt, tz),
      overdue,
      conversationId: r.conversationId,
    });
  }
  for (const item of input.activity) {
    if (item.status === 'needs_you' || item.status === 'failed') {
      const need = item.needs?.kind ?? (item.status === 'failed' ? 'failed' : 'question');
      out.push({
        id: `needs:${item.id}`,
        kind: 'needs_you',
        score: need === 'approval' ? 100 : need === 'question' ? 90 : 80,
        conversationId: item.id,
        title: item.title,
        need,
        question: item.needs?.text ?? null,
      });
    }
  }
  for (const e of input.events) {
    out.push({
      id: `event:${e.id}`,
      kind: 'calendar',
      score: 70,
      summary: e.summary,
      start: e.start,
    });
  }
  const unfinished = input.activity.find(
    (i) =>
      i.status === 'done' && i.plan?.items?.length && i.plan.items.some((s) => s.status !== 'done')
  );
  if (unfinished?.plan) {
    out.push({
      id: `continue:${unfinished.id}`,
      kind: 'continue',
      score: 60,
      conversationId: unfinished.id,
      title: unfinished.title,
      done: unfinished.plan.items.filter((s) => s.status === 'done').length,
      total: unfinished.plan.items.length,
    });
  }
  input.files.forEach((file, i) => {
    out.push({
      id: `file:${file.id}`,
      kind: 'file',
      score: 50 - i,
      fileId: file.id,
      filename: file.filename,
      format: file.format,
      conversationId: file.conversationId,
    });
  });
  out.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  return out;
}

export const STARTERS: readonly HomeSuggestion[] = (
  ['reminder', 'research', 'document'] as const
).map((starter, i) => ({ id: `starter:${starter}`, kind: 'starter', score: 10 - i, starter }));

/**
 * Ranked, filtered (dismissals, mutes), deduped by mesa, at most HOME_MAX,
 * each with its stable `key`. Empty when nothing is worth suggesting.
 */
export function finalizeSuggestions(
  ranked: readonly HomeSuggestion[],
  filter: SuggestionFilter
): Array<HomeSuggestion & { key: string }> {
  return applyPreferences(ranked, filter)
    .slice(0, HOME_MAX)
    .map((s) => ({ ...s, key: suggestionKey(s) }));
}

export async function buildHomeSuggestions(
  prisma: HomePrisma,
  userId: string,
  deps: HomeDeps
): Promise<Array<HomeSuggestion & { key: string }>> {
  // Pending reminders due within a day; the ranking keeps overdue and today's.
  const horizon = new Date(deps.now.getTime() + 24 * 60 * 60_000);
  const since = new Date(deps.now.getTime() - 3 * 24 * 60 * 60_000);
  const [activity, reminders, files, events, dismissals] = await Promise.all([
    listConversationActivity(
      prisma,
      userId,
      { limit: 20 },
      {
        isRunning: deps.isRunning,
        pendingApprovals: deps.pendingApprovals,
        now: deps.now,
      }
    ),
    prisma.reminder.findMany({
      where: { userId, status: 'pending', dueAt: { lte: horizon } },
      orderBy: { dueAt: 'asc' },
      take: 10,
      select: { id: true, text: true, dueAt: true, timezone: true, conversationId: true },
    }),
    prisma.deliverable.findMany({
      where: { userId, createdAt: { gte: since } },
      orderBy: { createdAt: 'desc' },
      take: 1,
      select: { id: true, filename: true, format: true, conversationId: true },
    }),
    deps.todayEvents ? deps.todayEvents().catch(() => []) : Promise.resolve([]),
    prisma.suggestionDismissal.findMany({ where: { userId }, select: { key: true } }),
  ]);
  const ranked = rankSuggestions(
    { activity: activity.items, reminders, events, files },
    deps.now,
    deps.timezone
  );
  return finalizeSuggestions(ranked, { dismissed: new Set(dismissals.map((d) => d.key)) });
}
