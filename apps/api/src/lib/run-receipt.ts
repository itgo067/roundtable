import { estimateCostUsd } from '@chat/providers';

/*
 * The run's receipt (design system `Recibo`): who answered, the tokens in and
 * out, the estimated cost and how long it took, for one assistant reply.
 * Built when a turn finishes (single, Council, Mixing), sent live as the SSE
 * event `run.receipt` and saved on `Message.receipt`. The steps and the tools
 * used are read by the web from the reply's own tool calls.
 *
 * Never invents figures: a model whose price is unknown has `costUsd: null`
 * (the web shows «—»), and the total is null as soon as one priced model is
 * unknown. A model served locally costs nothing and says so (`local`).
 */

export interface ReceiptModel {
  provider: string;
  modelId: string;
  inputTokens: number;
  outputTokens: number;
  /** Estimated USD (models.dev prices), null when the price is unknown. */
  costUsd: number | null;
  /** Served on the user's machine: no cost. */
  local?: boolean;
  /**
   * The seat of a multi-model mesa this row is (lib/seats.ts). Two seats of
   * the same model are two rows; absent on single-model runs.
   */
  seatId?: string;
  /** Council: the seat's angle id. */
  angle?: string;
}

export interface RunReceipt {
  models: ReceiptModel[];
  inputTokens: number;
  outputTokens: number;
  /** Sum of the models' estimates; null when any of them is unknown. */
  costUsd: number | null;
  /** Wall time of the whole run. */
  durationMs: number;
  /** Imagine: tokens and estimated cost per seat of the team. */
  byRole?: RoleReceipt[];
}

/** One seat's share of a run (Imagine). The cost is always an estimate. */
export interface RoleReceipt {
  role: string;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  /** Estimated USD, null when a model's price is unknown. */
  costUsd: number | null;
  /** Always true: prices come from models.dev, not the provider's bill. */
  estimated: true;
}

/** One model call's usage, as the routes already account it. */
export interface ReceiptUsage {
  provider: string;
  modelId: string;
  inputTokens?: number | null;
  outputTokens?: number | null;
  /** The seat that made the call (multi-model mesas): one row per seat. */
  seatId?: string;
  angle?: string;
}

const LOCAL = /^(ollama|lmstudio|lm-studio|llamacpp|llama\.cpp|local)/i;

const count = (n: number | null | undefined) =>
  typeof n === 'number' && Number.isFinite(n) && n > 0 ? Math.round(n) : 0;

/**
 * Folds every model call of a run into its receipt (one row per model, in
 * the order they first answered).
 */
export function buildReceipt(usages: readonly ReceiptUsage[], durationMs: number): RunReceipt {
  const rows = new Map<string, ReceiptModel>();
  for (const u of usages) {
    if (!u.provider || !u.modelId) continue;
    // Calls without a seat (a summary, the title) fold into the model's
    // first seat, whose seat id is the model id itself.
    const key = `${u.provider}:${u.seatId ?? u.modelId}`;
    const row: ReceiptModel = rows.get(key) ?? {
      provider: u.provider,
      modelId: u.modelId,
      inputTokens: 0,
      outputTokens: 0,
      costUsd: null,
      ...(u.seatId ? { seatId: u.seatId } : {}),
      ...(u.angle ? { angle: u.angle } : {}),
    };
    row.inputTokens += count(u.inputTokens);
    row.outputTokens += count(u.outputTokens);
    rows.set(key, row);
  }
  const models = [...rows.values()].map((m): ReceiptModel => {
    if (LOCAL.test(m.provider)) return { ...m, costUsd: 0, local: true };
    const cost = estimateCostUsd(m.provider, m.modelId, m.inputTokens, m.outputTokens);
    return {
      ...m,
      costUsd: typeof cost === 'number' && Number.isFinite(cost) ? cost : null,
    };
  });
  const known = models.every((m) => m.costUsd !== null);
  return {
    models,
    inputTokens: models.reduce((a, m) => a + m.inputTokens, 0),
    outputTokens: models.reduce((a, m) => a + m.outputTokens, 0),
    costUsd: known && models.length > 0 ? models.reduce((a, m) => a + (m.costUsd ?? 0), 0) : null,
    durationMs: Math.max(0, Math.round(durationMs)),
  };
}

/**
 * Folds calls tagged with their role into one row per role (in order of
 * first appearance). Same pricing rules as `buildReceipt`.
 *
 * Idea credit: storytold/craft-anything (MIT OR Apache-2.0); independent
 * re-implementation, no code copied.
 */
export function receiptByRole(
  usages: ReadonlyArray<ReceiptUsage & { role?: string }>
): RoleReceipt[] {
  const rows = new Map<string, RoleReceipt>();
  for (const u of usages) {
    if (!u.role || !u.provider || !u.modelId) continue;
    const row = rows.get(u.role) ?? {
      role: u.role,
      calls: 0,
      inputTokens: 0,
      outputTokens: 0,
      costUsd: 0,
      estimated: true as const,
    };
    const input = count(u.inputTokens);
    const output = count(u.outputTokens);
    row.calls += 1;
    row.inputTokens += input;
    row.outputTokens += output;
    const cost = LOCAL.test(u.provider) ? 0 : estimateCostUsd(u.provider, u.modelId, input, output);
    row.costUsd =
      row.costUsd === null || typeof cost !== 'number' || !Number.isFinite(cost)
        ? null
        : row.costUsd + cost;
    rows.set(u.role, row);
  }
  return [...rows.values()];
}
