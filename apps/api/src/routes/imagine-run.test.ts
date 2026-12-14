import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

process.env.JWT_SECRET = 'test-jwt-secret-at-least-32-chars-long';
const auth = { Authorization: `Bearer ${jwt.sign({ userId: 'user-a' }, process.env.JWT_SECRET)}` };

/** A whole run against mock models and a mock database: SSE events, versions, the saved reply. */
const versions: Array<{ n: number; files: unknown }> = [];
const mockPrisma = vi.hoisted(() => ({
  conversation: { findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
  message: { create: vi.fn(), findFirst: vi.fn() },
  imagineProject: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn() },
  imagineVersion: {
    findFirst: vi.fn(),
    create: vi.fn(),
    findMany: vi.fn(),
    deleteMany: vi.fn(),
    updateMany: vi.fn(),
  },
  imagineRun: { create: vi.fn(), update: vi.fn(), aggregate: vi.fn() },
  // The cloud-time meter also sums browser runs (lib/cloud-time.ts).
  browserRun: { aggregate: vi.fn(async () => ({ _sum: { durationMs: 0 } })) },
  usageEvent: { create: vi.fn() },
}));
vi.mock('../lib/db', () => ({ prisma: mockPrisma }));

const PAGE =
  '<html lang="es"><meta name="viewport" content="width=device-width, initial-scale=1"><h1>Turnos</h1></html>';
const SCRIPT: Record<string, string> = {
  plan: JSON.stringify({
    title: 'Turnos',
    slug: 'turnos',
    kind: null,
    summary: 'Voy con un equipo.',
    steps: ['Calendario', 'Reserva'],
  }),
  design: JSON.stringify({ line: 'Paleta y 2 pantallas', brief: 'Sobria.' }),
  build: `<file path="index.html">\n${PAGE}\n</file>\n<change>Creó la página</change>\n<done>1,2</done>`,
  review: JSON.stringify({
    claims: [{ id: 'does-what-asked', title: 'Hace lo pedido', passed: true, detail: '' }],
  }),
  publish: JSON.stringify({ summary: 'Lista. Para publicarla necesito tu permiso.' }),
};
const ROLE_OF: Array<[RegExp, string]> = [
  [/«Planifica»/, 'plan'],
  [/«Diseña»/, 'design'],
  [/«Construye»/, 'build'],
  [/«Revisa»/, 'review'],
  [/«Publica»/, 'publish'],
];
const flags: {
  askOnce: boolean;
  holdReview: Promise<void> | null;
  failOnce: Record<string, unknown> | null;
} = { askOnce: false, holdReview: null, failOnce: null };
const chat = vi.fn(async (req: { messages: Array<{ content: string }> }) => {
  const role = ROLE_OF.find(([re]) => re.test(req.messages[0]!.content))![1];
  if (role === 'review' && flags.holdReview) await flags.holdReview;
  if (role === 'plan' && flags.failOnce) {
    const err = Object.assign(new Error('prose never read'), flags.failOnce);
    flags.failOnce = null;
    throw err;
  }
  if (role === 'plan' && flags.askOnce) {
    flags.askOnce = false;
    return {
      content: JSON.stringify({
        ...JSON.parse(SCRIPT.plan!),
        question: { text: '¿Cómo se llama?', options: ['Lola', 'Estudio Lola'] },
      }),
      provider: 'anthropic',
      model: 'claude-x',
    };
  }
  return {
    content: SCRIPT[role]!,
    provider: 'anthropic',
    model: 'claude-x',
    inputTokens: 100,
    outputTokens: 50,
    latencyMs: 5,
  };
});
vi.mock('../imagine/models', () => ({
  pickTeam: async () => {
    const seat = [
      {
        model: { provider: 'anthropic', modelId: 'claude-x' },
        provider: { chat },
        credential: { apiKey: 'k' },
      },
    ];
    return { plan: seat, design: seat, build: seat, review: seat, publish: seat };
  },
}));

const { chatRouter, projectRouter, runningImagineRuns } = await import('./imagine');
const { imagineTiming } = await import('../imagine/config');
const log = { error: vi.fn(), warn: vi.fn(), info: vi.fn() };
const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  (req as unknown as { log: unknown }).log = log;
  next();
});
app.use('/chat', chatRouter);
app.use('/imagine', projectRouter);
const authB = {
  Authorization: `Bearer ${jwt.sign({ userId: 'user-b' }, process.env.JWT_SECRET!)}`,
};

