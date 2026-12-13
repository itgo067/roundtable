import type { ModelCapability, TaskType } from '@chat/sdk';

/**
 * Auto's PRIOR: how good each model family is at each task type.
 *
 * Reflects public reputation and our own use as of **2026-11** (models.dev
 * catalogue of that month). It is a curated, documented table: update it when
 * a new family ships or a family's standing changes. The learning layer
 * (`learning.ts`) adjusts these scores with instance-wide usage, so the table
 * only needs to be roughly right.
 *
 * Scores are 0-10 per task type. Rules are matched in order (first match wins)
 * against `provider/family/modelId` in lower case, so put the specific
 * patterns (flash-lite, codex, mini) before the generic ones (flash, gpt).
 * A model no rule matches gets a neutral profile derived from its models.dev
 * metadata (see {@link metadataProfile}).
 */

export const TASK_TYPES: readonly TaskType[] = [
  'chat',
  'writing',
  'documents',
  'coding',
  'reasoning',
  'research',
  'data',
  'vision',
  'assistant',
  'translation',
  'summarization',
];

export type Speed = 'fast' | 'standard' | 'slow';
export type TaskScores = Record<TaskType, number>;

/**
 * Minimum strength a model needs for a task. Among models that clear it, Auto
 * prefers the best value; when none clears it, the strongest wins.
 */
export const TASK_QUALITY_BAR: Readonly<TaskScores> = {
  chat: 4,
  assistant: 6,
  translation: 6,
  summarization: 6,
  vision: 6,
  writing: 7,
  documents: 7,
  coding: 7,
  reasoning: 7,
  research: 7,
  data: 7,
};

/**
 * How much price weighs against strength once the bar is cleared:
 * value = strength - weight * log2(1 + blended USD per 1M tokens). High for
 * trivial chat (speed/cost wins), low for hard work (quality first, cost
 * only separates near-ties).
 */
export const TASK_COST_WEIGHT: Readonly<TaskScores> = {
  chat: 1.5,
  assistant: 1,
  translation: 0.8,
  summarization: 0.8,
  vision: 0.6,
  writing: 0.4,
  documents: 0.4,
  coding: 0.4,
  reasoning: 0.4,
  research: 0.4,
  data: 0.4,
};

/** Value bonus for fast models (and malus for slow ones) on light tasks. */
export const TASK_SPEED_WEIGHT: Readonly<TaskScores> = {
  chat: 0.4,
  assistant: 0.4,
  translation: 0.2,
  summarization: 0.2,
  vision: 0,
  writing: 0,
  documents: 0,
  coding: 0,
  reasoning: 0,
  research: 0,
  data: 0,
};

/** Tasks where a wrong pick is costly: never explored, quality first. */
export const CRITICAL_TASKS: ReadonlySet<TaskType> = new Set([
  'writing',
  'documents',
  'coding',
  'reasoning',
  'research',
  'data',
  'assistant',
  'vision',
]);

/** Scores in {@link TASK_TYPES} order. */
function s(
  chat: number,
  writing: number,
  documents: number,
  coding: number,
  reasoning: number,
  research: number,
  data: number,
  vision: number,
  assistant: number,
  translation: number,
  summarization: number
): TaskScores {
  return {
    chat,
    writing,
    documents,
    coding,
    reasoning,
    research,
    data,
    vision,
    assistant,
    translation,
    summarization,
  };
}

export interface StrengthRule {
  /** Human label shown in the routing reason (e.g. «Claude Haiku»). */
  label: string;
  match: RegExp;
  scores: TaskScores;
  speed: Speed;
}

