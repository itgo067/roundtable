import { estimateCostUsd } from '@chat/providers';

/**
 * Resources of one factory run (design §2, «Recursos»): tokens, estimated
 * cost, working time, agent steps and iterations (task attempts, corrections
 * included). Every limit is a HARD stop: once one is reached no new task
 * starts, the running ones are aborted and the run ends «presupuesto
 * agotado». Cost is an estimate from models.dev prices (the same source as
 * the run receipt, lib/run-receipt.ts); calls whose price is unknown count
 * their tokens but not dollars, and are counted so the receipt can say so.
 * Roundtable charges nothing: each provider bills the person's own key.
 */

/** The models.dev price of a call (undefined when unknown). */
export function factoryPrice(
  provider: string,
  modelId: string,
  input: number | undefined,
  output: number | undefined
): number | undefined {
  return estimateCostUsd(provider, modelId, input, output);
}
/** Input price (USD per million) a task's token budget is sized for (a heavy model). */
export const BUDGET_REFERENCE_INPUT_USD_PER_M = 2;
/** At most this many times a task's tokens for a cheap model. */
export const CHEAP_MODEL_TOKEN_FACTOR_MAX = 4;

/**
 * A task's token budget for the model that runs it. Budgets are sized for a
 * heavy model; a cheaper one gets proportionally more tokens (up to 4×), so
 * it is bounded by about the same COST: a light reviewer reading the code
 * spent its tokens for ~$0.08 and never gave a verdict. Unknown price: as is.
 */
export function budgetForModel<B extends { maxTokens: number }>(
  budget: B,
  inputPricePerM: number | undefined
): B {
  const factor = tokenFactor(inputPricePerM);
  return factor === 1 ? budget : { ...budget, maxTokens: Math.round(budget.maxTokens * factor) };
}

/** How many times the tokens a model at this input price gets (1 to 4). */
export function tokenFactor(inputPricePerM: number | undefined): number {
  if (inputPricePerM === undefined || !(inputPricePerM > 0)) return 1;
  return Math.min(
    CHEAP_MODEL_TOKEN_FACTOR_MAX,
    Math.max(1, BUDGET_REFERENCE_INPUT_USD_PER_M / inputPricePerM)
  );
}

export interface BudgetLimits {
  maxTokens: number;
  /** null = no cost limit (only tokens bound the run). */
  maxCostUsd: number | null;
  maxMinutes: number;
  /** Agent steps (tool-loop rounds) across all tasks. */
  maxSteps: number;
  /** Task attempts, corrections and verifier calls included. */
  maxIterations: number;
  /** Correction rounds per failure lineage (design §5 step 5, «N vueltas»). */
  maxCorrectionRounds: number;
}

/** Per-task ceilings the planner's budgets must stay within. */
export const TASK_LIMITS = { maxSteps: 80, maxTokens: 400_000, maxMinutes: 30 } as const;

export const DEFAULT_LIMITS: Readonly<BudgetLimits> = {
  maxTokens: 3_000_000,
  maxCostUsd: 15,
  maxMinutes: 120,
  maxSteps: 1_500,
  maxIterations: 80,
  maxCorrectionRounds: 2,
};

export interface BudgetUsage {
  inputTokens: number;
  outputTokens: number;
  /** Estimated USD of the calls with a known price. */
  costUsd: number;
  /** Calls whose price is unknown (their cost is not in `costUsd`). */
  unpricedCalls: number;
  /** Working time: waiting for an approval or a pause does not count. */
  elapsedMs: number;
  steps: number;
  iterations: number;
  /**
   * Tokens counted against `maxTokens`: each call's tokens ÷ its model's
   * `tokenFactor`, so cheap models are bounded by about the same cost as the
   * heavy ones the limit is sized for. Absent in older saved runs.
   */
  weightedTokens?: number;
}

export type BudgetStop = 'tokens' | 'cost' | 'time' | 'steps' | 'iterations';

export interface BudgetSnapshot {
  limits: BudgetLimits;
  usage: BudgetUsage;
  stop: BudgetStop | null;
}

export type PriceFn = (
  provider: string,
  modelId: string,
  inputTokens: number,
  outputTokens: number
) => number | undefined;

export const EMPTY_USAGE: Readonly<BudgetUsage> = {
  inputTokens: 0,
  outputTokens: 0,
  costUsd: 0,
  unpricedCalls: 0,
  elapsedMs: 0,
  steps: 0,
  iterations: 0,
};

const n = (x: number | undefined | null) =>
  typeof x === 'number' && Number.isFinite(x) && x > 0 ? x : 0;

