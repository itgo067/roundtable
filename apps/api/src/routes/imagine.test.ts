import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

process.env.JWT_SECRET = 'test-jwt-secret-at-least-32-chars-long';

const TOKEN_A = jwt.sign({ userId: 'user-a' }, process.env.JWT_SECRET);
const TOKEN_B = jwt.sign({ userId: 'user-b' }, process.env.JWT_SECRET);
const authA = { Authorization: `Bearer ${TOKEN_A}` };
const authB = { Authorization: `Bearer ${TOKEN_B}` };
const PID = '11111111-2222-3333-4444-555555555555';

const mockPrisma = vi.hoisted(() => ({
  imagineProject: {
    findUnique: vi.fn(),
    findFirst: vi.fn(),
    findUniqueOrThrow: vi.fn(),
    update: vi.fn(),
  },
  imagineVersion: { findUnique: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn() },
  imagineRun: { aggregate: vi.fn() },
  // The cloud-time meter also sums browser runs (lib/cloud-time.ts).
  browserRun: { aggregate: vi.fn(async () => ({ _sum: { durationMs: 0 } })) },
  message: { findFirst: vi.fn(), update: vi.fn() },
  usageEvent: { create: vi.fn() },
}));
vi.mock('../lib/db', () => ({ prisma: mockPrisma }));
const saveMock = vi.hoisted(() => vi.fn());
vi.mock('../imagine/save-to-computer', () => ({ saveToComputer: saveMock }));
const askChat = vi.hoisted(() => vi.fn());
vi.mock('../imagine/models', () => ({
  pickTeam: async () => {
    const seat = [
      {
        model: { provider: 'anthropic', modelId: 'claude-x' },
        provider: { chat: askChat },
        credential: { apiKey: 'k' },
      },
    ];
    return { plan: seat, design: seat, build: seat, review: seat, publish: seat };
  },
}));

const { imaginePublicRouter, imagineHostMiddleware, sandboxCsp } = await import('../imagine/serve');
const { chatRouter, projectRouter } = await import('./imagine');
const { mintPreviewToken } = await import('../imagine/preview-token');

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  (req as unknown as { log: unknown }).log = { error: vi.fn(), warn: vi.fn(), info: vi.fn() };
  next();
});
app.use(imagineHostMiddleware());
app.use(imaginePublicRouter());
app.use('/chat', chatRouter);
app.use('/imagine', projectRouter);

const FILES = [
  { path: 'index.html', content: '<h1>Turnos</h1><script type="module" src="app.js"></script>' },
  { path: 'app.js', content: 'console.log(1)' },
];

function ownedBy(userId: string) {
  mockPrisma.imagineProject.findUnique.mockImplementation(async ({ where }) =>
    where.id === PID || where.slug === 'turnos-lola'
      ? { id: PID, userId, publishedVersion: where.slug ? 2 : null }
      : null
  );
  mockPrisma.imagineVersion.findUnique.mockResolvedValue({ files: FILES });
}

