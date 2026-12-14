import type { PrismaClient } from '@chat/db';

/**
 * Bookkeeping of cloud-browser runs (docs/browser-agent.md, «Limits»):
 *
 * - `concurrentPerUser` runs at a time per user (default 1: a second mesa waits);
 * - at most `runsPerHour` new runs per user per rolling hour;
 * - every run is a `BrowserRun` row whose `durationMs` feeds the shared
 *   cloud-time meter (lib/cloud-time.ts).
 *
 * In-memory like the approvals and the StreamHub: single API process.
 */

/** userId → the runs it has open (runId → conversationId). */
const active = new Map<string, Map<string, string | null>>();
const starts = new Map<string, number[]>();
const HOUR = 60 * 60 * 1000;

export type StartVerdict = 'ok' | 'busy' | 'rate_limited';

export function canStartRun(
  userId: string,
  limits: { runsPerHour: number; concurrentPerUser: number },
  now = Date.now()
): StartVerdict {
  if ((active.get(userId)?.size ?? 0) >= limits.concurrentPerUser) return 'busy';
  const runsPerHour = limits.runsPerHour;
  const recent = (starts.get(userId) ?? []).filter((t) => now - t < HOUR);
  starts.set(userId, recent);
  return recent.length >= runsPerHour ? 'rate_limited' : 'ok';
}

export function markRunStarted(
  userId: string,
  runId: string,
  conversationId: string | null,
  now = Date.now()
): void {
  const mine = active.get(userId) ?? new Map<string, string | null>();
  mine.set(runId, conversationId);
  active.set(userId, mine);
  starts.set(userId, [...(starts.get(userId) ?? []), now]);
}

export function markRunEnded(userId: string, runId: string): void {
  const mine = active.get(userId);
  mine?.delete(runId);
  if (mine && mine.size === 0) active.delete(userId);
}

/** Cloud-browser runs open right now (all users), for the operator's live counters. */
export function activeBrowserRunCount(): number {
  let n = 0;
  for (const runs of active.values()) n += runs.size;
  return n;
}

/** Test helper. */
export function resetBrowserRuns(): void {
  active.clear();
  starts.clear();
}

export type BrowserRunStatus = 'running' | 'done' | 'failed' | 'stopped';

export async function createRunRow(
  prisma: PrismaClient,
  input: { userId: string; conversationId?: string | null }
): Promise<string> {
  const row = await prisma.browserRun.create({
    data: { userId: input.userId, conversationId: input.conversationId ?? null, status: 'running' },
    select: { id: true },
  });
  return row.id;
}

export async function finishRunRow(
  prisma: PrismaClient,
  id: string,
  input: { status: BrowserRunStatus; steps: number; durationMs: number }
): Promise<void> {
  await prisma.browserRun.update({
    where: { id },
    data: {
      status: input.status,
      steps: input.steps,
      durationMs: meteredMs(input.durationMs),
      endedAt: new Date(),
    },
  });
}

/** Cloud time is metered in whole minutes: every started minute counts. */
export function meteredMs(durationMs: number): number {
  const ms = Math.max(0, Math.round(durationMs));
  return ms === 0 ? 0 : Math.ceil(ms / 60_000) * 60_000;
}

/**
 * Daily orphan sweep: a run row still `running` an hour past the session
 * ceiling (`maxRunMs`, BROWSER_RUN_CEILING_HOURS; default 6 h) belongs to an
 * API process that died mid-run (the service already killed the browser at
 * its own TTL). It is closed as `failed` with no time billed: we never bill
 * what we could not measure. Returns how many were closed.
 */
export async function reapOrphanBrowserRuns(
  prisma: PrismaClient,
  now = new Date(),
  maxRunMs = 6 * 60 * 60_000
): Promise<number> {
  const { count } = await prisma.browserRun.updateMany({
    where: {
      status: 'running',
      createdAt: { lt: new Date(now.getTime() - maxRunMs - 60 * 60_000) },
    },
    data: { status: 'failed', endedAt: now },
  });
  return count;
}
