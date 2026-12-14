import type {
  ChatRequest,
  ModelCapability,
  RoutingDecision,
  RoutingReason,
  TaskClassification,
  TaskType,
  UserPreference,
} from '@chat/sdk';
import { findCapableModels, getModel, getAllModels } from './registry';
import { isUseCaseEligible } from './capability-matrix';
import {
  CRITICAL_TASKS,
  TASK_COST_WEIGHT,
  TASK_QUALITY_BAR,
  TASK_SPEED_WEIGHT,
  profileFor,
} from './model-strengths';
import { classifyTask } from './task-classifier';
import {
  EXPLORATION_RATE,
  MIN_LEARNING_SAMPLES,
  getRouterStat,
  getTaskMeanReward,
  learnedAdjustment,
} from './learning';

function detectRequiredModalities(request: ChatRequest): string[] {
  const mods = new Set<string>(['text']);
  const lastMessage = request.messages[request.messages.length - 1];
  if (lastMessage?.attachments) {
    for (const att of lastMessage.attachments) {
      mods.add(att.type);
    }
  }
  return Array.from(mods);
}

// ── Auto: task type × model strengths, optimised ──────────────────────────

/** Rough token estimate of what the model will read (chars / 4 + attachments). */
export function estimatePromptTokens(request: ChatRequest): number {
  let chars = 0;
  let extra = 0;
  for (const m of request.messages) {
    chars += m.content.length;
    for (const a of m.attachments ?? []) {
      if (a.type === 'image') extra += 1500;
      else if (a.extractedText) chars += a.extractedText.length;
      else if (a.pageCount) extra += a.pageCount * 800;
      else extra += 2000;
    }
  }
  return Math.ceil(chars / 4) + extra;
}

/** Share of the window the prompt may use; the rest is kept for the reply. */
const PROMPT_WINDOW_SHARE = 0.7;

function monthsBetween(newer: string, older: string): number {
  const a = Date.parse(newer);
  const b = Date.parse(older);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return (a - b) / (30.44 * 24 * 60 * 60 * 1000);
}

/** Small nudge for recency within the catalogue: newer generations edge older ones. */
function recencyBonus(model: ModelCapability, newest: string | undefined): number {
  if (!model.releaseDate || !newest) return 0;
  const behind = monthsBetween(newest, model.releaseDate);
  if (behind <= 3) return 0.3;
  if (behind <= 12) return 0;
  if (behind <= 24) return -0.5;
  return -1;
}

function newestRelease(models: Iterable<ModelCapability>): string | undefined {
  let newest: string | undefined;
  for (const m of models) {
    if (m.releaseDate && Number.isFinite(Date.parse(m.releaseDate))) {
      if (!newest || m.releaseDate > newest) newest = m.releaseDate;
    }
  }
  return newest;
}

interface Scored {
  model: ModelCapability;
  strength: number;
  value: number;
  clears: boolean;
  learnedFrom: number;
  profile: string;
}

function scoreModel(
  model: ModelCapability,
  task: TaskClassification,
  newest: string | undefined
): Scored {
  const profile = profileFor(model);
  const primary = profile.scores[task.primary];
  const base =
    task.secondary.length > 0
      ? 0.75 * primary +
        (0.25 * task.secondary.reduce((sum, t) => sum + profile.scores[t], 0)) /
          task.secondary.length
      : primary;
  const stat = getRouterStat(model.provider, model.modelId, task.primary);
  const learned = learnedAdjustment(stat, getTaskMeanReward(task.primary));
  const strength = base + recencyBonus(model, newest) + learned;
  const speed = profile.speed === 'fast' ? 1 : profile.speed === 'slow' ? -1 : 0;
  const value =
    strength -
    TASK_COST_WEIGHT[task.primary] * Math.log2(1 + profile.cost) +
    TASK_SPEED_WEIGHT[task.primary] * speed;
  return {
    model,
    strength,
    value,
    clears: strength >= TASK_QUALITY_BAR[task.primary],
    learnedFrom: learned !== 0 && stat ? Math.round(stat.n) : 0,
    profile: profile.label,
  };
}

function stableOrder(a: Scored, b: Scored): number {
  return (
    a.model.provider.localeCompare(b.model.provider) ||
    a.model.modelId.localeCompare(b.model.modelId)
  );
}

/**
 * The optimisation: models that clear the task's quality bar come first,
 * ordered by value (strength minus a task-weighted price term, plus speed on
 * light tasks); the rest follow by raw strength, so when nobody clears the
 * bar the strongest wins. Ties fall back to a stable provider/model order.
 */