describe('Imagine: preview and published apps', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.IMAGINE_ENABLED = 'true';
  });
  afterEach(() => {
    delete process.env.IMAGINE_ENABLED;
    delete process.env.IMAGINE_PUBLISH_DOMAIN;
  });

  it('serves a version with the sandbox headers: opaque origin, strict CSP, no cookies', async () => {
    ownedBy('user-a');
    const token = mintPreviewToken('user-a', PID, 1);
    const res = await request(app).get(`/imagine/p/${PID}/v/1/${token}/`);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/html/);
    expect(res.text).toContain('<h1>Turnos</h1>');
    const csp = res.headers['content-security-policy'];
    expect(csp).toBe(sandboxCsp());
    expect(csp).toMatch(/^sandbox allow-scripts/);
    expect(csp).not.toContain('allow-same-origin');
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("frame-ancestors 'self'");
    expect(csp).toContain("form-action 'none'");
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(res.headers['set-cookie']).toBeUndefined();
    const js = await request(app).get(`/imagine/p/${PID}/v/1/${token}/app.js`);
    expect(js.headers['content-type']).toMatch(/text\/javascript/);
    // The opaque-origin document may load its own module scripts.
    expect(js.headers['access-control-allow-origin']).toBe('*');
  });

  it("another user's project, a forged or expired link and unknown files are all 404", async () => {
    ownedBy('user-b');
    const tokenForA = mintPreviewToken('user-a', PID, 1);
    expect((await request(app).get(`/imagine/p/${PID}/v/1/${tokenForA}/`)).status).toBe(404);
    ownedBy('user-a');
    // Wrong version for the token.
    expect((await request(app).get(`/imagine/p/${PID}/v/2/${tokenForA}/`)).status).toBe(404);
    expect((await request(app).get(`/imagine/p/${PID}/v/1/123.abc/`)).status).toBe(404);
    const expired = mintPreviewToken('user-a', PID, 1, Date.now() - 13 * 60 * 60 * 1000);
    expect((await request(app).get(`/imagine/p/${PID}/v/1/${expired}/`)).status).toBe(404);
    expect((await request(app).get(`/imagine/p/${PID}/v/1/${tokenForA}/missing.js`)).status).toBe(
      404
    );
    expect((await request(app).get(`/imagine/p/not-a-uuid/v/1/${tokenForA}/`)).status).toBe(404);
  });

  it('serves the published version at /s/<slug>/ (cacheable), 404 when unpublished', async () => {
    ownedBy('user-a');
    const res = await request(app).get('/s/turnos-lola/');
    expect(res.status).toBe(200);
    expect(res.headers['content-security-policy']).toBe(sandboxCsp());
    expect(res.headers['cache-control']).toMatch(/^public/);
    expect(mockPrisma.imagineVersion.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { projectId_n: { projectId: PID, n: 2 } } })
    );
    const redirect = await request(app).get('/s/turnos-lola');
    expect(redirect.status).toBe(301);
    expect(redirect.headers.location).toBe('turnos-lola/');
    expect((await request(app).get('/s/otro-sitio/')).status).toBe(404);
    expect((await request(app).get('/s/cloud/')).status).toBe(404);
  });

  it('<slug>.<publish domain> serves the app; the instance hosts pass through', async () => {
    process.env.IMAGINE_PUBLISH_DOMAIN = 'r8e.org';
    ownedBy('user-a');
    const res = await request(app).get('/').set('Host', 'turnos-lola.r8e.org');
    expect(res.status).toBe(200);
    expect(res.text).toContain('Turnos');
    // cloud.r8e.org is the app itself: not a project.
    const app2 = await request(app).get('/imagine/usage').set('Host', 'cloud.r8e.org');
    expect(app2.status).toBe(401);
  });

  it('everything is a 404 while the flag is off', async () => {
    delete process.env.IMAGINE_ENABLED;
    ownedBy('user-a');
    const token = mintPreviewToken('user-a', PID, 1);
    expect((await request(app).get(`/imagine/p/${PID}/v/1/${token}/`)).status).toBe(404);
    expect((await request(app).get('/s/turnos-lola/')).status).toBe(404);
    expect((await request(app).get('/imagine/usage').set(authA)).status).toBe(404);
    expect((await request(app).post('/chat/imagine').set(authA).send({})).status).toBe(404);
  });
});

