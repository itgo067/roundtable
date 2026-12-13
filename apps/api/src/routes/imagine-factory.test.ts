import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

process.env.JWT_SECRET = 'test-jwt-secret-at-least-32-chars-long';
const auth = { Authorization: `Bearer ${jwt.sign({ userId: 'user-a' }, process.env.JWT_SECRET)}` };

/** The factory turn on the Imagine route (phase 3): stream, saved reply, approvals. */
const mockPrisma = vi.hoisted(() => ({
  conversation: { findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
  message: { create: vi.fn(), findFirst: vi.fn(), update: vi.fn() },
  imagineProject: { findUnique: vi.fn(), findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
  imagineVersion: { findFirst: vi.fn() },
  imagineRun: { create: vi.fn(), update: vi.fn(), aggregate: vi.fn() },
  imagineFactoryState: { findFirst: vi.fn() },
  browserRun: { aggregate: vi.fn(async () => ({ _sum: { durationMs: 0 } })) },
  usageEvent: { create: vi.fn() },
}));
vi.mock('../lib/db', () => ({ prisma: mockPrisma }));
vi.mock('../imagine/models', () => ({
  pickTeam: async () => {
    const seat = [{ model: { provider: 'anthropic', modelId: 'm' }, provider: {}, credential: {} }];
    return { plan: seat, design: seat, build: seat, review: seat, publish: seat };
  },
}));

/** A fake orchestrator: plans, asks for one approval, then finishes once approved. */
const fake = vi.hoisted(() => ({
  noComputer: false,
  decided: [] as Array<[string, boolean]>,
  emit: null as null | ((e: unknown) => void),
}));
vi.mock('../imagine/factory/production', async (orig) => {
  const real = (await orig()) as Record<string, unknown>;
  const { FactoryUnavailableError } = real as {
    FactoryUnavailableError: new (c: 'NO_COMPUTER') => Error;
  };
  return {
    ...real,
    createFactoryDeps: vi.fn(async (input: { emit: (e: unknown) => void }) => {
      if (fake.noComputer) throw new FactoryUnavailableError('NO_COMPUTER');
      fake.emit = input.emit;
      return {};
    }),
    createFactoryRun: vi.fn(async () => {
      let approved = false;
      const state = (status: string) => ({
        status,
        request: 'x',
        order: ['t1'],
        plan: { brief: { title: 'Turnos' }, team: [{ role: 'frontend' }] },
        budget: { usage: { inputTokens: 1, outputTokens: 1 } },
        startedAt: 0,
        updatedAt: 10,
        revision: 1,
      });
      return {
        run: vi.fn(async () => {
          fake.emit?.({ type: 'imagine.factory.state', state: state('running') });
          return approved ? state('done') : state('awaiting_approval');
        }),
        decide: vi.fn(async (id: string, yes: boolean) => {
          fake.decided.push([id, yes]);
          approved = yes;
          return true;
        }),
        pause: vi.fn(),
        resume: vi.fn(),
        raiseLimits: vi.fn(),
      };
    }),
  };
});

const { chatRouter } = await import('./imagine');
const log = { error: vi.fn(), warn: vi.fn(), info: vi.fn() };
const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  (req as unknown as { log: unknown }).log = log;
  next();
});
app.use('/chat', chatRouter);

const events = (text: string) =>
  text
    .split('\n\n')
    .filter((l) => l.startsWith('data: '))
    .map((l) => JSON.parse(l.slice(6)) as Record<string, unknown>);

const start = () =>
  request(app)
    .post('/chat/imagine')
    .set(auth)
    .send({ messages: [{ role: 'user', content: 'Hazme una app de turnos' }], preferences: {} });

describe('Imagine with the factory on (IMAGINE_FACTORY=true)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fake.noComputer = false;
    fake.decided.length = 0;
    process.env.IMAGINE_ENABLED = 'true';
    process.env.IMAGINE_FACTORY = 'true';
    mockPrisma.imagineRun.aggregate.mockResolvedValue({ _sum: { durationMs: 0 } });
    mockPrisma.conversation.create.mockResolvedValue({ id: 'c1' });
    mockPrisma.message.create.mockImplementation(async ({ data }) => ({
      id: data.role === 'assistant' ? 'm-saved' : 'm-user',
    }));
    mockPrisma.message.findFirst.mockResolvedValue(null);
    mockPrisma.message.update.mockImplementation(async ({ where }) => ({ id: where.id }));
    mockPrisma.imagineProject.findUnique.mockResolvedValue(null);
    mockPrisma.imagineProject.create.mockResolvedValue({
      id: 'p1',
      title: 'Hazme',
      slug: null,
      notWorkingStreak: 0,
      decideForMe: false,
      asks: null,
    });
    mockPrisma.imagineVersion.findFirst.mockResolvedValue(null);
    mockPrisma.imagineRun.create.mockResolvedValue({ id: 'run1' });
    mockPrisma.imagineRun.update.mockResolvedValue({});
  });
  afterEach(() => {
    delete process.env.IMAGINE_FACTORY;
  });

  it('streams factory events and saves the reply as a factory state', async () => {
    const res = await start();
    expect(res.status).toBe(200);
    const types = events(res.text).map((e) => e.type);
    expect(types).toContain('imagine.factory.state');
    expect(types).toContain('imagine.factory.saved');
    const saved = mockPrisma.message.create.mock.calls.find(
      ([a]) => a.data.role === 'assistant'
    )![0];
    expect(saved.data).toMatchObject({
      modelId: 'imagine-factory',
      content: 'Esperando tu aprobación para seguir.',
      imagine: { kind: 'factory', state: { status: 'awaiting_approval' } },
    });
  });

  it('an approval continues the waiting run on a new stream; strangers get 404', async () => {
    await start();
    const stranger = await request(app)
      .post('/chat/imagine/c1/factory/decide')
      .set({ Authorization: `Bearer ${jwt.sign({ userId: 'user-b' }, process.env.JWT_SECRET!)}` })
      .send({ approvalId: 'a1', approved: true });
    expect(stranger.status).toBe(404);
    const ok = await request(app)
      .post('/chat/imagine/c1/factory/decide')
      .set(auth)
      .send({ approvalId: 'a1', approved: true });
    expect(ok.body).toEqual({ ok: true });
    expect(fake.decided).toEqual([['a1', true]]);
    // One reply per run: the continuation updates the reply it saved before.
    await vi.waitFor(() => expect(mockPrisma.message.update).toHaveBeenCalledTimes(1));
    const update = mockPrisma.message.update.mock.calls[0]![0];
    expect(update.where).toEqual({ id: 'm-saved' });
    expect(update.data.imagine.state.status).toBe('done');
    expect(
      mockPrisma.message.create.mock.calls.filter(([a]) => a.data.role === 'assistant')
    ).toHaveLength(1);
  });

  it('without a computer it says so plainly (nothing runs on the API host)', async () => {
    fake.noComputer = true;
    const res = await start();
    const err = events(res.text).find((e) => e.type === 'turn.error');
    expect(err).toMatchObject({ code: 'IMAGINE_NO_COMPUTER' });
    expect(String(err!.message)).toMatch(/necesita una computadora/);
  });
});
