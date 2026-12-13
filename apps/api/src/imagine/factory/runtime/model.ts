import { TASK_TYPES } from '@chat/router';
import type { SelectedProvider } from '../../../lib/select-provider';
import { getModelEffortOptions } from '../../../services/model-registry';
import type { ModelRef } from '../orchestrator/calls';
import type { UserModelPool } from '../orchestrator/pool';
import type { RunModel } from './contracts';

/**
 * The model of a role (RunContext.model) from the provider the router picked.
 * The runtime always drives it with `streamText`, so endpoints that only take
 * streamed calls (ChatGPT/Codex backend, `streamOnly`) work as is; the
 * provider's own options (effort, `store: false` on Codex, Anthropic's max
 * tokens) come along. Null when the provider plugin cannot hand out its
 * AI SDK model.
 */
export function runModelFromSelected(
  selected: SelectedProvider,
  /** The ladder step's effort level (the model's effort catalogue). */
  effort?: string
): RunModel | null {
  const handle = selected.provider.languageModel?.(
    selected.model.modelId,
    selected.credential.apiKey
  );
  if (!handle) return null;
  const tuned = withEffort(
    handle.providerOptions,
    effort ? getModelEffortOptions(selected.model.provider, selected.model.modelId, effort) : null
  );
  // Extended thinking needs room above its budget and no custom temperature.
  const budget = thinkingBudget(tuned);
  const maxOut = handle.defaults?.maxOutputTokens;
  return {
    id: `${selected.model.provider}:${selected.model.modelId}${effort ? `@${effort}` : ''}`,
    languageModel: handle.model,
    ...(tuned ? { providerOptions: tuned } : {}),
    ...(maxOut !== undefined
      ? { maxOutputTokens: budget && maxOut <= budget ? budget + 8_192 : maxOut }
      : {}),
    ...(handle.defaults?.temperature !== undefined && !budget
      ? { temperature: handle.defaults.temperature }
      : {}),
    ...(selected.model.features?.includes('vision') ? { vision: true } : {}),
  };
}

/**
 * The runner's `resolveModel` over the orchestrator's model pool: the
 * provider the pool resolved for `{ provider, modelId }` (routing the task
 * types first when a resumed run names a model this process has not seen).
 */
export function poolModelResolver(
  pool: Pick<UserModelPool, 'resolve' | 'candidates'>
): (ref: ModelRef) => Promise<RunModel | null> {
  return async (ref) => {
    for (const task of TASK_TYPES) {
      if (pool.resolve(ref)) break;
      await pool.candidates(task);
    }
    const s = pool.resolve(ref);
    return s ? runModelFromSelected(s, ref.effort) : null;
  };
}

type ProviderOptions = Record<string, Record<string, unknown>>;

/** The handle's own options with an effort level's merged in (same namespace: effort wins). */
export function withEffort(
  base: ProviderOptions | undefined,
  effort: ProviderOptions | null
): ProviderOptions | undefined {
  if (!effort) return base;
  const out: ProviderOptions = { ...(base ?? {}) };
  for (const [ns, opts] of Object.entries(effort)) out[ns] = { ...(out[ns] ?? {}), ...opts };
  return out;
}

/** The thinking budget an effort set (Anthropic `thinking.budgetTokens`), if any. */
function thinkingBudget(opts: ProviderOptions | undefined): number | null {
  const thinking = opts?.anthropic?.thinking as { budgetTokens?: unknown } | undefined;
  return typeof thinking?.budgetTokens === 'number' ? thinking.budgetTokens : null;
}
