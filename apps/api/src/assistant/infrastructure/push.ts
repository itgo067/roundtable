import webpush from 'web-push';
import type { PrismaClient } from '@chat/db';
import { pushToUser, type PushInput, type PushSender } from '../application/deliver-push';
import { createPrismaPushRepository } from './prisma-push';

/**
 * Web Push with the instance's own VAPID keys (no third-party service): the
 * worker encrypts the payload (aes128gcm, RFC 8291) and posts it to the push
 * service the browser chose, through the `web-push` library (MPL-2.0, see
 * THIRD_PARTY_NOTICES.md). Optional: without `VAPID_PUBLIC_KEY`,
 * `VAPID_PRIVATE_KEY` and `VAPID_SUBJECT` everything stays inbox-only.
 * Generate the keys once with `npx web-push generate-vapid-keys`.
 */

export interface VapidConfig {
  publicKey: string;
  privateKey: string;
  subject: string;
}

type Env = Record<string, string | undefined>;

const read = (env: Env, key: string) => env[key]?.trim() || undefined;

/** The VAPID keys, or null when push is not (fully) configured. */
export function vapidConfig(env: Env = process.env): VapidConfig | null {
  const publicKey = read(env, 'VAPID_PUBLIC_KEY');
  const privateKey = read(env, 'VAPID_PRIVATE_KEY');
  const subject = read(env, 'VAPID_SUBJECT');
  if (!publicKey || !privateKey || !subject) return null;
  if (!/^(mailto:|https:\/\/)/.test(subject)) return null;
  return { publicKey, privateKey, subject };
}

/** `configured`, `off` (none set) or `incomplete` (some set, or a bad subject). */
export function vapidStatus(env: Env = process.env): 'configured' | 'off' | 'incomplete' {
  if (vapidConfig(env)) return 'configured';
  const any = ['VAPID_PUBLIC_KEY', 'VAPID_PRIVATE_KEY', 'VAPID_SUBJECT'].some((k) => read(env, k));
  return any ? 'incomplete' : 'off';
}

/** How long a push service keeps an undelivered message (a reminder is stale after that). */
export const PUSH_TTL_SECONDS = 6 * 60 * 60;

export function createWebPushSender(config: VapidConfig): PushSender {
  return async (sub, payload) => {
    try {
      await webpush.sendNotification(
        { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
        payload,
        {
          vapidDetails: {
            subject: config.subject,
            publicKey: config.publicKey,
            privateKey: config.privateKey,
          },
          TTL: PUSH_TTL_SECONDS,
          urgency: 'high',
        }
      );
      return { ok: true };
    } catch (err) {
      const status = (err as { statusCode?: unknown }).statusCode;
      return {
        ok: false,
        gone: status === 404 || status === 410,
        error:
          `${typeof status === 'number' ? `${status} ` : ''}${String((err as Error).message ?? err)}`.slice(
            0,
            300
          ),
      };
    }
  };
}

/** The worker's push channel, or null (inbox only) without VAPID keys. */
export function createPushChannel(
  prisma: Pick<PrismaClient, 'pushSubscription'>,
  config: VapidConfig | null = vapidConfig()
): ((input: PushInput) => Promise<unknown>) | null {
  if (!config) return null;
  const deps = {
    subscriptions: createPrismaPushRepository(prisma),
    send: createWebPushSender(config),
  };
  return (input) => pushToUser(input, deps);
}
