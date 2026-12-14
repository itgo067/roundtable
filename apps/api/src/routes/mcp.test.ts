import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { decrypt, encrypt } from '@chat/crypto';
import { startFixtureServer, type FixtureServer } from '../lib/mcp/__fixtures__/mcp-server';

process.env.JWT_SECRET = 'test-jwt-secret-at-least-32-chars-long';
process.env.ENCRYPTION_SECRET = 'test-encryption-secret-at-least-32-chars';
process.env.ENCRYPTION_SALT = 'test-salt-16-chars-min';

const TOKEN = jwt.sign({ userId: 'user-a' }, process.env.JWT_SECRET);
const auth = { Authorization: `Bearer ${TOKEN}` };

const mockPrisma = vi.hoisted(() => ({
  mcpServer: {
    findMany: vi.fn(),
    findFirst: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    deleteMany: vi.fn(),
  },
}));
vi.mock('../lib/db', () => ({ prisma: mockPrisma }));

const { default: mcpRoutes } = await import('./mcp');
const { openApproval } = await import('../lib/mcp/approvals');

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  (req as unknown as { log: unknown }).log = { error: vi.fn(), info: vi.fn(), warn: vi.fn() };
  next();
});
app.use('/mcp', mcpRoutes);

function dbRow(overrides: Record<string, unknown> = {}) {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    userId: 'user-a',
    name: 'GitHub',
    slug: 'github',
    url: 'https://mcp.example.com/mcp',
    transport: 'auto',
    authType: 'bearer',
    authHeaderName: null,
    encryptedSecret: encrypt('ghp_supersecret'),
    maskedSecret: 'ghp_...cret',
    enabled: true,
    toolsCache: [
      { name: 'search', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } },
      { name: 'create_issue', inputSchema: { type: 'object' } },
    ],
    toolsFetchedAt: null,
    disabledTools: [],
    autoApprovedTools: [],
    lastError: null,
    createdAt: new Date('2026-11-08T00:00:00Z'),
    updatedAt: new Date('2026-11-08T00:00:00Z'),
    ...overrides,
  };
}

