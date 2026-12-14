import type { TaskType } from '@chat/sdk';
import type { RoleId, TaskContract } from '../types';
import { ROLE_REGISTRY } from './roles';
import type { ModelRef } from './calls';
import { agentLadder, startStep, type ClimbReason, type Ladder } from './ladder';

/**
 * Router of models (design §2, «Recursos → modelos»): a model per task from
 * the person's own models, through the existing Auto router
 * (packages/router `route` + lib/select-provider). Each role has the task type
 * Auto optimises for; a `light` role is routed as `assistant` work (Auto's
 * cheaper, faster bar), an `advanced` one by its own task type (quality first).
 *
 * Independent verifiers (qa, security, performance, reviewer, auditor) must
 * not use the model that built what they verify: they take the first
 * candidate from a different PROVIDER, else a different MODEL, else (the
 * person has a single model) the same one, and the choice records which.
 */

export const ROLE_TASK: Readonly<Record<RoleId, TaskType>> = {
  product: 'reasoning',
  requirements: 'writing',
  research: 'research',
  architect: 'reasoning',
  uxui: 'coding',
  data: 'data',
  backend: 'coding',
  frontend: 'coding',
  native: 'coding',
  integrations: 'coding',
  qa: 'coding',
  security: 'reasoning',
  performance: 'coding',
  reviewer: 'coding',
  devops: 'coding',
  docs: 'writing',
  release: 'writing',
  auditor: 'reasoning',
};

/** The Auto task a role is routed by, given its tier. */
export function routeTaskFor(role: RoleId): TaskType {
  return ROLE_REGISTRY[role].tier === 'light' ? 'assistant' : ROLE_TASK[role];
}

/** Candidates, best first, for one Auto task type (the person's models only). */
export interface ModelPool {
  /**
   * Models for a task type, best first. With `tier`, models of that tier come
   * first (heavy roles and the planner get capable models; light roles cheap
   * ones); the others stay as fallbacks in the router's order.
   */
  candidates(task: TaskType, tier?: 'light' | 'advanced'): Promise<ModelRef[]>;
  /**
   * The model ladder of a task type (ladder.ts). Optional: without it the
   * ladder is the tier's candidates in order, starting on the first.
   */
  ladder?(task: TaskType): Promise<Ladder>;
}

/** The ladder of a role's work: the pool's own, else its tier's candidates in order. */
export async function ladderOf(pool: ModelPool, role: RoleId): Promise<Ladder> {
  const task = routeTaskFor(role);
  if (pool.ladder) return pool.ladder(task);
  const refs = await pool.candidates(task, ROLE_REGISTRY[role].tier);
  return { steps: refs.map((model) => ({ model, strength: 0, price: 0 })), base: 0 };
}

/** The ladder of an agent CLI and where a role starts on it (deep roles high). */
export function agentStart(agent: ModelRef, role: RoleId): { ladder: Ladder; step: number } {
  const steps = agentLadder(agent.modelId).map((model) => ({ model, strength: 0, price: 0 }));
  const deep = role === 'architect' || role === 'reviewer';
  return { ladder: { steps, base: 0 }, step: deep ? steps.length - 1 : 0 };
}

/** Output price (USD per million) at or above which a model counts as «pesado». */
export const ADVANCED_MIN_OUTPUT_USD_PER_M = 2;

/** Stable reorder: models of `tier` first (by their output price), the rest after. */
export function orderByTier(
  refs: readonly ModelRef[],
  tier: 'light' | 'advanced' | undefined,
  outputPrice: (ref: ModelRef) => number | null
): ModelRef[] {
  if (!tier) return [...refs];
  const isAdvanced = (r: ModelRef) => (outputPrice(r) ?? 0) >= ADVANCED_MIN_OUTPUT_USD_PER_M;
  const match = refs.filter((r) => isAdvanced(r) === (tier === 'advanced'));
  const rest = refs.filter((r) => isAdvanced(r) !== (tier === 'advanced'));
  // Light work goes to the cheapest model first; heavy work keeps the
  // router's quality order.
  if (tier === 'light') {
    const price = (r: ModelRef) => outputPrice(r) ?? Number.POSITIVE_INFINITY;
    match.sort((a, b) => price(a) - price(b));
  }
  return [...match, ...rest];
}

export type Independence = 'provider' | 'model' | 'none';

export interface ModelChoice {
  model: ModelRef;
  /** Set on independent verifiers: how different it is from what it verifies. */
  independence?: Independence;
  /** Its place on the role's model ladder (0 = bottom) and the ladder's length. */
  step?: number;
  steps?: number;
  /** Set when a correction climbed to this step: why. */
  climbed?: ClimbReason;
}

export const sameModel = (a: ModelRef, b: ModelRef) =>
  a.provider === b.provider && a.modelId === b.modelId;

