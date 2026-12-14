import dotenv from 'dotenv';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

// Same .env lookup as the API entrypoint (cwd, then the monorepo root).
for (const candidate of [resolve(process.cwd(), '.env'), resolve(process.cwd(), '../../.env')]) {
  if (existsSync(candidate)) {
    dotenv.config({ path: candidate });
    break;
  }
}

import { validateEnv } from './config/env';
import { prisma } from './lib/db';
import { logger } from './lib/logger';
import { initCapabilityRegistry, startCapabilityRegistryRefresh } from './services/model-registry';
import { deliverDueReminders } from './assistant/application/deliver-due-reminders';
import { runDailyBriefings } from './assistant/application/daily-briefing';
import { deliverEventAlerts } from './assistant/application/deliver-event-alerts';
import { redisUrl } from './assistant/infrastructure/config';
import {
  briefingDeps,
  eventAlertDeps,
  reminderDeliveryDeps,
} from './assistant/infrastructure/worker-deps';
import { startTickWorkers } from './assistant/infrastructure/queues';
import { vapidStatus } from './assistant/infrastructure/push';

/**
 * Worker process (`node dist/worker.js`, compose service `worker`).
 *
 * BullMQ consumers on Redis:
 *   - reminders: due items → in-app notifications (every 15s by default):
 *     reminders (one-off, recurring, snoozed) and agenda event alerts
 *   - briefing:  opt-in daily briefing → conversation + notification (every 5m)
 *
 * Every new inbox notification also goes to the user's browsers (Web Push)
 * when VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY / VAPID_SUBJECT are set; without
 * them delivery is inbox-only.
 *
 * Requires REDIS_URL and the same DATABASE_URL / ENCRYPTION_* as the API (the
 * briefing decrypts the user's own provider key to call their model).
 * See docs/worker.md.
 */
async function main(): Promise<void> {
  validateEnv();
  const url = redisUrl();
  if (!url) {
    logger.error('worker: REDIS_URL is not set; nothing to do (see docs/worker.md)');
    process.exit(1);
  }

  // The briefing routes through the capability registry like a chat turn.
  // Degraded (DB-cached capabilities) is fine for reminders; don't die on it.
  await initCapabilityRegistry().catch((err: unknown) => {
    logger.error({ err }, 'worker: capability registry init failed; continuing degraded');
  });
  const stopRefresh = startCapabilityRegistryRefresh();

  const workers = await startTickWorkers({
    redisUrl: url,
    logger,
    // Due items: reminders (recurring, snoozed) and agenda event alerts.
    onRemindersTick: async () => ({
      reminders: await deliverDueReminders({}, reminderDeliveryDeps(prisma)),
      events: await deliverEventAlerts({}, eventAlertDeps(prisma)),
    }),
    onBriefingTick: () => runDailyBriefings({}, briefingDeps(prisma, logger)),
  });
  const push = vapidStatus();
  if (push === 'incomplete')
    logger.warn(
      'worker: VAPID_* is incomplete (need VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and a mailto:/https: VAPID_SUBJECT); browser notifications are off'
    );
  logger.info({ push }, 'worker: ready (reminders, event alerts, briefing)');

  const shutdown = async (signal: string) => {
    logger.info({ signal }, 'worker: shutting down');
    setTimeout(() => process.exit(1), 10_000).unref();
    stopRefresh();
    await workers.close();
    await prisma.$disconnect();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((err: unknown) => {
  logger.error({ err }, 'worker: fatal');
  process.exit(1);
});
