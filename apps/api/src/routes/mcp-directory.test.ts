import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  memoryOAuthStore,
  startOAuthFixture,
  type OAuthFixture,
} from '../lib/mcp/__fixtures__/oauth-server';
import { startFixtureServer, type FixtureServer } from '../lib/mcp/__fixtures__/mcp-server';

process.env.JWT_SECRET = 'test-jwt-secret-at-least-32-chars-long';
process.env.ENCRYPTION_SECRET = 'test-encryption-secret-at-least-32-chars';
process.env.ENCRYPTION_SALT = 'test-salt-16-chars-min';
process.env.WEB_URL = 'http://localhost:3000';

const TOKEN = jwt.sign({ userId: 'user-a' }, process.env.JWT_SECRET);
const auth = { Authorization: `Bearer ${TOKEN}` };

type Row = Record<string, unknown> & { id: string };
const servers: Row[] = [];
const registry: Row[] = [];
let registryDown = false;

const mockPrisma = vi.hoisted(() => ({
  mcpServer: {
    findMany: vi.fn(),
    findFirst: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    count: vi.fn(),
  },
  mcpRegistryServer: { findMany: vi.fn(), findUnique: vi.fn() },
}));
vi.mock('../lib/db', () => ({ prisma: mockPrisma }));

const { default: oauthRoutes, oauthDeps } = await import('./mcp-oauth');
const { clearRegistryCache, getRegistryIconSource } = await import('../lib/mcp/registry');
const { createGuardedFetch } = await import('../lib/mcp/guarded-fetch');

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  (req as unknown as { log: unknown }).log = { error: vi.fn(), info: vi.fn(), warn: vi.fn() };
  next();
});
app.use('/mcp', oauthRoutes);

function matches(row: Row, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([k, v]) => {
    if (v && typeof v === 'object' && 'not' in (v as object)) return row[k] != null;
    return row[k] === v;
  });
}

/** Enough of Prisma's `where` for the registry visibility filter. */
function visible(row: Row, where: Record<string, unknown>): boolean {
  const w = where as { ok: boolean; auth: { in: string[] }; lastOkAt: { gte: Date } };
  return (
    row.ok === w.ok &&
    w.auth.in.includes(row.auth as string) &&
    (row.lastOkAt as Date).getTime() >= w.lastOkAt.gte.getTime()
  );
}

function reg(name: string, extra: Partial<Row> = {}): Row {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  return {
    id: `reg:io.${slug}-mcp`,
    registryName: `io.${slug}/mcp`,
    name,
    description: `${name} from the registry.`,
    category: 'other',
    url: `https://mcp.${slug}.io/mcp`,
    transport: 'streamable-http',
    auth: 'oauth',
    websiteUrl: `https://${slug}.io/`,
    iconUrl: null,
    version: '1',
    ok: true,
    lastError: null,
    checkedAt: new Date(),
    lastOkAt: new Date(),
    ...extra,
  };
}

let fx: OAuthFixture;
let open: FixtureServer;

