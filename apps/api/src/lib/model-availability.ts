import type { ModelCapability } from '@chat/sdk';
import { findCapableModels, isUseCaseEligible } from '@chat/router';
import { getModelsDevCache } from '@chat/providers';
import { prisma as defaultPrisma } from './db';
import { isChatCapableModel, listChatModels, type ModelInfo } from '../services/model-registry';
import { councilCandidateFrom, selectCouncilModels } from './council';
import { selectMixinModels } from './mixin';

/**
 * «What models can this user use» — the single source of truth.
 *
 *   connected provider (a ProviderConfig row, `isActive`)
 *   × provider enabled (the «Activo / Inactivo» switch, `enabled`)
 *   × active-model selection (ActiveModelsConfig; no row = all models)
 *   × capability eligibility (a chat model the matrix does not exclude)
 *
 * Every consumer derives from here: the composer's model list
 * (`/providers/connected`), Auto (`loadRoutingScope`), the explicit-model
 * path (`selectConfiguredProvider`), Consejo, Mezcla, Imagine's seats and
 * the settings counts.
 *
 * Every model is the person's own (their keys, subscriptions or local
 * models): Roundtable provides none. A count shown anywhere is the length of
 * a list computed here, so they cannot disagree.
 */

export interface ScopeProvider {
  providerId: string;
  enabled: boolean;
}

export interface UserModelScope {
  /** Every connected provider (enabled or not), as stored. */
  providers: ScopeProvider[];
  /** Connected AND enabled: the providers whose models can run. */
  enabledProviders: Set<string>;
  /** providerId → the active model ids. Absent (or empty) = all of them. */
  activeByProvider: Map<string, string[]>;
}

type ScopeDb = {
  providerConfig: {
    findMany: (args: {
      where: { userId: string; isActive: boolean };
      select: { providerId: true; enabled: true };
    }) => Promise<Array<{ providerId: string; enabled?: boolean | null }>>;
  };
  activeModelsConfig: {
    findMany: (args: {
      where: { userId: string };
      select: { providerId: true; modelIds: true };
    }) => Promise<Array<{ providerId: string; modelIds: string[] }>>;
  };
};

/** Builds the scope from rows already read (pure; the tests use it directly). */
export function buildModelScope(
  providerRows: ReadonlyArray<{ providerId: string; enabled?: boolean | null }>,
  activeRows: ReadonlyArray<{ providerId: string; modelIds: string[] }>
): UserModelScope {
  const providers = providerRows.map((row) => ({
    providerId: row.providerId,
    // Rows written before the column existed read as enabled.
    enabled: row.enabled !== false,
  }));
  return {
    providers,
    enabledProviders: new Set(providers.filter((p) => p.enabled).map((p) => p.providerId)),
    activeByProvider: new Map(activeRows.map((row) => [row.providerId, row.modelIds])),
  };
}

export async function loadUserModelScope(
  userId: string,
  db: ScopeDb = defaultPrisma as unknown as ScopeDb
): Promise<UserModelScope> {
  const [providerRows, activeRows] = await Promise.all([
    db.providerConfig.findMany({
      where: { userId, isActive: true },
      select: { providerId: true, enabled: true },
    }),
    db.activeModelsConfig.findMany({
      where: { userId },
      select: { providerId: true, modelIds: true },
    }),
  ]);
  return buildModelScope(providerRows ?? [], activeRows ?? []);
}

/** The active-model selection alone: no saved list (or an empty one) keeps every model. */
export function isActiveInSelection(
  activeByProvider: ReadonlyMap<string, readonly string[]>,
  provider: string,
  modelId: string
): boolean {
  const active = activeByProvider.get(provider);
  return !active || active.length === 0 || active.includes(modelId);
}

/** Whether a model passes the user's switches: provider enabled + model active. */
export function isInUserScope(scope: UserModelScope, provider: string, modelId: string): boolean {
  return (
    scope.enabledProviders.has(provider) &&
    isActiveInSelection(scope.activeByProvider, provider, modelId)
  );
}

/**
 * A chat model per the catalogue: Models.dev says it reads and writes text
 * and the matrix does not exclude it. A model the catalogue does not know
 * (DB-cached registry while Models.dev is down) is judged by the matrix only.
 */
export function isChatModel(provider: string, modelId: string): boolean {
  const record = getModelsDevCache()?.get(provider)?.models[modelId];
  if (record) return isChatCapableModel(provider, record);
  return isUseCaseEligible(provider, modelId, 'single');
}

/** Every chat model a provider offers, best first (no cap). Empty when unknown. */
export function providerChatModels(providerId: string): ModelInfo[] {
  const provider = getModelsDevCache()?.get(providerId);
  return provider ? listChatModels(provider) : [];
}

/** The composer / Settings list: every active chat model of every enabled provider. */
export function availableModels(scope: UserModelScope): ModelInfo[] {
  const out: ModelInfo[] = [];
  for (const { providerId, enabled } of scope.providers) {
    if (!enabled) continue;
    for (const model of providerChatModels(providerId)) {
      if (isActiveInSelection(scope.activeByProvider, providerId, model.id)) out.push(model);
    }
  }
  return out;
}

/**
 * The router's view of the same set (capabilities, for Auto / Consejo /
 * Mezcla). `extra` narrows further (e.g. «has a resolvable credential»).
 */
export function availableCapabilities(
  scope: UserModelScope,
  extra?: (model: ModelCapability) => boolean
): ModelCapability[] {
  return findCapableModels(['text'], []).filter(
    (model) =>
      isInUserScope(scope, model.provider, model.modelId) &&
      isChatModel(model.provider, model.modelId) &&
      (!extra || extra(model))
  );
}

export interface ProviderModelSummary {
  id: string;
  enabled: boolean;
  /** Chat models the provider offers (what «Modelos activos» lists). */
  total: number;
  /** Of those, how many the user keeps active (regardless of the switch). */
  active: number;
  /** True when no selection is saved: every model, also future ones. */
  allActive: boolean;
}

/** «N de M activos» per connected provider; the numbers are list lengths. */
export function providerSummaries(scope: UserModelScope): ProviderModelSummary[] {
  return scope.providers.map(({ providerId, enabled }) => {
    const models = providerChatModels(providerId);
    const saved = scope.activeByProvider.get(providerId);
    const allActive = !saved || saved.length === 0;
    const active = allActive ? models.length : models.filter((m) => saved.includes(m.id)).length;
    return { id: providerId, enabled, total: models.length, active, allActive };
  });
}

/**
 * Who Consejo and Mezcla seat on their own (no manual choice), computed by
 * the same selectors the routes run, so the composer's «N modelos» and the
 * member dialogs preview exactly what will answer. Keys are
 * "provider:modelId". The Council's pick can still change per question (a
 * current-data question favours a tool-calling member); this is its default.
 */
export function autoSeats(scope: UserModelScope): {
  council: string[];
  mixin: string[];
  mixinEligible: number;
} {
  const pool = availableCapabilities(scope);
  const council = selectCouncilModels(pool.map(councilCandidateFrom));
  return {
    council: council.length >= 2 ? council.map((m) => `${m.provider}:${m.modelId}`) : [],
    mixin: selectMixinModels(pool).map((m) => `${m.provider}:${m.modelId}`),
    mixinEligible: pool.length,
  };
}
