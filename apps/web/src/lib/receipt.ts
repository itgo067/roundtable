import type { ChatMessage, ReceiptModel, RunReceipt, ToolCallRecord } from '../types/chat';
import { cleanModelName, prettyModelId } from './model-labels';
import { voiceOf } from './voices';
import { seatNumber } from './seating';
import { formatElapsed, toolLineLabel } from './tool-labels';
import { collectWebSources } from '../components/tool-cards/WebSearchCard';
import { analysisFile } from './tool-labels';

/*
 * The run's receipt (design system `Recibo`) and each card's «Cómo se hizo»:
 * open-box provenance with human names and tabular figures. The server sends
 * the models, tokens, estimated cost and time (`run.receipt`, saved on the
 * reply); the steps and the tools come from the run's own calls. Never
 * invents a figure: an unknown price is «—», a local model is «local».
 */

type T = (key: string, o?: Record<string, unknown>) => string;

/** A reply saved before receipts existed: its own tokens and latency, no cost. */
export function legacyReceipt(m: {
  role: string;
  providerId?: string | null;
  modelId?: string | null;
  inputTokens?: number | null;
  outputTokens?: number | null;
  latencyMs?: number | null;
}): RunReceipt | undefined {
  if (m.role !== 'assistant') return undefined;
  const input = m.inputTokens ?? 0;
  const output = m.outputTokens ?? 0;
  if (!input && !output && !m.latencyMs) return undefined;
  const multi = m.providerId === 'council' || m.providerId === 'mixin';
  return {
    models:
      !multi && m.providerId && m.modelId
        ? [
            {
              provider: m.providerId,
              modelId: m.modelId,
              inputTokens: input,
              outputTokens: output,
              costUsd: null,
            },
          ]
        : [],
    inputTokens: input,
    outputTokens: output,
    costUsd: null,
    durationMs: m.latencyMs ?? 0,
  };
}

export interface ReceiptRow extends ReceiptModel {
  key: string;
  name: string;
  voice: string;
}

/** One exchange's receipt: every reply of the run folded together. */
export interface ExchangeReceipt {
  steps: number;
  models: ReceiptRow[];
  /** How many models took part (rows, or the mode's members on older replies). */
  modelCount: number;
  /** The tools used, in human words, in the order they were first used. */
  tools: string[];
  inputTokens: number;
  outputTokens: number;
  costUsd: number | null;
  /** True when every model of the run is local (no cost at all). */
  local: boolean;
  durationMs: number;
}

/** Calls that are bookkeeping, not tools the user would name. */
const QUIET = new Set(['todo_write', 'suggest_mode', 'load_skill', 'ask_user']);

/** A tool as the receipt and «Cómo se hizo» name it: what it did, never its id. */
export function toolUsedLabel(name: string, calls: readonly ToolCallRecord[], t: T): string {
  const arg = (k: string) => {
    for (const c of calls) {
      const a = c.args as Record<string, unknown> | undefined;
      if (a && typeof a[k] === 'string' && a[k]) return a[k] as string;
    }
    return '';
  };
  switch (name) {
    case 'web_search':
      return t('chat.message.webSearch.one');
    case 'run_python':
      return t('chat.message.pythonRun.one');
    case 'create_file': {
      const file = arg('filename');
      return file
        ? t('app.receipt.tool.create_file', { name: file })
        : t('app.receipt.tool.create_fileUnnamed');
    }
    case 'browse': {
      // «Navegué en tienda.example» from the first site it opened.
      const url = arg('url');
      let host = '';
      try {
        host = url ? new URL(url).hostname.replace(/^www\./, '') : '';
      } catch {
        host = '';
      }
      return host ? t('app.receipt.tool.browse', { site: host }) : t('app.receipt.tool.browseAny');
    }
    case 'create_reminder':
    case 'create_note':
    case 'list_calendar_events':
    case 'create_calendar_event':
    case 'read_email':
      return t(`app.receipt.tool.${name}`);
    default:
      if (name.startsWith('mcp__')) {
        const server = name.split('__')[1] ?? '';
        return t('app.card.connector', { server });
      }
      return toolLineLabel(name, calls, t);
  }
}

/** The tools an exchange used, grouped by tool, in first-use order. */
export function toolsUsed(calls: readonly ToolCallRecord[], t: T): string[] {
  const groups = new Map<string, ToolCallRecord[]>();
  for (const c of calls) {
    if (QUIET.has(c.name) || c.preparing) continue;
    groups.set(c.name, [...(groups.get(c.name) ?? []), c]);
  }
  const out: string[] = [];
  for (const [name, list] of groups) {
    const label = toolUsedLabel(name, list, t);
    if (label && !out.includes(label)) out.push(label);
  }
  return out;
}

const pretty = (id: string, nameOf?: (id: string) => string | undefined) =>
  cleanModelName(nameOf?.(id) ?? prettyModelId(id));

