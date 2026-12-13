import { classifyProviderError, type ProviderFailure } from '@chat/providers';

/**
 * Retry before fallback (docs/imagine.md, «Fallos de proveedor»). A role's
 * call goes to its candidates in order. A failure is classified from its
 * structured fields (`classifyProviderError`, never the message text):
 *
 * - rate_limited / transient → retry the SAME model, at most 3 times, waiting
 *   what the provider asked (retry-after, capped) or an exponential backoff.
 *   The wait is not working time: the engine's `wait` pauses the clock.
 * - auth / quota / bad_request / unknown → the next candidate.
 * - aborted (or the run's signal) → stop.
 *
 * Idea credit: storytold/craft-anything (MIT OR Apache-2.0); independent
 * re-implementation, no code copied.
 */

export const RETRY = {
  /** Retries of the same model for a retryable failure. */
  maxRetries: 3,
  /** Longest single wait we honor (a longer retry-after moves on instead). */
  maxWaitMs: 30_000,
  baseDelayMs: 1_000,
} as const;

export interface AttemptLog {
  candidate: number;
  attempt: number;
  failure: ProviderFailure;
  waitMs: number | null;
}

export interface RetryOptions {
  signal: AbortSignal;
  /** Waits `ms` (abortable) without counting it as working time. */
  wait: (ms: number) => Promise<void>;
  /** Called on every failed attempt (for the scrubbed run log). */
  onFailure?: (log: AttemptLog) => void;
  maxRetries?: number;
  maxWaitMs?: number;
  baseDelayMs?: number;
}

export async function callWithRetry<C, T>(
  candidates: readonly C[],
  invoke: (candidate: C) => Promise<T>,
  opts: RetryOptions
): Promise<{ result: T; candidate: C; attempts: number }> {
  const maxRetries = opts.maxRetries ?? RETRY.maxRetries;
  const maxWait = opts.maxWaitMs ?? RETRY.maxWaitMs;
  const base = opts.baseDelayMs ?? RETRY.baseDelayMs;
  let lastErr: unknown = null;
  let attempts = 0;
  for (let ci = 0; ci < candidates.length; ci++) {
    const candidate = candidates[ci]!;
    for (let retry = 0; ; retry++) {
      if (opts.signal.aborted) throw lastErr ?? new DOMException('aborted', 'AbortError');
      attempts++;
      try {
        return { result: await invoke(candidate), candidate, attempts };
      } catch (err) {
        lastErr = err;
        if (opts.signal.aborted) throw err;
        const failure = classifyProviderError(err);
        if (failure.kind === 'aborted') throw err;
        const backoff = base * 2 ** retry;
        const asked = failure.retryAfterMs;
        const canRetry =
          failure.retryable && retry < maxRetries && (asked === undefined || asked <= maxWait);
        const waitMs = canRetry ? Math.min(asked ?? backoff, maxWait) : null;
        opts.onFailure?.({ candidate: ci, attempt: retry + 1, failure, waitMs });
        if (waitMs === null) break; // next candidate
        await opts.wait(waitMs);
      }
    }
  }
  throw lastErr ?? new Error('no model');
}
