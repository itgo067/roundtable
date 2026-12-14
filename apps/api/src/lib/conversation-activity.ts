import type { PrismaClient } from '@chat/db';
import { parseStoredTodos, type TodoItem } from './conversation-plan';
import { stripLeakedToolPayloads } from './strip-leaked-tool-payloads';
import { suggestableModes, MAX_SUGGEST_REASON } from '../tools/suggest-mode';

/**
 * Activity feed ("Línea de actividad"): one card per recent conversation with
 * what was asked, what came back, and whether it needs the user. Pure assembly
 * lives here (testable without HTTP); `GET /conversations/activity` is a thin
 * wrapper over `listConversationActivity`.
 */

export const ACTIVITY_DEFAULT_LIMIT = 20;
export const ACTIVITY_MAX_LIMIT = 50;
/** Messages per conversation loaded for the card. */
export const ACTIVITY_MESSAGES = 4;
export const REQUEST_MAX = 280;
export const ANSWER_MAX = 480;
export const QUESTION_MAX = 200;
/** An open clarification older than this no longer counts as "needs you". */
export const QUESTION_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

const COMPACT_STRING_MAX = 600;
const COMPACT_ARRAY_MAX = 8;
const COMPACT_DEPTH_MAX = 6;
const PAYLOAD_KEYS = new Set(['data', 'base64', 'content']);
const PAYLOAD_MAX = 2000;

export type ActivityMode = 'single' | 'mixin' | 'council';
export type ActivityStatus = 'running' | 'needs_you' | 'failed' | 'done';

export interface ActivityToolResult {
  name: string;
  args?: unknown;
  result?: unknown;
}

export interface ActivityItem {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  mode: ActivityMode;
  running: boolean;
  status: ActivityStatus;
  needs: null | { kind: 'question' | 'approval' | 'failed'; text: string | null };
  request: string | null;
  answer: string | null;
  model: { provider: string | null; id: string | null };
  results: ActivityToolResult[];
  plan: { items: TodoItem[] } | null;
  council: null | {
    winnerModelId: string;
    tallyFor: number;
    tallyTotal: number;
    consensus: boolean;
    confidence: string | null;
    answer: string;
    voices: Array<{ modelId: string; provider: string; vote: string | null; isWinner: boolean }>;
  };
  suggestion: null | { mode: 'council' | 'mixin' | 'imagine'; reason: string };
  /** What the «Mesa» holds, for «Tus mesas» («3 archivos · 1 recordatorio»). */
  counts: { files: number; reminders: number };
  /**
   * Who sat at the mesa in its recent turns, for its signature (FirmaDeMesa):
   * one entry per model with how many answers / proposals it gave. Heaviest
   * first.
   */
  seats: ActivitySeat[];
}

export interface ActivitySeat {
  modelId: string;
  provider: string | null;
  weight: number;
}

export interface ActivityResponse {
  items: ActivityItem[];
  nextCursor: string | null;
}

/** Row shape loaded by `listConversationActivity` (messages newest first). */
export interface ActivityRow {
  id: string;
  title: string;
  createdAt: Date;
  updatedAt: Date;
  messages: Array<{
    id: string;
    role: string;
    content: string;
    providerId: string | null;
    modelId: string | null;
    toolCalls: unknown;
    mixinMembers?: unknown;
    createdAt: Date;
    councilTurn: null | {
      winnerModelId: string;
      tallyFor: number;
      tallyTotal: number;
      consensus: boolean;
      confidence: string | null;
      answer: string;
      voices: Array<{ modelId: string; provider: string; vote: string | null }>;
    };
  }>;
  plan: { items: unknown } | null;
  _count?: { deliverables?: number };
}

export interface ActivityState {
  /** Conversations with a generation running right now (`streamHub.isActive`). */
  isRunning: (conversationId: string) => boolean;
  /** Conversations with an MCP approval waiting for the user. */
  pendingApprovals: ReadonlySet<string>;
  /**
   * Live runs paused on a question for the user (Imagine «Te necesita»):
   * conversationId → the question. Built per user (never another user's runs).
   */
  pendingQuestions?: ReadonlyMap<string, string>;
  now: Date;
}