function optimise(scored: Scored[]): Scored[] {
  const clear = scored
    .filter((s) => s.clears)
    .sort((a, b) => b.value - a.value || b.strength - a.strength || stableOrder(a, b));
  const below = scored
    .filter((s) => !s.clears)
    .sort((a, b) => b.strength - a.strength || b.value - a.value || stableOrder(a, b));
  return [...clear, ...below];
}

export const TASK_LABELS: Readonly<Record<TaskType, { es: string; en: string }>> = {
  chat: { es: 'Conversación', en: 'Conversation' },
  writing: { es: 'Redacción larga', en: 'Long-form writing' },
  documents: { es: 'Documentos y archivos', en: 'Documents and files' },
  coding: { es: 'Código', en: 'Coding' },
  reasoning: { es: 'Matemáticas y razonamiento', en: 'Math and reasoning' },
  research: { es: 'Investigación', en: 'Research' },
  data: { es: 'Análisis de datos', en: 'Data analysis' },
  vision: { es: 'Imágenes y PDF', en: 'Images and PDFs' },
  assistant: { es: 'Asistente personal', en: 'Personal assistant' },
  translation: { es: 'Traducción', en: 'Translation' },
  summarization: { es: 'Resumen', en: 'Summary' },
};

function fmt(n: number): string {
  return (Math.round(n * 10) / 10).toString();
}

function buildAutoReason(
  scored: Scored,
  task: TaskClassification,
  basis: 'best-value' | 'strongest' | 'explore'
): RoutingReason {
  const bar = TASK_QUALITY_BAR[task.primary];
  const label = TASK_LABELS[task.primary];
  const name = scored.model.name ?? scored.model.modelId;
  const strength = Math.round(scored.strength * 10) / 10;
  const why =
    basis === 'best-value'
      ? {
          es: `mejor valor que cumple el nivel (${fmt(strength)}/${bar})`,
          en: `best value that meets the bar (${fmt(strength)}/${bar})`,
        }
      : basis === 'strongest'
        ? {
            es: `ninguno llega al nivel ${bar}; el más fuerte disponible (${fmt(strength)})`,
            en: `none meets the bar ${bar}; strongest available (${fmt(strength)})`,
          }
        : { es: 'exploración: modelo con pocos usos', en: 'exploring an under-used model' };
  const learned = scored.learnedFrom
    ? {
        es: ` · aprendido de ${scored.learnedFrom} usos`,
        en: ` · learned from ${scored.learnedFrom} uses`,
      }
    : { es: '', en: '' };
  return {
    code: 'auto',
    key: `auto.${task.primary}.${basis}`,
    task: task.primary,
    secondary: task.secondary,
    basis,
    strength,
    bar,
    profile: scored.profile,
    learnedFrom: scored.learnedFrom,
    signals: task.signals,
    summary: {
      es: `${label.es} → ${name}: ${why.es}${learned.es}`,
      en: `${label.en} → ${name}: ${why.en}${learned.en}`,
    },
  };
}

/**
 * Explains why Auto would run `model` for a request already classified as
 * `task` (used when the API ends up on a fallback, e.g. the primary's
 * provider has no key or the upstream rejected it).
 */
export function explainAutoChoice(task: TaskClassification, model: ModelCapability): RoutingReason {
  const scored = scoreModel(model, task, newestRelease(getAllModels()));
  return buildAutoReason(scored, task, scored.clears ? 'best-value' : 'strongest');
}

export interface RouteOptions {
  /**
   * Restricts Auto to the models the caller can actually run (the user's
   * active models with a configured provider). Ignored when it would leave
   * no candidate, so the existing "no API key" errors stay unchanged.
   */
  isAvailable?: (model: ModelCapability) => boolean;
  /** Random source for bounded exploration (tests inject a fixed one). */
  random?: () => number;
  /**
   * The task type, when the caller already knows it (Imagine routes each
   * agent role by its own task: Planifica reasoning, Construye coding…).
   * Skips the text classifier; everything else (capabilities, availability,
   * value, learning) works as usual.
   */
  task?: TaskType;
}

function forcedReason(
  code: 'forced-model' | 'forced-provider',
  model: ModelCapability
): RoutingReason {
  const name = model.name ?? model.modelId;
  return {
    code,
    key: code,
    basis: 'forced',
    summary: { es: `Elegido por ti: ${name}`, en: `Chosen by you: ${name}` },
  };
}