describe('GET /mcp/directory with the MCP Registry', () => {
  beforeAll(async () => {
    fx = await startOAuthFixture();
    open = await startFixtureServer('streamable');
  });
  afterAll(async () => {
    await Promise.all([fx.close(), open.close()]);
  });
  beforeEach(() => {
    servers.length = 0;
    registry.length = 0;
    registryDown = false;
    clearRegistryCache();
    delete process.env.MCP_REGISTRY_INCLUDE_OPEN;
    process.env.MCP_ALLOW_PRIVATE_NETWORKS = 'true';
    oauthDeps.store = memoryOAuthStore().store;
    oauthDeps.fetch = createGuardedFetch({ allowPrivate: true });
    mockPrisma.mcpServer.findMany.mockImplementation(async ({ where }) =>
      servers.filter((r) => matches(r, where))
    );
    mockPrisma.mcpServer.findFirst.mockImplementation(
      async ({ where }) => servers.find((r) => matches(r, where)) ?? null
    );
    mockPrisma.mcpServer.count.mockImplementation(async () => servers.length);
    mockPrisma.mcpServer.create.mockImplementation(async ({ data }) => {
      const row = {
        id: `00000000-0000-4000-8000-00000000000${servers.length + 1}`,
        toolsCache: [],
        disabledTools: [],
        autoApprovedTools: [],
        lastError: null,
        ...data,
      } as Row;
      servers.push(row);
      return row;
    });
    mockPrisma.mcpServer.update.mockImplementation(async ({ where, data }) => {
      const row = servers.find((r) => r.id === where.id)!;
      Object.assign(row, data);
      return row;
    });
    mockPrisma.mcpRegistryServer.findMany.mockImplementation(async ({ where }) => {
      if (registryDown) throw new Error('db down');
      return registry.filter((r) => visible(r, where));
    });
    mockPrisma.mcpRegistryServer.findUnique.mockImplementation(
      async ({ where }) => registry.find((r) => r.id === where.id) ?? null
    );
  });

  it('lists curated first, then connected registry entries, then the rest alphabetically', async () => {
    registry.push(
      reg('Zeta'),
      reg('alpha', { iconUrl: 'https://alpha.io/icon.png', category: 'data' }),
      reg('Mid'),
      reg('Stale', { lastOkAt: new Date('2020-01-01') }),
      reg('Open', { auth: 'none' }),
      reg('Broken', { ok: false })
    );
    servers.push({
      id: 's-zeta',
      userId: 'user-a',
      catalogId: 'reg:io.zeta-mcp',
      slug: 'zeta',
      name: 'Zeta',
      toolsCache: [{ name: 'a', inputSchema: {} }],
      disabledTools: [],
      autoApprovedTools: [],
      lastError: null,
    });
    const res = await request(app).get('/mcp/directory?limit=200').set(auth);
    expect(res.status).toBe(200);
    const ids: string[] = res.body.entries.map((e: { id: string }) => e.id);
    const firstRegistry = ids.findIndex((id) => id.startsWith('reg:'));
    expect(ids.slice(0, firstRegistry).every((id) => !id.startsWith('reg:'))).toBe(true);
    expect(ids.slice(firstRegistry)).toEqual([
      'reg:io.zeta-mcp',
      'reg:io.alpha-mcp',
      'reg:io.mid-mcp',
    ]);
    const zeta = res.body.entries[firstRegistry];
    expect(zeta).toMatchObject({ source: 'registry', serverId: 's-zeta', toolCount: 1 });
    expect(zeta.description).toEqual({ es: '', en: 'Zeta from the registry.' });
    const alpha = res.body.entries.find((e: { id: string }) => e.id === 'reg:io.alpha-mcp');
    expect(alpha.logo).toEqual({
      kind: 'img',
      url: '/api/mcp/directory/reg%3Aio.alpha-mcp/icon',
    });
    expect(zeta.logo).toBeUndefined();
    expect(res.body.entries[0]).toMatchObject({ source: 'curated' });
    expect(res.body.total).toBe(ids.length);
    expect(res.body.nextCursor).toBeNull();
    expect(res.body.categories.data).toBeGreaterThanOrEqual(1);
    expect(res.body.categories.other).toBe(2);
    expect(res.body.unlisted).toEqual([]);
  });

  it('searches (case and accents ignored), filters by category and pages', async () => {
    registry.push(reg('Notas Rápidas', { description: 'Quick notes' }), reg('Other one'));
    const search = await request(app).get('/mcp/directory?q=RAPIDAS').set(auth);
    expect(search.body.entries.map((e: { name: string }) => e.name)).toEqual(['Notas Rápidas']);
    expect(search.body.total).toBe(1);
    // Spanish curated descriptions are searched too.
    const es = await request(app).get('/mcp/directory?q=tableros').set(auth);
    expect(es.body.entries.map((e: { id: string }) => e.id)).toContain('miro');

    const cat = await request(app).get('/mcp/directory?category=other').set(auth);
    expect(cat.body.entries.every((e: { category: string }) => e.category === 'other')).toBe(true);
    expect(cat.body.total).toBe(2);

    const p1 = await request(app).get('/mcp/directory?limit=5').set(auth);
    expect(p1.body.entries).toHaveLength(5);
    expect(p1.body.nextCursor).toBe('5');
    const p2 = await request(app).get('/mcp/directory?limit=5&cursor=5').set(auth);
    const p2b = await request(app).get('/mcp/directory?limit=5&offset=5').set(auth);
    expect(p2.body.entries[0].id).toBe(p2b.body.entries[0].id);
    expect(p2.body.entries[0].id).not.toBe(p1.body.entries[0].id);
    expect((await request(app).get('/mcp/directory?limit=999').set(auth)).status).toBe(400);
  });

  it('lists servers without sign-in only when enabled', async () => {
    registry.push(reg('Open', { auth: 'none' }));
    const off = await request(app).get('/mcp/directory?q=open').set(auth);
    expect(off.body.total).toBe(0);
    process.env.MCP_REGISTRY_INCLUDE_OPEN = 'true';
    clearRegistryCache();
    const on = await request(app).get('/mcp/directory?q=open').set(auth);
    expect(on.body.entries[0]).toMatchObject({ id: 'reg:io.open-mcp', auth: 'none' });
  });

  it('still serves the curated list (and the last good snapshot) when the store fails', async () => {
    registry.push(reg('Cached'));
    const first = await request(app).get('/mcp/directory?q=cached').set(auth);
    expect(first.body.total).toBe(1);
    registryDown = true;
    clearRegistryCache();
    const res = await request(app).get('/mcp/directory').set(auth);
    expect(res.status).toBe(200);
    expect(res.body.entries.find((e: { id: string }) => e.id === 'linear')).toBeDefined();
  });

  it('reports connected servers whose entry left the directory', async () => {
    servers.push({ id: 's-gone', userId: 'user-a', catalogId: 'reg:io.gone-mcp', slug: 'g' });
    const res = await request(app).get('/mcp/directory').set(auth);
    expect(res.body.unlisted).toEqual(['reg:io.gone-mcp']);
  });

  it('«Conectar» on a registry entry reuses the OAuth popup flow', async () => {
    registry.push(reg('Fixture', { url: fx.mcpUrl }));
    const start = await request(app)
      .post('/mcp/oauth/start')
      .set(auth)
      .send({ catalogId: 'reg:io.fixture-mcp' });
    expect(start.status).toBe(200);
    const authUrl = new URL(start.body.authorizationUrl);
    expect(authUrl.searchParams.get('code_challenge_method')).toBe('S256');
    expect(fx.registrations).toHaveLength(1);
    // Unknown or unlisted registry ids are refused.
    registry[0]!.ok = false;
    clearRegistryCache();
    const gone = await request(app)
      .post('/mcp/oauth/start')
      .set(auth)
      .send({ catalogId: 'reg:io.fixture-mcp' });
    expect(gone.status).toBe(404);
  });

  it('«Conectar» on a server without sign-in saves it directly and lists its tools', async () => {
    process.env.MCP_REGISTRY_INCLUDE_OPEN = 'true';
    registry.push(reg('Open', { auth: 'none', url: open.url }));
    const res = await request(app)
      .post('/mcp/oauth/start')
      .set(auth)
      .send({ catalogId: 'reg:io.open-mcp' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ connected: true, name: 'Open' });
    expect(servers[0]).toMatchObject({
      authType: 'none',
      catalogId: 'reg:io.open-mcp',
      url: open.url,
      lastError: null,
    });
    expect((servers[0]!.toolsCache as unknown[]).length).toBeGreaterThan(0);
  });

  it('exposes the stored icon URL to the icon route', async () => {
    registry.push(reg('Iconic', { iconUrl: 'https://iconic.io/i.png' }));
    expect(await getRegistryIconSource('reg:io.iconic-mcp')).toBe('https://iconic.io/i.png');
    expect(await getRegistryIconSource('reg:io.nothing-mcp')).toBeNull();
    expect(await getRegistryIconSource('linear')).toBeNull();
  });
});
