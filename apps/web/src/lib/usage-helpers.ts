/**
 * Pure helpers, types and constants for the Usage dashboard.
 * No React, no side effects — testable in isolation.
 */
import { cleanModelName, prettyModelId } from './model-labels';
import { modeFromProvider } from './modes';
import { modelVoiceColor } from '../components/brand/voices';

export interface UsageRow {
  providerId: string;
  modelId: string;
  displayName: string;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  requestCount: number;
  avgLatencyMs: number;
  estimatedCostUsd: number;
  hasBreakdown: boolean;
}

export interface UsageTotals {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  totalRequests: number;
  totalCostUsd: number;
  avgLatencyMs: number;
}

export interface UsageResponse {
  period: string;
  rows: UsageRow[];
  totals: UsageTotals;
  insights: string[];
}

/**
 * Generic series palette (admin charts by user or day, not by model): cobalt
 * and the muted inks. Model and provider series use `getProviderColor`.
 */
export const CHART_COLORS = [
  'var(--rt-accent)',
  'var(--rt-model-1)',
  'var(--rt-model-2)',
  'var(--rt-model-3)',
  'var(--rt-ink-2)',
  'var(--rt-ink-3)',
] as const;

/**
 * Chart series colour of a provider: its family's fixed voice (Anthropic 1,
 * OpenAI 2, Google 3, Meta 4, DeepSeek 5; others rotate by name), the same
 * voice its models carry in the Mesa. Cobalt is never a model; Council and
 * Mixing rows (several models) are a neutral ink.
 */
export function getProviderColor(providerId: string): string {
  if (modeFromProvider(providerId) !== 'single') return 'var(--rt-ink-3)';
  return modelVoiceColor(null, providerId);
}

/**
 * The model of a usage row by its human name, never the raw id: the API's
 * display name when it is a real name, else the id made readable
 * («claude-sonnet-4-5» → «Claude Sonnet 4.5»). Council and Mixing rows have
 * no single model: null (the caller says «Varios modelos»).
 */
export function usageModelName(
  row: Pick<UsageRow, 'providerId' | 'modelId' | 'displayName'>
): string | null {
  if (modeFromProvider(row.providerId) !== 'single') return null;
  const shown = row.displayName?.trim();
  return cleanModelName(shown && shown !== row.modelId ? shown : prettyModelId(row.modelId));
}

export function formatLatency(ms: number): string {
  if (ms >= 1000) {
    return `${(ms / 1000).toFixed(1)}s`;
  }
  return `${ms}ms`;
}

export function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return n.toLocaleString();
}

export function formatCost(n: number): string {
  if (n >= 100) return `$${n.toFixed(0)}`;
  if (n >= 1) return `$${n.toFixed(2)}`;
  if (n >= 0.01) return `$${n.toFixed(3)}`;
  return `$${n.toFixed(4)}`;
}

// Council aggregates real spend under a virtual provider id; the user opted into
// it explicitly, so it stays visible even though it's not a configured provider.
export const ALWAYS_VISIBLE_PROVIDERS = new Set(['council']);

// When we hide rows from disconnected providers, the backend totals (computed
// over ALL rows) would overstate cost/tokens. Recompute totals from the visible
// rows so the KPIs match exactly what the table shows.
export function computeTotals(rows: UsageRow[]): UsageTotals {
  let inputTokens = 0;
  let outputTokens = 0;
  let totalTokens = 0;
  let totalRequests = 0;
  let totalCostUsd = 0;
  let weightedLatency = 0;
  for (const row of rows) {
    inputTokens += row.inputTokens;
    outputTokens += row.outputTokens;
    totalTokens += row.totalTokens;
    totalRequests += row.requestCount;
    totalCostUsd += row.estimatedCostUsd;
    weightedLatency += row.avgLatencyMs * row.requestCount;
  }
  return {
    inputTokens,
    outputTokens,
    totalTokens,
    totalRequests,
    totalCostUsd,
    avgLatencyMs: totalRequests > 0 ? Math.round(weightedLatency / totalRequests) : 0,
  };
}
