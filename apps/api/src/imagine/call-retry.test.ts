import { describe, expect, it, vi } from 'vitest';
import { callWithRetry } from './call-retry';
import { liveRuns, pendingImagineQuestions, registerRun, unregisterRun } from './live-runs';
import type { ImagineEngine } from './engine';

const err = (statusCode: number, headers: Record<string, string> = {}) =>
  Object.assign(new Error('prose'), { statusCode, responseHeaders: headers });

function harness(script: Record<string, Array<Error | string>>) {
  const calls: string[] = [];
  const waits: number[] = [];
  const failures: Array<{ kind: string; waitMs: number | null }> = [];
  const run = () =>
    callWithRetry(
      Object.keys(script),
      async (c) => {
        calls.push(c);
        const next = script[c]!.shift();
        if (next instanceof Error) throw next;
        return next ?? 'ok';
      },
      {
        signal: new AbortController().signal,
        wait: async (ms) => {
          waits.push(ms);
        },
        onFailure: ({ failure, waitMs }) => failures.push({ kind: failure.kind, waitMs }),
      }
    );
  return { run, calls, waits, failures };
}

describe('retry before fallback', () => {
  it('rate-limited: retries the same model honoring retry-after', async () => {
    const h = harness({ a: [err(429, { 'retry-after': '2' }), 'hola'], b: ['no'] });
    const r = await h.run();
    expect(r).toMatchObject({ result: 'hola', candidate: 'a', attempts: 2 });
    expect(h.calls).toEqual(['a', 'a']);
    expect(h.waits).toEqual([2000]);
  });

  it('transient: exponential backoff, at most 3 retries, then the next candidate', async () => {
    const h = harness({ a: [err(503), err(502), err(500), err(504)], b: ['b ok'] });
    const r = await h.run();
    expect(r.candidate).toBe('b');
    expect(h.calls).toEqual(['a', 'a', 'a', 'a', 'b']);
    expect(h.waits).toEqual([1000, 2000, 4000]);
    expect(h.failures.at(-1)).toEqual({ kind: 'transient', waitMs: null });
  });

  it('auth / quota / bad request: straight to the next candidate, no wait', async () => {
    const h = harness({ a: [err(401)], b: [err(402)], c: [err(400)], d: ['d ok'] });
    const r = await h.run();
    expect(r.candidate).toBe('d');
    expect(h.waits).toEqual([]);
    expect(h.failures.map((f) => f.kind)).toEqual(['auth', 'quota', 'bad_request']);
  });

  it('a retry-after longer than the cap moves on instead of waiting', async () => {
    const h = harness({ a: [err(429, { 'retry-after': '600' })], b: ['b'] });
    expect((await h.run()).candidate).toBe('b');
    expect(h.waits).toEqual([]);
  });

  it('throws the last error when every candidate fails; never retries an abort', async () => {
    const h = harness({ a: [err(401)], b: [err(403)] });
    await expect(h.run()).rejects.toMatchObject({ statusCode: 403 });
    const abort = new DOMException('aborted', 'AbortError');
    const g = harness({ a: [abort], b: ['b'] });
    await expect(g.run()).rejects.toBe(abort);
    expect(g.calls).toEqual(['a']);
  });
});

describe('live runs and the bell', () => {
  const fake = (question: string | null) =>
    ({
      state: { question: question ? { text: question } : null },
      asking: question !== null,
    }) as unknown as ImagineEngine;

  it('exposes only the user’s own runs that are waiting on a question', () => {
    registerRun('c-a1', { userId: 'a', runId: 'r1', engine: fake('¿Cómo se llama?') });
    registerRun('c-a2', { userId: 'a', runId: 'r2', engine: fake(null) });
    registerRun('c-b1', { userId: 'b', runId: 'r3', engine: fake('¿Secreto de B?') });
    try {
      expect([...pendingImagineQuestions('a')]).toEqual([['c-a1', '¿Cómo se llama?']]);
      expect([...pendingImagineQuestions('b')]).toEqual([['c-b1', '¿Secreto de B?']]);
      expect(pendingImagineQuestions('c').size).toBe(0);
    } finally {
      for (const id of ['c-a1', 'c-a2', 'c-b1']) unregisterRun(id);
    }
    expect(liveRuns().size).toBe(0);
  });

  it('does not count a stale question once the run stopped waiting', () => {
    const engine = fake('¿x?');
    (engine as unknown as { asking: boolean }).asking = false;
    registerRun('c1', { userId: 'a', runId: 'r', engine });
    expect(pendingImagineQuestions('a').size).toBe(0);
    unregisterRun('c1');
    vi.restoreAllMocks();
  });
});
