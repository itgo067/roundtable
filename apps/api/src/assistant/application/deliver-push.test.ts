import { describe, expect, it, vi } from 'vitest';
import { createMemoryPushRepository } from '../testing/memory-push';
import { pushToUser, withPush, type PushSender } from './deliver-push';
import { pushPayload } from '../domain/push';

const sub = (n: number, userId = 'u1') => ({
  userId,
  endpoint: `https://push.example/${n}`,
  p256dh: `k${n}`,
  auth: `a${n}`,
  userAgent: null,
});

describe('web push delivery', () => {
  it('the payload is only a short title and the notification id', () => {
    const p = JSON.parse(pushPayload(`Llamar a Marta ${'x'.repeat(200)}`, 'n-1'));
    expect(Object.keys(p).sort()).toEqual(['id', 'title']);
    expect(p.id).toBe('n-1');
    expect(p.title.length).toBeLessThanOrEqual(80);
    expect(p.title.endsWith('…')).toBe(true);
  });

  it("sends to every browser of the user (never another user's)", async () => {
    const repo = createMemoryPushRepository();
    await repo.upsert(sub(1));
    await repo.upsert(sub(2));
    await repo.upsert(sub(3, 'u2'));
    const send = vi.fn<PushSender>().mockResolvedValue({ ok: true });
    const res = await pushToUser(
      { userId: 'u1', title: 'Pastilla', notificationId: 'n-1' },
      {
        subscriptions: repo,
        send,
      }
    );
    expect(res).toEqual({ sent: 2, removed: 0, failed: 0 });
    expect(send.mock.calls.map((c) => c[0].endpoint)).toEqual([
      'https://push.example/1',
      'https://push.example/2',
    ]);
    expect(JSON.parse(send.mock.calls[0]![1])).toEqual({ title: 'Pastilla', id: 'n-1' });
  });

  it('forgets a browser that unsubscribed (404/410) and survives other errors', async () => {
    const repo = createMemoryPushRepository();
    await repo.upsert(sub(1));
    await repo.upsert(sub(2));
    const send = vi
      .fn<PushSender>()
      .mockResolvedValueOnce({ ok: false, gone: true, error: '410 Gone' })
      .mockRejectedValueOnce(new Error('network'));
    const res = await pushToUser(
      { userId: 'u1', title: 'x', notificationId: 'n' },
      {
        subscriptions: repo,
        send,
      }
    );
    expect(res).toEqual({ sent: 0, removed: 1, failed: 1 });
    expect((await repo.listForUser('u1')).map((r) => r.endpoint)).toEqual([
      'https://push.example/2',
    ]);
  });
});

describe('withPush (inbox first, then the browser)', () => {
  const input = { userId: 'u1', kind: 'reminder', title: 'Reminder', body: 'Pastilla' };

  it('pushes once, only when the inbox row was just created', async () => {
    const push = vi.fn().mockResolvedValue(undefined);
    const create = vi
      .fn()
      .mockResolvedValueOnce({ id: 'n-1', created: true })
      .mockResolvedValueOnce({ id: 'n-1', created: false });
    const notify = withPush(create, push, (i: typeof input) => i.body);
    expect(await notify(input)).toEqual({ id: 'n-1', created: true });
    await notify(input); // a racing tick: deduplicated, no second push
    expect(push).toHaveBeenCalledTimes(1);
    expect(push).toHaveBeenCalledWith({ userId: 'u1', title: 'Pastilla', notificationId: 'n-1' });
  });

  it('a push failure never fails the delivery; without push it is inbox-only', async () => {
    const create = vi.fn().mockResolvedValue({ id: 'n-2', created: true });
    const failing = withPush(create, vi.fn().mockRejectedValue(new Error('down')), () => 't');
    await expect(failing(input)).resolves.toEqual({ id: 'n-2', created: true });
    expect(withPush(create, null, () => 't')).toBe(create);
  });
});
