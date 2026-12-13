import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@chat/db';
// The service's own verifier (plain JS, no monorepo deps).
// @ts-expect-error -- plain .mjs without types, loaded by vitest
import * as serviceGrant from '../../../../../docker/computer/grant.mjs';

const mockPrisma = vi.hoisted(() => ({
  userComputer: { upsert: vi.fn(async () => ({})), deleteMany: vi.fn(async () => ({})) },
  // Linked to Google by default: a verified email.
  user: {
    findUnique: vi.fn(
      async (): Promise<{ googleId: string | null; githubId: string | null } | null> => ({
        googleId: 'g1',
        githubId: null,
      })
    ),
  },
}));
vi.mock('../db', () => ({ prisma: mockPrisma }));

const { signComputerGrant } = await import('./grant');
const { getComputerConfig, selfHostPool } = await import('./config');
const { createComputerClient, ComputerServiceError } = await import('./client');
const { createComputerProvider, setComputerClientForTests } = await import('./provider');
const service = await import('./service');

const TOKEN = 's'.repeat(40);
const PLAN = {
  id: 'free',
  vcpu: 0.5,
  ramGb: 1,
  diskGb: 5,
  persistent: true,
  idleMinutes: null,
  monthlyHours: null,
};
// What a grant carries to the service (no hour cap: the API enforces it).
const GRANTED = { id: 'free', vcpu: 0.5, ramGb: 1, diskGb: 5, persistent: true, idleMinutes: null };

function fakeClient(over: Record<string, unknown> = {}) {
  return {
    state: vi.fn(async (userId: string) => ({
      userId,
      state: 'running',
      plan: PLAN,
      lastActiveAt: null,
    })),
    wake: vi.fn(async (userId: string) => ({
      userId,
      state: 'running',
      plan: PLAN,
      container: 'rt-computer-x',
      volume: 'rt-home-x',
      lastActiveAt: '2026-11-10T10:00:00.000Z',
    })),
    sleep: vi.fn(async (userId: string) => ({ userId, state: 'stopped', plan: PLAN })),
    remove: vi.fn(async (userId: string) => ({ userId, state: 'absent' as const })),
    stats: vi.fn(async () => ({
      state: 'running',
      cpuPercent: 12.5,
      memory: { usedBytes: 100, limitBytes: 1000 },
      disk: { usedBytes: 10, limitBytes: 5000, overQuota: false },
      pids: 3,
      egressBytes: 0,
    })),
    exec: vi.fn(async () => ({
      exitCode: 0,
      timedOut: false,
      truncated: false,
      durationMs: 5,
      stdout: 'v24.22.2\n',
      stderr: '',
    })),
    readFile: vi.fn(),
    writeFile: vi.fn(),
    listDir: vi.fn(),
    list: vi.fn(async () => []),
    preview: vi.fn(),
    ...over,
  };
}

afterEach(() => {
  delete process.env.EDITION;
  delete process.env.COMPUTER_POOL_ENABLED;
  delete process.env.REQUIRE_EMAIL_VERIFICATION;
  setComputerClientForTests(undefined);
  vi.clearAllMocks();
});

describe('grants', () => {
  it('the API signs what the service verifies (parity), plan included', () => {
    const grant = signComputerGrant(TOKEN, 'user-1', PLAN);
    expect(serviceGrant.verifyGrant(grant, TOKEN)).toEqual({
      ok: true,
      sub: 'user-1',
      plan: GRANTED,
    });
    const ephemeral = signComputerGrant(TOKEN, 'user-1', {
      ...PLAN,
      persistent: false,
      idleMinutes: 10,
    });
    expect(serviceGrant.verifyGrant(ephemeral, TOKEN).plan).toEqual({
      ...GRANTED,
      persistent: false,
      idleMinutes: 10,
    });
    expect(serviceGrant.verifyGrant(grant, 'x'.repeat(40)).ok).toBe(false);
    const [v, body, sig] = grant.split('.');
    const tampered = JSON.parse(Buffer.from(body!, 'base64url').toString());
    tampered.plan.vcpu = 64;
    const forged = `${v}.${Buffer.from(JSON.stringify(tampered)).toString('base64url')}.${sig}`;
    expect(serviceGrant.verifyGrant(forged, TOKEN).reason).toBe('bad_signature');
  });

  it('grants expire within minutes', () => {
    const grant = signComputerGrant(TOKEN, 'user-1', null, Date.now() - 10 * 60_000);
    expect(serviceGrant.verifyGrant(grant, TOKEN).reason).toBe('expired');
  });
});

