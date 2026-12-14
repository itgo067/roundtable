import { getModel, profileFor, route, TASK_QUALITY_BAR, TASK_TYPES } from '@chat/router';
import { getModelEffortSpec } from '../../../services/model-registry';
import type { TaskType } from '@chat/sdk';
import {
  loadRoutingScope,
  selectAllConfiguredProviders,
  type SelectedProvider,
} from '../../../lib/select-provider';
import { structuredCallFor, type ModelRef, type StructuredCall } from './calls';
import { buildLadder, type Ladder, type OptionStats } from './ladder';
import { ADVANCED_MIN_OUTPUT_USD_PER_M, orderByTier, type ModelPool } from './models';

/** Candidates kept per task type (enough to find another provider). */
const MAX_CANDIDATES = 8;

export interface UserModelPool extends ModelPool {
  /** The resolved provider of a candidate this pool returned. */
  resolve(ref: ModelRef): SelectedProvider | undefined;
  /** A structured call on that model (planner, verifiers). */
  structured(ref: ModelRef): StructuredCall;
}

/**
 * The ladder of one kind of work over the person's connected models (see
 * ladder.ts): router strength for the task, models.dev price and the model's
 * effort levels. `IMAGINE_FACTORY_MODELS=light` keeps only light models.
 */
export async function ladderFromPool(
  pool: Pick<ModelPool, 'candidates'>,
  task: TaskType,
  stats?: ReadonlyMap<string, OptionStats>
): Promise<Ladder> {
  const refs = await pool.candidates(task);
  const candidates = refs.flatMap((ref) => {
    const cap = getModel(ref.provider, ref.modelId);
    if (!cap) return [];
    const profile = profileFor(cap);
    return [
      {
        ref,
        strength: profile.scores[task],
        price: profile.cost,
        efforts: getModelEffortSpec(ref.provider, ref.modelId)?.variants.map((v) => v.id) ?? [],
      },
    ];
  });
  return buildLadder(candidates, TASK_QUALITY_BAR[task], stats);
}

const keyOf = (r: ModelRef) => `${r.provider}:${r.modelId}`;

/**
 * `IMAGINE_FACTORY_MODELS=light`: the whole factory (planner, roles,
 * verifiers) runs on light models only, cheapest first; heavy models are not
 * even fallbacks. Default `balanced`: each role's own tier.
 */
export function lightOnly(): boolean {
  return process.env.IMAGINE_FACTORY_MODELS?.trim().toLowerCase() === 'light';
}

/**
 * The person's own models as a `ModelPool`: Auto (`route` with the task type
 * and the person's routing scope) ranks the candidates, and only those whose
 * provider is connected and enabled are kept (lib/select-provider).
 */
/** The pool's order: the asked tier first, or ONLY light models (cheapest first). */
export function poolOrder(
  refs: readonly ModelRef[],
  tier: 'light' | 'advanced' | undefined,
  price: (r: ModelRef) => number | null,
  onlyLight: boolean
): ModelRef[] {
  if (!onlyLight) return orderByTier(refs, tier, price);
  const light = refs.filter((r) => (price(r) ?? 0) < ADVANCED_MIN_OUTPUT_USD_PER_M);
  return orderByTier(light, 'light', price);
}

export async function userModelPool(
  userId: string,
  request: string,
  /** Past cost and time per model (`provider:modelId`), for near-ties on the ladder. */
  stats?: ReadonlyMap<string, OptionStats>
): Promise<UserModelPool> {
  const isAvailable = await loadRoutingScope(userId);
  const resolved = new Map<string, SelectedProvider>();
  const pool: UserModelPool = {
    async candidates(task: TaskType, tier?: 'light' | 'advanced') {
      const decision = route(
        { messages: [{ role: 'user', content: request }], model: '' },
        {},
        { task, ...(isAvailable ? { isAvailable } : {}) }
      );
      const selected = (await selectAllConfiguredProviders(decision, userId)).slice(
        0,
        MAX_CANDIDATES
      );
      const refs = selected.map((s) => {
        const ref = { provider: s.model.provider, modelId: s.model.modelId };
        resolved.set(keyOf(ref), s);
        return ref;
      });
      const price = (r: ModelRef) => getModel(r.provider, r.modelId)?.cost?.output ?? null;
      return poolOrder(refs, tier, price, lightOnly());
    },
    ladder: (task) => ladderFromPool(pool, task, stats),
    resolve: (ref) => resolved.get(keyOf(ref)),
    structured(ref) {
      return async (input) => {
        // A resumed run (after a restart) names models this process has not
        // routed yet: route the task types until the model shows up.
        for (const task of TASK_TYPES) {
          if (resolved.has(keyOf(ref))) break;
          await pool.candidates(task);
        }
        const s = resolved.get(keyOf(ref));
        if (!s) throw new Error('Ese modelo ya no está disponible en tu cuenta.');
        return structuredCallFor(s.provider, ref, s.credential.apiKey)(input);
      };
    },
  };
  return pool;
}
