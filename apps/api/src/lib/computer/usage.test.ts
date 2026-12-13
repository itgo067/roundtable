import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

interface Row {
  id: string;
  userId: string;
  planId: string | null;
  provider: string;
  persistent: boolean;
  startedAt: Date;
  lastSeenAt: Date;
  endedAt: Date | null;
  endReason: string | null;
}

const db = vi.hoisted(() => ({
  sessions: [] as Row[],
}));

type Where = {
  userId?: string;
  endedAt?: null;
  persistent?: boolean;
  startedAt?: { lt: Date };
  OR?: Array<{ endedAt: null | { gt: Date } }>;
};

function matches(r: Row, w: Where = {}): boolean {
  if (w.userId !== undefined && r.userId !== w.userId) return false;
  if (w.endedAt === null && r.endedAt !== null) return false;
  if (w.persistent !== undefined && r.persistent !== w.persistent) return false;
  if (w.startedAt && !(r.startedAt < w.startedAt.lt)) return false;
  if (w.OR) {
    const ok = w.OR.some((c) =>
      c.endedAt === null ? r.endedAt === null : r.endedAt !== null && r.endedAt > c.endedAt.gt
    );
    if (!ok) return false;
  }
  return true;
}

const mockPrisma = vi.hoisted(() => {
  const p: Record<string, unknown> = {
    computerSession: {
      findMany: vi.fn(async ({ where }: { where?: Where } = {}) =>
        db.sessions.filter((r) => matches(r, where))
      ),
      findFirst: vi.fn(async ({ where, orderBy }: { where?: Where; orderBy?: unknown }) => {
        const rows = db.sessions.filter((r) => matches(r, where));
        if (orderBy) rows.sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime());
        return rows[0] ?? null;
      }),
      create: vi.fn(async ({ data }: { data: Partial<Row> }) => {
        const row: Row = {
          id: `s${db.sessions.length + 1}`,
          planId: null,
          persistent: true,
          endedAt: null,
          endReason: null,
          startedAt: new Date(),
          lastSeenAt: new Date(),
          provider: 'self',
          userId: '',
          ...data,
        } as Row;
        db.sessions.push(row);
        return row;
      }),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Partial<Row> }) => {
        const row = db.sessions.find((r) => r.id === where.id)!;
        Object.assign(row, data);
        return row;
      }),
      updateMany: vi.fn(async ({ where, data }: { where: Where; data: Partial<Row> }) => {
        const rows = db.sessions.filter((r) => matches(r, where));
        for (const r of rows) Object.assign(r, data);
        return { count: rows.length };
      }),
    },
    userComputer: { upsert: vi.fn(async () => ({})), deleteMany: vi.fn(async () => ({})) },
    user: { findUnique: vi.fn(async () => ({ googleId: 'g1', githubId: null })) },
    $executeRaw: vi.fn(async () => 0),
  };
  p.$transaction = vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(p));
  return p;
});
vi.mock('../db', () => ({ prisma: mockPrisma }));

const usage = await import('./usage');
const service = await import('./service');
const { setComputerClientForTests } = await import('./provider');

const H = 3_600_000;
const FREE = {
  id: 'free',
  vcpu: 1,
  ramGb: 1,
  diskGb: 2,
  persistent: false,
  idleMinutes: 10,
  monthlyHours: 40,
};

function session(
  userId: string,
  startedAt: string,
  endedAt: string | null,
  extra: Partial<Row> = {}
): Row {
  const row: Row = {
    id: `s${db.sessions.length + 1}`,
    userId,
    planId: 'free',
    provider: 'self',
    persistent: false,
    startedAt: new Date(startedAt),
    lastSeenAt: new Date(endedAt ?? startedAt),
    endedAt: endedAt ? new Date(endedAt) : null,
    endReason: null,
    ...extra,
  };
  db.sessions.push(row);
  return row;
}

beforeEach(() => {
  db.sessions.length = 0;
});

afterEach(() => {
  vi.useRealTimers();
  delete process.env.EDITION;
  delete process.env.COMPUTER_POOL_ENABLED;
  delete process.env.COMPUTER_POOL_MONTHLY_HOURS;
  delete process.env.COMPUTER_POOL_IDLE_MINUTES;
  setComputerClientForTests(undefined);
});

