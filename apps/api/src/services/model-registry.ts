import type { Modality, Feature } from '@chat/sdk';
import {
  clearRegistry,
  getAllModels,
  getEffortSpec,
  isUseCaseEligible,
  registerModel,
} from '@chat/router';
import type { EffortModelMetadata, EffortSpec } from '@chat/router';
import {
  fetchModelsDev,
  getModelsDevCache,
  getModelsDevFetchError,
  type ModelsDevModel,
  type ModelsDevProvider,
} from '@chat/providers';
import { logger } from '../lib/logger';
import { loadCapabilitiesFromDb, persistCapabilities } from '../lib/capability-registry';

// ── Public API: models.dev → Feature mapping ────────────────────────────────

/**
 * Maps a single `models.dev` model record to the canonical `Feature` array
 * consumed by the router registry.
 *
 * Pre-Cleanup (2026-06-11) mapping was misleading:
 *   - `tool_call`        → "code"            (now: "tool-use")
 *   - `structured_output` → "long-context"    (now: "structured-output")
 *   - `attachment`        → "vision"          (now: only when modalities.input includes "image")
 *   - "pdf-input" was absent (now: derived from modalities.input)
 *
 * The post-Cleanup mapping is semantic and orthogonal. See ADR-0007.
 */
export function mapModelsDevFeatures(model: ModelsDevModel): Feature[] {
  const features: Feature[] = [];
  if (model.reasoning) features.push('reasoning');
  if (model.tool_call) features.push('tool-use');
  if (model.structured_output) features.push('structured-output');
  if (model.attachment && model.modalities?.input?.includes('image')) {
    features.push('vision');
  }
  if (model.modalities?.input?.includes('pdf')) {
    features.push('pdf-input');
  }
  return features;
}

// ── Public types ───────────────────────────────────────────────────────────

export interface ModelInfo {
  id: string;
  name: string;
  provider: string;
  description: string;
  contextWindow: number;
  capabilities: string[];
}

export interface AvailableProvider {
  id: string;
  name: string;
  npm: string;
  doc: string;
  env: string[];
  modelCount: number;
  popular: boolean;
  models: ModelInfo[];
}

// ── Constants ──────────────────────────────────────────────────────────────

const POPULAR_PROVIDER_IDS = [
  'openai',
  'anthropic',
  'google',
  'opencode',
  'groq',
  'mistral',
  'cohere',
  'openrouter',
  'deepseek',
  'perplexity',
  'fireworks-ai',
  'togetherai',
  'azure',
  'xai',
  'amazon-bedrock',
];

// ── Registry population ────────────────────────────────────────────────────

function populateRouterRegistry(): void {
  const cache = getModelsDevCache();
  if (!cache) return;

  for (const [providerId, provider] of cache) {
    for (const [, model] of Object.entries(provider.models)) {
      // Note: the policy of "what features each provider supports" lives in
      // packages/router/src/capability-matrix.ts. Here we only translate the
      // raw models.dev fields into the canonical Feature vocabulary.
      const features = mapModelsDevFeatures(model);

      registerModel({
        modelId: model.id,
        provider: providerId,
        modalities: (model.modalities?.input ?? ['text']) as Modality[],
        features,
        contextWindow: model.limit?.context,
        // Auto profiles models from these (strengths table + price + recency).
        name: model.name,
        family: model.family,
        releaseDate: model.release_date,
        ...(typeof model.cost?.input === 'number' && typeof model.cost?.output === 'number'
          ? { cost: { input: model.cost.input, output: model.cost.output } }
          : {}),
      });
    }
  }

  logger.info(
    { modelCount: getAllModels().length },
    'providers: registered models from Models.dev into router registry'
  );
}

// ── Boot sequence ──────────────────────────────────────────────────────────

