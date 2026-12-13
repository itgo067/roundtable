import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

process.env.JWT_SECRET = 'test-jwt-secret-at-least-32-chars-long';

const TOKEN = jwt.sign({ userId: 'u1', email: 'a@b.c' }, process.env.JWT_SECRET);
const auth = { Authorization: `Bearer ${TOKEN}` };

const mockPrisma = vi.hoisted(() => ({
  userComputer: { upsert: vi.fn(async () => ({})), deleteMany: vi.fn(async () => ({})) },
  user: { findUnique: vi.fn(async ({ where }: { where: { id: string } }) => ({ id: where.id })) },
}));
vi.mock('../lib/db', () => ({ prisma: mockPrisma }));

const {
  default: computerRoutes,
  PREVIEW_MAX_BYTES,
  previewPathEscapes,
} = await import('./computer');
const { setComputerClientForTests } = await import('../lib/computer/provider');
const { ComputerServiceError } = await import('../lib/computer/client');

const app = express();
app.use((req, _res, next) => {
  (req as unknown as { log: unknown }).log = { error: vi.fn(), info: vi.fn(), warn: vi.fn() };
  next();
});
app.use(express.json());
app.use('/computer', computerRoutes);

const POOL = {
  id: 'pool',
  vcpu: 1,
  ramGb: 2,
  diskGb: 10,
  persistent: true,
  idleMinutes: null,
  monthlyHours: null,
};

function fakeClient() {
  let state = 'absent';
  return {
    state: vi.fn(async (userId: string) => ({
      userId,
      state,
      plan: state === 'absent' ? null : POOL,
    })),
    wake: vi.fn(async (userId: string) => {
      state = 'running';
      return { userId, state, plan: POOL };
    }),
    sleep: vi.fn(async (userId: string) => {
      state = 'stopped';
      return { userId, state, plan: POOL };
    }),
    remove: vi.fn(async (userId: string) => {
      state = 'absent';
      return { userId, state: 'absent' as const };
    }),
    stats: vi.fn(async () => ({
      state: 'running',
      cpuPercent: 3.2,
      memory: { usedBytes: 50 * 1024 * 1024, limitBytes: 2 * 1024 ** 3 },
      disk: { usedBytes: 4096, limitBytes: 10 * 1024 ** 3, overQuota: false },
      pids: 2,
      egressBytes: 0,
    })),
    exec: vi.fn(),
    readFile: vi.fn(),
    writeFile: vi.fn(),
    listDir: vi.fn(),
    list: vi.fn(async () => []),
    preview: vi.fn(
      async () =>
        new Response('<h1>hola</h1>', {
          status: 200,
          headers: { 'content-type': 'text/html', 'set-cookie': 'x=1' },
        })
    ),
  };
}

let client: ReturnType<typeof fakeClient>;

beforeEach(() => {
  process.env.COMPUTER_POOL_ENABLED = 'true';
  // Explicit caps (without them a self-host computer gets the whole server).
  process.env.COMPUTER_POOL_VCPU = '1';
  process.env.COMPUTER_POOL_RAM_GB = '2';
  process.env.COMPUTER_POOL_DISK_GB = '10';
  client = fakeClient();
  setComputerClientForTests(client as never);
});

afterEach(() => {
  delete process.env.COMPUTER_POOL_ENABLED;
  delete process.env.COMPUTER_POOL_VCPU;
  delete process.env.COMPUTER_POOL_RAM_GB;
  delete process.env.COMPUTER_POOL_DISK_GB;
  setComputerClientForTests(undefined);
});