describe('month window and overlap', () => {
  it('the calendar month in UTC; resets on the 1st', () => {
    const w = usage.monthWindow(new Date('2026-11-30T23:59:59Z'));
    expect(w.period).toBe('2026-11');
    expect(w.start.toISOString()).toBe('2026-11-01T00:00:00.000Z');
    expect(w.end.toISOString()).toBe('2026-12-01T00:00:00.000Z');
    expect(usage.monthWindow(new Date('2026-12-31T12:00:00Z')).end.toISOString()).toBe(
      '2027-01-01T00:00:00.000Z'
    );
  });

  it('month rollover: a session across midnight of the 1st counts in each month exactly', () => {
    const s = [
      { startedAt: new Date('2026-11-30T23:00:00Z'), endedAt: new Date('2026-12-01T02:00:00Z') },
    ];
    const nov = usage.monthWindow(new Date('2026-11-15T00:00:00Z'));
    const dec = usage.monthWindow(new Date('2026-12-15T00:00:00Z'));
    const now = new Date('2026-12-15T00:00:00Z');
    expect(usage.overlapSeconds(s, nov.start, nov.end, now)).toBe(3600);
    expect(usage.overlapSeconds(s, dec.start, dec.end, now)).toBe(2 * 3600);
  });

  it('an open session counts up to now, never into the future', () => {
    const now = new Date('2026-11-10T12:00:00Z');
    const s = [{ startedAt: new Date('2026-11-10T10:30:00Z'), endedAt: null }];
    const w = usage.monthWindow(now);
    expect(usage.overlapSeconds(s, w.start, w.end, now)).toBe(1.5 * 3600);
  });

  it('hours: the monthly cap; exhausted at the limit', async () => {
    const now = new Date('2026-11-20T00:00:00Z');
    session('u1', '2026-10-31T22:00:00Z', '2026-11-01T02:00:00Z'); // 2 h in November
    session('u1', '2026-11-05T00:00:00Z', '2026-11-06T14:00:00Z'); // 38 h
    session('u2', '2026-11-05T00:00:00Z', '2026-11-07T00:00:00Z'); // someone else
    let h = await usage.computerHours('u1', FREE, now);
    expect(h).toMatchObject({
      period: '2026-11',
      usedSeconds: 40 * 3600,
      limitSeconds: 40 * 3600,
      planHours: 40,
      resetsAt: '2026-12-01T00:00:00.000Z',
      exhausted: true,
    });
    expect(h).not.toHaveProperty('extraHours');
    // December starts from zero.
    h = await usage.computerHours('u1', FREE, new Date('2026-12-01T00:00:01Z'));
    expect(h).toMatchObject({
      usedSeconds: 0,
      exhausted: false,
      resetsAt: '2027-01-01T00:00:00.000Z',
    });
    // No cap (self-host without COMPUTER_POOL_MONTHLY_HOURS): never exhausted.
    h = await usage.computerHours('u1', { monthlyHours: null }, now);
    expect(h).toMatchObject({ limitSeconds: null, exhausted: false, usedSeconds: 40 * 3600 });
  });
});

describe('sessions: crash robustness', () => {
  it('one open session per user; closing ends it', async () => {
    const t = new Date('2026-11-10T10:00:00Z');
    await usage.openSession('u1', FREE, 'self', t);
    await usage.openSession('u1', FREE, 'self', new Date(t.getTime() + 60_000));
    expect(db.sessions).toHaveLength(1);
    expect(db.sessions[0]!.persistent).toBe(false);
    await usage.closeSessions('u1', 'sleep', new Date(t.getTime() + H));
    expect(db.sessions[0]).toMatchObject({
      endReason: 'sleep',
      endedAt: new Date(t.getTime() + H),
    });
  });

  it('reconcile: a computer that stopped while we were down is closed where it was last seen', async () => {
    const s = session('u1', '2026-11-10T10:00:00Z', null, {
      lastSeenAt: new Date('2026-11-10T10:42:00Z'),
    });
    const now = new Date('2026-11-10T15:00:00Z');
    expect(
      await usage.reconcileSessions(
        [{ userId: 'u1', state: 'stopped', planId: 'free' }],
        'self',
        now
      )
    ).toEqual([]);
    expect(s).toMatchObject({ endedAt: new Date('2026-11-10T10:42:00Z'), endReason: 'reconciled' });
  });

  it('reconcile: still running counts on; running without a session gets one', async () => {
    const s = session('u1', '2026-11-10T10:00:00Z', null);
    const now = new Date('2026-11-10T15:00:00Z');
    const running = await usage.reconcileSessions(
      [
        { userId: 'u1', state: 'running', planId: 'free' },
        { userId: 'u2', state: 'running', planId: 'basica' },
        { userId: null, state: 'running', planId: null },
      ],
      'self',
      now
    );
    expect(running.sort()).toEqual(['u1', 'u2']);
    expect(s).toMatchObject({ endedAt: null, lastSeenAt: now });
    expect(db.sessions.find((r) => r.userId === 'u2')).toMatchObject({
      startedAt: now,
      endedAt: null,
      planId: 'basica',
    });
  });
});

