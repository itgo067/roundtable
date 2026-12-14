import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

process.env.JWT_SECRET = 'test-jwt-secret-at-least-32-chars-long';
const auth = { Authorization: `Bearer ${jwt.sign({ userId: 'user-a' }, process.env.JWT_SECRET)}` };

const mockPrisma = vi.hoisted(() => ({
  factoryAgentPrefs: { findUnique: vi.fn(), upsert: vi.fn() },
}));
vi.mock('../lib/db', () => ({ prisma: mockPrisma }));
/** The person's computer as these routes see it. */
const fake = vi.hoisted(() => ({
  state: 'running' as string,
  status: { claude: '{"loggedIn":true}', codex: '__RT_MISSING__\n' },
  woke: 0,
}));
vi.mock('../lib/computer/provider', () => ({
  computerClient: () => ({
    state: async (userId: string) => ({ userId, state: fake.state, plan: null }),
    exec: async (_u: string, i: { command: string }) => ({
      exitCode: 0,
      stdout: i.command.includes('claude auth status') ? fake.status.claude : fake.status.codex,
      stderr: '',
    }),
  }),
}));
vi.mock('../lib/computer/service', () => ({
  wakeComputer: async () => {
    fake.woke++;
    fake.state = 'running';
  },
}));

const { default: router } = await import('./provider-agents');
const app = express();
app.use(express.json());
app.use('/providers/agents', router);

describe('«Agentes de tu computadora» (Providers)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fake.state = 'running';
    fake.woke = 0;
    mockPrisma.factoryAgentPrefs.findUnique.mockResolvedValue({ enabled: ['claude-code'] });
  });
  afterEach(() => {
    delete process.env.IMAGINE_AGENT_CLIS;
  });

  it('is off unless the instance enables it', async () => {
    const res = await request(app).get('/providers/agents').set(auth);
    expect(res.body).toEqual({ enabled: false, computer: 'none', agents: [] });
    const put = await request(app).put('/providers/agents/codex').set(auth).send({ on: true });
    expect(put.status).toBe(404);
  });

  it('lists the agents in the computer (each CLI asked) with their switch', async () => {
    process.env.IMAGINE_AGENT_CLIS = 'true';
    const res = await request(app).get('/providers/agents').set(auth);
    expect(res.body).toEqual({
      enabled: true,
      computer: 'running',
      agents: [
        { id: 'claude-code', label: 'Claude Code', installed: true, signedIn: true, on: true },
        { id: 'codex', label: 'Codex', installed: false, signedIn: false, on: false },
      ],
    });
  });

  it('does not wake a sleeping computer just to look, unless asked', async () => {
    process.env.IMAGINE_AGENT_CLIS = 'true';
    fake.state = 'stopped';
    const res = await request(app).get('/providers/agents').set(auth);
    expect(res.body).toMatchObject({ computer: 'asleep', agents: [] });
    expect(fake.woke).toBe(0);
    const woken = await request(app).get('/providers/agents?wake=1').set(auth);
    expect(woken.body.computer).toBe('running');
    expect(fake.woke).toBe(1);
  });

  it('switches an agent on and off; unknown agents are refused', async () => {
    process.env.IMAGINE_AGENT_CLIS = 'true';
    mockPrisma.factoryAgentPrefs.upsert.mockResolvedValue({});
    const on = await request(app).put('/providers/agents/codex').set(auth).send({ on: true });
    expect(on.body).toEqual({ id: 'codex', on: true });
    expect(mockPrisma.factoryAgentPrefs.upsert).toHaveBeenLastCalledWith({
      where: { userId: 'user-a' },
      create: { userId: 'user-a', enabled: ['claude-code', 'codex'] },
      update: { enabled: ['claude-code', 'codex'] },
    });
    await request(app).put('/providers/agents/claude-code').set(auth).send({ on: false });
    expect(mockPrisma.factoryAgentPrefs.upsert).toHaveBeenLastCalledWith(
      expect.objectContaining({ update: { enabled: [] } })
    );
    expect(
      (await request(app).put('/providers/agents/cursor').set(auth).send({ on: true })).status
    ).toBe(400);
    expect(
      (await request(app).put('/providers/agents/codex').set(auth).send({ on: 'yes' })).status
    ).toBe(400);
  });
});