/** The best candidate that differs from `avoid`: by provider, else by model. */
export function chooseIndependent(
  candidates: readonly ModelRef[],
  avoid: readonly ModelRef[]
): ModelChoice | null {
  if (candidates.length === 0) return null;
  if (avoid.length === 0) return { model: candidates[0]!, independence: 'provider' };
  const otherProvider = candidates.find((c) => avoid.every((a) => a.provider !== c.provider));
  if (otherProvider) return { model: otherProvider, independence: 'provider' };
  const otherModel = candidates.find((c) => avoid.every((a) => !sameModel(a, c)));
  if (otherModel) return { model: otherModel, independence: 'model' };
  return { model: candidates[0]!, independence: 'none' };
}

/**
 * The tasks whose builders an independent task must not share a model with:
 * its dependencies, looking through other verifiers to the work they verified.
 */
export function buildersOf(task: TaskContract, byId: ReadonlyMap<string, TaskContract>): string[] {
  const out = new Set<string>();
  const seen = new Set<string>();
  const walk = (ids: readonly string[]) => {
    for (const id of ids) {
      if (seen.has(id)) continue;
      seen.add(id);
      const t = byId.get(id);
      if (!t) continue;
      if (ROLE_REGISTRY[t.role].independent) walk(t.dependsOn);
      else out.add(id);
    }
  };
  walk(task.dependsOn);
  return [...out];
}

export class NoModelError extends Error {
  constructor(readonly task: TaskType) {
    super(
      'No tienes un modelo disponible para este trabajo. Conecta un proveedor en Ajustes → Modelos.'
    );
    this.name = 'NoModelError';
  }
}

/**
 * Assigns a model to every task (builders first, so verifiers can avoid
 * theirs). `assigned` keeps choices already made (a resumed run keeps them).
 */
export async function assignModels(
  tasks: readonly TaskContract[],
  pool: ModelPool,
  assigned: Readonly<Record<string, ModelChoice>> = {},
  /** «Usa tu agente»: the person's agent CLI for a role, when they chose one. */
  agentFor?: (role: RoleId) => ModelRef | null,
  /** Learned start offsets per role (the attempt log; ladder.ts `learnedOffset`). */
  offsets: Readonly<Partial<Record<RoleId, number>>> = {}
): Promise<Record<string, ModelChoice>> {
  const out: Record<string, ModelChoice> = { ...assigned };
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const ladders = new Map<RoleId, Ladder>();
  const ladderFor = async (role: RoleId) => {
    if (!ladders.has(role)) ladders.set(role, await ladderOf(pool, role));
    return ladders.get(role)!;
  };
  const onLadder = (model: ModelRef, step: number, ladder: Ladder): ModelChoice => ({
    model,
    step,
    steps: ladder.steps.length,
  });
  const builders = tasks.filter((t) => !ROLE_REGISTRY[t.role].independent);
  const verifiers = tasks.filter((t) => ROLE_REGISTRY[t.role].independent);
  for (const t of builders) {
    if (out[t.id]) continue;
    const agent = agentFor?.(t.role);
    if (agent) {
      const a = agentStart(agent, t.role);
      out[t.id] = onLadder(a.ladder.steps[a.step]!.model, a.step, a.ladder);
      continue;
    }
    const ladder = await ladderFor(t.role);
    if (ladder.steps.length === 0) throw new NoModelError(routeTaskFor(t.role));
    const light = ROLE_REGISTRY[t.role].tier === 'light';
    const step = startStep(ladder, light, offsets[t.role] ?? 0);
    out[t.id] = onLadder(ladder.steps[step]!.model, step, ladder);
  }
  for (const t of verifiers) {
    if (out[t.id]) continue;
    const avoid = buildersOf(t, byId)
      .map((id) => out[id]?.model)
      .filter((m): m is ModelRef => !!m);
    // A reviewing agent counts only when it is not the one that built.
    const agent = agentFor?.(t.role);
    if (agent && !avoid.some((m) => sameModel(m, agent))) {
      const a = agentStart(agent, t.role);
      out[t.id] = {
        ...onLadder(a.ladder.steps[a.step]!.model, a.step, a.ladder),
        independence: 'provider',
      };
      continue;
    }
    const ladder = await ladderFor(t.role);
    if (ladder.steps.length === 0) throw new NoModelError(routeTaskFor(t.role));
    const light = ROLE_REGISTRY[t.role].tier === 'light';
    const start = startStep(ladder, light, offsets[t.role] ?? 0);
    // From the start step up, then down: the closest independent step.
    const idx = ladder.steps.map((_, i) => i);
    const order = [...idx.filter((i) => i >= start), ...idx.filter((i) => i < start).reverse()];
    const choice = chooseIndependent(
      order.map((i) => ladder.steps[i]!.model),
      avoid
    )!;
    const step = order.find((i) => ladder.steps[i]!.model === choice.model)!;
    out[t.id] = { ...choice, step, steps: ladder.steps.length };
  }
  return out;
}

/**
 * The model of an evidence verifier call (review / screenshot criteria): never
 * the model that produced the work being judged.
 */
export async function verifierModel(
  pool: ModelPool,
  kind: 'review' | 'screenshot',
  avoid: readonly ModelRef[]
): Promise<ModelChoice | null> {
  return chooseIndependent(
    await pool.candidates(kind === 'screenshot' ? 'vision' : 'reasoning'),
    avoid
  );
}
