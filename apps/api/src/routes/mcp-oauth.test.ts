import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  memoryOAuthStore,
  startOAuthFixture,
  type OAuthFixture,
} from '../lib/mcp/__fixtures__/oauth-server';

process.env.JWT_SECRET = 'test-jwt-secret-at-least-32-chars-long';
process.env.ENCRYPTION_SECRET = 'test-encryption-secret-at-least-32-chars';
process.env.ENCRYPTION_SALT = 'test-salt-16-chars-min';
process.env.WEB_URL = 'http://localhost:3000';

const TOKEN = jwt.sign({ userId: 'user-a' }, process.env.JWT_SECRET);
const auth = { Authorization: `Bearer ${TOKEN}` };

type Row = Record<string, unknown> & { id: string; userId: string };
const rows: Row[] = [];
const mockPrisma = vi.hoisted(() => ({
  mcpServer: {
    findMany: vi.fn(),
    findFirst: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    deleteMany: vi.fn(),
    count: vi.fn(),
  },
}));
vi.mock('../lib/db', () => ({ prisma: mockPrisma }));

const { default: oauthRoutes, oauthDeps, popupHtml } = await import('./mcp-oauth');
const { default: mcpRoutes } = await import('./mcp');
const { createGuardedFetch } = await import('../lib/mcp/guarded-fetch');

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  (req as unknown as { log: unknown }).log = { error: vi.fn(), info: vi.fn(), warn: vi.fn() };
  next();
});
app.use('/mcp', oauthRoutes);
app.use('/mcp', mcpRoutes);

function matches(row: Row, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([k, v]) => {
    if (v && typeof v === 'object' && 'not' in (v as object))
      return row[k] !== null && row[k] !== undefined;
    return row[k] === v;
  });
}

let fx: OAuthFixture;
let mem: ReturnType<typeof memoryOAuthStore>;