export function route(
  request: ChatRequest,
  preferences?: UserPreference,
  options: RouteOptions = {}
): RoutingDecision {
  // The use case drives which models are eligible: a model the capability
  // matrix excludes from solo/multi chat (e.g. an embedding model) must never
  // be routed here even if its declared modalities would otherwise match.
  const useCase: 'single' | 'multi' = preferences?.multiMode ? 'multi' : 'single';
  const eligible = (m: { provider: string; modelId: string }) =>
    isUseCaseEligible(m.provider, m.modelId, useCase);

  // 1. If forceProvider is specified, use it regardless of forceModel
  if (preferences?.forceProvider) {
    if (preferences?.forceModel) {
      const forced = getModel(preferences.forceProvider, preferences.forceModel);
      if (forced) {
        return { primary: forced, fallbacks: [], reason: forcedReason('forced-model', forced) };
      }
    }

    // forceProvider without forceModel — pick first model from that provider
    const providerModels = findCapableModels(['text'], []).filter(
      (m) => m.provider === preferences.forceProvider && eligible(m)
    );
    if (providerModels.length > 0) {
      return {
        primary: providerModels[0],
        fallbacks: providerModels.slice(1),
        reason: forcedReason('forced-provider', providerModels[0]),
      };
    }
  }

  // 2. If forceModel is specified but not forceProvider, find across all providers
  if (preferences?.forceModel) {
    const allModels = getAllModels();
    const forced = allModels.find((m) => m.modelId === preferences.forceModel);
    if (forced) {
      return { primary: forced, fallbacks: [], reason: forcedReason('forced-model', forced) };
    }
  }

  // 3. Auto: classify the task, then optimise over the capable models.
  const task: TaskClassification = options.task
    ? { primary: options.task, secondary: [], signals: [`task:${options.task}`] }
    : classifyTask(request);
  const modalities = detectRequiredModalities(request);
  let candidates = findCapableModels(modalities, []).filter(eligible);
  if (candidates.length === 0) {
    candidates = findCapableModels(['text'], []).filter(eligible);
    if (candidates.length === 0) {
      // Use a recognizable message so API endpoints can map this to a 422
      // with a clear user-facing error (Post-deploy #1: surfacing a clear
      // "no chat-capable model" message instead of an opaque upstream error
      // when Auto's only options are completion-only models like
      // openai/gpt-3.5-turbo-instruct routed through openrouter).
      throw new Error('No capable chat models available for this request');
    }
    task.signals = [...task.signals, 'modality:unsupported'];
  }
  const newest = newestRelease(getAllModels());

  // Hard filters, each skipped when it would leave nothing: the caller's
  // runnable models, tool support (tools are always on), context fit.
  const keep = (list: ModelCapability[], pred: (m: ModelCapability) => boolean) => {
    const kept = list.filter(pred);
    return kept.length > 0 ? kept : list;
  };
  if (options.isAvailable) candidates = keep(candidates, options.isAvailable);
  candidates = keep(candidates, (m) => m.features.includes('tool-use'));
  const promptTokens = estimatePromptTokens(request);
  const fits = (m: ModelCapability) =>
    !m.contextWindow || promptTokens <= m.contextWindow * PROMPT_WINDOW_SHARE;
  const overflow = !candidates.some(fits);
  candidates = keep(candidates, fits);

  let ranked = optimise(candidates.map((m) => scoreModel(m, task, newest)));
  if (overflow) {
    // Nothing fits: the biggest window gives compaction the best chance.
    ranked = [...ranked].sort(
      (a, b) => (b.model.contextWindow ?? 0) - (a.model.contextWindow ?? 0) || stableOrder(a, b)
    );
    task.signals = [...task.signals, 'context:overflow'];
  }

  let basis: 'best-value' | 'strongest' | 'explore' = ranked[0]!.clears
    ? 'best-value'
    : 'strongest';

  // Bounded exploration: only on non-critical tasks, at most EXPLORATION_RATE
  // of the time, and only among models that clear the bar but still lack
  // data — so new models get a chance without risking hard work.
  if (!CRITICAL_TASKS.has(task.primary) && !overflow) {
    const random = options.random ?? Math.random;
    if (random() < EXPLORATION_RATE) {
      const underused = ranked.filter(
        (s) =>
          s.clears &&
          (getRouterStat(s.model.provider, s.model.modelId, task.primary)?.n ?? 0) <
            MIN_LEARNING_SAMPLES
      );
      if (underused.length > 0) {
        const index = Math.min(underused.length - 1, Math.floor(random() * underused.length));
        const pick = underused[index]!;
        if (pick !== ranked[0]) {
          ranked = [pick, ...ranked.filter((s) => s !== pick)];
          basis = 'explore';
        }
      }
    }
  }

  const models = ranked.map((s) => s.model);
  const reason = buildAutoReason(ranked[0]!, task, basis);

  if (preferences?.multiMode && models.length >= 2) {
    return { primary: models[0]!, fallbacks: [], multiModels: models.slice(0, 3), reason, task };
  }

  return { primary: models[0]!, fallbacks: models.slice(1), reason, task };
}
