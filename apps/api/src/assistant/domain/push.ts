/**
 * Browser notifications (Web Push) for the native assistant, phase 2.
 *
 * The in-app inbox (`Notification`) stays the source of truth: a push is an
 * extra signal, sent only when the inbox row was just created (so two racing
 * worker ticks never push twice) and only to the user's own browsers. The
 * payload is deliberately tiny: a short title and the notification id; the
 * detail is read from the inbox when the user opens it.
 */

export const PUSH_TITLE_MAX = 80;

export interface PushSubscriptionRecord {
  id: string;
  userId: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}

export interface PushSubscriptionsRepository {
  /** Saves (or moves to this user) the browser's subscription; one row per endpoint. */
  upsert(input: {
    userId: string;
    endpoint: string;
    p256dh: string;
    auth: string;
    userAgent: string | null;
  }): Promise<void>;
  listForUser(userId: string): Promise<PushSubscriptionRecord[]>;
  /** False when the endpoint is not the user's. */
  remove(userId: string, endpoint: string): Promise<boolean>;
}

/** What the service worker receives: `{ title, id }`, nothing else. */
export function pushPayload(title: string, notificationId: string): string {
  const flat = title.replace(/\s+/g, ' ').trim();
  const short = flat.length > PUSH_TITLE_MAX ? `${flat.slice(0, PUSH_TITLE_MAX - 1)}…` : flat;
  return JSON.stringify({ title: short, id: notificationId });
}

/**
 * Push services the browsers use (Chrome / Edge / Brave via FCM, Firefox via
 * Mozilla autopush, Safari via Apple, legacy Edge via WNS). The worker POSTs
 * to the endpoint a browser hands us, so only these hosts are accepted: an
 * arbitrary URL would let a user make the server call internal addresses.
 */
export const PUSH_SERVICE_HOSTS = [
  'fcm.googleapis.com',
  'android.googleapis.com',
  'updates.push.services.mozilla.com',
  'push.services.mozilla.com',
  'push.apple.com',
  'notify.windows.com',
] as const;

export function isAllowedPushEndpoint(endpoint: string): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return false;
  const host = url.hostname.toLowerCase();
  return PUSH_SERVICE_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
}