function fakeClient(over: Record<string, unknown> = {}) {
  let state = 'stopped';
  return {
    state: vi.fn(async (userId: string) => ({ userId, state, plan: null })),
    wake: vi.fn(async (userId: string) => {
      state = 'running';
      return { userId, state, plan: null };
    }),
    sleep: vi.fn(async (userId: string) => {
      state = 'absent';
      return { userId, state, plan: null, wiped: true };
    }),
    remove: vi.fn(),
    stats: vi.fn(async () => null),
    exec: vi.fn(),
    readFile: vi.fn(),
    writeFile: vi.fn(),
    listDir: vi.fn(),
    list: vi.fn(async () => [{ userId: 'u1', state, planId: 'free' }]),
    preview: vi.fn(),
    ...over,
  };
}

describe('wake, sleep and the watcher', () => {
  beforeEach(() => {
    // The self-host pool with a 40 h monthly cap and 10 idle minutes.
    process.env.COMPUTER_POOL_ENABLED = 'true';
    process.env.COMPUTER_POOL_MONTHLY_HOURS = '40';
    process.env.COMPUTER_POOL_IDLE_MINUTES = '10';
  });

  it('wake opens a session; sleep closes it (marked wiped when the service wiped it)', async () => {
    const client = fakeClient();
    setComputerClientForTests(client as never);
    await service.wakeComputer('u1');
    expect(db.sessions).toHaveLength(1);
    expect(db.sessions[0]!.endedAt).toBeNull();
    const view = await service.sleepComputer('u1');
    expect(db.sessions[0]!.endReason).toBe('sleep:wiped');
    expect(view.hours?.planHours).toBe(40);
  });

  it('wake is refused at the cap, before calling the provider', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-20T00:00:00Z'));
    session('u1', '2026-11-02T00:00:00Z', '2026-11-03T16:00:00Z'); // 40 h
    const client = fakeClient();
    setComputerClientForTests(client as never);
    const err = await service.wakeComputer('u1').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(service.ComputerHoursExhaustedError);
    expect((err as InstanceType<typeof service.ComputerHoursExhaustedError>).hours.resetsAt).toBe(
      '2026-12-01T00:00:00.000Z'
    );
    expect(client.wake).not.toHaveBeenCalled();
  });

  it('a crash left a session open: the next wake closes it at its last sighting first', async () => {
    const stale = session('u1', '2026-11-10T10:00:00Z', null, {
      lastSeenAt: new Date('2026-11-10T10:05:00Z'),
    });
    setComputerClientForTests(fakeClient() as never);
    await service.wakeComputer('u1');
    expect(stale).toMatchObject({
      endedAt: new Date('2026-11-10T10:05:00Z'),
      endReason: 'reconciled',
    });
    expect(db.sessions.filter((r) => r.endedAt === null)).toHaveLength(1);
  });

  it('watcher: sleeps a computer that reaches the cap while awake', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-20T00:00:00Z'));
    session('u1', '2026-11-18T08:00:00Z', null); // open for 40 h
    const client = fakeClient({
      list: vi.fn(async () => [{ userId: 'u1', state: 'running', planId: 'free' }]),
    });
    setComputerClientForTests(client as never);
    expect(await service.watchComputersOnce(client as never, 'self')).toEqual([
      { userId: 'u1', reason: 'cap' },
    ]);
    expect(client.sleep).toHaveBeenCalledWith('u1');
    expect(db.sessions[0]!.endReason).toBe('cap:wiped');
  });

  it('watcher: API-driven idle sleep after the pool’s idle minutes, never while busy', async () => {
    const idle = vi.fn(async () => ({ idleMs: 9 * 60_000, busy: false }));
    const client = fakeClient({
      idle,
      list: vi.fn(async () => [{ userId: 'u1', state: 'running', planId: 'free' }]),
    });
    setComputerClientForTests(client as never);
    expect(await service.watchComputersOnce(client as never, 'self')).toEqual([]);
    idle.mockResolvedValueOnce({ idleMs: 11 * 60_000, busy: true });
    expect(await service.watchComputersOnce(client as never, 'self')).toEqual([]);
    idle.mockResolvedValueOnce({ idleMs: 11 * 60_000, busy: false });
    expect(await service.watchComputersOnce(client as never, 'self')).toEqual([
      { userId: 'u1', reason: 'idle' },
    ]);
    expect(client.sleep).toHaveBeenCalledTimes(1);
  });
});
