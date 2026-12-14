import { prisma } from '../db';
import type { ComputerResources } from './config';

/**
 * Awake hours of the cloud computer (docs/computer.md, «Hours»).
 *
 * Every wake opens a `ComputerSession`; sleep, a wipe or a delete closes it.
 * The awake seconds of a month are the overlap of the user's sessions with
 * that calendar month in UTC (a session across midnight of the 1st counts in
 * both months, split exactly). Crashes: the minute watcher (service.ts)
 * reconciles with the provider: an open session whose computer is no longer
 * running is closed at `lastSeenAt` (the last minute the API saw it awake: we
 * never bill time we did not see), and a running computer without an open
 * session gets one. A session still open counts up to now.
 *
 * The monthly cap is COMPUTER_POOL_MONTHLY_HOURS (optional; empty = no cap),
 * a safety limit the instance admin sets. Hours are never sold.
 */

export interface MonthWindow {
  /** YYYY-MM (UTC). */
  period: string;
  start: Date;
  /** Exclusive: the first instant of next month, when the hours reset. */
  end: Date;
}

export function monthWindow(now: Date = new Date()): MonthWindow {
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth();
  return {
    period: `${y}-${String(m + 1).padStart(2, '0')}`,
    start: new Date(Date.UTC(y, m, 1)),
    end: new Date(Date.UTC(y, m + 1, 1)),
  };
}

export interface SessionSpan {
  startedAt: Date;
  endedAt: Date | null;
}

/** Seconds of the sessions inside [start, end); open sessions count up to `now`. */
export function overlapSeconds(
  sessions: readonly SessionSpan[],
  start: Date,
  end: Date,
  now: Date = new Date()
): number {
  let ms = 0;
  for (const s of sessions) {
    const from = Math.max(s.startedAt.getTime(), start.getTime());
    const to = Math.min((s.endedAt ?? now).getTime(), end.getTime(), now.getTime());
    if (to > from) ms += to - from;
  }
  return Math.floor(ms / 1000);
}

export interface ComputerHours {
  period: string;
  usedSeconds: number;
  /** The admin's monthly cap, in seconds; null = no cap. */
  limitSeconds: number | null;
  planHours: number | null;
  /** When the month's hours reset (first instant of next month, UTC). */
  resetsAt: string;
  exhausted: boolean;
}

export async function usedSecondsThisMonth(userId: string, now = new Date()): Promise<number> {
  const w = monthWindow(now);
  const sessions = await prisma.computerSession.findMany({
    where: {
      userId,
      startedAt: { lt: w.end },
      OR: [{ endedAt: null }, { endedAt: { gt: w.start } }],
    },
    select: { startedAt: true, endedAt: true },
  });
  return overlapSeconds(sessions, w.start, w.end, now);
}

/** This month's hours of a user under these resources. */
export async function computerHours(
  userId: string,
  resources: Pick<ComputerResources, 'monthlyHours'>,
  now = new Date()
): Promise<ComputerHours> {
  const w = monthWindow(now);
  const usedSeconds = await usedSecondsThisMonth(userId, now);
  const limitSeconds = resources.monthlyHours === null ? null : resources.monthlyHours * 3600;
  return {
    period: w.period,
    usedSeconds,
    limitSeconds,
    planHours: resources.monthlyHours,
    resetsAt: w.end.toISOString(),
    exhausted: limitSeconds !== null && usedSeconds >= limitSeconds,
  };
}

/** Opens an awake period unless one is already open (one per user). */
export async function openSession(
  userId: string,
  resources: Pick<ComputerResources, 'id' | 'persistent'>,
  provider: string,
  now = new Date()
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`computer-session:${userId}`}, 0))`;
    const open = await tx.computerSession.findFirst({
      where: { userId, endedAt: null },
      select: { id: true },
    });
    if (open) {
      await tx.computerSession.update({ where: { id: open.id }, data: { lastSeenAt: now } });
      return;
    }
    await tx.computerSession.create({
      data: {
        userId,
        planId: resources.id,
        provider,
        persistent: resources.persistent,
        startedAt: now,
        lastSeenAt: now,
      },
    });
  });
}

/** Closes the user's open awake period(s) at `at`. */
export async function closeSessions(
  userId: string,
  reason: string,
  at = new Date()
): Promise<number> {
  const r = await prisma.computerSession.updateMany({
    where: { userId, endedAt: null },
    data: { endedAt: at, lastSeenAt: at, endReason: reason },
  });
  return r.count;
}

/**
 * Reconciles open sessions with what the provider runs: running computers
 * are marked seen now (and get a session when they have none); sessions of
 * computers that are not running are closed at their `lastSeenAt`.
 * Returns the users whose computer is running.
 */
export async function reconcileSessions(
  listed: ReadonlyArray<{ userId: string | null; state: string; planId: string | null }>,
  provider: string,
  now = new Date()
): Promise<string[]> {
  const running = new Map<string, string | null>();
  for (const c of listed) if (c.userId && c.state === 'running') running.set(c.userId, c.planId);
  const open = await prisma.computerSession.findMany({
    where: { endedAt: null },
    select: { id: true, userId: true, lastSeenAt: true },
  });
  const withSession = new Set<string>();
  for (const s of open) {
    if (running.has(s.userId)) {
      withSession.add(s.userId);
      await prisma.computerSession.update({ where: { id: s.id }, data: { lastSeenAt: now } });
    } else {
      await prisma.computerSession.update({
        where: { id: s.id },
        data: { endedAt: s.lastSeenAt, endReason: 'reconciled' },
      });
    }
  }
  for (const [userId, planId] of running) {
    if (withSession.has(userId)) continue;
    // Awake without a session (a crash between the wake and its record).
    await prisma.computerSession.create({
      data: { userId, planId, provider, startedAt: now, lastSeenAt: now },
    });
  }
  return [...running.keys()];
}

/** Closes the user's open sessions at their `lastSeenAt` (found not running). */
export async function closeStaleSessions(userId: string): Promise<number> {
  const open = await prisma.computerSession.findMany({
    where: { userId, endedAt: null },
    select: { id: true, lastSeenAt: true },
  });
  for (const s of open) {
    await prisma.computerSession.update({
      where: { id: s.id },
      data: { endedAt: s.lastSeenAt, endReason: 'reconciled' },
    });
  }
  return open.length;
}
