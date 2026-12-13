import type { Message, ProviderPlugin } from '@chat/sdk';
import type { PrismaClient } from '@chat/db';
import {
  compactHistory,
  createModelSummarizer,
  createPrismaSummaryStore,
  DEFAULT_COMPACTION_THRESHOLD,
  type CompactionResult,
} from './context-compaction';
import { loadPlan, type TodoItem } from './conversation-plan';
import { stripLeakedToolPayloads } from './strip-leaked-tool-payloads';

/**
 * Agent-core glue used by the chat routes (Single, Council, Mixin): one call
 * per turn to compact the history, one to load the plan, one to clean the
 * assistant text. Kept here so the routes only gain a few lines each.
 */

export interface AgentLogger {
  info(obj: object, msg?: string): void;
  warn(obj: object, msg?: string): void;
}

/** SSE event published when older turns were folded away this turn. */
export interface ContextCompactedEvent {
  type: 'context.compacted';
  /** Number of leading history messages the model no longer sees verbatim. */
  summarizedCount: number;
  action: 'summarized' | 'dropped';
  cached: boolean;
}

/** `CONTEXT_COMPACTION=off` disables it; `CONTEXT_COMPACTION_THRESHOLD` (0.2–0.95). */
export function compactionSettings(env: NodeJS.ProcessEnv = process.env): {
  enabled: boolean;
  threshold: number;
} {
  const enabled = !/^(0|off|false|no)$/i.test(env.CONTEXT_COMPACTION ?? '');
  const raw = Number(env.CONTEXT_COMPACTION_THRESHOLD);
  const threshold =
    Number.isFinite(raw) && raw >= 0.2 && raw <= 0.95 ? raw : DEFAULT_COMPACTION_THRESHOLD;
  return { enabled, threshold };
}

export interface PrepareHistoryInput {
  prisma: Pick<PrismaClient, 'conversation' | 'conversationSummary' | 'message'>;
  userId: string;
  /** Persisted conversation; undefined (or incognito) = no summary cache. */
  conversationId?: string;
  incognito: boolean;
  messages: readonly Message[];
  /** Smallest context window among the models that will read the history. */
  contextWindow?: number;
  /** Model used to summarize (the user's own selected/lead model). */
  summarizer?: { provider: ProviderPlugin; modelId: string; apiKey: string };
  signal?: AbortSignal;
  logger?: AgentLogger;
  /** Called when turns were summarized/dropped (publish it on the stream). */
  onCompacted?: (event: ContextCompactedEvent) => void;
}

export interface PreparedHistory {
  messages: Message[];
  historySummary?: string;
  compaction: CompactionResult;
}

export async function prepareAgentHistory(input: PrepareHistoryInput): Promise<PreparedHistory> {
  const settings = compactionSettings();
  if (!settings.enabled) {
    return {
      messages: [...input.messages],
      compaction: {
        messages: [...input.messages],
        summarizedCount: 0,
        trimmed: 0,
        cached: false,
        action: 'none',
        tokens: { before: 0, after: 0, budget: 0 },
      },
    };
  }
  const store =
    !input.incognito && input.conversationId
      ? createPrismaSummaryStore(input.prisma, input.userId, input.conversationId)
      : undefined;
  const result = await compactHistory({
    messages: input.messages,
    contextWindow: input.contextWindow,
    threshold: settings.threshold,
    store,
    modelId: input.summarizer?.modelId,
    summarize: input.summarizer
      ? createModelSummarizer({ ...input.summarizer, signal: input.signal })
      : undefined,
    logger: input.logger,
  });
  if (result.action !== 'none') {
    input.logger?.info(
      {
        action: result.action,
        summarizedCount: result.summarizedCount,
        trimmed: result.trimmed,
        cached: result.cached,
        tokens: result.tokens,
      },
      'context compaction applied'
    );
  }
  if ((result.action === 'summarized' || result.action === 'dropped') && input.onCompacted) {
    input.onCompacted({
      type: 'context.compacted',
      summarizedCount: result.summarizedCount,
      action: result.action,
      cached: result.cached,
    });
  }
  return { messages: result.messages, historySummary: result.summary, compaction: result };
}

/** Smallest known context window of a set of models (undefined when none known). */
export function minContextWindow(
  models: ReadonlyArray<{ contextWindow?: number | null }>
): number | undefined {
  const known = models
    .map((m) => m.contextWindow ?? 0)
    .filter((w): w is number => typeof w === 'number' && w > 0);
  return known.length ? Math.min(...known) : undefined;
}

/**
 * Planning state for the prompt: present only when `todo_write` is active.
 * A DB failure degrades to an empty plan.
 */
export async function loadPlanState(
  prisma: Parameters<typeof loadPlan>[0],
  userId: string,
  conversationId: string | undefined,
  activeModules: readonly string[],
  logger?: AgentLogger
): Promise<{ items: TodoItem[] } | undefined> {
  if (!activeModules.includes('todo_write')) return undefined;
  try {
    return { items: await loadPlan(prisma, userId, conversationId) };
  } catch (err) {
    logger?.warn({ err: String(err) }, 'plan: load failed');
    return { items: [] };
  }
}

/** Removes leaked tool payloads from a final assistant text (see the lib). */
export function cleanAssistantText(text: string, toolNames: readonly string[] = []): string {
  return stripLeakedToolPayloads(text, { toolNames });
}

/**
 * Upper bound on agentic tool-call rounds per mode. Single gets more room for
 * plan-driven multi-step work; Council/Mixin members run in parallel (each
 * one multiplies the spend) and keep the provider default. `AGENT_MAX_TOOL_STEPS`
 * overrides the single-mode value (4–100).
 */
export const SINGLE_MODE_MAX_TOOL_STEPS = 40;

export function singleModeMaxSteps(
  env: NodeJS.ProcessEnv = process.env,
  opts: { browser?: boolean } = {}
): number {
  const raw = Number(env.AGENT_MAX_TOOL_STEPS);
  const base = Number.isInteger(raw) && raw >= 4 && raw <= 100 ? raw : SINGLE_MODE_MAX_TOOL_STEPS;
  if (!opts.browser) return base;
  // A turn that may drive the cloud browser has no product step limit (one
  // browser action = one tool step; owner decision 2026-11-11). This high
  // bound only stops a runaway model loop; the user stops a run with
  // «Detener» and the plan's cloud time bounds it.
  const browser = Number(env.BROWSER_TURN_MAX_TOOL_STEPS);
  return Math.max(
    base,
    Number.isInteger(browser) && browser >= 40 && browser <= 5000
      ? browser
      : BROWSER_TURN_MAX_TOOL_STEPS
  );
}

/** Tool steps of a single-mode turn that offers `browse` (runaway guard). */
export const BROWSER_TURN_MAX_TOOL_STEPS = 1000;
