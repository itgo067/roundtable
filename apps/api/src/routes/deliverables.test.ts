import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

process.env.JWT_SECRET = 'test-jwt-secret-at-least-32-chars-long';

const TOKEN = jwt.sign({ userId: 'user-a' }, process.env.JWT_SECRET);
const auth = { Authorization: `Bearer ${TOKEN}` };

const mockPrisma = vi.hoisted(() => ({
  deliverable: {
    findMany: vi.fn(),
    findFirst: vi.fn(),
    aggregate: vi.fn(),
    deleteMany: vi.fn(),
  },
}));

vi.mock('../lib/db', () => ({ prisma: mockPrisma }));

const { default: deliverableRoutes, contentDisposition } = await import('./deliverables');

const app = express();
app.use((req, _res, next) => {
  (req as unknown as { log: unknown }).log = { error: vi.fn() };
  next();
});
app.use('/deliverables', deliverableRoutes);

describe('deliverables routes', () => {
  beforeEach(() => vi.clearAllMocks());

  it('requires authentication', async () => {
    expect((await request(app).get('/deliverables')).status).toBe(401);
    expect((await request(app).get('/deliverables/f1/download')).status).toBe(401);
    expect(mockPrisma.deliverable.findFirst).not.toHaveBeenCalled();
  });

  it("lists the caller's files for a conversation, with usage", async () => {
    mockPrisma.deliverable.findMany.mockResolvedValue([{ id: 'f1', filename: 'a.md' }]);
    mockPrisma.deliverable.aggregate.mockResolvedValue({ _sum: { size: 42 } });
    const res = await request(app).get('/deliverables?conversationId=c1').set(auth);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      files: [{ id: 'f1', filename: 'a.md' }],
      usedBytes: 42,
      quotaBytes: 100 * 1024 * 1024,
    });
    expect(mockPrisma.deliverable.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: 'user-a', conversationId: 'c1' } })
    );
    // The list never selects the bytes.
    expect(mockPrisma.deliverable.findMany.mock.calls[0]![0].select.data).toBeUndefined();
  });

  it('downloads a file as a sandboxed attachment', async () => {
    mockPrisma.deliverable.findFirst.mockResolvedValue({
      filename: 'Informe año.html',
      mimeType: 'text/html; charset=utf-8',
      size: 13,
      data: Buffer.from('<p>hola</p>'),
    });
    const res = await request(app).get('/deliverables/f1/download').set(auth);
    expect(res.status).toBe(200);
    expect(res.text).toBe('<p>hola</p>');
    expect(res.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(res.headers['content-disposition']).toBe(
      `attachment; filename="Informe a_o.html"; filename*=UTF-8''Informe%20a%C3%B1o.html`
    );
    expect(res.headers['content-security-policy']).toContain('sandbox');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(mockPrisma.deliverable.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'f1', userId: 'user-a' } })
    );
  });

  it("returns 404 for another user's file", async () => {
    mockPrisma.deliverable.findFirst.mockResolvedValue(null);
    expect((await request(app).get('/deliverables/other/download').set(auth)).status).toBe(404);
    mockPrisma.deliverable.deleteMany.mockResolvedValue({ count: 0 });
    expect((await request(app).delete('/deliverables/other').set(auth)).status).toBe(404);
    expect(mockPrisma.deliverable.deleteMany).toHaveBeenCalledWith({
      where: { id: 'other', userId: 'user-a' },
    });
  });

  it('deletes an own file', async () => {
    mockPrisma.deliverable.deleteMany.mockResolvedValue({ count: 1 });
    expect((await request(app).delete('/deliverables/f1').set(auth)).status).toBe(204);
  });

  it('escapes quotes in Content-Disposition', () => {
    expect(contentDisposition('a"b.txt')).toBe(
      `attachment; filename="a_b.txt"; filename*=UTF-8''a%22b.txt`
    );
  });
});
