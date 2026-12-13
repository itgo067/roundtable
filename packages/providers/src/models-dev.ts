/**
 * Single source of truth for models.dev metadata.
 *
 * The models.dev API (https://models.dev/api.json) returns an object keyed by
 * provider id, where each provider carries a `models` map. These types reflect
 * that real shape (an earlier stub assumed a flat `{providers,models}` payload
 * that the API never returns).
 *
 * This module is intentionally pure: it owns the fetch + in-memory cache and
 * exposes low-level accessors. It does NOT log or touch the router registry —
 * that wiring lives in the API layer so this package stays dependency-light.
 */

export interface ModelsDevModel {
  id: string;
  name: string;
  family: string;
  modalities: { input: string[]; output: string[] };
  limit: { context: number; output?: number };
  reasoning: boolean;
  tool_call: boolean;
  structured_output: boolean;
  attachment: boolean;
  release_date?: string;
  /** USD per 1M tokens (models.dev `cost`); absent for models without public pricing. */
  cost?: { input?: number; output?: number; cache_read?: number; cache_write?: number };
  provider?: {
    npm?: string;
    api?: string;
    body?: Record<string, unknown>;
    headers?: Record<string, string>;
  };
}

export interface ModelsDevProvider {
  id: string;
  name: string;
  env: string[];
  npm: string;
  api?: string;
  doc: string;
  models: Record<string, ModelsDevModel>;
}

const MODELS_DEV_API_URL = 'https://models.dev/api.json';

let modelsDevCache: Map<string, ModelsDevProvider> | null = null;
let modelsDevFetchError: string | null = null;

/**
 * Fetches models.dev metadata into the module cache. Never throws — on failure
 * it records the error (readable via {@link getModelsDevFetchError}) so the
 * caller can decide how to log/surface it.
 */
export async function fetchModelsDev(): Promise<void> {
  try {
    const res = await fetch(MODELS_DEV_API_URL, {
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) {
      throw new Error(`Models.dev returned ${res.status}`);
    }
    const data = (await res.json()) as Record<string, ModelsDevProvider>;
    modelsDevCache = new Map(Object.entries(data));
    modelsDevFetchError = null;
  } catch (err) {
    modelsDevFetchError = err instanceof Error ? err.message : 'Unknown error fetching Models.dev';
  }
}

/** The raw provider cache, or null if it was never (successfully) fetched. */
export function getModelsDevCache(): Map<string, ModelsDevProvider> | null {
  return modelsDevCache;
}

/** The last fetch error message, or null if the last fetch succeeded. */
export function getModelsDevFetchError(): string | null {
  return modelsDevFetchError;
}

/**
 * Share of the context window kept free for the reply. Context compaction
 * keeps the history under 70% of the window (apps/api context-compaction
 * DEFAULT_COMPACTION_THRESHOLD), so the reply may use the remaining 30%.
 */
export const REPLY_WINDOW_SHARE = 0.3;

/**
 * Output-token cap for a model: its real maximum (models.dev `limit.output`),
 * never an artificial ceiling, bounded only by the free share of its context
 * window so history + reply always fit and compaction has room to work.
 * `fallback` (undefined = let the provider decide) when the limit is unknown.
 */
export function defaultOutputTokens(
  providerId: string,
  modelId: string,
  fallback?: number
): number | undefined {
  const limit = modelsDevCache?.get(providerId)?.models?.[modelId]?.limit;
  const out = limit?.output;
  if (typeof out !== 'number' || !Number.isFinite(out) || out <= 0) return fallback;
  const ctx = limit?.context;
  if (typeof ctx !== 'number' || !Number.isFinite(ctx) || ctx <= 0) return out;
  return Math.max(1, Math.min(out, Math.floor(ctx * REPLY_WINDOW_SHARE)));
}

/**
 * USD cost of a turn from models.dev prices (per 1M tokens). Undefined when
 * the model or its price is unknown.
 */
export function estimateCostUsd(
  providerId: string,
  modelId: string,
  inputTokens: number | undefined,
  outputTokens: number | undefined
): number | undefined {
  const cost = modelsDevCache?.get(providerId)?.models?.[modelId]?.cost;
  if (!cost || typeof cost.input !== 'number' || typeof cost.output !== 'number') return undefined;
  return ((inputTokens ?? 0) * cost.input + (outputTokens ?? 0) * cost.output) / 1_000_000;
}

/** Looks up a single provider's metadata by id. */
export function getModelsDevProvider(id: string): ModelsDevProvider | undefined {
  return modelsDevCache?.get(id);
}

/** The npm package adapter for a provider id (e.g. `@ai-sdk/openai`). */
export function getModelsDevNpm(id: string): string | undefined {
  return modelsDevCache?.get(id)?.npm;
}

/** The expected env var names for a provider id. */
export function getModelsDevEnv(id: string): string[] {
  return modelsDevCache?.get(id)?.env ?? [];
}

/** Number of providers currently cached. */
export function getModelsDevCacheSize(): number {
  return modelsDevCache?.size ?? 0;
}