describe('connectors directory + OAuth routes', () => {
  beforeAll(async () => {
    fx = await startOAuthFixture();
  });
  afterAll(async () => {
    await fx.close();
  });
  beforeEach(() => {
    rows.length = 0;
    mem = memoryOAuthStore();
    oauthDeps.store = mem.store;
    oauthDeps.fetch = createGuardedFetch({ allowPrivate: true });
    process.env.MCP_ALLOW_PRIVATE_NETWORKS = 'true';
    mockPrisma.mcpServer.findMany.mockImplementation(async ({ where }) =>
      rows.filter((r) => matches(r, where))
    );
    mockPrisma.mcpServer.findFirst.mockImplementation(
      async ({ where }) => rows.find((r) => matches(r, where)) ?? null
    );
    mockPrisma.mcpServer.count.mockImplementation(
      async ({ where }) => rows.filter((r) => matches(r, where)).length
    );
    mockPrisma.mcpServer.create.mockImplementation(async ({ data }) => {
      const row = {
        id: `00000000-0000-4000-8000-00000000000${rows.length + 1}`,
        enabled: true,
        toolsCache: [],
        disabledTools: [],
        autoApprovedTools: [],
        authHeaderName: null,
        encryptedSecret: null,
        maskedSecret: null,
        lastError: null,
        toolsFetchedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
        ...data,
      } as Row;
      rows.push(row);
      return row;
    });
    mockPrisma.mcpServer.update.mockImplementation(async ({ where, data }) => {
      const row = rows.find((r) => r.id === where.id)!;
      Object.assign(row, data);
      return row;
    });
    mockPrisma.mcpServer.deleteMany.mockImplementation(async ({ where }) => {
      const i = rows.findIndex((r) => matches(r, where));
      if (i < 0) return { count: 0 };
      rows.splice(i, 1);
      return { count: 1 };
    });
  });

  it('requires authentication for the directory and start', async () => {
    expect((await request(app).get('/mcp/directory')).status).toBe(401);
    expect((await request(app).post('/mcp/oauth/start').send({ catalogId: 'linear' })).status).toBe(
      401
    );
  });

  it('lists the curated directory with the caller connection state', async () => {
    rows.push({
      id: 's1',
      userId: 'user-a',
      catalogId: 'notion',
      slug: 'notion',
      toolsCache: [
        { name: 'a', inputSchema: {} },
        { name: 'b', inputSchema: {} },
      ],
      disabledTools: ['b'],
      autoApprovedTools: [],
      lastError: null,
    });
    const res = await request(app).get('/mcp/directory').set(auth);
    expect(res.status).toBe(200);
    const notion = res.body.entries.find((e: { id: string }) => e.id === 'notion');
    expect(notion).toMatchObject({ serverId: 's1', toolCount: 2, enabledToolCount: 1 });
    const linear = res.body.entries.find((e: { id: string }) => e.id === 'linear');
    expect(linear).toMatchObject({
      serverId: null,
      toolCount: 0,
      url: 'https://mcp.linear.app/mcp',
    });
  });

  it('rejects an unknown connector and a private URL when the guard is on', async () => {
    expect(
      (await request(app).post('/mcp/oauth/start').set(auth).send({ catalogId: 'nope' })).status
    ).toBe(404);
    delete process.env.MCP_ALLOW_PRIVATE_NETWORKS;
    const res = await request(app)
      .post('/mcp/oauth/start')
      .set(auth)
      .send({ url: 'http://127.0.0.1:9/mcp', name: 'Local' });
    expect(res.status).toBe(400);
  });

  it('runs the whole popup flow: start → consent → callback → server with tools → revoke', async () => {
    const start = await request(app)
      .post('/mcp/oauth/start')
      .set(auth)
      .send({ url: fx.mcpUrl, name: 'Fixture' });
    expect(start.status).toBe(200);
    const cookie = start.headers['set-cookie']![0]!;
    expect(cookie).toMatch(/r8e_mcp_oauth=.*HttpOnly/);
    const state = new URL(start.body.authorizationUrl).searchParams.get('state')!;
    const code = fx.approve(start.body.authorizationUrl);

    // Another browser (no cookie) cannot finish it.
    const stolen = await request(app).get(`/mcp/oauth/callback?code=${code}&state=${state}`);
    expect(stolen.status).toBe(400);

    const start2 = await request(app)
      .post('/mcp/oauth/start')
      .set(auth)
      .send({ url: fx.mcpUrl, name: 'Fixture' });
    const cookie2 = start2.headers['set-cookie']![0]!.split(';')[0]!;
    const state2 = new URL(start2.body.authorizationUrl).searchParams.get('state')!;
    const code2 = fx.approve(start2.body.authorizationUrl);
    const cb = await request(app)
      .get(`/mcp/oauth/callback?code=${code2}&state=${state2}`)
      .set('Cookie', cookie2);
    expect(cb.status).toBe(200);
    expect(cb.headers['content-security-policy']).toMatch(/script-src 'sha256-/);
    expect(cb.headers['cross-origin-opener-policy']).toBe('unsafe-none');
    expect(cb.text).toContain('"ok":true');
    expect(cb.text).toContain('"http://localhost:3000"');

    expect(rows).toHaveLength(1);
    const server = rows[0]!;
    expect(server).toMatchObject({ userId: 'user-a', authType: 'oauth', url: fx.mcpUrl });
    expect((server.toolsCache as unknown[]).length).toBeGreaterThan(0);
    expect(mem.grants.get(server.id)).toBeDefined();

    // The list never leaks tokens.
    const list = await request(app).get('/mcp/servers').set(auth);
    expect(JSON.stringify(list.body)).not.toMatch(/at_|rt_/);
    expect(list.body.servers[0].auth.type).toBe('oauth');

    // Refresh tools through the OAuth token.
    const refreshed = await request(app).post(`/mcp/servers/${server.id}/refresh`).set(auth);
    expect(refreshed.body.ok).toBe(true);

    // Replay of the same callback fails (single use).
    const replay = await request(app)
      .get(`/mcp/oauth/callback?code=${code2}&state=${state2}`)
      .set('Cookie', cookie2);
    expect(replay.status).toBe(400);

    // Disconnect revokes at the provider.
    const del = await request(app).delete(`/mcp/servers/${server.id}`).set(auth);
    expect(del.status).toBe(204);
    expect(fx.revoked.length).toBe(2);
  });

  it('the popup page escapes its payload and targets only the web origin', () => {
    const { html, csp } = popupHtml({ type: 'mcp-oauth', ok: false, error: '</script><b>x' });
    expect(html).not.toContain('</script><b>');
    expect(csp).toMatch(/^default-src 'none'; script-src 'sha256-/);
  });
});
