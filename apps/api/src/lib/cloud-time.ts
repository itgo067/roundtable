import type { PrismaClient } from '@chat/db';
import { prisma as defaultPrisma } from './db';
import { monthlyLimitMs } from '../imagine/config';

/**
 * The cloud-browser time meter: cloud-browser runs (`BrowserRun.durationMs`)
 * this month, against `IMAGINE_MONTHLY_MINUTES` (a legacy name kept so
 * existing instances keep their limit; unset = no limit, desktop and
 * self-host). Limits are checked BEFORE a run starts, never in the middle.
 *
 * Imagine does NOT count (2026-11-11): static apps use no compute (built and
 * served from storage), so they are free and unlimited; server code (v2)
 * runs on the user's own computer, bounded by its plan's resources, never by
 * minutes (docs/imagine.md, docs/computer.md).
 */

export function monthStart(now = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

/** Cloud-browser time this user used since the first of the month (UTC), in ms. */
export async function cloudTimeUsedMs(
  userId: string,
  prisma: PrismaClient = defaultPrisma
): Promise<number> {
  const browser = await prisma.browserRun.aggregate({
    where: { userId, createdAt: { gte: monthStart() } },
    _sum: { durationMs: true },
  });
  return browser._sum.durationMs ?? 0;
}

/** Monthly limit in ms, or null when this instance has none. */
export function cloudTimeLimitMs(env: NodeJS.ProcessEnv = process.env): number | null {
  return monthlyLimitMs(env);
}