describe('config and provider', () => {
  it('needs a URL and a 32+ char token for the self service', () => {
    expect(getComputerConfig({})).toBeNull();
    expect(getComputerConfig({ COMPUTER_SERVICE_URL: 'http://computer:3000' })).toBeNull();
    expect(
      getComputerConfig({
        COMPUTER_SERVICE_URL: 'http://computer:3000/',
        COMPUTER_SERVICE_TOKEN: TOKEN,
      })
    ).toEqual({ provider: 'self', serviceUrl: 'http://computer:3000', token: TOKEN });
  });

  it('the only provider is our own computer service, and it is ready', () => {
    expect(
      createComputerProvider({ provider: 'self', serviceUrl: 'http://c:3000', token: TOKEN }).ready
    ).toBe(true);
  });

  it('self-host pool: on with a service, the whole server unless limits are set', () => {
    expect(selfHostPool({})).toBeNull();
    expect(
      selfHostPool({ COMPUTER_SERVICE_URL: 'http://c:3000', COMPUTER_POOL_ENABLED: 'false' })
    ).toBeNull();
    const full = selfHostPool({ COMPUTER_SERVICE_URL: 'http://c:3000' });
    expect(full).toMatchObject({ id: 'pool', full: true, persistent: true, monthlyHours: null });
    expect(full!.vcpu).toBeGreaterThanOrEqual(1);
    expect(full!.ramGb).toBeGreaterThanOrEqual(0.5);
    expect(selfHostPool({ COMPUTER_POOL_ENABLED: 'true' })?.full).toBe(true);
    // Only some limits set: still the whole server.
    expect(selfHostPool({ COMPUTER_POOL_ENABLED: 'true', COMPUTER_POOL_VCPU: '2' })?.full).toBe(
      true
    );
    // COMPUTER_PROVIDER no longer changes the pool: still the whole server.
    expect(selfHostPool({ COMPUTER_POOL_ENABLED: 'true', COMPUTER_PROVIDER: 'other' })?.full).toBe(
      true
    );
    expect(
      selfHostPool({
        COMPUTER_POOL_ENABLED: 'true',
        COMPUTER_POOL_VCPU: '2',
        COMPUTER_POOL_RAM_GB: '4',
        COMPUTER_POOL_DISK_GB: '40',
        COMPUTER_POOL_IDLE_MINUTES: '20',
        COMPUTER_POOL_MONTHLY_HOURS: '100',
      })
    ).toEqual({
      id: 'pool',
      vcpu: 2,
      ramGb: 4,
      diskGb: 40,
      persistent: true,
      idleMinutes: 20,
      monthlyHours: 100,
    });
  });
});