describe('Imagine run (mock models)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    versions.length = 0;
    process.env.IMAGINE_ENABLED = 'true';
    process.env.IMAGINE_PUBLISH_DOMAIN = 'r8e.app';
    mockPrisma.imagineRun.aggregate.mockResolvedValue({ _sum: { durationMs: 0 } });
    mockPrisma.conversation.create.mockResolvedValue({ id: 'c1' });
    mockPrisma.message.create.mockImplementation(async ({ data }) => ({
      id: data.role === 'assistant' ? 'm-saved' : 'm-user',
    }));
    mockPrisma.message.findFirst.mockResolvedValue(null);
    mockPrisma.imagineProject.findUnique.mockResolvedValue(null);
    mockPrisma.imagineProject.create.mockResolvedValue({
      id: 'p1',
      title: 'Hazme',
      slug: null,
      notWorkingStreak: 0,
      decideForMe: false,
      asks: null,
    });
    mockPrisma.imagineProject.update.mockImplementation(async ({ data }) => ({
      id: 'p1',
      ...data,
    }));
    imagineTiming.probeWaitMs = 20;
    imagineTiming.selftestWaitMs = 20;
    mockPrisma.imagineVersion.findFirst.mockImplementation(async () =>
      versions.length
        ? { n: versions[versions.length - 1]!.n, files: versions[versions.length - 1]!.files }
        : null
    );
    mockPrisma.imagineVersion.create.mockImplementation(async ({ data }) => {
      versions.push({ n: data.n, files: data.files });
      return data;
    });
    mockPrisma.imagineVersion.findMany.mockResolvedValue([]);
    mockPrisma.imagineRun.create.mockResolvedValue({ id: 'r1' });
  });
  afterEach(() => {
    delete process.env.IMAGINE_ENABLED;
    delete process.env.IMAGINE_PUBLISH_DOMAIN;
  });

  it('streams the team, saves a version and the reply with its state and receipt', async () => {
    const res = await request(app)
      .post('/chat/imagine')
      .set(auth)
      .send({
        messages: [{ role: 'user', content: 'Hazme una página de turnos' }],
        preferences: { locale: 'es' },
      });
    expect(res.status).toBe(200);
    const events = res.text
      .split('\n\n')
      .filter((l) => l.startsWith('data: '))
      .map((l) => JSON.parse(l.slice(6)) as Record<string, unknown>);
    const types = events.map((e) => e.type);
    expect(types[0]).toBe('turn.start');
    expect(types).toContain('conversation.created');
    expect(types).toContain('imagine.preview');
    expect(types).toContain('imagine.done');
    expect(types).toContain('imagine.saved');
    expect(types).toContain('run.receipt');
    expect(events.some((e) => e.token === 'Voy con un equipo.')).toBe(true);
    expect(events[events.length - 1]).toEqual({ conversationId: 'c1', isFinished: true });
    // Five role calls on the user's model, each accounted as Imagine usage.
    expect(chat).toHaveBeenCalledTimes(5);
    expect(mockPrisma.usageEvent.create).toHaveBeenCalledTimes(5);
    expect(mockPrisma.usageEvent.create.mock.calls[0]![0].data.mode).toBe('imagine');
    // One version with the builder's files.
    expect(versions).toEqual([{ n: 1, files: [{ path: 'index.html', content: PAGE }] }]);
    // The version carries its digest; its typed checks are saved after Revisa.
    expect(mockPrisma.imagineVersion.create.mock.calls[0]![0].data.digest).toMatch(
      /^[0-9a-f]{64}$/
    );
    const savedChecks = mockPrisma.imagineVersion.updateMany.mock.calls[0]![0].data.checks;
    expect(savedChecks.map((c: { id: string }) => c.id)).toEqual([
      'static',
      'tokens',
      'runtime',
      'review',
    ]);
    // The saved reply carries the state (publish waits for approval) and the receipt.
    const saved = mockPrisma.message.create.mock.calls.find(
      (c) => c[0].data.role === 'assistant'
    )![0].data;
    expect(saved.providerId).toBe('imagine');
    expect(saved.content).toBe(
      'Lista. Para publicarla necesito tu permiso. No se pudo observar en ejecución.'
    );
    expect(saved.imagine.phase).toBe('done');
    expect(saved.imagine.publish).toEqual({ status: 'pending', version: 1 });
    expect(saved.receipt.models).toHaveLength(1);
    // Per-seat cost and activity: one row per role, always an estimate.
    expect(saved.receipt.byRole.map((r: { role: string }) => r.role)).toEqual([
      'plan',
      'design',
      'build',
      'review',
      'publish',
    ]);
    expect(saved.receipt.byRole[0]).toMatchObject({ calls: 1, inputTokens: 100, estimated: true });
    // No preview reported: the runtime check is an unknown, never a pass, and the
    // closing line says so.
    expect(saved.imagine.unverified).toEqual(['No se pudo observar en ejecución']);
    expect(saved.imagine.good).toBe(false);
    // The scrubbed run log: figures, never the prompt or the reply.
    const finished = log.info.mock.calls.find((c) => c[1] === 'Imagine: run finished')![0];
    expect(finished).toMatchObject({ runId: 'r1', phase: 'done', version: 1 });
    expect(JSON.stringify(log.info.mock.calls)).not.toContain('Turnos</h1>');
    expect(mockPrisma.imagineRun.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'done' }) })
    );
    expect(mockPrisma.conversation.update).toHaveBeenCalledWith({
      where: { id: 'c1' },
      data: { title: 'Turnos' },
    });
  });

  it('a conversation of another user is refused before anything runs', async () => {
    mockPrisma.conversation.findFirst.mockResolvedValue(null);
    const res = await request(app)
      .post('/chat/imagine')
      .set(auth)
      .send({ messages: [{ role: 'user', content: 'Hazme algo' }], conversationId: 'c-other' });
    expect(res.text).toContain('Conversation not found');
    expect(chat).not.toHaveBeenCalled();
    expect(mockPrisma.message.create).not.toHaveBeenCalled();
  });

  it('a question pauses the run; the answer endpoint resumes it in the same stream', async () => {
    flags.askOnce = true;
    const pending = request(app)
      .post('/chat/imagine')
      .set(auth)
      .send({ messages: [{ role: 'user', content: 'Hazme una página de turnos' }] })
      .then((r) => r);
    for (let i = 0; i < 200 && !runningImagineRuns().get('c1')?.engine.asking; i++)
      await new Promise((r) => setTimeout(r, 5));
    expect(runningImagineRuns().get('c1')?.engine.asking).toBe(true);
    // Nothing to answer elsewhere, and empty text is refused.
    expect(
      (await request(app).post('/chat/imagine/c9/answer').set(auth).send({ text: 'x' })).status
    ).toBe(404);
    expect(
      (await request(app).post('/chat/imagine/c1/answer').set(auth).send({ text: ' ' })).status
    ).toBe(409);
    const ok = await request(app).post('/chat/imagine/c1/answer').set(auth).send({ text: 'Lola' });
    expect(ok.status).toBe(202);
    const res = await pending;
    const types = res.text
      .split('\n\n')
      .filter((l) => l.startsWith('data: '))
      .map((l) => (JSON.parse(l.slice(6)) as { type?: string }).type);
    expect(types).toContain('imagine.ask');
    expect(types).toContain('imagine.answer');
    expect(types).toContain('imagine.done');
    const saved = mockPrisma.message.create.mock.calls.find(
      (c) => c[0].data.role === 'assistant'
    )![0].data;
    expect(saved.imagine.answers).toEqual([
      { role: 'plan', question: '¿Cómo se llama?', answer: 'Lola' },
    ]);
    expect(saved.imagine.question).toBeNull();
  });

  it('relays the preview probe to the live run: owner only, validated, size-limited', async () => {
    let release!: () => void;
    flags.holdReview = new Promise<void>((r) => (release = r));
    imagineTiming.probeWaitMs = 2_000;
    const pending = request(app)
      .post('/chat/imagine')
      .set(auth)
      .send({ messages: [{ role: 'user', content: 'Hazme una página de turnos' }] })
      .then((r) => r);
    for (let i = 0; i < 400 && runningImagineRuns().get('c1')?.engine.state.phase !== 'review'; i++)
      await new Promise((r) => setTimeout(r, 5));
    const report = {
      type: 'r8e-probe',
      v: 1,
      errors: ['ReferenceError: x is not defined'],
      failed: [],
      overflow: false,
      width: 390,
      unnamed: [],
    };
    const post = (body: unknown, who = auth) =>
      request(app)
        .post('/imagine/runs/r1/probe')
        .set(who)
        .send(body as object);
    // Another user: the run does not exist for them.
    expect((await post({ version: 1, kind: 'probe', report }, authB)).status).toBe(404);
    // Unknown run, bad shapes, too large, no auth.
    expect((await request(app).post('/imagine/runs/r9/probe').set(auth).send({})).status).toBe(404);
    expect((await post({ version: 1, kind: 'probe', report: { type: 'nope' } })).status).toBe(400);
    expect((await post({ version: 'x', kind: 'probe', report })).status).toBe(400);
    expect(
      (await post({ version: 1, kind: 'probe', report, pad: 'x'.repeat(20_000) })).status
    ).toBe(413);
    expect((await request(app).post('/imagine/runs/r1/probe').send({})).status).toBe(401);
    // Another version than the one in the preview is not accepted.
    expect((await post({ version: 7, kind: 'probe', report })).status).toBe(409);
    expect((await post({ version: 1, kind: 'probe', report })).status).toBe(202);
    // The first report wins.
    expect((await post({ version: 1, kind: 'probe', report })).status).toBe(409);
    release();
    flags.holdReview = null;
    await pending;
    const saved = mockPrisma.message.create.mock.calls.find(
      (c) => c[0].data.role === 'assistant'
    )![0].data;
    const runtime = saved.imagine.checks.find((c: { id: string }) => c.id === 'runtime');
    expect(runtime.unknowns).toEqual([]);
    expect(runtime.claims.find((c: { id: string }) => c.id === 'no-errors')).toMatchObject({
      passed: false,
      detail: 'ReferenceError: x is not defined',
    });
  });

  it('retries a rate-limited call on the same model, honoring retry-after, before any fallback', async () => {
    flags.failOnce = { statusCode: 429, responseHeaders: { 'retry-after-ms': '5' } };
    const res = await request(app)
      .post('/chat/imagine')
      .set(auth)
      .send({ messages: [{ role: 'user', content: 'Hazme una página de turnos' }] });
    expect(res.text).toContain('imagine.done');
    // 5 roles + 1 retry of Planifica.
    expect(chat).toHaveBeenCalledTimes(6);
    expect(log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ role: 'plan', failure: 'rate_limited', status: 429, waitMs: 5 }),
      'Imagine: role call failed'
    );
  });

  it('a new request resets the not-working streak; «Reintentar» keeps it and is refused at 3', async () => {
    mockPrisma.conversation.findFirst.mockResolvedValue({ id: 'c1' });
    mockPrisma.imagineProject.findUnique.mockResolvedValue({
      id: 'p1',
      title: 'Turnos',
      slug: null,
      notWorkingStreak: 3,
      decideForMe: false,
      asks: null,
    });
    const retry = await request(app)
      .post('/chat/imagine')
      .set(auth)
      .send({
        conversationId: 'c1',
        messages: [{ role: 'user', content: 'Hazme una página de turnos' }],
        preferences: { regenerate: true },
      });
    expect(retry.text).toContain('imagine.stopped');
    expect(chat).not.toHaveBeenCalled();
    const saved = mockPrisma.message.create.mock.calls.find(
      (c) => c[0].data.role === 'assistant'
    )![0].data;
    expect(saved.content).toMatch(/Esto no está funcionando: 3 intentos/);
    expect(saved.imagine.halt).toBe('not-working');
    expect(mockPrisma.imagineProject.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ notWorkingStreak: 4 }) })
    );

    mockPrisma.imagineProject.update.mockClear();
    chat.mockClear();
    const fresh = await request(app)
      .post('/chat/imagine')
      .set(auth)
      .send({
        conversationId: 'c1',
        messages: [{ role: 'user', content: 'Mejor una landing simple' }],
      });
    expect(fresh.text).toContain('imagine.done');
    expect(mockPrisma.imagineProject.update.mock.calls[0]![0].data).toEqual({
      notWorkingStreak: 0,
    });
  });
});
