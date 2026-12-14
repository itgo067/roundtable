import {
  pushPayload,
  type PushSubscriptionRecord,
  type PushSubscriptionsRepository,
} from '../domain/push';

/**
 * Worker use case: send one inbox notification to the user's browsers as a
 * Web Push (see ../domain/push.ts). A browser that unsubscribed (the push
 * service answers 404 / 410) is forgotten; any other failure is counted and
 * swallowed: the inbox already has the notification.
 */

export type PushSendResult = { ok: true } | { ok: false; gone: boolean; error: string };

/** Sends an encrypted payload to one subscription (web-push in production). */
export type PushSender = (sub: PushSubscriptionRecord, payload: string) => Promise<PushSendResult>;

export interface PushDeps {
  subscriptions: Pick<PushSubscriptionsRepository, 'listForUser' | 'remove'>;
  send: PushSender;
}

export interface PushInput {
  userId: string;
  title: string;
  notificationId: string;
}

export async function pushToUser(
  input: PushInput,
  deps: PushDeps
): Promise<{ sent: number; removed: number; failed: number }> {
  const subs = await deps.subscriptions.listForUser(input.userId);
  const payload = pushPayload(input.title, input.notificationId);
  let sent = 0;
  let removed = 0;
  let failed = 0;
  for (const sub of subs) {
    try {
      const res = await deps.send(sub, payload);
      if (res.ok) sent += 1;
      else if (res.gone) {
        await deps.subscriptions.remove(input.userId, sub.endpoint);
        removed += 1;
      } else failed += 1;
    } catch {
      failed += 1;
    }
  }
  return { sent, removed, failed };
}

/**
 * Wraps an inbox writer so that a notification that was JUST created (not a
 * deduplicated repeat) also goes to the user's browsers. `titleOf` picks the
 * short push title (a reminder's text, an event's title...). Without a push
 * channel (no VAPID keys) the writer is returned unchanged: inbox only.
 */
export function withPush<I extends { userId: string }>(
  create: (input: I) => Promise<{ id: string; created: boolean }>,
  push: ((input: PushInput) => Promise<unknown>) | null,
  titleOf: (input: I) => string
): (input: I) => Promise<{ id: string; created: boolean }> {
  if (!push) return create;
  return async (input) => {
    const row = await create(input);
    if (row.created) {
      try {
        await push({ userId: input.userId, title: titleOf(input), notificationId: row.id });
      } catch {
        // The inbox already has it; the browser is a best-effort extra.
      }
    }
    return row;
  };
}
