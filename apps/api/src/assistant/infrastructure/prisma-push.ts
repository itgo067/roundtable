import type { PrismaClient } from '@chat/db';
import type { PushSubscriptionsRepository } from '../domain/push';

/**
 * Prisma adapter for browser push subscriptions. The endpoint is unique (one
 * browser): subscribing again from the same browser, even as another user,
 * moves the row to whoever subscribed last. Reads and deletes are scoped by
 * `userId`.
 */
export function createPrismaPushRepository(
  prisma: Pick<PrismaClient, 'pushSubscription'>
): PushSubscriptionsRepository {
  return {
    async upsert(input) {
      const data = {
        userId: input.userId,
        p256dh: input.p256dh,
        auth: input.auth,
        userAgent: input.userAgent?.slice(0, 300) ?? null,
      };
      await prisma.pushSubscription.upsert({
        where: { endpoint: input.endpoint },
        create: { endpoint: input.endpoint, ...data },
        update: data,
      });
    },

    async listForUser(userId) {
      return prisma.pushSubscription.findMany({
        where: { userId },
        orderBy: { createdAt: 'asc' },
        take: 20,
        select: { id: true, userId: true, endpoint: true, p256dh: true, auth: true },
      });
    },

    async remove(userId, endpoint) {
      const res = await prisma.pushSubscription.deleteMany({ where: { userId, endpoint } });
      return res.count > 0;
    },
  };
}