// chat, writing, documents, coding, reasoning, research, data, vision, assistant, translation, summarization
// prettier-ignore
export const MODEL_STRENGTHS: readonly StrengthRule[] = [
  // ── Anthropic ──────────────────────────────────────────────────────────
  // Writing, coding and agentic tool use are the family's signature.
  { label: 'Claude Fable', match: /claude-fable/, scores: s(8, 10, 10, 10, 10, 9, 9, 8, 9, 9, 9), speed: 'slow' },
  { label: 'Claude Opus', match: /claude.*opus/, scores: s(8, 10, 10, 10, 9, 9, 9, 8, 9, 9, 9), speed: 'slow' },
  { label: 'Claude Sonnet', match: /claude.*sonnet/, scores: s(8, 9, 9, 9, 8, 8, 8, 8, 9, 9, 9), speed: 'standard' },
  // Haiku: fast, reliable tool use for assistant chores, good everyday prose.
  { label: 'Claude Haiku', match: /claude.*haiku/, scores: s(8, 7, 7, 6, 6, 6, 6, 7, 8, 7, 7), speed: 'fast' },

  // ── OpenAI ─────────────────────────────────────────────────────────────
  // Flagships lead on reasoning/math; luna/mini/nano are the cheap chat tier.
  { label: 'GPT Codex', match: /openai.*codex|gpt-[\d.]+-codex/, scores: s(6, 6, 7, 9, 8, 6, 8, 6, 7, 6, 6), speed: 'standard' },
  { label: 'GPT Nano', match: /gpt[-\w.]*nano/, scores: s(6, 5, 4, 4, 5, 4, 4, 5, 6, 6, 5), speed: 'fast' },
  { label: 'GPT Luna', match: /gpt[-\w.]*luna/, scores: s(7, 6, 6, 6, 7.5, 6, 7, 6, 7, 7.5, 6), speed: 'fast' },
  { label: 'GPT Mini', match: /gpt[-\w.]*mini|\bo\d-mini/, scores: s(7, 6, 6, 7, 7, 6, 6, 6, 7, 7, 6), speed: 'fast' },
  { label: 'GPT Astra', match: /gpt[-\w.]*astra|gpt[-\w.]*-pro\b|gpt-pro|\bo\d-pro/, scores: s(8, 9, 9, 10, 10, 9, 9, 9, 8, 9, 9), speed: 'slow' },
  { label: 'GPT Terra', match: /gpt[-\w.]*terra/, scores: s(7, 7, 7, 8, 8, 7, 8, 7, 7, 8, 7), speed: 'standard' },
  { label: 'GPT', match: /(^|\/)(gpt-[\d.]+o?(-(sol|chat-latest))?|o\d)$|gpt-sol|gpt-daybreak/, scores: s(8, 8, 8, 9, 9, 8, 9, 8, 8, 9, 8), speed: 'standard' },

  // ── DeepSeek ───────────────────────────────────────────────────────────
  // Cost-effective reasoning and coding; weak at vision and long prose.
  { label: 'DeepSeek Reasoner', match: /deepseek.*(reasoner|thinking|-pro|r1)/, scores: s(6, 6, 6, 8, 9, 6, 7, 3, 6, 6, 6), speed: 'slow' },
  { label: 'DeepSeek Flash', match: /deepseek/, scores: s(7, 6, 5, 7, 7, 5, 6, 4, 6, 6, 6), speed: 'fast' },

  // ── Google ─────────────────────────────────────────────────────────────
  // Long context and vision are the family's signature.
  { label: 'Gemini Flash-Lite', match: /gemini[-\w.]*flash-lite/, scores: s(6, 5, 5, 5, 5, 5, 5, 7, 6, 7, 7), speed: 'fast' },
  { label: 'Gemini Flash', match: /gemini[-\w.]*flash/, scores: s(7, 6, 6, 7, 7, 6, 7, 8, 7, 8, 8), speed: 'fast' },
  { label: 'Gemini Pro', match: /gemini[-\w.]*(pro|ultra|argon)/, scores: s(8, 8, 8, 8, 9, 8, 8, 9, 8, 9, 9), speed: 'standard' },
  { label: 'Gemma', match: /gemma/, scores: s(6, 5, 4, 5, 5, 4, 4, 6, 5, 6, 6), speed: 'fast' },

  // ── Others ─────────────────────────────────────────────────────────────
  { label: 'Grok Mini', match: /grok[-\w.]*mini|grok[-\w.]*fast/, scores: s(7, 6, 5, 7, 7, 6, 6, 5, 6, 6, 6), speed: 'fast' },
  { label: 'Grok', match: /grok/, scores: s(8, 7, 7, 8, 8, 8, 7, 7, 7, 7, 7), speed: 'standard' },
  { label: 'Codestral', match: /codestral|devstral/, scores: s(5, 5, 5, 8, 6, 4, 6, 3, 6, 5, 5), speed: 'fast' },
  { label: 'Mistral Small', match: /mistral[-\w.]*(small|tiny)|ministral/, scores: s(6, 5, 5, 5, 5, 4, 4, 4, 6, 7, 6), speed: 'fast' },
  { label: 'Mistral Large', match: /mistral[-\w.]*(large|medium)|magistral/, scores: s(7, 7, 7, 7, 7, 6, 6, 6, 7, 8, 7), speed: 'standard' },
  { label: 'Sonar', match: /sonar[-\w.]*(pro|reasoning|deep)/, scores: s(7, 7, 6, 5, 6, 9, 5, 5, 6, 6, 7), speed: 'standard' },
  { label: 'Sonar', match: /perplexity|sonar/, scores: s(7, 6, 5, 4, 5, 8, 4, 4, 5, 6, 6), speed: 'fast' },
  { label: 'Kimi', match: /kimi/, scores: s(7, 7, 7, 8, 8, 7, 7, 4, 8, 7, 7), speed: 'standard' },
  { label: 'GLM', match: /glm-/, scores: s(7, 7, 7, 8, 8, 6, 7, 5, 8, 7, 7), speed: 'standard' },
  { label: 'Qwen Coder', match: /qwen[-\w.]*coder/, scores: s(6, 6, 6, 8, 7, 5, 6, 3, 6, 7, 6), speed: 'standard' },
];

