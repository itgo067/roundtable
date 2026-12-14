import { Queue, Worker, type ConnectionOptions } from 'bullmq';
import type { ToolLogger } from '../../tools/types';
import {
  DEFAULT_BRIEFING_INTERVAL_MS,
  DEFAULT_REMINDERS_INTERVAL_MS,
  positiveIntEnv,
} from './config';

/**
 * BullMQ plumbing for the worker process. Each queue has one repeatable
 * "tick" job (a job scheduler, upserted idempotently on every boot); the tick
 * scans Postgres, which stays the source of truth. BullMQ gives us
 * at-most-one-concurrent tick per queue across worker replicas, retries with
 * backoff and bounded job history.
 */

export const REMINDERS_QUEUE = 'r8e-reminders';
export const BRIEFING_QUEUE = 'r8e-briefing';

export function connectionFromUrl(url: string): ConnectionOptions {
  // BullMQ workers need maxRetriesPerRequest: null (blocking commands).
  return { url, maxRetriesPerRequest: null } as ConnectionOptions;
}

const defaultJobOptions = {
  attempts: 3,
  backoff: { type: 'exponential' as const, delay: 5_000 },
  removeOnComplete: { count: 100 },
  removeOnFail: { count: 100 },
};

export interface TickWorkers {
  close(): Promise<void>;
}

export async function startTickWorkers(opts: {
  redisUrl: string;
  logger: ToolLogger;
  onRemindersTick: () => Promise<unknown>;
  onBriefingTick: () => Promise<unknown>;
}): Promise<TickWorkers> {
  const connection = connectionFromUrl(opts.redisUrl);
  const remindersQueue = new Queue(REMINDERS_QUEUE, { connection, defaultJobOptions });
  const briefingQueue = new Queue(BRIEFING_QUEUE, { connection, defaultJobOptions });

  await remindersQueue.upsertJobScheduler(
    'reminders-tick',
    { every: positiveIntEnv('WORKER_REMINDERS_INTERVAL_MS', DEFAULT_REMINDERS_INTERVAL_MS) },
    { name: 'tick' }
  );
  await briefingQueue.upsertJobScheduler(
    'briefing-tick',
    { every: positiveIntEnv('WORKER_BRIEFING_INTERVAL_MS', DEFAULT_BRIEFING_INTERVAL_MS) },
    { name: 'tick' }
  );

  const make = (queue: string, handler: () => Promise<unknown>) => {
    const worker = new Worker(
      queue,
      async (job) => {
        if (job.name !== 'tick') return { skipped: true };
        const result = await handler();
        opts.logger.info({ queue, result }, 'worker: tick done');
        return result;
      },
      { connection, concurrency: 1 }
    );
    worker.on('failed', (job, err) => {
      opts.logger.error({ queue, jobId: job?.id, err: String(err) }, 'worker: tick failed');
    });
    worker.on('error', (err) => {
      opts.logger.error({ queue, err: String(err) }, 'worker: connection error');
    });
    return worker;
  };

  const workers = [
    make(REMINDERS_QUEUE, opts.onRemindersTick),
    make(BRIEFING_QUEUE, opts.onBriefingTick),
  ];

  return {
    async close() {
      await Promise.all(workers.map((w) => w.close()));
      await remindersQueue.close();
      await briefingQueue.close();
    },
  };
}
