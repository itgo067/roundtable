import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

process.env.JWT_SECRET = 'test-jwt-secret-at-least-32-chars-long';

const TOKEN = jwt.sign({ userId: 'user-a' }, process.env.JWT_SECRET);
const auth = { Authorization: `Bearer ${TOKEN}` };

const mockPrisma = vi.hoisted(() => ({
  user: { findUnique: vi.fn() },
  reminder: { findMany: vi.fn(), updateMany: vi.fn(), findFirst: vi.fn() },
  note: { findMany: vi.fn(), deleteMany: vi.fn() },
  notification: {
    findMany: vi.fn(),
    count: vi.fn(),
    updateMany: vi.fn(),
    findFirst: vi.fn(),
  },
  briefingSettings: { findUnique: vi.fn(), upsert: vi.fn() },
  providerConfig: { findUnique: vi.fn() },
}));

vi.mock('../lib/db', () => ({ prisma: mockPrisma }));

const { default: assistantRoutes } = await import('./assistant');

const app = express();
app.use(express.json());
app.use('/assistant', assistantRoutes);

describe('assistant routes', () => {
  const ORIGINAL_REDIS = process.env.REDIS_URL;
  beforeEach(() => {
    vi.clearAllMocks();
    mockPrisma.user.findUnique.mockResolvedValue({ timezone: 'America/Guayaquil' });
  });
  afterEach(() => {
    if (ORIGINAL_REDIS === undefined) delete process.env.REDIS_URL;
    else process.env.REDIS_URL = ORIGINAL_REDIS;
  });

  it('requires authentication', async () => {
    const res = await request(app).get('/assistant/reminders');
    expect(res.status).toBe(401);
    expect(mockPrisma.reminder.findMany).not.toHaveBeenCalled();
  });

  it('reports whether delivery is configured', async () => {
    delete process.env.REDIS_URL;
    const off = await request(app).get('/assistant/status').set(auth);
    expect(off.body).toMatchObject({ deliveryEnabled: false, message: expect.any(String) });
    process.env.REDIS_URL = 'redis://127.0.0.1:6379';
    const on = await request(app).get('/assistant/status').set(auth);
    expect(on.body).toEqual({ deliveryEnabled: true });
  });

  it("lists only the user's reminders with local times", async () => {
    mockPrisma.reminder.findMany.mockResolvedValue([
      {
        id: 'r1',
        userId: 'user-a',
        text: 'Dentist',
        dueAt: new Date('2026-11-09T14:00:00Z'),
        status: 'pending',
        timezone: null,
        conversationId: null,
        deliveredAt: null,
        createdAt: new Date(),
      },
    ]);
    const res = await request(app).get('/assistant/reminders?status=pending').set(auth);
    expect(res.status).toBe(200);
    expect(res.body.items[0]).toMatchObject({ id: 'r1', dueAtLocal: '2026-11-09 09:00' });
    expect(mockPrisma.reminder.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: 'user-a', status: 'pending' } })
    );
  });

  it('cancels a pending reminder scoped by user, 404 for foreign ids, 409 when not pending', async () => {
    mockPrisma.reminder.updateMany.mockResolvedValueOnce({ count: 1 });
    const ok = await request(app).post('/assistant/reminders/r1/cancel').set(auth);
    expect(ok.status).toBe(200);
    expect(mockPrisma.reminder.updateMany).toHaveBeenCalledWith({
      where: { id: 'r1', userId: 'user-a', status: 'pending' },
      data: { status: 'cancelled' },
    });

    mockPrisma.reminder.updateMany.mockResolvedValueOnce({ count: 0 });
    mockPrisma.reminder.findFirst.mockResolvedValueOnce(null);
    expect((await request(app).post('/assistant/reminders/x/cancel').set(auth)).status).toBe(404);

    mockPrisma.reminder.updateMany.mockResolvedValueOnce({ count: 0 });
    mockPrisma.reminder.findFirst.mockResolvedValueOnce({ status: 'delivered' });
    expect((await request(app).post('/assistant/reminders/r2/cancel').set(auth)).status).toBe(409);
  });

  it('lists and deletes notes scoped by user', async () => {
    mockPrisma.note.findMany.mockResolvedValue([
      { id: 'n1', userId: 'user-a', content: 'milk', reminderId: null, createdAt: new Date() },
    ]);
    const list = await request(app).get('/assistant/notes?q=milk').set(auth);
    expect(list.body.items).toHaveLength(1);
    // Text search reads the user's own notes (matching ignores accents, see searchNotes).
    expect(mockPrisma.note.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: 'user-a' } })
    );

    mockPrisma.note.deleteMany.mockResolvedValueOnce({ count: 1 });
    expect((await request(app).delete('/assistant/notes/n1').set(auth)).status).toBe(204);
    expect(mockPrisma.note.deleteMany).toHaveBeenCalledWith({
      where: { id: 'n1', userId: 'user-a' },
    });
    mockPrisma.note.deleteMany.mockResolvedValueOnce({ count: 0 });
    expect((await request(app).delete('/assistant/notes/other').set(auth)).status).toBe(404);
  });

  it('serves the notification inbox with the unread count and marks read per user', async () => {
    mockPrisma.notification.findMany.mockResolvedValue([{ id: 'x', title: 't' }]);
    mockPrisma.notification.count.mockResolvedValue(3);
    const res = await request(app).get('/assistant/notifications').set(auth);
    expect(res.body).toEqual({ items: [{ id: 'x', title: 't' }], unreadCount: 3 });
    expect(mockPrisma.notification.count).toHaveBeenCalledWith({
      where: { userId: 'user-a', readAt: null },
    });

    const count = await request(app).get('/assistant/notifications/unread-count').set(auth);
    expect(count.body).toEqual({ count: 3 });

    mockPrisma.notification.updateMany.mockResolvedValueOnce({ count: 1 });
    expect((await request(app).post('/assistant/notifications/x/read').set(auth)).status).toBe(200);
    expect(mockPrisma.notification.updateMany).toHaveBeenLastCalledWith({
      where: { id: 'x', userId: 'user-a', readAt: null },
      data: { readAt: expect.any(Date) },
    });

    mockPrisma.notification.updateMany.mockResolvedValueOnce({ count: 0 });
    mockPrisma.notification.findFirst.mockResolvedValueOnce(null);
    expect((await request(app).post('/assistant/notifications/y/read').set(auth)).status).toBe(404);

    mockPrisma.notification.updateMany.mockResolvedValueOnce({ count: 2 });
    const all = await request(app).post('/assistant/notifications/read-all').set(auth);
    expect(all.body).toEqual({ updated: 2 });
  });

  it('returns default briefing settings in the profile timezone', async () => {
    mockPrisma.briefingSettings.findUnique.mockResolvedValue(null);
    const res = await request(app).get('/assistant/briefing').set(auth);
    expect(res.body).toMatchObject({
      enabled: false,
      time: '08:00',
      timezone: 'America/Guayaquil',
    });
  });

  it('validates and saves briefing settings', async () => {
    const bad = await request(app)
      .put('/assistant/briefing')
      .set(auth)
      .send({ enabled: true, time: '25:00', timezone: 'Mars/Base' });
    expect(bad.status).toBe(400);

    mockPrisma.providerConfig.findUnique.mockResolvedValueOnce(null);
    const noKey = await request(app).put('/assistant/briefing').set(auth).send({
      enabled: true,
      time: '07:30',
      timezone: 'UTC',
      providerId: 'openai',
      modelId: 'gpt-4o',
    });
    expect(noKey.status).toBe(400);
    expect(mockPrisma.providerConfig.findUnique).toHaveBeenCalledWith({
      where: { userId_providerId: { userId: 'user-a', providerId: 'openai' } },
      select: { id: true, enabled: true },
    });

    mockPrisma.briefingSettings.upsert.mockResolvedValue({ enabled: true, time: '07:30' });
    const ok = await request(app)
      .put('/assistant/briefing')
      .set(auth)
      .send({ enabled: true, time: '07:30', timezone: 'America/Guayaquil' });
    expect(ok.status).toBe(200);
    expect(mockPrisma.briefingSettings.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: 'user-a' },
        create: expect.objectContaining({ userId: 'user-a', time: '07:30', providerId: null }),
      })
    );
  });
});