describe('/computer', () => {
  it('needs a session', async () => {
    expect((await request(app).get('/computer')).status).toBe(401);
  });

  it('without a computer service: unavailable and 501 PENDING_INFRA', async () => {
    setComputerClientForTests(null);
    const view = await request(app).get('/computer').set(auth);
    expect(view.body).toMatchObject({
      available: false,
      reason: 'not_configured',
      state: 'unavailable',
    });
    const wake = await request(app).post('/computer/wake').set(auth);
    expect(wake.status).toBe(501);
    expect(wake.body.code).toBe('PENDING_INFRA');
  });

  it('self-host without the admin pool: no computer for anyone', async () => {
    delete process.env.COMPUTER_POOL_ENABLED;
    const wake = await request(app).post('/computer/wake').set(auth);
    expect(wake.status).toBe(403);
    expect(wake.body.code).toBe('NO_PLAN');
    expect(client.wake).not.toHaveBeenCalled();
  });

  it('wake → awake with live use; sleep → asleep; delete needs confirm', async () => {
    expect((await request(app).get('/computer').set(auth)).body.state).toBe('absent');
    const woke = await request(app).post('/computer/wake').set(auth);
    expect(woke.status).toBe(200);
    expect(woke.body).toMatchObject({
      available: true,
      state: 'awake',
      resources: POOL,
      usage: { cpuPercent: 3.2 },
    });
    expect(client.wake).toHaveBeenCalledWith('u1', POOL);
    const slept = await request(app).post('/computer/sleep').set(auth);
    expect(slept.body.state).toBe('asleep');
    expect((await request(app).delete('/computer').set(auth).send({})).status).toBe(400);
    const del = await request(app).delete('/computer').set(auth).send({ confirm: true });
    expect(del.body).toEqual({ deleted: true });
    expect(client.remove).toHaveBeenCalledWith('u1');
    expect(mockPrisma.userComputer.deleteMany).toHaveBeenCalledWith({ where: { userId: 'u1' } });
  });

  it('REQUIRE_EMAIL_VERIFICATION with an unverified email: 403 EMAIL_UNVERIFIED with how to verify', async () => {
    process.env.REQUIRE_EMAIL_VERIFICATION = 'true';
    mockPrisma.user.findUnique.mockResolvedValue({ id: 'u1' } as never);
    try {
      const view = await request(app).get('/computer').set(auth);
      expect(view.body).toMatchObject({ available: false, reason: 'email_unverified' });
      const wake = await request(app).post('/computer/wake').set(auth);
      expect(wake.status).toBe(403);
      expect(wake.body.code).toBe('EMAIL_UNVERIFIED');
      expect(wake.body.error).toContain('Google o GitHub');
      expect(client.wake).not.toHaveBeenCalled();
    } finally {
      delete process.env.REQUIRE_EMAIL_VERIFICATION;
    }
  });

  it('a full host answers 503 CAPACITY in plain words', async () => {
    client.wake.mockRejectedValueOnce(new ComputerServiceError('capacity', 503));
    const res = await request(app).post('/computer/wake').set(auth);
    expect(res.status).toBe(503);
    expect(res.body.code).toBe('CAPACITY');
  });

  it('an unreachable service is a 502, never a crash', async () => {
    client.state.mockRejectedValueOnce(new Error('ECONNREFUSED'));
    const res = await request(app).get('/computer').set(auth);
    expect(res.status).toBe(502);
    expect(res.body.code).toBe('UNREACHABLE');
  });

  it('preview is sandboxed and never sets cookies', async () => {
    const res = await request(app).get('/computer/preview/5173/index.html?x=1').set(auth);
    expect(res.status).toBe(200);
    expect(res.text).toBe('<h1>hola</h1>');
    expect(res.headers['content-security-policy']).toMatch(/^sandbox /);
    expect(res.headers['content-security-policy']).not.toMatch(/allow-same-origin/);
    expect(res.headers['set-cookie']).toBeUndefined();
    expect(client.preview).toHaveBeenCalledWith('u1', 5173, '/index.html?x=1', expect.anything());
  });

  it('preview refuses paths that climb out to other service routes', async () => {
    // (Plain «..» / «%2e%2e» are already resolved by the test client's URL parser.)
    for (const p of ['/a/..%5Cfiles', '/%252e%252e/stats', '/x/%2E%2E%2Ffiles']) {
      const res = await request(app).get(`/computer/preview/5173${p}`).set(auth);
      expect(res.status).toBe(400);
    }
    expect(client.preview).not.toHaveBeenCalled();
    expect(previewPathEscapes('/../files')).toBe(true);
    expect(previewPathEscapes('/.%2E/files')).toBe(true);
    expect(previewPathEscapes('/assets/app..js')).toBe(false);
  });

  it('preview passes only allowlisted headers', async () => {
    client.preview.mockResolvedValueOnce(
      new Response('x', {
        status: 200,
        headers: {
          'content-type': 'text/plain',
          'clear-site-data': '"cookies", "storage"',
          'access-control-allow-origin': '*',
          refresh: '0; url=https://evil.example',
        },
      })
    );
    const res = await request(app).get('/computer/preview/5173/').set(auth);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/^text\/plain/);
    expect(res.headers['clear-site-data']).toBeUndefined();
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
    expect(res.headers.refresh).toBeUndefined();
  });

  it('preview refuses an oversized answer instead of buffering it', async () => {
    client.preview.mockResolvedValueOnce(
      new Response('x', {
        status: 200,
        headers: { 'content-length': String(PREVIEW_MAX_BYTES + 1) },
      })
    );
    const res = await request(app).get('/computer/preview/5173/').set(auth);
    expect(res.status).toBe(502);
  });
});
