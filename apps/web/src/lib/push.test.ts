import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  disablePush,
  enablePush,
  onNotificationOpen,
  pushSupported,
  urlBase64ToUint8Array,
} from './push';

const sub = {
  endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
  unsubscribe: vi.fn().mockResolvedValue(true),
  toJSON: () => ({
    endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
    keys: { p256dh: 'k', auth: 'a' },
  }),
};

function install(permission: NotificationPermission, existing: typeof sub | null = null) {
  const pushManager = {
    getSubscription: vi.fn().mockResolvedValue(existing),
    subscribe: vi.fn().mockResolvedValue(sub),
  };
  const reg = { pushManager };
  const listeners: Array<(e: MessageEvent) => void> = [];
  const serviceWorker = {
    register: vi.fn().mockResolvedValue(reg),
    getRegistration: vi.fn().mockResolvedValue(existing ? reg : undefined),
    ready: Promise.resolve(reg),
    addEventListener: (_: string, l: (e: MessageEvent) => void) => listeners.push(l),
    removeEventListener: vi.fn(),
  };
  Object.defineProperty(navigator, 'serviceWorker', { value: serviceWorker, configurable: true });
  vi.stubGlobal('PushManager', function PushManager() {});
  vi.stubGlobal('Notification', { requestPermission: vi.fn().mockResolvedValue(permission) });
  return { pushManager, serviceWorker, listeners };
}

beforeEach(() => sub.unsubscribe.mockClear());
afterEach(() => {
  vi.unstubAllGlobals();
  // jsdom has no serviceWorker: remove what the test defined.
  delete (navigator as unknown as Record<string, unknown>).serviceWorker;
});

describe('browser notifications (Web Push)', () => {
  it('decodes the VAPID public key', () => {
    expect([...urlBase64ToUint8Array('AQID_-8')]).toEqual([1, 2, 3, 255, 239]);
  });

  it('is unsupported without service workers or the Push API', () => {
    expect(pushSupported()).toBe(false);
    install('granted');
    expect(pushSupported()).toBe(true);
  });

  it('turning on: asks permission, registers /sw.js, subscribes with the key and saves it', async () => {
    const { pushManager, serviceWorker } = install('granted');
    const save = vi.fn().mockResolvedValue(undefined);
    expect(await enablePush('AQID', save)).toBe('on');
    expect(serviceWorker.register).toHaveBeenCalledWith('/sw.js', { scope: '/' });
    expect(pushManager.subscribe).toHaveBeenCalledWith({
      userVisibleOnly: true,
      applicationServerKey: expect.any(Uint8Array),
    });
    expect(save).toHaveBeenCalledWith(sub.toJSON());
  });

  it('a denied permission subscribes nothing', async () => {
    const { pushManager } = install('denied');
    const save = vi.fn();
    expect(await enablePush('AQID', save)).toBe('denied');
    expect(pushManager.subscribe).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
  });

  it('turning off: unsubscribes this browser and tells the server', async () => {
    install('granted', sub);
    const remove = vi.fn().mockResolvedValue(undefined);
    await disablePush(remove);
    expect(sub.unsubscribe).toHaveBeenCalled();
    expect(remove).toHaveBeenCalledWith(sub.endpoint);
  });

  it('hands a click on a notification (from the worker) to the app', () => {
    const { listeners } = install('granted');
    const open = vi.fn();
    onNotificationOpen(open);
    listeners[0]!(
      new MessageEvent('message', { data: { type: 'r8e:notification-open', id: 'n1' } })
    );
    listeners[0]!(new MessageEvent('message', { data: { type: 'other' } }));
    expect(open).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith('n1');
  });
});
