import { createHash } from 'node:crypto';
import type { Message, ProviderPlugin } from '@chat/sdk';
import type { PrismaClient } from '@chat/db';

/**
 * Context compaction for long conversations (Single, Council and Mixin).
 *
 * The web app sends the whole visible history on every turn. When its
 * estimated size crosses `threshold` (default 70 %) of the selected model's
 * context window (Models.dev data via the capability registry):
 *
 *   1. Oversized older content is trimmed first: long pasted blobs / tool
 *      output pasted into older messages and the extracted text of older PDF
 *      attachments. The last turns are never trimmed.
 *   2. If it still does not fit, the older turns are summarized with the
 *      user's own model and the history sent to the model starts after them;
 *      the summary reaches the model as a system block (`history-summary`
 *      prompt contributor).
 *
 * The summary is cached per conversation (`ConversationSummary`) keyed by a
 * hash of the exact summarized prefix (plus the id of the last summarized
 * message when it maps to the stored history). A later turn reuses it, or
 * extends it incrementally (old summary + newly folded turns), so a long chat
 * pays one small summarization call now and then instead of one per turn.
 * Incognito turns never touch the cache.
 *
 * Every failure degrades gracefully: if summarization fails the oldest turns
 * are simply dropped so the turn still fits.
 *
 * Idea credit: the compaction packages of DeepSeek's deepseek-harness (MIT),
 * independently re-implemented.
 */

export const DEFAULT_COMPACTION_THRESHOLD = 0.7;
/** Used when the registry has no context window for the model. */
export const DEFAULT_CONTEXT_WINDOW = 64_000;
/** Share of the budget the verbatim tail (recent turns) may take. */
const TAIL_SHARE = 0.45;
/** The most recent messages are never trimmed nor summarized. */
const MIN_TAIL_MESSAGES = 2;
const OLD_MESSAGE_MAX_CHARS = 6_000;
const OLD_PDF_TEXT_MAX_CHARS = 2_000;
const IMAGE_TOKENS = 1_000;
const PDF_PAGE_TOKENS = 800;
const MESSAGE_OVERHEAD_TOKENS = 4;

/** Rough token estimate of a text: ~4 chars/token, denser for CJK scripts. */
export function estimateTextTokens(text: string): number {
  if (!text) return 0;
  // eslint-disable-next-line no-control-regex
  const wide = (text.match(/[^\u0000-\u024F\u1E00-\u1EFF\u2000-\u206F]/g) ?? []).length;
  return Math.ceil((text.length - wide) / 4 + wide / 1.5);
}

export function estimateMessageTokens(m: Message): number {
  let tokens = MESSAGE_OVERHEAD_TOKENS + estimateTextTokens(m.content ?? '');
  for (const att of m.attachments ?? []) {
    if (att.type === 'image') tokens += IMAGE_TOKENS;
    else if (att.extractedText) tokens += estimateTextTokens(att.extractedText);
    else if (att.type === 'pdf') tokens += (att.pageCount ?? 2) * PDF_PAGE_TOKENS;
  }
  return tokens;
}

export function estimateHistoryTokens(messages: readonly Message[]): number {
  return messages.reduce((sum, m) => sum + estimateMessageTokens(m), 0);
}

/** Keeps the head and tail of an oversized text with an explicit omission mark. */
export function trimMiddle(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = Math.floor(max * 0.65);
  const tail = max - head;
  const omitted = text.length - head - tail;
  return `${text.slice(0, head)}\n[… ${omitted} caracteres omitidos para ajustar el contexto …]\n${text.slice(text.length - tail)}`;
}

/**
 * Step 1: trims oversized content of every message except the last
 * `MIN_TAIL_MESSAGES`. Returns a new array (inputs are never mutated) and how
 * many messages were touched.
 */
