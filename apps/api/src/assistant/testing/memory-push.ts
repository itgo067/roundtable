import type { PushSubscriptionRecord, PushSubscriptionsRepository } from '../domain/push';

/** In-memory `PushSubscriptionsRepository` for tests (one row per endpoint). */
export function createMemoryPushRepository(): PushSubscriptionsRepository & {
  rows: PushSubscriptionRecord[];
} {
  const rows: PushSubscriptionRecord[] = [];
  let seq = 0;
  return {
    rows,
    async upsert(input) {
      const row = rows.find((r) => r.endpoint === input.endpoint);
      if (row) Object.assign(row, { userId: input.userId, p256dh: input.p256dh, auth: input.auth });
      else
        rows.push({
          id: `push-${++seq}`,
          userId: input.userId,
          endpoint: input.endpoint,
          p256dh: input.p256dh,
          auth: input.auth,
        });
    },
    async listForUser(userId) {
      return rows.filter((r) => r.userId === userId).map((r) => ({ ...r }));
    },
    async remove(userId, endpoint) {
      const i = rows.findIndex((r) => r.endpoint === endpoint && r.userId === userId);
      if (i < 0) return false;
      rows.splice(i, 1);
      return true;
    },
  };
}
