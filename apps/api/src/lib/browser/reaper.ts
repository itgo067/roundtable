import type { PrismaClient } from '@chat/db';
import type { ToolLogger } from '../../tools/types';
import { getBrowserAgentConfig, isBrowserAgentEnabled } from './config';
import { reapOrphanBrowserRuns } from './runs';

const DAY = 24 * 60 * 60 * 1000;

/**
 * Runs the orphan sweep once at startup and then daily, only when the browser
 * agent is enabled. The browser service has its own per-minute reaper for live
 * sessions; this one closes the API's run rows that a crash left `running`.
 */
export function startBrowserRunReaper(prisma: PrismaClient, logger: ToolLogger): void {
  if (!isBrowserAgentEnabled()) return;
  const sweep = () =>
    reapOrphanBrowserRuns(prisma, new Date(), getBrowserAgentConfig()?.runCeilingMs)
      .then((count) => {
        if (count) logger.warn({ count }, 'browser: closed orphaned runs');
      })
      .catch((err) => logger.error({ err: String(err) }, 'browser: orphan sweep failed'));
  void sweep();
  setInterval(() => void sweep(), DAY).unref();
}