export async function initCapabilityRegistry(): Promise<void> {
  try {
    const loaded = await loadCapabilitiesFromDb();
    if (loaded > 0) {
      logger.info({ count: loaded }, 'providers: loaded capabilities from DB cache');
    }
  } catch (err) {
    logger.error({ err }, 'providers: failed to load capabilities from DB');
  }

  await refreshCapabilityRegistry();
}

/** Refreshes the catalogue without leaving removed models in Auto's registry. */
export async function refreshCapabilityRegistry(): Promise<boolean> {
  await fetchModelsDev();
  const cache = getModelsDevCache();
  if (!cache) {
    logger.error(
      { err: getModelsDevFetchError() },
      'providers: failed to fetch Models.dev — serving DB-cached capabilities'
    );
    return false;
  }

  logger.info({ providerCount: cache.size }, 'providers: fetched providers from Models.dev');
  clearRegistry();
  populateRouterRegistry();

  try {
    const persisted = await persistCapabilities(getAllModels());
    logger.info({ count: persisted }, 'providers: persisted capabilities to DB');
  } catch (err) {
    logger.error({ err }, 'providers: failed to persist capabilities to DB');
  }
  return true;
}

/** Models.dev is the live catalogue; refresh it hourly without a manual deploy. */
export function startCapabilityRegistryRefresh(intervalMs = 60 * 60 * 1000): () => void {
  const timer = setInterval(() => {
    void refreshCapabilityRegistry().then((updated) => {
      if (updated) logger.info('providers: automatic catalogue refresh completed');
    });
  }, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}

// ── Model scoring and selection ────────────────────────────────────────────

function scoreModel(model: ModelsDevModel): number {
  let score = 0;
  if (model.reasoning) score += 3;
  if (model.tool_call) score += 2;
  if (model.structured_output) score += 1;
  if (model.attachment) score += 2;
  score += Math.log10(model.limit?.context ?? 1);
  return score;
}

/**
 * Whether a Models.dev record is a chat model: it reads text and answers in
 * text (image generators, embeddings, TTS and transcription do not), and the
 * capability matrix does not exclude it from chat. Unknown modalities count
 * as text (fail-open, like the matrix).
 */
export function isChatCapableModel(providerId: string, model: ModelsDevModel): boolean {
  const input = model.modalities?.input;
  const output = model.modalities?.output;
  if (input && input.length > 0 && !input.includes('text')) return false;
  if (output && output.length > 0 && !output.includes('text')) return false;
  return isUseCaseEligible(providerId, model.id, 'single');
}

/** The picker's view of one Models.dev model (name, short description, traits). */
export function toModelInfo(providerId: string, model: ModelsDevModel): ModelInfo {
  const capabilities: string[] = [];
  if (model.modalities?.input?.includes('text')) capabilities.push('text');
  if (model.modalities?.input?.includes('image')) capabilities.push('image');
  if (model.modalities?.input?.includes('audio')) capabilities.push('audio');
  if (model.modalities?.input?.includes('pdf')) capabilities.push('pdf');
  if (model.reasoning) capabilities.push('reasoning');
  if (model.tool_call) capabilities.push('tools');

  const parts: string[] = [];
  if (capabilities.length > 0) parts.push(capabilities.join(' + '));
  if (model.limit?.context) {
    // Collapse millions into "M" (1000K and 1050K both read as 1M); only use
    // "K" below 1M. Avoids the confusing "1000K context" / "2000K context".
    const c = model.limit.context;
    const ctx =
      c >= 1_000_000
        ? `${Math.round(c / 1_000_000)}M context`
        : c >= 1_000
          ? `${Math.round(c / 1_000)}K context`
          : `${c} context`;
    parts.push(ctx);
  }

  return {
    id: model.id,
    name: model.name,
    provider: providerId,
    description: parts.join(', ') || 'Text generation',
    contextWindow: model.limit?.context ?? 0,
    capabilities,
  };
}

/**
 * EVERY chat model of a provider, best first (reasoning, tools, vision,
 * context). This is the full list the pickers and «Modelos activos» show:
 * there is no top-N cap, so a model the user activated never falls off it.
 */
export function listChatModels(provider: ModelsDevProvider): ModelInfo[] {
  return Object.values(provider.models)
    .filter((model) => isChatCapableModel(provider.id, model))
    .map((model) => ({ model, score: scoreModel(model) }))
    .sort((a, b) => b.score - a.score || a.model.name.localeCompare(b.model.name))
    .map(({ model }) => toModelInfo(provider.id, model));
}

/** A short preview of a provider's best chat models (catalogue cards only). */
export function extractTopModels(provider: ModelsDevProvider, maxModels = 5): ModelInfo[] {
  return listChatModels(provider).slice(0, maxModels);
}

export function getAvailableProviders(): AvailableProvider[] {
  const cache = getModelsDevCache();
  if (!cache) return [];

  const providers: AvailableProvider[] = [];
  for (const [, provider] of cache) {
    providers.push({
      id: provider.id,
      name: provider.name,
      npm: provider.npm,
      doc: provider.doc,
      env: provider.env,
      // Chat models only, so «N modelos» matches what «Modelos activos» lists.
      modelCount: Object.values(provider.models).filter((m) => isChatCapableModel(provider.id, m))
        .length,
      popular: POPULAR_PROVIDER_IDS.includes(provider.id),
      models: extractTopModels(provider),
    });
  }

  providers.sort((a, b) => {
    if (a.popular && !b.popular) return -1;
    if (!a.popular && b.popular) return 1;
    return a.name.localeCompare(b.name);
  });

  return providers;
}

// ── Effort spec helpers ────────────────────────────────────────────────────

function findModelsDevModel(
  providerId: string,
  modelId: string
): {
  provider: ModelsDevProvider;
  model: ModelsDevModel;
} | null {
  const provider = getModelsDevCache()?.get(providerId);
  if (!provider) return null;

  const direct = provider.models[modelId];
  if (direct) return { provider, model: direct };

  const model = Object.values(provider.models).find((candidate) => candidate.id === modelId);
  return model ? { provider, model } : null;
}

function getEffortMetadata(
  provider: ModelsDevProvider,
  model: ModelsDevModel
): EffortModelMetadata {
  return {
    apiId: model.id,
    npm: model.provider?.npm ?? provider.npm ?? '@ai-sdk/openai-compatible',
    reasoning: model.reasoning,
    releaseDate: model.release_date ?? '',
    outputLimit: model.limit?.output,
  };
}

export function getModelEffortSpec(providerId: string, modelId: string): EffortSpec | null {
  const found = findModelsDevModel(providerId, modelId);
  if (!found) return null;
  return getEffortSpec(providerId, modelId, getEffortMetadata(found.provider, found.model));
}

/**
 * The provider options of one effort level, namespaced the way the AI SDK
 * reads them (`{ openai: {...} }`, `{ anthropic: {...} }`, or the provider id
 * for OpenAI-compatible endpoints, like packages/providers/src/effort.ts).
 * Null when the model has no such effort.
 */
export function getModelEffortOptions(
  providerId: string,
  modelId: string,
  effort: string
): Record<string, Record<string, unknown>> | null {
  const found = findModelsDevModel(providerId, modelId);
  if (!found) return null;
  const meta = getEffortMetadata(found.provider, found.model);
  const variant = getEffortSpec(providerId, modelId, meta)?.variants.find((v) => v.id === effort);
  if (!variant || Object.keys(variant.options).length === 0) return null;
  const ns =
    meta.npm === '@ai-sdk/openai'
      ? 'openai'
      : meta.npm === '@ai-sdk/anthropic'
        ? 'anthropic'
        : meta.npm === '@ai-sdk/google'
          ? 'google'
          : providerId.split('.')[0]!.trim();
  return { [ns]: variant.options };
}