/** A receipt row's name: the model's, with its angle (Council) or seat
 *  number when the same model sat more than once. */
function seatRowName(
  m: ReceiptModel,
  nameOf: ((id: string) => string | undefined) | undefined,
  t: T
): string {
  const name = pretty(m.modelId, nameOf);
  if (m.angle && m.seatId && m.seatId !== m.modelId)
    return t('chat.council.seatWithAngle', { name, angle: t(`chat.council.angle.${m.angle}`) });
  const n = m.seatId ? seatNumber(m.seatId) : 1;
  return n > 1 ? `${name} ${n}` : name;
}

/**
 * Folds the receipts of an exchange's replies (a run that asked a question
 * spans two replies) into one. Null when no reply has one (a reply still
 * running, or an error).
 */
export function exchangeReceipt(
  replies: readonly ChatMessage[],
  steps: number,
  calls: readonly ToolCallRecord[],
  t: T,
  nameOf?: (id: string) => string | undefined
): ExchangeReceipt | null {
  const parts = replies.filter((m) => !m.isError && m.receipt).map((m) => m.receipt!);
  if (parts.length === 0) return null;
  const rows = new Map<string, ReceiptRow>();
  for (const r of parts)
    for (const m of r.models) {
      // One row per SEAT: a model seated twice is two rows.
      const key = `${m.provider}:${m.seatId ?? m.modelId}`;
      const prev = rows.get(key);
      rows.set(
        key,
        prev
          ? {
              ...prev,
              inputTokens: prev.inputTokens + m.inputTokens,
              outputTokens: prev.outputTokens + m.outputTokens,
              costUsd:
                prev.costUsd === null || m.costUsd === null ? null : prev.costUsd + m.costUsd,
            }
          : {
              ...m,
              key,
              name: seatRowName(m, nameOf, t),
              voice: voiceOf({ id: m.modelId, provider: m.provider }),
            }
      );
    }
  const models = [...rows.values()];
  const main = replies[replies.length - 1];
  const members =
    main?.councilInfo?.members.length ?? main?.mixinMembers?.length ?? (models.length || 1);
  return {
    steps,
    models,
    modelCount: Math.max(models.length, members),
    tools: toolsUsed(calls, t),
    inputTokens: parts.reduce((a, r) => a + r.inputTokens, 0),
    outputTokens: parts.reduce((a, r) => a + r.outputTokens, 0),
    costUsd: parts.every((r) => r.costUsd !== null)
      ? parts.reduce((a, r) => a + (r.costUsd ?? 0), 0)
      : null,
    local: models.length > 0 && models.every((m) => m.local),
    durationMs: parts.reduce((a, r) => a + r.durationMs, 0),
  };
}

/* ── Figures, in Onest with tabular digits (never mono) ── */

/** «850», «2,1 k», «1,2 M» (the locale's decimal mark). */
export function formatTokens(n: number, lng: string): string {
  const one = (v: number) =>
    new Intl.NumberFormat(lng, { maximumFractionDigits: 1, minimumFractionDigits: 0 }).format(v);
  if (n < 1000) return new Intl.NumberFormat(lng).format(n);
  if (n < 1_000_000) return `${one(n / 1000)} k`;
  return `${one(n / 1_000_000)} M`;
}

/** «≈ 0,004 US$», «local», or «—» when the price is unknown. */
export function formatCost(cost: number | null, lng: string, t: T, local = false): string {
  if (local) return t('app.receipt.local');
  if (cost === null) return '—';
  if (cost > 0 && cost < 0.0001)
    return t('app.receipt.below', {
      v: new Intl.NumberFormat(lng, {
        style: 'currency',
        currency: 'USD',
        maximumFractionDigits: 4,
      }).format(0.0001),
    });
  return t('app.receipt.approx', {
    v: new Intl.NumberFormat(lng, {
      style: 'currency',
      currency: 'USD',
      maximumSignificantDigits: 2,
      minimumFractionDigits: 0,
    }).format(cost),
  });
}

/** «38 s», «1 min 05 s». */
export function formatDuration(ms: number, t: T): string {
  return formatElapsed(Math.max(0, Math.round(ms / 1000)), t);
}

/* ── «Cómo se hizo»: a card's provenance ── */

/** Where each tool's code lives in the public repository. */
const TOOL_SOURCE: Record<string, string> = {
  web_search: 'web-search.ts',
  run_python: 'run-python.ts',
  create_file: 'create-file.ts',
  list_files: 'files.ts',
  read_file: 'files.ts',
  todo_write: 'todo-write.ts',
  ask_user: 'ask-user.ts',
  list_calendar_events: 'google.ts',
  create_calendar_event: 'google.ts',
  read_email: 'google.ts',
  create_reminder: 'assistant-tasks.ts',
  list_reminders: 'assistant-tasks.ts',
  cancel_reminder: 'assistant-tasks.ts',
  update_reminder: 'assistant-tasks.ts',
  snooze_reminder: 'assistant-tasks.ts',
  create_note: 'assistant-tasks.ts',
  list_notes: 'assistant-tasks.ts',
  search_notes: 'assistant-tasks.ts',
  update_note: 'assistant-tasks.ts',
  delete_note: 'assistant-tasks.ts',
  contact_find: 'contacts.ts',
  contact_upsert: 'contacts.ts',
};
export const REPO_URL = 'https://github.com/wonder-red/roundtable';

