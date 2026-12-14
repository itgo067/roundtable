import type { PrismaClient } from '@chat/db';
import type { Logger } from 'pino';

/**
 * Data retention promised by the privacy policy (landing
 * /privacidad §7), for every instance:
 *
 *   - a deleted mesa (soft delete, `Conversation.deletedAt`) is erased for
 *     good after DELETED_CONVERSATION_DAYS (default 30), with its messages,
 *     plan, summary, deliverables and Imagine state (foreign keys cascade);
 *   - a finished computer awake period (`ComputerSession`) is erased after
 *     COMPUTER_SESSION_DAYS (default 400, ~13 months): the monthly hours cap
 *     only needs the current month.
 */
const DAY = 86_400_000;

function days(raw: string | undefined, fallback: number, min: number, max: number): number {
  const n = Number((raw ?? '').trim());
  return raw?.trim() && Number.isInteger(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

export function deletedConversationDays(env: NodeJS.ProcessEnv = process.env): number {
  return days(env.DELETED_CONVERSATION_DAYS, 30, 1, 365);
}

export function computerSessionDays(env: NodeJS.ProcessEnv = process.env): number {
  return days(env.COMPUTER_SESSION_DAYS, 400, 35, 3650);
}

export interface DataRetentionResult {
  conversationsErased: number;
  computerSessionsErased: number;
}

type RetentionDb = Pick<PrismaClient, 'conversation' | 'computerSession'>;

export async function runDataRetention(
  db: RetentionDb,
  now = new Date(),
  env: NodeJS.ProcessEnv = process.env
): Promise<DataRetentionResult> {
  const conversations = await db.conversation.deleteMany({
    where: { deletedAt: { lt: new Date(now.getTime() - deletedConversationDays(env) * DAY) } },
  });
  const sessions = await db.computerSession.deleteMany({
    where: { endedAt: { lt: new Date(now.getTime() - computerSessionDays(env) * DAY) } },
  });
  return { conversationsErased: conversations.count, computerSessionsErased: sessions.count };
}

/** Once a minute after boot, then every 6 hours. */
export function startDataRetention(db: RetentionDb, logger: Logger): void {
  const tick = () =>
    void runDataRetention(db)
      .then((r) => logger.info(r, 'data retention: done'))
      .catch((err: unknown) => logger.error({ err: String(err) }, 'data retention: failed'));
  setTimeout(tick, 60_000).unref();
  setInterval(tick, 6 * 3_600_000).unref();
}