describe('HTTP client', () => {
  it('sends the secret and a grant; wake puts the plan in the grant, not the body', async () => {
    const seen: Array<{ url: string; init: RequestInit }> = [];
    const client = createComputerClient(
      { provider: 'self', serviceUrl: 'http://c:3000', token: TOKEN },
      async (url, init) => {
        seen.push({ url, init });
        return new Response(JSON.stringify({ userId: 'u1', state: 'running', plan: PLAN }), {
          status: 200,
        });
      }
    );
    await client.wake('u1', PLAN);
    const headers = seen[0]!.init.headers as Record<string, string>;
    expect(seen[0]!.url).toBe('http://c:3000/computers/u1/wake');
    expect(headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(seen[0]!.init.body).toBeUndefined();
    expect(serviceGrant.verifyGrant(headers['x-computer-grant'], TOKEN)).toEqual({
      ok: true,
      sub: 'u1',
      plan: GRANTED,
    });
  });

  it('never follows redirects (a preview server could point at internal hosts)', async () => {
    const seen: RequestInit[] = [];
    const client = createComputerClient(
      { provider: 'self', serviceUrl: 'http://c:3000', token: TOKEN },
      async (_url, init) => {
        seen.push(init);
        return new Response(null, {
          status: 302,
          headers: { location: 'http://169.254.169.254/latest/meta-data/' },
        });
      }
    );
    const res = await client.preview('u1', 5173, '/');
    expect(seen[0]!.redirect).toBe('manual');
    expect(res.status).toBe(302);
  });

  it('maps service errors to ComputerServiceError with the code', async () => {
    const client = createComputerClient(
      { provider: 'self', serviceUrl: 'http://c:3000', token: TOKEN },
      async () => new Response(JSON.stringify({ error: 'capacity' }), { status: 503 })
    );
    await expect(client.wake('u1', PLAN)).rejects.toMatchObject({ code: 'capacity', status: 503 });
    await expect(client.wake('u1', PLAN)).rejects.toBeInstanceOf(ComputerServiceError);
  });
});

describe('resources and lifecycle', () => {
  it('self-host: the pool; desktop: none', async () => {
    process.env.EDITION = 'self_host';
    expect(await service.computerResourcesFor('u1')).toBeNull();
    process.env.COMPUTER_POOL_ENABLED = 'true';
    expect((await service.computerResourcesFor('u1'))?.id).toBe('pool');
    process.env.EDITION = 'desktop';
    expect(await service.computerResourcesFor('u1')).toBeNull();
  });

  it('view: unavailable without service or plan; live use when awake', async () => {
    expect((await service.computerView('u1')).reason).toBe('not_configured');
    const client = fakeClient();
    setComputerClientForTests(client as never);
    expect((await service.computerView('u1')).reason).toBe('no_plan');
    process.env.COMPUTER_POOL_ENABLED = 'true';
    const view = await service.computerView('u1');
    expect(view.state).toBe('awake');
    expect(view.usage?.cpuPercent).toBe(12.5);
    expect(view.resources?.id).toBe('pool');
  });

  it('wake sends the resolved resources and records the row', async () => {
    process.env.COMPUTER_POOL_ENABLED = 'true';
    const client = fakeClient();
    setComputerClientForTests(client as never);
    await service.wakeComputer('u1');
    expect(client.wake).toHaveBeenCalledWith('u1', expect.objectContaining({ id: 'pool' }));
    expect(mockPrisma.userComputer.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: 'u1' },
        update: expect.objectContaining({
          state: 'running',
          planId: 'free',
          containerId: 'rt-computer-x',
          volume: 'rt-home-x',
        }),
      })
    );
  });

  it('REQUIRE_EMAIL_VERIFICATION: no computer is created until the email is verified (Google / GitHub link)', async () => {
    process.env.REQUIRE_EMAIL_VERIFICATION = 'true';
    process.env.COMPUTER_POOL_ENABLED = 'true';
    const client = fakeClient();
    setComputerClientForTests(client as never);
    // A password account with no verified identity.
    mockPrisma.user.findUnique.mockResolvedValueOnce({ googleId: null, githubId: null });
    await expect(service.wakeComputer('u1')).rejects.toMatchObject({
      reason: 'email_unverified',
    });
    expect(client.wake).not.toHaveBeenCalled();
    mockPrisma.user.findUnique.mockResolvedValueOnce({ googleId: null, githubId: null });
    const view = await service.computerView('u1');
    expect(view).toMatchObject({
      available: false,
      reason: 'email_unverified',
      resources: { id: 'pool' },
    });
    expect(client.state).not.toHaveBeenCalled();
    // A missing user or a database error fails closed.
    mockPrisma.user.findUnique.mockResolvedValueOnce(null);
    await expect(service.wakeComputer('u1')).rejects.toMatchObject({
      reason: 'email_unverified',
    });
    mockPrisma.user.findUnique.mockRejectedValueOnce(new Error('db down'));
    await expect(service.wakeComputer('u1')).rejects.toMatchObject({
      reason: 'email_unverified',
    });
    // Verified with GitHub: created.
    mockPrisma.user.findUnique.mockResolvedValueOnce({ googleId: null, githubId: '42' });
    await service.wakeComputer('u1');
    expect(client.wake).toHaveBeenCalledWith('u1', expect.objectContaining({ id: 'pool' }));
  });

  it('without REQUIRE_EMAIL_VERIFICATION the admin pool needs no email verification', async () => {
    process.env.COMPUTER_POOL_ENABLED = 'true';
    const client = fakeClient();
    setComputerClientForTests(client as never);
    mockPrisma.user.findUnique.mockResolvedValue({ googleId: null, githubId: null });
    try {
      await service.wakeComputer('u1');
      expect(client.wake).toHaveBeenCalled();
    } finally {
      mockPrisma.user.findUnique.mockResolvedValue({ googleId: 'g1', githubId: null });
    }
  });

  it('wake without resources (desktop) is refused before calling the service', async () => {
    process.env.EDITION = 'desktop';
    const client = fakeClient();
    setComputerClientForTests(client as never);
    await expect(service.wakeComputer('u1')).rejects.toMatchObject({ reason: 'no_plan' });
    expect(client.wake).not.toHaveBeenCalled();
  });

  it('reaper deletes computers (and volumes) of accounts that no longer exist', async () => {
    const client = fakeClient({
      list: vi.fn(async () => [
        { userId: 'alive', state: 'running', planId: 'free' },
        { userId: 'gone', state: 'stopped', planId: 'free' },
      ]),
    });
    const db = {
      userComputer: {
        findMany: vi.fn(async () => [{ userId: 'gone-too' }]),
        deleteMany: vi.fn(async () => ({})),
      },
      user: { findMany: vi.fn(async () => [{ id: 'alive' }]) },
    } as unknown as PrismaClient;
    expect(await service.reapOrphanComputers(db, client as never)).toBe(2);
    expect(client.remove).toHaveBeenCalledWith('gone');
    expect(client.remove).toHaveBeenCalledWith('gone-too');
    expect(client.remove).not.toHaveBeenCalledWith('alive');
  });
});
