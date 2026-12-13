import { apiGet, apiPost } from './api-client';
import type { ComposerMode } from './modes';

/**
 * The conversation feed (GET /conversations/activity): every conversation
 * with its status, mode and what it needs from the user. It feeds the
 * «Historial» drawer and the bell's «Te necesita» section. Incognito chats are
 * never persisted, so they never reach this list. Pure helpers live here so
 * they are testable without React.
 */

export type ActivityStatus = 'running' | 'needs_you' | 'failed' | 'done';
export type NeedsKind = 'question' | 'approval' | 'failed';

export interface ActivityToolCall {
  name: string;
  args?: unknown;
  result?: unknown;
}

export interface PlanItem {
  id: string;
  content: string;
  status: 'pending' | 'in_progress' | 'done';
}

export interface ActivityCouncil {
  winnerModelId: string;
  tallyFor: number;
  tallyTotal: number;
  consensus: boolean;
  confidence: string | null;
  answer: string;
  voices: Array<{ modelId: string; provider: string; vote: string | null; isWinner: boolean }>;
}

export interface ActivityItem {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  mode: 'single' | 'mixin' | 'council';
  running: boolean;
  status: ActivityStatus;
  needs: null | { kind: NeedsKind; text: string | null };
  request: string | null;
  answer: string | null;
  model: { provider: string | null; id: string | null };
  results: ActivityToolCall[];
  plan: { items: PlanItem[] } | null;
  council: ActivityCouncil | null;
  suggestion: null | { mode: Exclude<ComposerMode, 'single'>; reason: string };
  /** What the Mesa holds (files, reminders), for «Tus mesas». */
  counts?: { files: number; reminders: number };
  /** Who sat at the mesa in its recent turns (models + weight), for its signature. */
  seats?: Array<{ modelId: string; provider: string | null; weight: number }>;
}

const PSEUDO_MODELS = new Set(['council', 'consensus', 'mixin', 'auto']);

/**
 * The seats of a mesa for its signature (FirmaDeMesa). The API sends them;
 * an older API does not, so they are rebuilt from what the item carries: the
 * Council voices, or the model of the last answer.
 */
export function mesaSeats(
  item: ActivityItem
): Array<{ modelId: string; provider: string | null; weight: number }> {
  if (item.seats) return item.seats;
  if (item.council?.voices.length)
    return item.council.voices.map((v) => ({
      modelId: v.modelId,
      provider: v.provider,
      weight: v.isWinner ? 2 : 1,
    }));
  const id = item.model?.id;
  if (id && !PSEUDO_MODELS.has(id) && !PSEUDO_MODELS.has(item.model.provider ?? ''))
    return [{ modelId: id, provider: item.model.provider, weight: 1 }];
  return [];
}

export interface ActivityResponse {
  items: ActivityItem[];
  nextCursor: string | null;
}

export const ACTIVITY_PAGE_SIZE = 30;

export function fetchActivity(before?: string | null): Promise<ActivityResponse> {
  const params = new URLSearchParams({ limit: String(ACTIVITY_PAGE_SIZE) });
  if (before) params.set('before', before);
  return apiGet<ActivityResponse>(`/conversations/activity?${params.toString()}`);
}

/** Explicitly stops a background generation (disconnecting does not). */
export function stopConversationStream(conversationId: string): Promise<unknown> {
  return apiPost(`/chat/stream/${encodeURIComponent(conversationId)}/stop`, {});
}

/* ---------------------------------------------------------------- */
/*  Grouping for «Historial» and the bell's «Te necesita» section.    */
/* ---------------------------------------------------------------- */

export type DayKey = 'today' | 'yesterday' | 'earlier';

export interface DayGroup {
  key: string;
  kind: DayKey;
  /** Local date (YYYY-MM-DD) of the group. */
  date: string;
  items: ActivityItem[];
}

function localDayKey(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** True when the conversation is waiting on the user (approval, question, failed run). */
export function needsYou(item: ActivityItem): boolean {
  return item.status === 'needs_you' || item.status === 'failed';
}

/**
 * What waits on the user right now, for the bell: approvals first (an agent
 * is blocked on them), then questions, then failed runs; newest first inside
 * each kind. Deduped across pages.
 */
export function pendingForYou(items: readonly ActivityItem[]): ActivityItem[] {
  const rank: Record<NeedsKind, number> = { approval: 0, question: 1, failed: 2 };
  const seen = new Set<string>();
  return items
    .filter((i) => (seen.has(i.id) ? false : (seen.add(i.id), true)))
    .filter(needsYou)
    .sort(
      (a, b) =>
        rank[a.needs?.kind ?? 'failed'] - rank[b.needs?.kind ?? 'failed'] ||
        Date.parse(b.updatedAt) - Date.parse(a.updatedAt)
    );
}

/**
 * Every conversation grouped by local day (Hoy, Ayer, then dates), newest
 * first, for the «Historial» drawer. Deduped across pages.
 */
export function groupByDay(items: readonly ActivityItem[], now: Date = new Date()): DayGroup[] {
  const seen = new Set<string>();
  const unique = items.filter((i) => (seen.has(i.id) ? false : (seen.add(i.id), true)));
  const today = localDayKey(now);
  const y = new Date(now);
  y.setDate(y.getDate() - 1);
  const yesterday = localDayKey(y);

  const days: DayGroup[] = [];
  const byKey = new Map<string, DayGroup>();
  const sorted = [...unique].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  for (const item of sorted) {
    const date = localDayKey(new Date(item.updatedAt));
    const kind: DayKey = date === today ? 'today' : date === yesterday ? 'yesterday' : 'earlier';
    let group = byKey.get(date);
    if (!group) {
      group = { key: date, kind, date, items: [] };
      byKey.set(date, group);
      days.push(group);
    }
    group.items.push(item);
  }
  return days;
}
