import type { ToolSet } from 'ai';
import type { ToolLogger } from './types';

/**
 * Loop hygiene for every tool the registry hands to the model (all modes):
 *
 * - **Repeated-call guard.** When the model calls the same tool with the same
 *   (canonical) arguments `repeatLimit` times already in this generation, the
 *   call is NOT executed; the model gets a note telling it to change approach
 *   or answer with what it has. Detection reads the generation's own message
 *   history (`options.messages`), so parallel Council/Mixin members never
 *   trip each other.
 * - **Per-tool timeout.** A call that does not settle in time resolves to a
 *   clear `{ error }` result (the model can retry differently or explain),
 *   instead of hanging the whole turn.
 *
 * Idea credit: the repeat-call reminder and timeout policy guards of
 * DeepSeek's deepseek-harness (MIT); this is an independent re-implementation.
 */

/** Default per-tool timeout. Override with `TOOL_TIMEOUT_MS` or `ToolModule.timeoutMs`. */
export const DEFAULT_TOOL_TIMEOUT_MS = 60_000;
/** Identical prior calls allowed before the guard short-circuits the next one. */
export const DEFAULT_REPEAT_LIMIT = 2;

export interface GuardOptions {
  /** Timeout for a tool by name, in ms (<= 0 disables it). */
  timeoutMs: (toolName: string) => number;
  repeatLimit?: number;
  logger?: ToolLogger;
}

function sortJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortJson);
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      out[key] = sortJson((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

/** Canonical string of tool arguments (deep key sort), so key order never matters. */
export function canonicalArgs(input: unknown): string {
  try {
    return JSON.stringify(sortJson(input)) ?? 'null';
  } catch {
    return String(input);
  }
}

type LooseMessage = { role?: string; content?: unknown };
type LoosePart = { type?: string; toolName?: string; input?: unknown; args?: unknown };

/** Counts earlier calls to `toolName` with these exact arguments in `messages`. */
export function countPriorIdenticalCalls(
  messages: readonly unknown[] | undefined,
  toolName: string,
  input: unknown
): number {
  if (!messages) return 0;
  const key = canonicalArgs(input);
  let count = 0;
  for (const raw of messages) {
    const msg = raw as LooseMessage;
    if (msg?.role !== 'assistant' || !Array.isArray(msg.content)) continue;
    for (const p of msg.content as LoosePart[]) {
      if (p?.type !== 'tool-call' || p.toolName !== toolName) continue;
      if (canonicalArgs(p.input ?? p.args) === key) count++;
    }
  }
  return count;
}

export function repeatedCallNote(toolName: string, times: number) {
  return {
    error: 'repeated_tool_call',
    note:
      `You already called \`${toolName}\` with these exact arguments ${times} times in this turn and it was NOT run again. ` +
      'Repeating it will not produce anything new. Use the results you already have: change the arguments, try a different approach, or answer the user now (say what is missing if the information is incomplete).',
  };
}

export function timeoutResult(toolName: string, ms: number) {
  const secs = Math.round(ms / 100) / 10;
  return {
    error: 'tool_timeout',
    note: `The tool \`${toolName}\` did not finish within ${secs}s and was cancelled. Do not retry the same call; answer with what you have or try a simpler request.`,
  };
}

/** Tools that are not «work» on the plan (they never trigger the plan reminder). */
const PLAN_NEUTRAL = new Set(['todo_write', 'ask_user', 'suggest_mode', 'load_skill']);

/**
 * Live plan: when the last `todo_write` of this generation still has steps not
 * done, every work tool result carries a short reminder to update the plan.
 * Models otherwise write the plan at the start and tick everything at the end,
 * so the user saw «0 de 3» while work happened and «3 de 3» all at once.
 */
export function planReminder(messages: readonly unknown[] | undefined): string | null {
  if (!messages) return null;
  let last: unknown = undefined;
  for (const raw of messages) {
    const msg = raw as LooseMessage;
    if (msg?.role !== 'assistant' || !Array.isArray(msg.content)) continue;
    for (const p of msg.content as LoosePart[]) {
      if (p?.type === 'tool-call' && p.toolName === 'todo_write') last = p.input ?? p.args;
    }
  }
  const todos = (last as { todos?: Array<{ status?: string }> } | undefined)?.todos;
  if (!Array.isArray(todos) || !todos.some((t) => t?.status !== 'done')) return null;
  return 'Plan visible al usuario: en cuanto termines un paso, llama a `todo_write` marcándolo «done» y el siguiente «in_progress», antes de seguir. No lo dejes para el final.';
}

function withPlanReminder(result: unknown, note: string | null): unknown {
  if (!note || !result || typeof result !== 'object' || Array.isArray(result)) return result;
  return { ...(result as Record<string, unknown>), plan_reminder: note };
}

function isPromiseLike(v: unknown): v is PromiseLike<unknown> {
  return !!v && typeof (v as PromiseLike<unknown>).then === 'function';
}

type AnyExecute = (input: unknown, options: Record<string, unknown>) => unknown;

/** Wraps every executable tool of `tools` with the repeat guard and the timeout. */
export function guardToolSet(tools: ToolSet, opts: GuardOptions): ToolSet {
  const repeatLimit = opts.repeatLimit ?? DEFAULT_REPEAT_LIMIT;
  const out: ToolSet = {};
  for (const [name, def] of Object.entries(tools)) {
    const execute = (def as { execute?: AnyExecute }).execute;
    if (typeof execute !== 'function') {
      out[name] = def;
      continue;
    }
    const guarded: AnyExecute = (input, options) => {
      const prior = countPriorIdenticalCalls(
        options?.messages as unknown[] | undefined,
        name,
        input
      );
      if (repeatLimit > 0 && prior >= repeatLimit) {
        opts.logger?.warn({ tool: name, prior }, 'tools: repeated identical call short-circuited');
        return Promise.resolve(repeatedCallNote(name, prior));
      }

      const note = PLAN_NEUTRAL.has(name)
        ? null
        : planReminder(options?.messages as unknown[] | undefined);
      const remind = (r: unknown) => withPlanReminder(r, note);

      const ms = opts.timeoutMs(name);
      if (!(ms > 0)) {
        const r = execute(input, options);
        return isPromiseLike(r) ? Promise.resolve(r).then(remind) : remind(r);
      }

      const controller = new AbortController();
      const upstream = options?.abortSignal as AbortSignal | undefined;
      const onAbort = () => controller.abort(upstream?.reason);
      if (upstream?.aborted) controller.abort(upstream.reason);
      else upstream?.addEventListener('abort', onAbort, { once: true });

      let result: unknown;
      try {
        result = execute(input, { ...options, abortSignal: controller.signal });
      } catch (err) {
        upstream?.removeEventListener('abort', onAbort);
        throw err;
      }
      // Streaming tools (AsyncIterable) and sync values pass through untouched.
      if (!isPromiseLike(result)) {
        upstream?.removeEventListener('abort', onAbort);
        // Streaming tools (AsyncIterable) pass through untouched.
        return typeof (result as { [Symbol.asyncIterator]?: unknown })?.[Symbol.asyncIterator] ===
          'function'
          ? result
          : remind(result);
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise((resolve) => {
        timer = setTimeout(() => {
          opts.logger?.warn({ tool: name, timeoutMs: ms }, 'tools: call timed out');
          controller.abort(new Error('tool timeout'));
          resolve(timeoutResult(name, ms));
        }, ms);
      });
      return Promise.race([Promise.resolve(result).then(remind), timeout]).finally(() => {
        if (timer) clearTimeout(timer);
        upstream?.removeEventListener('abort', onAbort);
      });
    };
    out[name] = { ...def, execute: guarded } as unknown as ToolSet[string];
  }
  return out;
}

/** Reads `TOOL_TIMEOUT_MS` (falls back to the default on a missing/invalid value). */
export function envToolTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = Number(env.TOOL_TIMEOUT_MS);
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_TOOL_TIMEOUT_MS;
}