export function trimOversizedOlderContent(messages: readonly Message[]): {
  messages: Message[];
  trimmed: number;
} {
  let trimmed = 0;
  const limit = messages.length - MIN_TAIL_MESSAGES;
  const out = messages.map((m, i) => {
    if (i >= limit) return m;
    let touched = false;
    let content = m.content;
    if (content && content.length > OLD_MESSAGE_MAX_CHARS) {
      content = trimMiddle(content, OLD_MESSAGE_MAX_CHARS);
      touched = true;
    }
    let attachments = m.attachments;
    if (attachments?.some((a) => (a.extractedText?.length ?? 0) > OLD_PDF_TEXT_MAX_CHARS)) {
      attachments = attachments.map((a) =>
        a.extractedText && a.extractedText.length > OLD_PDF_TEXT_MAX_CHARS
          ? { ...a, extractedText: trimMiddle(a.extractedText, OLD_PDF_TEXT_MAX_CHARS) }
          : a
      );
      touched = true;
    }
    if (!touched) return m;
    trimmed++;
    return { ...m, content, ...(attachments ? { attachments } : {}) };
  });
  return { messages: out, trimmed };
}

/** Stable fingerprint of a history prefix (role + text + attachment names). */
export function hashPrefix(messages: readonly Message[]): string {
  const h = createHash('sha256');
  for (const m of messages) {
    h.update(m.role);
    h.update('\u0000');
    h.update(m.content ?? '');
    h.update('\u0000');
    for (const a of m.attachments ?? []) h.update(`${a.type}:${a.name ?? ''};`);
    h.update('\u0001');
  }
  return h.digest('hex');
}

/**
 * Index where the verbatim tail starts: the tail takes at most `tailBudget`
 * tokens, keeps at least `MIN_TAIL_MESSAGES`, and starts on a user turn when
 * possible (so the model never sees an orphan assistant reply first).
 */
export function chooseCut(messages: readonly Message[], tailBudget: number): number {
  const n = messages.length;
  let cut = Math.max(0, n - MIN_TAIL_MESSAGES);
  let used = estimateHistoryTokens(messages.slice(cut));
  while (cut > 0) {
    const next = estimateMessageTokens(messages[cut - 1]!);
    if (used + next > tailBudget) break;
    used += next;
    cut--;
  }
  // Move forward to a user message (but never past the last one).
  while (cut > 0 && cut < n - 1 && messages[cut]!.role !== 'user') cut++;
  return cut;
}

export interface StoredSummary {
  prefixHash: string;
  coveredCount: number;
  summary: string;
}

/** Summary cache for one conversation. Absent for incognito turns. */
export interface SummaryStore {
  list(): Promise<StoredSummary[]>;
  save(entry: StoredSummary & { lastMessage?: Message; modelId?: string }): Promise<void>;
}

export type Summarizer = (input: {
  messages: readonly Message[];
  previousSummary?: string;
  maxInputChars: number;
}) => Promise<string>;

export interface CompactionInput {
  /** Full history, current user message last. */
  messages: readonly Message[];
  contextWindow?: number;
  threshold?: number;
  summarize?: Summarizer;
  store?: SummaryStore;
  modelId?: string;
  logger?: { warn(obj: object, msg?: string): void; info(obj: object, msg?: string): void };
}

export interface CompactionResult {
  /** History to send (summarized turns removed). */
  messages: Message[];
  /** Summary of the removed turns (pass as `historySummary`). */
  summary?: string;
  /** How many of the ORIGINAL messages were folded away (0 = none). */
  summarizedCount: number;
  /** How many older messages had oversized content trimmed. */
  trimmed: number;
  /** True when the summary came from the cache. */
  cached: boolean;
  /** 'none' | 'trimmed' | 'summarized' | 'dropped' (summarization failed). */
  action: 'none' | 'trimmed' | 'summarized' | 'dropped';
  tokens: { before: number; after: number; budget: number };
}

