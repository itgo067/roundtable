import { describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@chat/db';
import {
  createPrismaNotificationsRepository,
  createPrismaTasksRepository,
} from './prisma-repositories';

describe('prisma notifications repository', () => {
  it('returns the existing row on a dedupe-key conflict instead of duplicating', async () => {
    const prisma = {
      notification: {
        create: vi.fn().mockRejectedValue(Object.assign(new Error('unique'), { code: 'P2002' })),
        findFirst: vi.fn().mockResolvedValue({ id: 'existing' }),
      },
    };
    const repo = createPrismaNotificationsRepository(prisma as unknown as PrismaClient);
    const res = await repo.create({
      userId: 'u1',
      kind: 'reminder',
      title: 'Reminder',
      body: 'x',
      dedupeKey: 'reminder:r1',
    });
    expect(res).toEqual({ id: 'existing', created: false });
    expect(prisma.notification.findFirst).toHaveBeenCalledWith({
      where: { dedupeKey: 'reminder:r1', userId: 'u1' },
      select: { id: true },
    });
  });

  it('rethrows other errors', async () => {
    const prisma = { notification: { create: vi.fn().mockRejectedValue(new Error('down')) } };
    const repo = createPrismaNotificationsRepository(prisma as unknown as PrismaClient);
    await expect(
      repo.create({ userId: 'u1', kind: 'system', title: 't', body: 'b', dedupeKey: 'k' })
    ).rejects.toThrow('down');
  });
});

describe('prisma tasks repository', () => {
  it('scopes every mutation by userId', async () => {
    const prisma = {
      reminder: {
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
        findFirst: vi.fn().mockResolvedValue(null),
      },
      note: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
    };
    const repo = createPrismaTasksRepository(prisma as unknown as PrismaClient);
    expect(await repo.cancelReminder('u1', 'r9')).toEqual({ outcome: 'not_found' });
    expect(prisma.reminder.updateMany).toHaveBeenCalledWith({
      where: { id: 'r9', userId: 'u1', status: 'pending' },
      data: { status: 'cancelled' },
    });
    expect(prisma.reminder.findFirst).toHaveBeenCalledWith({
      where: { id: 'r9', userId: 'u1' },
      select: { status: true },
    });
    expect(await repo.deleteNote('u1', 'n9')).toBe(false);
    expect(prisma.note.deleteMany).toHaveBeenCalledWith({ where: { id: 'n9', userId: 'u1' } });
  });
});