/** Cuts `text` to at most `max` characters, ending in "…" when cut. */
export function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  let cut = text.slice(0, max - 1);
  // Never leave half a surrogate pair.
  if (/[\uD800-\uDBFF]$/.test(cut)) cut = cut.slice(0, -1);
  return `${cut.trimEnd()}…`;
}

export function activityMode(providerId: string | null | undefined): ActivityMode {
  if (providerId === 'council' || providerId === 'consensus') return 'council';
  if (providerId === 'mixin') return 'mixin';
  return 'single';
}

/**
 * Shrinks a tool call's args/result for the feed: long strings are cut,
 * arrays keep their first items, deep nesting becomes null, and big
 * `data` / `base64` / `content` payloads (deliverables) are dropped.
 */
export function compactValue(value: unknown, depth = 0): unknown {
  if (depth > COMPACT_DEPTH_MAX) return null;
  if (typeof value === 'string') {
    return value.length > COMPACT_STRING_MAX ? `${value.slice(0, COMPACT_STRING_MAX)}…` : value;
  }
  if (Array.isArray(value)) {
    return value.slice(0, COMPACT_ARRAY_MAX).map((v) => compactValue(v, depth + 1));
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
      if (PAYLOAD_KEYS.has(key) && typeof v === 'string' && v.length > PAYLOAD_MAX) continue;
      out[key] = compactValue(v, depth + 1);
    }
    return out;
  }
  return value;
}

function parseToolCalls(raw: unknown): ActivityToolResult[] {
  if (!Array.isArray(raw)) return [];
  const out: ActivityToolResult[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const call = entry as Record<string, unknown>;
    if (typeof call.name !== 'string' || !call.name) continue;
    out.push({
      name: call.name,
      ...('args' in call ? { args: call.args } : {}),
      ...('result' in call ? { result: call.result } : {}),
    });
  }
  return out;
}

/**
 * The last `suggest_mode` call of the message, when its args are valid, the
 * mode is still allowed on this deployment, and the call did not fail.
 */
export function extractSuggestion(
  calls: readonly ActivityToolResult[],
  allowed: readonly string[] = suggestableModes()
): ActivityItem['suggestion'] {
  for (let i = calls.length - 1; i >= 0; i--) {
    const call = calls[i]!;
    if (call.name !== 'suggest_mode') continue;
    const args = call.args as { mode?: unknown; reason?: unknown } | undefined;
    const result = call.result as { error?: unknown } | undefined;
    if (result && typeof result === 'object' && 'error' in result) return null;
    if (!args || typeof args.mode !== 'string' || !allowed.includes(args.mode)) return null;
    const reason = typeof args.reason === 'string' ? args.reason.trim() : '';
    if (!reason) return null;
    return {
      mode: args.mode as 'council' | 'mixin' | 'imagine',
      reason: truncate(reason, MAX_SUGGEST_REASON),
    };
  }
  return null;
}

/**
 * The closing question of an answer, or null when the answer does not end in
 * one. Looks at the last paragraph and returns its last sentence.
 */