/** Names that mark a small/fast or a flagship model when no rule matches. */
const LIGHT_NAME =
  /(^|[-_/. ])(flash|mini|nano|lite|haiku|small|tiny|micro|instant|luna|air|[1-9]b|1[0-4]b)($|[-_/. ])/;
const STRONG_NAME =
  /(^|[-_/. ])(pro|opus|max|large|ultra|sol|astra|fable|sonnet|405b|plus)($|[-_/. ])/;

export interface ModelProfile {
  /** Strengths-table label, or `metadata` for a neutral derived profile. */
  label: string;
  source: 'table' | 'metadata';
  scores: TaskScores;
  speed: Speed;
  /** Blended USD per 1M tokens (25% input, 75% output). */
  cost: number;
  costKnown: boolean;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function blendedCost(model: ModelCapability): number | undefined {
  const c = model.cost;
  if (!c || !Number.isFinite(c.input) || !Number.isFinite(c.output)) return undefined;
  if (c.input < 0 || c.output < 0) return undefined;
  return 0.25 * c.input + 0.75 * c.output;
}

function matchKey(model: ModelCapability): string {
  return `${model.provider}/${model.family ?? ''}/${model.modelId}`.toLowerCase();
}

/**
 * Neutral profile for a model the table does not know: 5 everywhere, moved by
 * its name (light/flagship words), price and models.dev capabilities.
 */
export function metadataProfile(model: ModelCapability): Omit<ModelProfile, 'cost' | 'costKnown'> {
  const id = model.modelId.toLowerCase();
  const price = blendedCost(model);
  let base = 5;
  let speed: Speed = 'standard';
  if (STRONG_NAME.test(id)) base += 2;
  else if (LIGHT_NAME.test(id)) {
    base -= 1;
    speed = 'fast';
  } else if (price !== undefined) {
    const out = model.cost!.output;
    if (out >= 8) base += 2;
    else if (out >= 2) base += 1;
    else if (out <= 1) {
      base -= 1;
      speed = 'fast';
    }
  }
  const scores = Object.fromEntries(TASK_TYPES.map((t) => [t, base])) as TaskScores;
  const features = model.features as string[];
  // Small models are still fine for everyday chat.
  scores.chat = Math.max(scores.chat, 5);
  if (features.includes('reasoning')) {
    scores.reasoning += 1;
    scores.coding += 1;
    scores.data += 1;
  }
  if (features.includes('tool-use')) {
    scores.assistant += 0.5;
    scores.documents += 0.5;
  }
  if (features.includes('pdf-input')) scores.documents += 0.5;
  scores.vision = features.includes('vision') ? scores.vision + 1 : 3;
  for (const t of TASK_TYPES) scores[t] = clamp(scores[t], 0, 10);
  return { label: 'metadata', source: 'metadata', scores, speed };
}

const profileCache = new WeakMap<ModelCapability, ModelProfile>();

/** The model's strengths (table rule or metadata) plus its price. Cached per capability. */
export function profileFor(model: ModelCapability): ModelProfile {
  const cached = profileCache.get(model);
  if (cached) return cached;
  const key = matchKey(model);
  const rule = MODEL_STRENGTHS.find((r) => r.match.test(key));
  const base = rule
    ? { label: rule.label, source: 'table' as const, scores: rule.scores, speed: rule.speed }
    : metadataProfile(model);
  const price = blendedCost(model);
  let cost = price;
  if (cost === undefined) {
    // Unknown price: estimate from how strong the model is overall.
    // Vision is left out: a text-only model is not cheaper for lacking it.
    const textTasks = TASK_TYPES.filter((t) => t !== 'vision');
    const avg = textTasks.reduce((sum, t) => sum + base.scores[t], 0) / textTasks.length;
    cost = avg >= 8.5 ? 10 : avg >= 7 ? 3 : 0.6;
  }
  const profile: ModelProfile = { ...base, cost, costKnown: price !== undefined };
  profileCache.set(model, profile);
  return profile;
}
