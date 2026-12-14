import type { ImagineEngine } from './engine';

/**
 * Imagine runs in flight (single process, like StreamHub): by conversation,
 * with their owner and run id. The routes use it for follow-ups, answers and
 * probe reports; the activity feed uses `pendingImagineQuestions` so a
 * question a live run is waiting on shows in the bell («Te necesita»).
 * Everything here is scoped by `userId`: one user never sees another's runs.
 */

export interface LiveRun {
  userId: string;
  runId: string;
  engine: ImagineEngine;
}

const running = new Map<string, LiveRun>();

export function registerRun(conversationId: string, run: LiveRun): void {
  running.set(conversationId, run);
}

export function unregisterRun(conversationId: string): void {
  running.delete(conversationId);
}

/** The live run of a conversation, only when it belongs to `userId`. */
export function liveRunOf(conversationId: string, userId: string): LiveRun | null {
  const run = running.get(conversationId);
  return run && run.userId === userId ? run : null;
}

/** The live run with this run id, only when it belongs to `userId`. */
export function liveRunById(
  runId: string,
  userId: string
): { conversationId: string; run: LiveRun } | null {
  for (const [conversationId, run] of running)
    if (run.runId === runId && run.userId === userId) return { conversationId, run };
  return null;
}

export function userHasLiveRun(userId: string): boolean {
  for (const r of running.values()) if (r.userId === userId) return true;
  return false;
}

/**
 * conversationId → the question text, for the user's live runs that are
 * paused on a question. Never includes other users' runs.
 */
export function pendingImagineQuestions(userId: string): ReadonlyMap<string, string> {
  const out = new Map<string, string>();
  for (const [conversationId, run] of running) {
    if (run.userId !== userId) continue;
    const q = run.engine.state.question;
    if (q && run.engine.asking) out.set(conversationId, q.text);
  }
  return out;
}

/** Test seam: the runs in flight. */
export function liveRuns(): ReadonlyMap<string, LiveRun> {
  return running;
}
