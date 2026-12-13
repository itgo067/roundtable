/*
 * Roundtable service worker: browser notifications ONLY (Web Push).
 *
 * It has no `fetch` handler and never caches anything, so the app always
 * loads from the network exactly as it does without it. The push payload is
 * `{ title, id }` (a short title and the notification id); the detail is read
 * from the in-app inbox when the user opens it. A click focuses an open tab
 * (which routes itself) or opens /tasks?n=<id>, which marks the notice read
 * and shows its mesa or Pendientes → Hoy. See docs/worker.md.
 */
/* global self, URL */

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = {};
  }
  const title =
    typeof data.title === 'string' && data.title.trim() ? data.title.slice(0, 80) : 'Roundtable';
  const id = typeof data.id === 'string' ? data.id.slice(0, 100) : '';
  event.waitUntil(
    self.registration.showNotification(title, {
      tag: id || undefined,
      data: { id },
      icon: '/logo/symbol-color.svg',
      badge: '/logo/symbol-mono.svg',
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const id = (event.notification.data && event.notification.data.id) || '';
  const target = id ? `/tasks?n=${encodeURIComponent(id)}` : '/tasks';
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const open = windows.find((w) => new URL(w.url).origin === self.location.origin);
      if (open) {
        await open.focus();
        open.postMessage({ type: 'r8e:notification-open', id });
        return;
      }
      await self.clients.openWindow(target);
    })()
  );
});