export class Budget {
  limits: BudgetLimits;
  private usage: BudgetUsage;
  private clockFrom: number | null = null;
  private readonly now: () => number;
  private readonly price: PriceFn;

  constructor(
    limits: Partial<BudgetLimits> = {},
    usage: Partial<BudgetUsage> = {},
    opts: { now?: () => number; price?: PriceFn } = {}
  ) {
    this.limits = { ...DEFAULT_LIMITS, ...limits };
    this.usage = { ...EMPTY_USAGE, ...usage };
    this.usage.weightedTokens ??= this.usage.inputTokens + this.usage.outputTokens;
    this.now = opts.now ?? Date.now;
    this.price = opts.price ?? factoryPrice;
  }

  setLimits(limits: Partial<BudgetLimits>): void {
    this.limits = { ...this.limits, ...limits };
  }

  /** Starts counting working time (idempotent). */
  startClock(): void {
    if (this.clockFrom === null) this.clockFrom = this.now();
  }

  /** Stops counting working time (paused, waiting for approval, ended). */
  stopClock(): void {
    if (this.clockFrom === null) return;
    this.usage.elapsedMs += Math.max(0, this.now() - this.clockFrom);
    this.clockFrom = null;
  }

  private elapsed(): number {
    return (
      this.usage.elapsedMs +
      (this.clockFrom === null ? 0 : Math.max(0, this.now() - this.clockFrom))
    );
  }

  /** Accounts one model call (or one task's aggregated usage). */
  charge(
    model: { provider: string; modelId: string } | null,
    usage: { inputTokens?: number; outputTokens?: number; steps?: number }
  ): void {
    const input = n(usage.inputTokens);
    const output = n(usage.outputTokens);
    this.usage.inputTokens += input;
    this.usage.outputTokens += output;
    this.usage.steps += n(usage.steps);
    const tokens = input + output;
    const cost =
      tokens > 0 && model ? this.price(model.provider, model.modelId, input, output) : undefined;
    const priced = typeof cost === 'number' && Number.isFinite(cost);
    // The call's own price per million tokens decides how much it counts.
    const factor = priced && tokens > 0 ? tokenFactor((cost / tokens) * 1_000_000) : 1;
    this.usage.weightedTokens = (this.usage.weightedTokens ?? 0) + tokens / factor;
    if (tokens === 0 || !model) return;
    if (priced) this.usage.costUsd += cost;
    else this.usage.unpricedCalls += 1;
  }

  private countedTokens(): number {
    return this.usage.weightedTokens ?? this.usage.inputTokens + this.usage.outputTokens;
  }

  /** One more task attempt, correction or verifier call. */
  countIteration(): void {
    this.usage.iterations += 1;
  }

  /** The first limit reached, or null. */
  exhausted(): BudgetStop | null {
    const u = this.usage;
    const l = this.limits;
    if (this.countedTokens() >= l.maxTokens) return 'tokens';
    if (l.maxCostUsd !== null && u.costUsd >= l.maxCostUsd) return 'cost';
    if (this.elapsed() >= l.maxMinutes * 60_000) return 'time';
    if (u.steps >= l.maxSteps) return 'steps';
    if (u.iterations >= l.maxIterations) return 'iterations';
    return null;
  }

  /** What is left, for `RunContext.budgetLeft()`. */
  left(): { tokens: number; minutes: number; steps: number } {
    const u = this.usage;
    return {
      tokens: Math.max(0, this.limits.maxTokens - this.countedTokens()),
      minutes: Math.max(0, this.limits.maxMinutes - this.elapsed() / 60_000),
      steps: Math.max(0, this.limits.maxSteps - u.steps),
    };
  }

  snapshot(): BudgetSnapshot {
    return {
      limits: { ...this.limits },
      usage: { ...this.usage, elapsedMs: this.elapsed() },
      stop: this.exhausted(),
    };
  }
}

const STOP_LINES: Record<BudgetStop, string> = {
  tokens: 'se usaron todos los tokens previstos',
  cost: 'se alcanzó el costo máximo previsto',
  time: 'se acabó el tiempo previsto',
  steps: 'se usaron todos los pasos previstos',
  iterations: 'se alcanzó el máximo de intentos',
};

/** The clear «presupuesto agotado» outcome, in neutral Spanish. */
export function budgetMessage(stop: BudgetStop): string {
  return `Presupuesto agotado: ${STOP_LINES[stop]}. Me detuve aquí; lo terminado queda guardado y puedes continuar con más presupuesto.`;
}
