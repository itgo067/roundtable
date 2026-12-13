import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

process.env.JWT_SECRET = 'test-jwt-secret-at-least-32-chars-long';
const authA = { Authorization: `Bearer ${jwt.sign({ userId: 'user-a' }, process.env.JWT_SECRET)}` };

// One shared table; each query must scope by userId to see only its rows.
const rows = vi.hoisted(() => [] as Array<{ userId: string; key: string }>);
const mockPrisma = vi.hoisted(() => ({
  suggestionDismissal: {
    upsert: vi.fn(async ({ create }: { create: { userId: string; key: string } }) => {
      if (!rows.some((r) => r.userId === create.userId && r.key === create.key)) rows.push(create);
      return create;
    }),
    deleteMany: vi.fn(
      async ({
        where,
      }: {
        where: { userId: string; key?: { in: string[] }; NOT?: { key: string } };
      }) => {
        for (let i = rows.length - 1; i >= 0; i--) {
          const r = rows[i]!;
          if (r.userId !== where.userId) continue;
          if (where.key && !where.key.in.includes(r.key)) continue;
          if (where.NOT && r.key === where.NOT.key) continue;
          rows.splice(i, 1);
        }
        return { count: 1 };
      }
    ),
    findMany: vi.fn(async ({ where }: { where: { userId: string } }) =>
      rows.filter((r) => r.userId === where.userId)
    ),
  },
  user: { findUnique: vi.fn(async () => ({ timezone: 'UTC' })) },
}));
vi.mock('../lib/db', () => ({ prisma: mockPrisma }));

const { default: homeRouter } = await import('./home');
const app = express();
app.use(express.json());
app.use('/home', homeRouter);

describe('home suggestion preferences', () => {
  beforeEach(() => {
    rows.length = 0;
    rows.push({ userId: 'user-b', key: 'followup:file:f1' });
  });

  it('persists a dismissal by stable key, and undo removes it', async () => {
    await request(app)
      .post('/home/suggestions/dismiss')
      .set(authA)
      .send({ key: 'followup:file:f1' })
      .expect(200);
    expect(rows).toContainEqual({ userId: 'user-a', key: 'followup:file:f1' });
    await request(app)
      .post('/home/suggestions/undismiss')
      .set(authA)
      .send({ key: 'followup:file:f1' })
      .expect(200);
    expect(rows.filter((r) => r.userId === 'user-a')).toEqual([]);
    // Another user's dismissal is untouched (isolation).
    expect(rows).toContainEqual({ userId: 'user-b', key: 'followup:file:f1' });
  });

  it('mutes a kind, reports preferences and resets dismissed (keeping the switch)', async () => {
    await request(app)
      .post('/home/suggestions/mute')
      .set(authA)
      .send({ kind: 'followup' })
      .expect(200);
    await request(app)
      .post('/home/suggestions/dismiss')
      .set(authA)
      .send({ key: 'needs_you:conversation:c1' });
    await request(app).put('/home/preferences').set(authA).send({ enabled: false }).expect(200);
    const prefs = await request(app).get('/home/preferences').set(authA);
    expect(prefs.body).toEqual({ enabled: false, mutedKinds: ['followup'], dismissedCount: 1 });
    await request(app).post('/home/preferences/reset').set(authA).expect(200);
    const after = await request(app).get('/home/preferences').set(authA);
    expect(after.body).toEqual({ enabled: false, mutedKinds: [], dismissedCount: 0 });
    expect(rows).toContainEqual({ userId: 'user-b', key: 'followup:file:f1' });
  });

  it('rejects malformed keys and unknown kinds', async () => {
    await request(app)
      .post('/home/suggestions/dismiss')
      .set(authA)
      .send({ key: 'DROP TABLE' })
      .expect(400);
    await request(app)
      .post('/home/suggestions/mute')
      .set(authA)
      .send({ kind: 'everything' })
      .expect(400);
  });
});