/** The public source of a tool (a connector's code is not ours: none). */
export function toolCodeUrl(name: string): string | null {
  if (name.startsWith('mcp__')) return null;
  const file = TOOL_SOURCE[name] ?? (/^(agenda|task)_/.test(name) ? 'native-assistant.ts' : null);
  return file ? `${REPO_URL}/blob/main/apps/api/src/tools/${file}` : null;
}

/** Results that are not a made thing: failures, questions, «connect Google». */
const NOT_MADE = new Set([
  'error',
  'incomplete',
  'aborted',
  'failed',
  'needs_google',
  'needs_clarification',
  'not_found',
  'not_pending',
  'denied',
  'expired',
]);

/**
 * True when at least one call produced something (a card worth turning to
 * «Cómo se hizo»): never a failure, a question or a «not connected» line.
 */
export function madeSomething(calls: readonly ToolCallRecord[]): boolean {
  return calls.some((c) => {
    if (c.result === undefined || c.preparing) return false;
    if (!c.result || typeof c.result !== 'object') return true;
    const r = c.result as { status?: unknown; error?: unknown };
    if (r.error) return false;
    return !(typeof r.status === 'string' && NOT_MADE.has(r.status));
  });
}

export interface Provenance {
  /** What the tool did, in human words. */
  tool: string;
  /** Who made it (catalogue names with their voices). */
  models: Array<{ name: string; voice: string }>;
  /** What it drew on: sites, files. */
  sources: string[];
  /** How long the tool took (sum of its calls), when measured. */
  ms: number | null;
  /** The run's cost and tokens (a card's own share is not measurable). */
  cost: string | null;
  codeUrl: string | null;
}

const host = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
};

/**
 * A result card's provenance: the tool in words, the model(s) of the replies
 * that made its calls, what it drew on (research: its sites; a document: the
 * files and sites of the run; an analysis: the data file it read), how long
 * it took and the run's cost.
 */
export function provenanceOf({
  name,
  calls,
  makers,
  runCalls,
  receipt,
  t,
  lng,
  nameOf,
}: {
  name: string;
  calls: readonly ToolCallRecord[];
  /** The replies that made these calls. */
  makers: readonly ChatMessage[];
  /** Every call of the run (for a document's sources). */
  runCalls: readonly ToolCallRecord[];
  receipt: ExchangeReceipt | null;
  t: T;
  lng: string;
  nameOf?: (id: string) => string | undefined;
}): Provenance {
  const seen = new Set<string>();
  const models: Provenance['models'] = [];
  for (const m of makers) {
    if (!m.model || m.provider === 'council' || m.provider === 'mixin') continue;
    const key = `${m.provider}:${m.model}`;
    if (seen.has(key)) continue;
    seen.add(key);
    models.push({
      name: pretty(m.model, nameOf),
      voice: voiceOf({ id: m.model, provider: m.provider }),
    });
  }
  if (models.length === 0 && receipt)
    for (const r of receipt.models) models.push({ name: r.name, voice: r.voice });

  const sources: string[] = [];
  const push = (s: string) => {
    if (s && !sources.includes(s)) sources.push(s);
  };
  if (name === 'web_search') for (const s of collectWebSources([...calls])) push(host(s.url));
  if (name === 'run_python')
    for (const c of calls)
      push(analysisFile((c.args as { code?: unknown } | undefined)?.code) ?? '');
  if (name === 'create_file') {
    for (const c of runCalls) {
      if (c.name === 'read_file') {
        const r = c.result as { name?: unknown } | undefined;
        if (typeof r?.name === 'string') push(r.name);
      }
    }
    for (const s of collectWebSources(runCalls.filter((c) => c.name === 'web_search')))
      push(host(s.url));
  }

  const timed = calls.filter((c) => typeof c.ms === 'number');
  return {
    tool: toolUsedLabel(name, calls, t),
    models,
    sources,
    ms: timed.length > 0 ? timed.reduce((a, c) => a + (c.ms ?? 0), 0) : null,
    cost: receipt
      ? t('app.receipt.howCost', {
          cost: formatCost(receipt.costUsd, lng, t, receipt.local),
          tokens: formatTokens(receipt.inputTokens + receipt.outputTokens, lng),
        })
      : null,
    codeUrl: toolCodeUrl(name),
  };
}
