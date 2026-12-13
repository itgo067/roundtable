import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

process.env.JWT_SECRET = 'test-jwt-secret-at-least-32-chars-long';

const TOKEN = jwt.sign({ userId: 'user-a' }, process.env.JWT_SECRET);
const auth = { Authorization: `Bearer ${TOKEN}` };

const mockPrisma = vi.hoisted(() => ({
  skill: {
    findMany: vi.fn(),
    findFirst: vi.fn(),
    count: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    deleteMany: vi.fn(),
  },
}));

vi.mock('../lib/db', () => ({ prisma: mockPrisma }));

const { default: skillRoutes } = await import('./skills');
const { getCachedUserSkills, clearUserSkillsCache } = await import('../lib/skills/user-skills');

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  (req as unknown as { log: unknown }).log = { error: vi.fn() };
  next();
});
app.use('/skills', skillRoutes);

const userSkill = {
  id: 's1',
  name: 'weekly-report',
  description: 'My weekly report',
  instructions: 'Write it like this',
};

describe('skills routes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPrisma.skill.findMany.mockResolvedValue([userSkill]);
  });
  afterEach(() => clearUserSkillsCache());

  it('requires authentication', async () => {
    expect((await request(app).get('/skills')).status).toBe(401);
    expect((await request(app).post('/skills').send({})).status).toBe(401);
  });

  it('lists built-ins and the caller skills, warming the catalog cache', async () => {
    const res = await request(app).get('/skills').set(auth);
    expect(res.status).toBe(200);
    expect(res.body.builtin.map((s: { name: string }) => s.name)).toContain('deep-research');
    expect(res.body.builtin[0].description).toEqual({
      es: expect.any(String),
      en: expect.any(String),
    });
    expect(res.body.user).toEqual([userSkill]);
    expect(mockPrisma.skill.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: 'user-a' } })
    );
    expect(getCachedUserSkills('user-a')).toEqual([
      { name: 'weekly-report', description: 'My weekly report' },
    ]);
  });

  it('creates a skill with a normalized name', async () => {
    mockPrisma.skill.count.mockResolvedValue(0);
    mockPrisma.skill.create.mockResolvedValue(userSkill);
    const res = await request(app)
      .post('/skills')
      .set(auth)
      .send({ name: ' Weekly-Report ', description: ' My weekly report ', instructions: 'x' });
    expect(res.status).toBe(201);
    expect(mockPrisma.skill.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          userId: 'user-a',
          name: 'weekly-report',
          description: 'My weekly report',
          instructions: 'x',
        },
      })
    );
  });

  it('rejects invalid names, built-in names and unknown fields', async () => {
    for (const body of [
      { name: 'has space', description: 'd', instructions: 'i' },
      { name: 'deep-research', description: 'd', instructions: 'i' },
      { name: 'ok-name', description: 'd', instructions: 'i', userId: 'user-b' },
      { name: 'ok-name', description: '', instructions: 'i' },
    ]) {
      const res = await request(app).post('/skills').set(auth).send(body);
      expect(res.status).toBe(400);
    }
    expect(mockPrisma.skill.create).not.toHaveBeenCalled();
  });

  it('enforces the per-user limit and unique names', async () => {
    mockPrisma.skill.count.mockResolvedValue(50);
    const full = await request(app)
      .post('/skills')
      .set(auth)
      .send({ name: 'ok-name', description: 'd', instructions: 'i' });
    expect(full.status).toBe(409);

    mockPrisma.skill.count.mockResolvedValue(1);
    mockPrisma.skill.create.mockRejectedValue(Object.assign(new Error('dup'), { code: 'P2002' }));
    const dup = await request(app)
      .post('/skills')
      .set(auth)
      .send({ name: 'ok-name', description: 'd', instructions: 'i' });
    expect(dup.status).toBe(409);
  });

  it("updates only the caller's skill", async () => {
    mockPrisma.skill.findFirst.mockResolvedValue(null);
    const missing = await request(app)
      .patch('/skills/other')
      .set(auth)
      .send({ description: 'new' });
    expect(missing.status).toBe(404);
    expect(mockPrisma.skill.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'other', userId: 'user-a' } })
    );
    expect(mockPrisma.skill.update).not.toHaveBeenCalled();

    mockPrisma.skill.findFirst.mockResolvedValue({ id: 's1' });
    mockPrisma.skill.update.mockResolvedValue({ ...userSkill, description: 'new' });
    const ok = await request(app).patch('/skills/s1').set(auth).send({ description: 'new' });
    expect(ok.status).toBe(200);
    expect(ok.body.description).toBe('new');

    const empty = await request(app).patch('/skills/s1').set(auth).send({});
    expect(empty.status).toBe(400);
  });

  it("deletes only the caller's skill", async () => {
    mockPrisma.skill.deleteMany.mockResolvedValue({ count: 0 });
    expect((await request(app).delete('/skills/other').set(auth)).status).toBe(404);
    expect(mockPrisma.skill.deleteMany).toHaveBeenCalledWith({
      where: { id: 'other', userId: 'user-a' },
    });
    mockPrisma.skill.deleteMany.mockResolvedValue({ count: 1 });
    expect((await request(app).delete('/skills/s1').set(auth)).status).toBe(204);
  });
});
