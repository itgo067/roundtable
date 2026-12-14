import { beforeEach, describe, expect, it, vi } from 'vitest';

const sendNotification = vi.hoisted(() => vi.fn());
vi.mock('web-push', () => ({ default: { sendNotification } }));

const { createWebPushSender, vapidConfig, vapidStatus } = await import('./push');

const KEYS = {
  VAPID_PUBLIC_KEY: 'BPub',
  VAPID_PRIVATE_KEY: 'priv',
  VAPID_SUBJECT: 'mailto:ops@example.com',
};
const sub = { id: 's', userId: 'u', endpoint: 'https://push.example/1', p256dh: 'k', auth: 'a' };

describe('Web Push configuration', () => {
  it('needs the three VAPID variables; without them it is inbox-only', () => {
    expect(vapidConfig(KEYS)).toEqual({
      publicKey: 'BPub',
      privateKey: 'priv',
      subject: 'mailto:ops@example.com',
    });
    expect(vapidConfig({})).toBeNull();
    expect(vapidConfig({ ...KEYS, VAPID_PRIVATE_KEY: ' ' })).toBeNull();
    // The subject must be a mailto: or https: URL (push services reject others).
    expect(vapidConfig({ ...KEYS, VAPID_SUBJECT: 'ops@example.com' })).toBeNull();
  });

  it('reports a half-done setup so the logs can say what is missing', () => {
    expect(vapidStatus(KEYS)).toBe('configured');
    expect(vapidStatus({})).toBe('off');
    expect(vapidStatus({ VAPID_PUBLIC_KEY: 'x' })).toBe('incomplete');
  });
});

describe('web-push sender', () => {
  beforeEach(() => sendNotification.mockReset());

  it('sends the payload with the VAPID details and a short TTL', async () => {
    sendNotification.mockResolvedValue({ statusCode: 201 });
    const send = createWebPushSender(vapidConfig(KEYS)!);
    expect(await send(sub, '{"title":"x","id":"n"}')).toEqual({ ok: true });
    expect(sendNotification).toHaveBeenCalledWith(
      { endpoint: sub.endpoint, keys: { p256dh: 'k', auth: 'a' } },
      '{"title":"x","id":"n"}',
      expect.objectContaining({
        vapidDetails: { subject: KEYS.VAPID_SUBJECT, publicKey: 'BPub', privateKey: 'priv' },
        TTL: expect.any(Number),
      })
    );
  });

  it('a 404 / 410 means the browser unsubscribed; other errors are failures', async () => {
    const send = createWebPushSender(vapidConfig(KEYS)!);
    sendNotification.mockRejectedValueOnce(Object.assign(new Error('Gone'), { statusCode: 410 }));
    expect(await send(sub, '{}')).toMatchObject({ ok: false, gone: true });
    sendNotification.mockRejectedValueOnce(Object.assign(new Error('nf'), { statusCode: 404 }));
    expect(await send(sub, '{}')).toMatchObject({ ok: false, gone: true });
    sendNotification.mockRejectedValueOnce(Object.assign(new Error('busy'), { statusCode: 429 }));
    expect(await send(sub, '{}')).toMatchObject({ ok: false, gone: false });
  });
});
