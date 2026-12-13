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
vi.mock('../../lib/db', () => ({ prisma: mockPrisma }));

const live = await import('./live-preview');
const { setComputerClientForTests } = await import('../../lib/computer/provider');
const { ComputerServiceError } = await import('../../lib/computer/client');

const app = express();
app.use(live.imagineLivePublicRouter());
app.use(express.json());
app.use('/imagine/factory', live.imagineFactoryRouter());

function fakeClient() {
  return {
    preview: vi.fn(async (_u: string, _port: number, path: string, init: RequestInit = {}) => {
      if (path.startsWith('/go')) {
        return new Response(null, { status: 302, headers: { location: '/login' } });
      }
      const body = init.body ? Buffer.from(init.body as Uint8Array).toString() : '';
      return new Response(`<p>${init.method} ${path} ${body}</p>`, {
        status: 200,
        headers: {
          'content-type': 'text/html',
          'set-cookie': 'sid=1',
          'access-control-allow-credentials': 'true',
          'content-security-policy': 'default-src *',
        },
      });
    }),
  };
}

let client: ReturnType<typeof fakeClient>;

beforeEach(() => {
  process.env.IMAGINE_ENABLED = 'true';
  process.env.IMAGINE_FACTORY = 'true';
  process.env.COMPUTER_POOL_ENABLED = 'true';
  process.env.COMPUTER_POOL_VCPU = '1';
  process.env.COMPUTER_POOL_RAM_GB = '2';
  process.env.COMPUTER_POOL_DISK_GB = '10';
  client = fakeClient();
  setComputerClientForTests(client as never);
});

afterEach(() => {
  for (const k of [
    'IMAGINE_ENABLED',
    'IMAGINE_FACTORY',
    'COMPUTER_POOL_ENABLED',
    'COMPUTER_POOL_VCPU',
    'COMPUTER_POOL_RAM_GB',
    'COMPUTER_POOL_DISK_GB',
  ])
    delete process.env[k];
  setComputerClientForTests(undefined);
});

async function mint(slug = 'mi-app', port = 5173): Promise<string> {
  const res = await request(app).post('/imagine/factory/live').set(auth).send({ slug, port });
  expect(res.status).toBe(200);
  return res.body.path as string;
}