export async function compactHistory(input: CompactionInput): Promise<CompactionResult> {
  const original = [...input.messages];
  const window =
    input.contextWindow && input.contextWindow > 0 ? input.contextWindow : DEFAULT_CONTEXT_WINDOW;
  const budget = Math.floor(window * (input.threshold ?? DEFAULT_COMPACTION_THRESHOLD));
  const before = estimateHistoryTokens(original);
  const base = { summarizedCount: 0, trimmed: 0, cached: false };

  if (before <= budget || original.length <= MIN_TAIL_MESSAGES) {
    return {
      ...base,
      messages: original,
      action: 'none',
      tokens: { before, after: before, budget },
    };
  }

  // 1. Trim oversized older content first.
  const trim = trimOversizedOlderContent(original);
  const afterTrim = estimateHistoryTokens(trim.messages);
  if (afterTrim <= budget) {
    return {
      ...base,
      messages: trim.messages,
      trimmed: trim.trimmed,
      action: 'trimmed',
      tokens: { before, after: afterTrim, budget },
    };
  }

  // 2. Summarize the older turns.
  let cut = chooseCut(trim.messages, Math.floor(budget * TAIL_SHARE));
  if (cut <= 0) {
    return {
      ...base,
      messages: trim.messages,
      trimmed: trim.trimmed,
      action: 'trimmed',
      tokens: { before, after: afterTrim, budget },
    };
  }

  let cachedEntries: StoredSummary[] = [];
  if (input.store) {
    try {
      cachedEntries = await input.store.list();
    } catch (err) {
      input.logger?.warn({ err: String(err) }, 'compaction: summary cache read failed');
    }
  }
  // Largest cached summary whose prefix still matches this history exactly.
  let best: StoredSummary | undefined;
  for (const entry of cachedEntries) {
    if (entry.coveredCount <= 0 || entry.coveredCount > original.length - 1) continue;
    if (best && entry.coveredCount <= best.coveredCount) continue;
    if (hashPrefix(original.slice(0, entry.coveredCount)) === entry.prefixHash) best = entry;
  }

  const finish = (
    summary: string | undefined,
    covered: number,
    cached: boolean,
    action: CompactionResult['action']
  ): CompactionResult => {
    const tail = trim.messages.slice(covered);
    const after = estimateHistoryTokens(tail) + estimateTextTokens(summary ?? '');
    return {
      messages: tail,
      summary,
      summarizedCount: covered,
      trimmed: trim.trimmed,
      cached,
      action,
      tokens: { before, after, budget },
    };
  };

  if (best && best.coveredCount >= cut) {
    return finish(best.summary, best.coveredCount, true, 'summarized');
  }

  if (input.summarize) {
    const from = best?.coveredCount ?? 0;
    try {
      const summary = (
        await input.summarize({
          messages: trim.messages.slice(from, cut),
          previousSummary: best?.summary,
          // Leave room for the instructions and the answer.
          maxInputChars: Math.max(8_000, Math.floor(window * 0.5) * 4),
        })
      ).trim();
      if (summary) {
        if (input.store) {
          try {
            await input.store.save({
              prefixHash: hashPrefix(original.slice(0, cut)),
              coveredCount: cut,
              summary,
              lastMessage: original[cut - 1],
              modelId: input.modelId,
            });
          } catch (err) {
            input.logger?.warn({ err: String(err) }, 'compaction: summary cache write failed');
          }
        }
        return finish(summary, cut, false, 'summarized');
      }
    } catch (err) {
      input.logger?.warn({ err: String(err) }, 'compaction: summarization failed; dropping');
    }
  }

  // Summarization unavailable/failed: reuse a shorter cached summary if any,
  // and drop the rest of the older turns so the turn still fits.
  if (best) cut = Math.max(cut, best.coveredCount);
  return finish(best?.summary, cut, false, 'dropped');
}

/* ------------------------------------------------------------------ */
/*  LLM summarizer + Prisma cache                                       */
/* ------------------------------------------------------------------ */

const SUMMARY_INSTRUCTIONS = [
  'You compress the earlier part of a chat so an assistant can continue it without the original messages.',
  'Write a faithful, dense summary in the SAME language the conversation uses.',
  'Keep: the user goals and constraints, facts and numbers given, decisions taken, names, file/code identifiers, answers already given, and any open question or pending step.',
  'Do not invent anything, do not add advice, do not address the user. Use short bullet points. Maximum ~350 words.',
].join('\n');

