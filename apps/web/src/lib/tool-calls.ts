import type { ToolCallRecord } from '../types/chat';

/**
 * Pairs a live tool result with its call. FIFO by name (the stream carries no
 * call id): the result goes to the OLDEST call of that tool still waiting, so
 * parallel calls each get their own. Same rule as the API
 * (apps/api/src/lib/tool-call-log.ts). Returns a new array.
 */
export function pairToolResult(
  calls: readonly ToolCallRecord[],
  name: string,
  result: unknown,
  /** How long the call took, when the server measured it (`tool.result.ms`). */
  ms?: number
): ToolCallRecord[] {
  const next = [...calls];
  const timing = typeof ms === 'number' && Number.isFinite(ms) ? { ms } : {};
  let idx = next.findIndex((c) => c.name === name && c.result === undefined);
  if (idx === -1) idx = next.map((c) => c.name).lastIndexOf(name);
  if (idx === -1) next.push({ name, args: undefined, result, ...timing });
  else next[idx] = { ...next[idx]!, result, ...timing };
  return next;
}

/**
 * A turn that is not running anymore (loaded from history, resumed after a
 * re-login, stopped, failed) has no call in flight: any call still without a
 * result is shown as settled, never with a spinner.
 */
export function settleToolCalls(calls: readonly ToolCallRecord[]): ToolCallRecord[] {
  return calls.map((c) =>
    c.result === undefined ? { ...c, result: { status: 'incomplete' } } : c
  );
}