describe('Imagine: projects API', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.IMAGINE_ENABLED = 'true';
    mockPrisma.imagineProject.findFirst.mockImplementation(async ({ where }) =>
      where.id === PID && where.userId === 'user-a'
        ? {
            id: PID,
            userId: 'user-a',
            conversationId: 'c1',
            title: 'Turnos Lola',
            slug: null,
            publishedVersion: null,
          }
        : null
    );
    mockPrisma.imagineProject.findUniqueOrThrow.mockResolvedValue({
      id: PID,
      title: 'Turnos Lola',
      slug: 'turnos-lola',
      publishedVersion: 2,
      publishedAt: new Date('2026-11-09T10:00:00Z'),
    });
    mockPrisma.imagineVersion.findMany.mockResolvedValue([
      { n: 2, change: 'Cambió el calendario', size: 10, createdAt: new Date(), files: FILES },
      { n: 1, change: 'Creó la página', size: 8, createdAt: new Date(), files: FILES },
    ]);
  });
  afterEach(() => delete process.env.IMAGINE_ENABLED);

  it('requires authentication', async () => {
    expect((await request(app).get(`/imagine/projects/${PID}`)).status).toBe(401);
    expect((await request(app).post(`/imagine/projects/${PID}/publish`)).status).toBe(401);
  });

  it("another user's project is a 404 on every action", async () => {
    for (const [method, path] of [
      ['get', `/imagine/projects/${PID}`],
      ['post', `/imagine/projects/${PID}/publish`],
      ['post', `/imagine/projects/${PID}/unpublish`],
      ['post', `/imagine/projects/${PID}/decline`],
      ['get', `/imagine/projects/${PID}/export`],
    ] as const) {
      const res = await request(app)[method](path).set(authB).send({});
      expect(res.status).toBe(404);
    }
    expect(mockPrisma.imagineProject.update).not.toHaveBeenCalled();
  });

  it('the project view lists versions, the published address and a signed preview', async () => {
    const res = await request(app).get(`/imagine/projects/${PID}`).set(authA);
    expect(res.status).toBe(200);
    expect(res.body.versions.map((v: { n: number }) => v.n)).toEqual([2, 1]);
    expect(res.body.published).toMatchObject({ version: 2, path: '/s/turnos-lola/', url: null });
    expect(res.body.preview.n).toBe(2);
    expect(res.body.preview.path).toMatch(
      new RegExp(`^/imagine/p/${PID}/v/2/\\d+\\.[A-Za-z0-9_-]{32}/$`)
    );
  });

  it('publish is off without IMAGINE_PUBLISH_DOMAIN: 409, nothing changes', async () => {
    mockPrisma.imagineVersion.findFirst.mockResolvedValue({ n: 2 });
    const res = await request(app).post(`/imagine/projects/${PID}/publish`).set(authA).send({});
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('publishing_off');
    expect(mockPrisma.imagineProject.update).not.toHaveBeenCalled();
    const view = await request(app).get(`/imagine/projects/${PID}`).set(authA);
    // An app published before keeps its address.
    expect(view.body.publishing).toBe(false);
    expect(view.body.published).toMatchObject({ version: 2, path: '/s/turnos-lola/' });
  });

  it('«Guardar en mi directorio» writes the version to the computer, or says why not', async () => {
    mockPrisma.imagineVersion.findFirst.mockResolvedValue({ n: 2, files: FILES });
    saveMock.mockResolvedValueOnce({ ok: true, path: '/home/dev/imagine/turnos-lola', files: 2 });
    const ok = await request(app).post(`/imagine/projects/${PID}/save`).set(authA).send({});
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({ path: '/home/dev/imagine/turnos-lola', files: 2, version: 2 });
    expect(saveMock).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'user-a', name: 'Turnos Lola' })
    );
    saveMock.mockResolvedValueOnce({ ok: false, reason: 'no_plan' });
    const no = await request(app).post(`/imagine/projects/${PID}/save`).set(authA).send({});
    expect(no.status).toBe(409);
    expect(no.body).toMatchObject({ code: 'no_computer', reason: 'no_plan' });
  });

  it('publish assigns a unique slug from the suggestion and marks the reply', async () => {
    process.env.IMAGINE_PUBLISH_DOMAIN = 'r8e.app';
    mockPrisma.imagineVersion.findFirst.mockResolvedValue({ n: 2 });
    mockPrisma.imagineVersion.findUnique.mockResolvedValue({ n: 2 });
    mockPrisma.imagineProject.findUnique.mockImplementation(async ({ where }) =>
      where.slug === 'turnos-lola' ? { id: 'other' } : null
    );
    mockPrisma.message.findFirst.mockResolvedValue({
      id: 'm1',
      imagine: { publish: { status: 'pending' } },
    });
    const res = await request(app)
      .post(`/imagine/projects/${PID}/publish`)
      .set(authA)
      .send({ slug: 'turnos-lola', messageId: 'm1' });
    expect(res.status).toBe(200);
    expect(mockPrisma.imagineProject.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ slug: 'turnos-lola-2', publishedVersion: 2 }),
      })
    );
    expect(mockPrisma.message.update).toHaveBeenCalledWith({
      where: { id: 'm1' },
      data: {
        imagine: {
          publish: { status: 'published', version: 2, url: 'https://turnos-lola-2.r8e.app/' },
        },
      },
    });
  });

  it('exports the project as a zip', async () => {
    mockPrisma.imagineVersion.findFirst.mockResolvedValue({ n: 2, files: FILES });
    const res = await request(app)
      .get(`/imagine/projects/${PID}/export`)
      .set(authA)
      .buffer(true)
      .parse((r, cb) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('application/zip');
    expect(res.headers['content-disposition']).toBe('attachment; filename="turnos-lola-v2.zip"');
    expect((res.body as Buffer).subarray(0, 2).toString()).toBe('PK');
  });

  it('usage: static Imagine is free and unlimited (no time meter, even with a limit set)', async () => {
    mockPrisma.imagineRun.aggregate.mockResolvedValue({ _sum: { durationMs: 90_000 } });
    process.env.IMAGINE_MONTHLY_MINUTES = '300';
    const res = await request(app).get('/imagine/usage').set(authA);
    expect(res.body).toEqual({ runtime: 'static', resources: null });
    delete process.env.IMAGINE_MONTHLY_MINUTES;
  });

  it('usage: with server code on (v2), Imagine runs on the user’s own computer and its resources', async () => {
    const env = {
      IMAGINE_COMPUTER_TOOL: 'true',
      COMPUTER_SERVICE_URL: 'http://computer:3000',
      COMPUTER_SERVICE_TOKEN: 'x'.repeat(40),
      COMPUTER_POOL_ENABLED: 'true',
      COMPUTER_POOL_VCPU: '1',
      COMPUTER_POOL_RAM_GB: '1',
      COMPUTER_POOL_DISK_GB: '2',
    };
    Object.assign(process.env, env);
    try {
      const res = await request(app).get('/imagine/usage').set(authA);
      expect(res.body).toEqual({
        runtime: 'computer',
        resources: { vcpu: 1, ramGb: 1, diskGb: 2, persistent: true },
        hours: null,
      });
    } finally {
      for (const k of Object.keys(env)) delete process.env[k];
    }
  });

  it('a run is refused in incognito, and never by a monthly time limit', async () => {
    const inc = await request(app)
      .post('/chat/imagine')
      .set(authA)
      .send({
        messages: [{ role: 'user', content: 'Hazme una app' }],
        preferences: { incognito: true },
      });
    expect(inc.text).toContain('IMAGINE_INCOGNITO');
    mockPrisma.imagineRun.aggregate.mockResolvedValue({ _sum: { durationMs: 10 * 60_000 } });
    process.env.IMAGINE_MONTHLY_MINUTES = '5';
    const over = await request(app)
      .post('/chat/imagine')
      .set(authA)
      .send({ messages: [{ role: 'user', content: 'Hazme una app' }] });
    expect(over.text).not.toContain('IMAGINE_LIMIT');
    delete process.env.IMAGINE_MONTHLY_MINUTES;
  });

  it('queue: 404 when no team works on that mesa', async () => {
    const res = await request(app).post('/chat/imagine/c1/queue').set(authA).send({ text: 'azul' });
    expect(res.status).toBe(404);
  });

  it('«Decídelo tú» is a per-project setting (owner only, boolean only)', async () => {
    const ok = await request(app)
      .patch(`/imagine/projects/${PID}`)
      .set(authA)
      .send({ decideForMe: true });
    expect(ok.status).toBe(200);
    expect(mockPrisma.imagineProject.update).toHaveBeenCalledWith({
      where: { id: PID },
      data: { decideForMe: true },
    });
    expect(
      (await request(app).patch(`/imagine/projects/${PID}`).set(authA).send({ decideForMe: 'sí' }))
        .status
    ).toBe(400);
    expect(
      (await request(app).patch(`/imagine/projects/${PID}`).set(authB).send({ decideForMe: true }))
        .status
    ).toBe(404);
  });

  it('«Solo preguntar»: one read-only model call, no run or version; the Q&A is kept', async () => {
    mockPrisma.imagineVersion.findFirst.mockResolvedValue({ files: FILES });
    mockPrisma.message.findFirst.mockResolvedValue({
      imagine: { plan: [{ text: 'Calendario', status: 'done' }] },
    });
    askChat.mockResolvedValueOnce({
      content: 'El calendario está en app.js y muestra 7 días.',
      provider: 'anthropic',
      model: 'claude-x',
      inputTokens: 50,
      outputTokens: 10,
    });
    const res = await request(app)
      .post(`/imagine/projects/${PID}/ask`)
      .set(authA)
      .send({ question: '¿Dónde está el calendario?' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      q: '¿Dónde está el calendario?',
      a: 'El calendario está en app.js y muestra 7 días.',
    });
    expect(askChat).toHaveBeenCalledTimes(1);
    const prompt = askChat.mock.calls[0]![0].messages;
    expect(prompt[0].content).toContain('You can NOT change anything');
    expect(prompt[1].content).toContain('1. Calendario');
    expect(prompt[1].content).toContain('<file path="app.js">');
    const saved = mockPrisma.imagineProject.update.mock.calls[0]![0].data.asks;
    expect(saved).toHaveLength(1);
    expect(mockPrisma.imagineVersion.create).not.toHaveBeenCalled();
    // Validation and isolation.
    expect(
      (await request(app).post(`/imagine/projects/${PID}/ask`).set(authA).send({ question: ' ' }))
        .status
    ).toBe(400);
    expect(
      (await request(app).post(`/imagine/projects/${PID}/ask`).set(authB).send({ question: 'x' }))
        .status
    ).toBe(404);
  });

  it('the preview carries the runtime probe; a published app is served untouched', async () => {
    ownedBy('user-a');
    const token = mintPreviewToken('user-a', PID, 1);
    const preview = await request(app).get(`/imagine/p/${PID}/v/1/${token}/`);
    expect(preview.text).toContain("type:'r8e-probe'");
    expect(preview.text.indexOf('r8e-probe')).toBeLessThan(preview.text.indexOf('<h1>Turnos</h1>'));
    const js = await request(app).get(`/imagine/p/${PID}/v/1/${token}/app.js`);
    expect(js.text).toBe('console.log(1)');
    const published = await request(app).get('/s/turnos-lola/');
    expect(published.status).toBe(200);
    expect(published.text).not.toContain('r8e-probe');
  });
});