describe('factory live preview', () => {
  it('tokens: bound to user, project and port; expire; forgeries fail', () => {
    const now = Date.now();
    const { token } = live.mintLiveToken('u1', 'mi-app', 5173, now);
    expect(live.verifyLiveToken(token, now)).toEqual({ userId: 'u1', slug: 'mi-app', port: 5173 });
    expect(live.verifyLiveToken(token, now + live.LIVE_TTL_MS + 1000)).toBeNull();
    const [exp, port, slug, user, sig] = token.split('.');
    const other = Buffer.from('u2').toString('base64url');
    expect(live.verifyLiveToken(`${exp}.${port}.${slug}.${other}.${sig}`, now)).toBeNull();
    expect(live.verifyLiveToken(`${exp}.3000.${slug}.${user}.${sig}`, now)).toBeNull();
    expect(live.verifyLiveToken(`${exp}.${port}.otra.${user}.${sig}`, now)).toBeNull();
    expect(live.verifyLiveToken('garbage', now)).toBeNull();
  });

  it('mint needs a session, a valid slug and port, and a computer', async () => {
    expect(
      (await request(app).post('/imagine/factory/live').send({ slug: 'a', port: 5173 })).status
    ).toBe(401);
    expect(
      (
        await request(app)
          .post('/imagine/factory/live')
          .set(auth)
          .send({ slug: '../x', port: 5173 })
      ).status
    ).toBe(400);
    expect(
      (await request(app).post('/imagine/factory/live').set(auth).send({ slug: 'a', port: 22 }))
        .status
    ).toBe(400);
    setComputerClientForTests(null);
    const none = await request(app)
      .post('/imagine/factory/live')
      .set(auth)
      .send({ slug: 'a', port: 5173 });
    expect(none.status).toBe(501);
    setComputerClientForTests(client as never);
    const ok = await request(app)
      .post('/imagine/factory/live')
      .set(auth)
      .send({ slug: 'mi-app', port: 5173 });
    expect(ok.body.path).toMatch(/^\/imagine\/live\/\d+\.5173\.mi-app\.[\w-]+\.[\w-]{32}\/$/);
    expect(Date.parse(ok.body.expiresAt)).toBeGreaterThan(Date.now());
  });

  it('proxies the owner’s port only, sandboxed, without upstream cookies or headers', async () => {
    const path = await mint();
    const res = await request(app).get(`${path}assets/app.js?v=2`);
    expect(res.status).toBe(200);
    expect(client.preview).toHaveBeenCalledWith(
      'u1',
      5173,
      '/assets/app.js?v=2',
      expect.anything()
    );
    const csp = res.headers['content-security-policy'];
    expect(csp).toMatch(/^sandbox allow-scripts/);
    expect(csp).not.toContain('allow-same-origin');
    expect(csp).toContain("connect-src 'self'");
    expect(csp).toContain("frame-ancestors 'self'");
    expect(res.headers['set-cookie']).toBeUndefined();
    expect(res.headers['access-control-allow-credentials']).toBeUndefined();
    expect(res.headers['access-control-allow-origin']).toBe('*');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
  });

  it('relays POST bodies (the frontend calling its backend) and answers preflight', async () => {
    const path = await mint('mi-app', 8000);
    const pre = await request(app).options(`${path}api/items`);
    expect(pre.status).toBe(204);
    expect(pre.headers['access-control-allow-methods']).toContain('POST');
    const res = await request(app)
      .post(`${path}api/items`)
      .set('content-type', 'application/json')
      .send('{"name":"x"}');
    expect(res.text).toBe('<p>POST /api/items {"name":"x"}</p>');
    expect(client.preview).toHaveBeenLastCalledWith(
      'u1',
      8000,
      '/api/items',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({ 'content-type': 'application/json' }),
      })
    );
    const big = await request(app)
      .post(`${path}api/items`)
      .set('content-type', 'application/octet-stream')
      .send(Buffer.alloc(live.LIVE_MAX_BODY + 1));
    expect(big.status).toBe(413);
  });

  it('refuses forged, expired or escaping URLs with no call to the computer', async () => {
    const path = await mint();
    const forged = path.replace(/\.[\w-]{32}\/$/, `.${'A'.repeat(32)}/`);
    expect((await request(app).get(forged)).status).toBe(404);
    const { token } = live.mintLiveToken(
      'u1',
      'mi-app',
      5173,
      Date.now() - live.LIVE_TTL_MS - 5000
    );
    expect((await request(app).get(`/imagine/live/${token}/`)).status).toBe(404);
    const esc = await request(app).get(`${path}..%2F..%2Fcomputers`);
    expect(esc.status).toBe(400);
    // («%2e%2e» segments are resolved by any URL parser before they reach us.)
    expect(client.preview).not.toHaveBeenCalled();
  });

  it('keeps redirects under the prefix and adds the trailing slash', async () => {
    const path = await mint();
    const res = await request(app).get(`${path}go/deep`);
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('../login');
    const bare = await request(app).get(path.slice(0, -1));
    expect(bare.status).toBe(302);
    expect(live.rewriteLocation('/', '/login')).toBe('./login');
    expect(live.rewriteLocation('/a/b/', 'http://localhost:5173/x')).toBe('../../x');
    expect(live.rewriteLocation('/a', 'https://example.com/')).toBe('https://example.com/');
  });

  it('a sleeping computer says so; the flag off hides everything', async () => {
    const path = await mint();
    client.preview.mockRejectedValueOnce(new ComputerServiceError('asleep', 409));
    const asleep = await request(app).get(path);
    expect(asleep.status).toBe(503);
    expect(asleep.text).toContain('dormida');
    delete process.env.IMAGINE_FACTORY;
    expect((await request(app).get(path)).status).toBe(404);
    expect(
      (await request(app).post('/imagine/factory/live').set(auth).send({ slug: 'a', port: 5173 }))
        .status
    ).toBe(404);
  });
});