/** Renders turns as a transcript capped at `maxChars` (long turns trimmed in the middle). */
export function renderTranscript(messages: readonly Message[], maxChars: number): string {
  const perMessage = Math.max(600, Math.floor(maxChars / Math.max(1, messages.length)));
  const lines = messages
    .filter((m) => m.role === 'user' || m.role === 'assistant')
    .map((m) => {
      const who = m.role === 'user' ? 'User' : 'Assistant';
      const files = (m.attachments ?? []).map((a) => a.name ?? a.type).join(', ');
      const body = trimMiddle(m.content ?? '', perMessage);
      return `${who}: ${body}${files ? `\n[attachments: ${files}]` : ''}`;
    });
  const text = lines.join('\n\n');
  return text.length <= maxChars ? text : text.slice(text.length - maxChars);
}

/** Summarizer that calls the user's own model (BYOK) without tools. */
export function createModelSummarizer(opts: {
  provider: ProviderPlugin;
  modelId: string;
  apiKey: string;
  signal?: AbortSignal;
}): Summarizer {
  return async ({ messages, previousSummary, maxInputChars }) => {
    const transcript = renderTranscript(messages, maxInputChars);
    const content = previousSummary
      ? `Summary of the conversation so far:\n"""\n${previousSummary}\n"""\n\nLater messages to merge into it:\n"""\n${transcript}\n"""\n\nReturn ONE updated summary covering both.`
      : `Conversation to summarize:\n"""\n${transcript}\n"""`;
    const response = await opts.provider.chat(
      {
        model: opts.modelId,
        maxTokens: 1_200,
        messages: [
          { role: 'system', content: SUMMARY_INSTRUCTIONS },
          { role: 'user', content },
        ],
      },
      opts.apiKey,
      opts.signal
    );
    return response.content ?? '';
  };
}

type SummaryPrisma = Pick<PrismaClient, 'conversation' | 'conversationSummary' | 'message'>;

/**
 * Prisma-backed summary cache for one conversation. Every query filters by
 * `userId`; writes re-check conversation ownership.
 */
export function createPrismaSummaryStore(
  prisma: SummaryPrisma,
  userId: string,
  conversationId: string
): SummaryStore {
  return {
    async list() {
      return prisma.conversationSummary.findMany({
        where: { userId, conversationId },
        orderBy: { coveredCount: 'desc' },
        take: 10,
        select: { prefixHash: true, coveredCount: true, summary: true },
      });
    },
    async save(entry) {
      const owned = await prisma.conversation.findFirst({
        where: { id: conversationId, userId },
        select: { id: true },
      });
      if (!owned) return;
      // Map the last summarized message to its stored id (best effort).
      let lastMessageId: string | null = null;
      if (entry.lastMessage) {
        const rows = await prisma.message.findMany({
          where: { conversationId, conversation: { userId } },
          orderBy: { createdAt: 'asc' },
          skip: entry.coveredCount - 1,
          take: 1,
          select: { id: true, role: true, content: true },
        });
        const row = rows[0];
        if (
          row &&
          row.role === entry.lastMessage.role &&
          row.content === entry.lastMessage.content
        ) {
          lastMessageId = row.id;
        }
      }
      await prisma.conversationSummary.upsert({
        where: { conversationId_prefixHash: { conversationId, prefixHash: entry.prefixHash } },
        update: { summary: entry.summary, coveredCount: entry.coveredCount, lastMessageId },
        create: {
          userId,
          conversationId,
          prefixHash: entry.prefixHash,
          coveredCount: entry.coveredCount,
          lastMessageId,
          summary: entry.summary,
          modelId: entry.modelId ?? null,
        },
      });
      // Keep the cache small: only the 5 widest summaries survive.
      const stale = await prisma.conversationSummary.findMany({
        where: { userId, conversationId },
        orderBy: { coveredCount: 'desc' },
        skip: 5,
        select: { id: true },
      });
      if (stale.length > 0) {
        await prisma.conversationSummary.deleteMany({
          where: { userId, conversationId, id: { in: stale.map((s) => s.id) } },
        });
      }
    },
  };
}
