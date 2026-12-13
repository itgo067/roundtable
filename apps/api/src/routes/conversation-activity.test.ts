import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

process.env.JWT_SECRET = 'test-jwt-secret-at-least-32-chars-long';

const TOKEN_A = jwt.sign({ userId: 'user-a' }, process.env.JWT_SECRET);

const mockPrisma = vi.hoisted(() => ({
  conversation: {
    findMany: vi.fn(),
    findFirst: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
  },
  reminder: { groupBy: vi.fn(async () => [] as unknown[]), findMany: vi.fn() },
  deliverable: { findMany: vi.fn() },
  note: { findMany: vi.fn() },
  $queryRaw: vi.fn(),
}));
vi.mock('../lib/db', () => ({ prisma: mockPrisma }));

const { default: conversationsRouter } = await import('./conversations');

const app = express();
app.use(express.json());
app.use('/conversations', conversationsRouter);

const authA = { Authorization: `Bearer ${TOKEN_A}` };

const conv = {
  id: 'conv-1',
  title: 'Viaje',
  createdAt: new Date('2026-11-01T10:00:00.000Z'),
  updatedAt: new Date('2026-11-08T10:00:00.000Z'),
  messages: [
    {
      id: 'm2',
      role: 'assistant',
      content: 'Listo.',
      providerId: 'openai',
      modelId: 'gpt-4o',
      toolCalls: null,
      createdAt: new Date('2026-11-08T10:00:00.000Z'),
      councilTurn: null,
    },
    {
      id: 'm1',
      role: 'user',
      content: 'Planea mi viaje',
      providerId: 'user',
      modelId: null,
      toolCalls: null,
      createdAt: new Date('2026-11-08T09:59:00.000Z'),
      councilTurn: null,
    },
  ],
  plan: null,
};

describe('GET /conversations/activity', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns 401 without a token', async () => {
    const res = await request(app).get('/conversations/activity');
    expect(res.status).toBe(401);
    expect(mockPrisma.conversation.findMany).not.toHaveBeenCalled();
  });

  it('is not swallowed by /:id and scopes the query to the user', async () => {
    mockPrisma.conversation.findMany.mockResolvedValueOnce([conv]);
    const res = await request(app).get('/conversations/activity?limit=1').set(authA);
    expect(res.status).toBe(200);
    expect(mockPrisma.conversation.findFirst).not.toHaveBeenCalled();
    const args = mockPrisma.conversation.findMany.mock.calls[0]![0];
    expect(args.where).toEqual({ userId: 'user-a', deletedAt: null });
    expect(args.take).toBe(1);
    expect(res.body.nextCursor).toBe('2026-11-08T10:00:00.000Z');
    expect(res.body.items[0]).toMatchObject({
      id: 'conv-1',
      mode: 'single',
      running: false,
      status: 'done',
      needs: null,
      request: 'Planea mi viaje',
      answer: 'Listo.',
      model: { provider: 'openai', id: 'gpt-4o' },
      results: [],
      plan: null,
      council: null,
      suggestion: null,
    });
  });

  it('passes the cursor as an exclusive updatedAt bound', async () => {
    mockPrisma.conversation.findMany.mockResolvedValueOnce([]);
    const res = await request(app)
      .get('/conversations/activity?before=2026-11-05T00:00:00.000Z')
      .set(authA);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ items: [], nextCursor: null });
    expect(mockPrisma.conversation.findMany.mock.calls[0]![0].where).toEqual({
      userId: 'user-a',
      deletedAt: null,
      updatedAt: { lt: new Date('2026-11-05T00:00:00.000Z') },
    });
  });

  it('rejects an invalid cursor with 400', async () => {
    const res = await request(app).get('/conversations/activity?before=nope').set(authA);
    expect(res.status).toBe(400);
    expect(mockPrisma.conversation.findMany).not.toHaveBeenCalled();
  });

  it('answers 500 { error } when the query fails', async () => {
    mockPrisma.conversation.findMany.mockRejectedValueOnce(new Error('db down'));
    const res = await request(app).get('/conversations/activity').set(authA);
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: 'Failed to load activity' });
  });
});

describe('«Mesa» data', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('activity items carry Mesa counts (files and reminders)', async () => {
    mockPrisma.conversation.findMany.mockResolvedValue([{ ...conv, _count: { deliverables: 3 } }]);
    mockPrisma.reminder.groupBy.mockResolvedValue([
      { conversationId: 'conv-1', _count: { _all: 1 } },
    ]);
    const res = await request(app).get('/conversations/activity').set(authA);
    expect(res.status).toBe(200);
    expect(res.body.items[0].counts).toEqual({ files: 3, reminders: 1 });
    expect(mockPrisma.reminder.groupBy).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: 'user-a', conversationId: { in: ['conv-1'] } } })
    );
  });

  it('GET /:id/artifacts aggregates files, reminders, notes and sources, owner-scoped', async () => {
    mockPrisma.conversation.findFirst.mockResolvedValue({
      id: 'conv-1',
      messages: [
        {
          toolCalls: [
            { name: 'create_note', result: { status: 'created', note: { id: 'n1' } } },
            {
              name: 'web_search',
              result: { results: [{ title: 'HBR', url: 'https://www.hbr.org/a' }] },
            },
          ],
        },
      ],
    });
    mockPrisma.deliverable.findMany.mockResolvedValue([
      { id: 'd1', filename: 'p.docx', format: 'docx', size: 10, createdAt: new Date(0) },
    ]);
    mockPrisma.reminder.findMany.mockResolvedValue([
      {
        id: 'r1',
        text: 'Call',
        dueAt: new Date('2026-11-12T14:30:00Z'),
        status: 'pending',
        timezone: 'UTC',
      },
    ]);
    mockPrisma.note.findMany.mockResolvedValue([
      { id: 'n1', content: 'Goals', createdAt: new Date(0) },
    ]);
    const res = await request(app).get('/conversations/conv-1/artifacts').set(authA);
    expect(res.status).toBe(200);
    expect(mockPrisma.conversation.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'conv-1', userId: 'user-a', deletedAt: null } })
    );
    expect(mockPrisma.note.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: 'user-a', id: { in: ['n1'] } } })
    );
    expect(res.body.files[0].filename).toBe('p.docx');
    expect(res.body.reminders[0]).toEqual(
      expect.objectContaining({ id: 'r1', dueAtLocal: '2026-11-12 14:30', status: 'pending' })
    );
    expect(res.body.notes[0].content).toBe('Goals');
    expect(res.body.sources).toEqual([
      { title: 'HBR', url: 'https://www.hbr.org/a', host: 'hbr.org' },
    ]);
  });

  it('GET /:id/artifacts is 404 for a conversation the user does not own', async () => {
    mockPrisma.conversation.findFirst.mockResolvedValue(null);
    const res = await request(app).get('/conversations/other/artifacts').set(authA);
    expect(res.status).toBe(404);
    expect(mockPrisma.deliverable.findMany).not.toHaveBeenCalled();
  });
});
