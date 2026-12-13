/**
 * The tool calls of one assistant turn, as persisted in `Message.toolCalls`.
 *
 * Results are paired to their call by name (the SSE stream carries no call id
 * today). The pairing is FIFO: a result goes to the OLDEST call of that tool
 * still waiting, so parallel calls (five web searches fired together) each
 * get their own result. Pairing to the newest call left earlier calls without
 * a result forever, and a reloaded turn then showed them as still running.
 *
 * When the turn ends, `settleToolCalls` gives every call still waiting a
 * terminal result, so a persisted turn never contains a call in flight.
 */
export interface ToolCallEntry {
  name: string;
  args?: unknown;
  result?: unknown;
  /** When the call was made (epoch ms). */
  at?: number;
  /** How long it took, from the call to its result («Cómo se hizo»). */
  ms?: number;
}

/** Outcome stamped on calls that never got a result when the turn ended. */
export type SettleOutcome = 'incomplete' | 'aborted' | 'failed';

/** Pairs a result with its call; returns how long that call took, when known. */
export function pairToolResult(
  calls: ToolCallEntry[],
  name: string,
  result: unknown
): number | undefined {
  const idx = calls.findIndex((c) => c.name === name && c.result === undefined);
  if (idx !== -1) {
    const call = calls[idx]!;
    const ms = typeof call.at === 'number' ? Math.max(0, Date.now() - call.at) : undefined;
    calls[idx] = { ...call, result, ...(ms !== undefined ? { ms } : {}) };
    return ms;
  }
  // No call waiting: a late duplicate result replaces the newest one, or it
  // is recorded on its own.
  const last = calls.map((c) => c.name).lastIndexOf(name);
  if (last === -1) calls.push({ name, result });
  else calls[last] = { ...calls[last]!, result };
}

export function settleToolCalls(calls: ToolCallEntry[], outcome: SettleOutcome): ToolCallEntry[] {
  for (let i = 0; i < calls.length; i++) {
    if (calls[i]!.result === undefined) {
      calls[i] = { ...calls[i]!, result: { status: outcome === 'failed' ? 'error' : outcome } };
    }
  }
  return calls;
}
