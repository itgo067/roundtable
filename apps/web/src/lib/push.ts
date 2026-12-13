/**
 * Browser notifications (Web Push) for reminders, event alerts and the daily
 * briefing. The service worker (`public/sw.js`) only shows notifications and
 * routes clicks; it caches nothing. The server's VAPID public key comes from
 * `GET /assistant/push`; the subscription is saved per browser. Turning it on
 * is always the user's choice (Ajustes → Preferencias), never automatic.
 */

export type EnableOutcome = 'on' | 'denied';

/** True when this browser can receive Web Push. */
export function pushSupported(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    'serviceWorker' in navigator &&
    typeof window !== 'undefined' &&
    'PushManager' in window &&
    'Notification' in window
  );
}

/** VAPID public key (base64url) → the bytes `pushManager.subscribe` expects. */
export function urlBase64ToUint8Array(base64: string): Uint8Array<ArrayBuffer> {
  const padded = `${base64}${'='.repeat((4 - (base64.length % 4)) % 4)}`
    .replace(/-/g, '+')
    .replace(/_/g, '/');
  const raw = atob(padded);
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

/** This browser's current subscription, if notifications are on here. */
export async function currentPushSubscription(): Promise<PushSubscription | null> {
  if (!pushSupported()) return null;
  const reg = await navigator.serviceWorker.getRegistration('/');
  return (await reg?.pushManager.getSubscription()) ?? null;
}

/**
 * Asks for permission, registers the service worker, subscribes with the
 * server's key and saves the subscription. `denied` when the user (or the
 * browser) refused: nothing is subscribed.
 */
export async function enablePush(
  publicKey: string,
  save: (sub: PushSubscriptionJSON) => Promise<unknown>
): Promise<EnableOutcome> {
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') return 'denied';
  await navigator.serviceWorker.register('/sw.js', { scope: '/' });
  const reg = await navigator.serviceWorker.ready;
  const sub =
    (await reg.pushManager.getSubscription()) ??
    (await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(publicKey),
    }));
  await save(sub.toJSON());
  return 'on';
}

/** Unsubscribes this browser and forgets it on the server. */
export async function disablePush(remove: (endpoint: string) => Promise<unknown>): Promise<void> {
  const sub = await currentPushSubscription();
  if (!sub) return;
  const endpoint = sub.endpoint;
  await sub.unsubscribe();
  await remove(endpoint);
}

/**
 * Calls `open(notificationId)` when the user clicks a notification while a
 * tab is open (the service worker focuses it and posts the id). Returns an
 * unsubscribe function.
 */
export function onNotificationOpen(open: (id: string) => void): () => void {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return () => {};
  const listener = (e: MessageEvent) => {
    const data = e.data as { type?: unknown; id?: unknown } | null;
    if (data?.type === 'r8e:notification-open' && typeof data.id === 'string') open(data.id);
  };
  navigator.serviceWorker.addEventListener('message', listener);
  return () => navigator.serviceWorker.removeEventListener('message', listener);
}