describe('mcp routes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.MCP_ALLOW_PRIVATE_NETWORKS;
  });

  it('requires authentication', async () => {
    const res = await request(app).get('/mcp/servers');
    expect(res.status).toBe(401);
    expect(mockPrisma.mcpServer.findMany).not.toHaveBeenCalled();
  });

  it("lists only the caller's servers without leaking secrets", async () => {
    mockPrisma.mcpServer.findMany.mockResolvedValue([dbRow()]);
    const res = await request(app).get('/mcp/servers').set(auth);
    expect(res.status).toBe(200);
    expect(mockPrisma.mcpServer.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: 'user-a' } })
    );
    const body = JSON.stringify(res.body);
    expect(body).not.toContain('ghp_supersecret');
    expect(body).not.toContain('encryptedSecret');
    expect(res.body.servers[0].auth).toEqual({
      type: 'bearer',
      headerName: null,
      masked: 'ghp_...cret',
    });
    expect(res.body.servers[0].tools).toEqual([
      expect.objectContaining({ name: 'search', readOnly: true, offered: true }),
      expect.objectContaining({
        name: 'create_issue',
        exposedName: 'mcp__github__create_issue',
        readOnly: false,
        offered: true,
        needsApproval: true,
      }),
    ]);
  });

  it('creates a server with an encrypted token and a unique slug', async () => {
    mockPrisma.mcpServer.findMany.mockResolvedValue([{ slug: 'github' }]);
    mockPrisma.mcpServer.create.mockImplementation(async ({ data }) => dbRow(data));
    const res = await request(app)
      .post('/mcp/servers')
      .set(auth)
      .send({
        name: 'GitHub',
        url: 'https://mcp.example.com/mcp',
        auth: { type: 'bearer', secret: 'tok-abcdefgh' },
      });
    expect(res.status).toBe(201);
    const data = mockPrisma.mcpServer.create.mock.calls[0]![0].data;
    expect(data.userId).toBe('user-a');
    expect(data.slug).toBe('github_2');
    expect(data.encryptedSecret).not.toContain('tok-abcdefgh');
    expect(decrypt(data.encryptedSecret)).toBe('tok-abcdefgh');
    expect(JSON.stringify(res.body)).not.toContain('tok-abcdefgh');
  });

  it('rejects private, metadata and plain-http URLs', async () => {
    for (const url of [
      'https://127.0.0.1/mcp',
      'https://169.254.169.254/',
      'https://[::ffff:10.0.0.1]/',
      'http://mcp.example.com/',
      'https://localhost/mcp',
    ]) {
      const res = await request(app).post('/mcp/servers').set(auth).send({ name: 'x', url });
      expect(res.status, url).toBe(400);
    }
    expect(mockPrisma.mcpServer.create).not.toHaveBeenCalled();
  });

  it('allows private URLs when MCP_ALLOW_PRIVATE_NETWORKS=true', async () => {
    process.env.MCP_ALLOW_PRIVATE_NETWORKS = 'true';
    mockPrisma.mcpServer.findMany.mockResolvedValue([]);
    mockPrisma.mcpServer.create.mockImplementation(async ({ data }) => dbRow(data));
    const res = await request(app)
      .post('/mcp/servers')
      .set(auth)
      .send({ name: 'LAN', url: 'http://192.168.1.20:8080/mcp' });
    expect(res.status).toBe(201);
  });

  it('requires a secret for bearer auth and validates header names', async () => {
    let res = await request(app)
      .post('/mcp/servers')
      .set(auth)
      .send({ name: 'x', url: 'https://mcp.example.com', auth: { type: 'bearer' } });
    expect(res.status).toBe(400);
    res = await request(app)
      .post('/mcp/servers')
      .set(auth)
      .send({
        name: 'x',
        url: 'https://mcp.example.com',
        auth: { type: 'header', headerName: 'Host', secret: 'v' },
      });
    expect(res.status).toBe(400);
  });

  it('enforces the per-user server limit', async () => {
    mockPrisma.mcpServer.findMany.mockResolvedValue(
      Array.from({ length: 10 }, (_, i) => ({ slug: `s${i}` }))
    );
    const res = await request(app)
      .post('/mcp/servers')
      .set(auth)
      .send({ name: 'x', url: 'https://mcp.example.com' });
    expect(res.status).toBe(409);
  });

  it("returns 404 for another user's server on update, delete and toggle", async () => {
    mockPrisma.mcpServer.findFirst.mockResolvedValue(null);
    mockPrisma.mcpServer.deleteMany.mockResolvedValue({ count: 0 });
    const id = '22222222-2222-4222-8222-222222222222';
    expect(
      (await request(app).patch(`/mcp/servers/${id}`).set(auth).send({ enabled: false })).status
    ).toBe(404);
    expect((await request(app).delete(`/mcp/servers/${id}`).set(auth)).status).toBe(404);
    expect(
      (
        await request(app)
          .patch(`/mcp/servers/${id}/tools`)
          .set(auth)
          .send({ name: 'a', enabled: false })
      ).status
    ).toBe(404);
    expect(mockPrisma.mcpServer.findFirst).toHaveBeenCalledWith({
      where: { id, userId: 'user-a' },
    });
    expect(mockPrisma.mcpServer.deleteMany).toHaveBeenCalledWith({
      where: { id, userId: 'user-a' },
    });
    expect(mockPrisma.mcpServer.update).not.toHaveBeenCalled();
  });

  it('keeps the stored secret when auth is edited without a new one, and drops the tool cache on URL change', async () => {
    const existing = dbRow();
    mockPrisma.mcpServer.findFirst.mockResolvedValue(existing);
    mockPrisma.mcpServer.update.mockImplementation(async ({ data }) => dbRow(data));
    const res = await request(app)
      .patch(`/mcp/servers/${existing.id}`)
      .set(auth)
      .send({ url: 'https://mcp.example.com/v2/mcp', auth: { type: 'bearer' } });
    expect(res.status).toBe(200);
    const data = mockPrisma.mcpServer.update.mock.calls[0]![0].data;
    expect(data.encryptedSecret).toBeUndefined();
    expect(data.authType).toBe('bearer');
    expect(data.toolsCache).toEqual([]);
  });

  it('never moves a stored secret to another host', async () => {
    const existing = dbRow();
    mockPrisma.mcpServer.findFirst.mockResolvedValue(existing);
    for (const body of [
      { url: 'https://attacker.example/mcp' },
      { url: 'https://attacker.example/mcp', auth: { type: 'bearer' } },
    ]) {
      const res = await request(app).patch(`/mcp/servers/${existing.id}`).set(auth).send(body);
      expect(res.status).toBe(400);
    }
    expect(mockPrisma.mcpServer.update).not.toHaveBeenCalled();
    // With a new secret the move is fine.
    mockPrisma.mcpServer.update.mockImplementation(async ({ data }) => dbRow(data));
    const ok = await request(app)
      .patch(`/mcp/servers/${existing.id}`)
      .set(auth)
      .send({ url: 'https://new.example/mcp', auth: { type: 'bearer', secret: 'new-token-123' } });
    expect(ok.status).toBe(200);
  });

  it('toggles enable and auto-approve per tool', async () => {
    const existing = dbRow({ disabledTools: ['search'] });
    mockPrisma.mcpServer.findFirst.mockResolvedValue(existing);
    mockPrisma.mcpServer.update.mockImplementation(async ({ data }) => dbRow(data));
    await request(app)
      .patch(`/mcp/servers/${existing.id}/tools`)
      .set(auth)
      .send({ name: 'search', enabled: true });
    expect(mockPrisma.mcpServer.update.mock.calls[0]![0].data).toEqual({ disabledTools: [] });
    const res = await request(app)
      .patch(`/mcp/servers/${existing.id}/tools`)
      .set(auth)
      .send({ name: 'create_issue', autoApprove: true });
    expect(mockPrisma.mcpServer.update.mock.calls[1]![0].data).toEqual({
      autoApprovedTools: ['create_issue'],
    });
    expect(res.body.tools.find((t: { name: string }) => t.name === 'create_issue').offered).toBe(
      true
    );
  });

  describe('connection tests against a real MCP server', () => {
    let server: FixtureServer;
    beforeAll(async () => {
      server = await startFixtureServer('streamable');
    });
    afterAll(async () => {
      await server.close();
    });

    it('refreshes the tool cache of a stored server', async () => {
      process.env.MCP_ALLOW_PRIVATE_NETWORKS = 'true';
      const existing = dbRow({ url: server.url, toolsCache: null });
      mockPrisma.mcpServer.findFirst.mockResolvedValue(existing);
      mockPrisma.mcpServer.update.mockImplementation(async ({ data }) =>
        dbRow({ ...existing, ...data })
      );
      const res = await request(app).post(`/mcp/servers/${existing.id}/refresh`).set(auth);
      expect(res.status).toBe(200);
      expect(res.body.ok).toBe(true);
      expect(res.body.server.tools.map((t: { name: string }) => t.name)).toContain('echo');
      expect(server.lastHeaders().authorization).toBe('Bearer ghp_supersecret');
    });

    it('records the error when the server is unreachable', async () => {
      const existing = dbRow({ url: 'https://10.1.2.3/mcp' });
      mockPrisma.mcpServer.findFirst.mockResolvedValue(existing);
      mockPrisma.mcpServer.update.mockImplementation(async ({ data }) =>
        dbRow({ ...existing, ...data })
      );
      const res = await request(app).post(`/mcp/servers/${existing.id}/refresh`).set(auth);
      expect(res.body.ok).toBe(false);
      expect(mockPrisma.mcpServer.update.mock.calls[0]![0].data.lastError).toMatch(
        /private_network/
      );
    });

    it('never sends a stored secret to an address typed in the test form', async () => {
      process.env.MCP_ALLOW_PRIVATE_NETWORKS = 'true';
      mockPrisma.mcpServer.findFirst.mockResolvedValue(dbRow()); // stored for mcp.example.com
      await request(app)
        .post('/mcp/test')
        .set(auth)
        .send({
          url: server.url,
          auth: { type: 'header', headerName: 'X-Api-Key' },
          serverId: '11111111-1111-4111-8111-111111111111',
        });
      expect(server.lastHeaders()['x-api-key']).toBeUndefined();
    });

    it('tests an unsaved configuration, reusing the stored secret when editing', async () => {
      process.env.MCP_ALLOW_PRIVATE_NETWORKS = 'true';
      mockPrisma.mcpServer.findFirst.mockResolvedValue(dbRow({ url: server.url }));
      const res = await request(app)
        .post('/mcp/test')
        .set(auth)
        .send({
          url: server.url,
          auth: { type: 'header', headerName: 'X-Api-Key' },
          serverId: '11111111-1111-4111-8111-111111111111',
        });
      expect(res.status).toBe(200);
      expect(res.body.ok).toBe(true);
      expect(res.body.tools).toEqual(
        expect.arrayContaining([
          { name: 'echo', description: 'Echo the text back', readOnly: true },
        ])
      );
      expect(server.lastHeaders()['x-api-key']).toBe('ghp_supersecret');
    });
  });

  describe('POST /mcp/approvals/:callId', () => {
    const CONV = '22222222-2222-4222-8222-222222222222';
    const OTHER_TOKEN = jwt.sign({ userId: 'user-b' }, process.env.JWT_SECRET!);

    it('requires authentication', async () => {
      const res = await request(app).post('/mcp/approvals/x').send({ approved: true });
      expect(res.status).toBe(401);
    });

    it('resolves a pending call once, then 404s', async () => {
      const pending = openApproval({ userId: 'user-a', conversationId: CONV })!;
      const res = await request(app)
        .post(`/mcp/approvals/${pending.callId}`)
        .set(auth)
        .send({ approved: true, conversationId: CONV });
      expect(res.status).toBe(200);
      await expect(pending.outcome).resolves.toBe('allowed');
      const again = await request(app)
        .post(`/mcp/approvals/${pending.callId}`)
        .set(auth)
        .send({ approved: false, conversationId: CONV });
      expect(again.status).toBe(404);
    });

    it("404s for another user's call and for a different conversation, leaving it pending", async () => {
      const pending = openApproval({ userId: 'user-a', conversationId: CONV })!;
      const other = await request(app)
        .post(`/mcp/approvals/${pending.callId}`)
        .set({ Authorization: `Bearer ${OTHER_TOKEN}` })
        .send({ approved: true, conversationId: CONV });
      expect(other.status).toBe(404);
      const wrongConv = await request(app)
        .post(`/mcp/approvals/${pending.callId}`)
        .set(auth)
        .send({ approved: true, conversationId: '33333333-3333-4333-8333-333333333333' });
      expect(wrongConv.status).toBe(404);
      const deny = await request(app)
        .post(`/mcp/approvals/${pending.callId}`)
        .set(auth)
        .send({ approved: false, conversationId: CONV });
      expect(deny.status).toBe(200);
      await expect(pending.outcome).resolves.toBe('denied');
    });
  });
});