export function trailingQuestion(content: string): string | null {
  const text = content.trim();
  if (!text) return null;
  const paragraphs = text.split(/\n\s*\n/);
  // Trailing emphasis ("**¿Lo agendo?**") does not hide the question mark.
  const last = paragraphs[paragraphs.length - 1]!.trim().replace(/[*_`]+$/, '');
  if (!/[?？]$/.test(last)) return null;
  const lines = last.split('\n');
  const line = lines[lines.length - 1]!.trim();
  // Last sentence of the line: everything after the previous terminator.
  const mark = line.slice(-1);
  const body = line.replace(/[?？]+$/, '');
  // A terminator ends a sentence only when followed by a space ("2.5 kg" stays).
  let start = -1;
  for (const m of body.matchAll(/[.!?](?=\s)|[。！？]/g)) start = m.index;
  let sentence = `${body.slice(start + 1)}${mark}`.trim();
  // Drop list/quote markers and inline emphasis around it.
  sentence = sentence
    .replace(/^([-*>]|\d+[.)])\s+/, '')
    .replace(/^[*_]+|[*_]+$/g, '')
    .trim();
  if (sentence.length < 2) sentence = line;
  return truncate(sentence, QUESTION_MAX);
}

/**
 * The message of the last tool call that came back `needs_clarification`
 * (it could not act without more details), or null when none did. An empty
 * message still counts: the answer text carries the question.
 */
export function pendingClarification(calls: readonly ActivityToolResult[]): string | null {
  for (let i = calls.length - 1; i >= 0; i--) {
    const result = calls[i]!.result;
    if (!result || typeof result !== 'object') continue;
    const r = result as { status?: unknown; message?: unknown };
    if (r.status !== 'needs_clarification') continue;
    return typeof r.message === 'string' ? truncate(r.message.trim(), QUESTION_MAX) : '';
  }
  return null;
}

const MODE_PROVIDERS = new Set(['council', 'consensus', 'mixin', 'auto']);

/**
 * The models that answered in the loaded messages: a Council turn counts each
 * voice, a Mixing turn each member that answered, a single answer its model.
 * Pseudo-providers (council, mixin, auto) never become a seat.
 */
export function activitySeats(messages: ActivityRow['messages']): ActivitySeat[] {
  const seats = new Map<string, ActivitySeat>();
  const add = (modelId: unknown, provider: unknown) => {
    if (typeof modelId !== 'string' || !modelId || modelId === 'mixin' || modelId === 'auto')
      return;
    const p = typeof provider === 'string' && provider ? provider : null;
    if (p && MODE_PROVIDERS.has(p)) return;
    const seat = seats.get(modelId);
    if (seat) seat.weight += 1;
    else seats.set(modelId, { modelId, provider: p, weight: 1 });
  };
  for (const m of messages) {
    if (m.role !== 'assistant') continue;
    if (m.councilTurn) {
      for (const v of m.councilTurn.voices) add(v.modelId, v.provider);
    } else if (Array.isArray(m.mixinMembers)) {
      for (const raw of m.mixinMembers) {
        if (!raw || typeof raw !== 'object') continue;
        const member = raw as { modelId?: unknown; provider?: unknown; failed?: unknown };
        if (member.failed === true) continue;
        add(member.modelId, member.provider);
      }
    } else {
      add(m.modelId, m.providerId);
    }
  }
  return [...seats.values()].sort((a, b) => b.weight - a.weight);
}

/** Builds the card of one conversation. */
export function buildActivityItem(row: ActivityRow, state: ActivityState): ActivityItem {
  const latest = row.messages[0];
  const lastUser = row.messages.find((m) => m.role === 'user');
  const lastAssistant = row.messages.find((m) => m.role === 'assistant');
  const running = state.isRunning(row.id);

  const toolCalls = parseToolCalls(lastAssistant?.toolCalls);
  const answerText = lastAssistant ? stripLeakedToolPayloads(lastAssistant.content).trim() : '';
  const turn = lastAssistant?.councilTurn ?? null;

  let status: ActivityStatus = 'done';
  let needs: ActivityItem['needs'] = null;
  const liveQuestion = state.pendingQuestions?.get(row.id);
  if (state.pendingApprovals.has(row.id)) {
    status = 'needs_you';
    needs = { kind: 'approval', text: null };
  } else if (liveQuestion !== undefined) {
    // A live run waiting on the user's answer needs them, even though it runs.
    status = 'needs_you';
    needs = { kind: 'question', text: truncate(liveQuestion, QUESTION_MAX) };
  } else if (running) {
    status = 'running';
  } else if (
    latest?.role === 'user' ||
    (lastAssistant && !answerText && toolCalls.length === 0 && !turn)
  ) {
    status = 'failed';
    needs = { kind: 'failed', text: null };
  } else if (
    latest?.role === 'assistant' &&
    state.now.getTime() - row.updatedAt.getTime() <= QUESTION_WINDOW_MS
  ) {
    // Only a tool that could not act without more details counts as a real
    // pending question (a reminder or event missing its time, a note without
    // text). A conversational question ("Hola, ¿qué necesitas?") never does.
    const clarification = pendingClarification(toolCalls);
    if (clarification !== null) {
      status = 'needs_you';
      needs = { kind: 'question', text: trailingQuestion(answerText) ?? clarification };
    }
  }

  const planItems = row.plan ? parseStoredTodos(row.plan.items) : [];

  return {
    id: row.id,
    title: row.title,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    mode: activityMode(lastAssistant?.providerId),
    running,
    status,
    needs,
    request: lastUser
      ? truncate(lastUser.content.replace(/\s+/g, ' ').trim(), REQUEST_MAX) || null
      : null,
    answer: answerText ? truncate(answerText, ANSWER_MAX) : null,
    model: { provider: lastAssistant?.providerId ?? null, id: lastAssistant?.modelId ?? null },
    results: toolCalls.map((c) => ({
      name: c.name,
      ...('args' in c ? { args: compactValue(c.args) } : {}),
      ...('result' in c ? { result: compactValue(c.result) } : {}),
    })),
    plan: planItems.length > 0 ? { items: planItems } : null,
    council: turn
      ? {
          winnerModelId: turn.winnerModelId,
          tallyFor: turn.tallyFor,
          tallyTotal: turn.tallyTotal,
          consensus: turn.consensus,
          confidence: turn.confidence ?? null,
          answer: truncate(stripLeakedToolPayloads(turn.answer).trim(), ANSWER_MAX),
          voices: turn.voices.map((v) => ({
            modelId: v.modelId,
            provider: v.provider,
            vote: v.vote ?? null,
            isWinner: v.modelId === turn.winnerModelId,
          })),
        }
      : null,
    suggestion: extractSuggestion(toolCalls),
    counts: { files: row._count?.deliverables ?? 0, reminders: 0 },
    seats: activitySeats(row.messages),
  };
}

/** Builds the response; `nextCursor` is set only when the page is full. */
export function buildActivityResponse(
  rows: readonly ActivityRow[],
  limit: number,
  state: ActivityState
): ActivityResponse {
  const items = rows.map((row) => buildActivityItem(row, state));
  const last = items[items.length - 1];
  return { items, nextCursor: items.length === limit && last ? last.updatedAt : null };
}

export type ActivityQuery = { limit: number; before?: Date };

/** Parses `limit` / `before`. Returns null when `before` is not a valid date. */
export function parseActivityQuery(query: Record<string, unknown>): ActivityQuery | null {
  const rawLimit = Number(typeof query.limit === 'string' ? query.limit : NaN);
  const limit =
    Number.isInteger(rawLimit) && rawLimit > 0
      ? Math.min(rawLimit, ACTIVITY_MAX_LIMIT)
      : ACTIVITY_DEFAULT_LIMIT;
  if (query.before === undefined || query.before === '') return { limit };
  if (typeof query.before !== 'string') return null;
  const before = new Date(query.before);
  if (Number.isNaN(before.getTime())) return null;
  return { limit, before };
}

/** Loads one page of the user's activity with a single query. */
export async function listConversationActivity(
  prisma: Pick<PrismaClient, 'conversation'>,
  userId: string,
  query: ActivityQuery,
  state: ActivityState
): Promise<ActivityResponse> {
  const rows = await prisma.conversation.findMany({
    where: {
      userId,
      deletedAt: null,
      ...(query.before ? { updatedAt: { lt: query.before } } : {}),
    },
    orderBy: { updatedAt: 'desc' },
    take: query.limit,
    select: {
      id: true,
      title: true,
      createdAt: true,
      updatedAt: true,
      messages: {
        orderBy: { createdAt: 'desc' },
        take: ACTIVITY_MESSAGES,
        select: {
          id: true,
          role: true,
          content: true,
          providerId: true,
          modelId: true,
          toolCalls: true,
          mixinMembers: true,
          createdAt: true,
          councilTurn: {
            select: {
              winnerModelId: true,
              tallyFor: true,
              tallyTotal: true,
              consensus: true,
              confidence: true,
              answer: true,
              voices: {
                orderBy: { createdAt: 'asc' },
                select: { modelId: true, provider: true, vote: true },
              },
            },
          },
        },
      },
      plan: { select: { items: true } },
      _count: { select: { deliverables: true } },
    },
  });
  return buildActivityResponse(rows as ActivityRow[], query.limit, state);
}
