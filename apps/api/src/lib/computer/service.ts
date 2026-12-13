import type { PrismaClient } from '@chat/db';
import { prisma } from '../db';
import { getEdition } from '../edition';
import { requiresEmailVerification } from '../email-verification';
import type { ToolLogger } from '../../tools/types';
import type { ComputerClient, ComputerState } from './client';
import { computerProviderId, selfHostPool, type ComputerResources } from './config';
import { computerClient } from './provider';
import {
  closeSessions,
  closeStaleSessions,
  computerHours,
  openSession,
  reconcileSessions,
  type ComputerHours,
} from './usage';

/**
 * The user's computer, as the core sees it (docs/computer.md): who gets
 * which resources, its state for Ajustes → Computadora, and the lifecycle
 * calls (wake / sleep / delete). Resources come only from here (the admin's
 * pool), never from the client.
 */

export type ComputerViewState = 'unavailable' | 'absent' | 'creating' | 'awake' | 'asleep';

export interface ComputerView {
  available: boolean;
  /**
   * Why it is unavailable: no service configured, no plan / pool for this
   * user, or (cloud) the account has not verified its email yet.
   */
  reason?: UnavailableReason;
  state: ComputerViewState;
  /** What the plan (or the pool) gives this computer. */
  resources: ComputerResources | null;
  /** Live use while it is awake. */
  usage: {
    cpuPercent: number | null;
    memory: { usedBytes: number; limitBytes: number | null } | null;
    disk: { usedBytes: number | null; limitBytes: number | null; overQuota: boolean };
  } | null;
  lastActiveAt: string | null;
  /** This month's awake hours (and the cap, when the plan has one). */
  hours: ComputerHours | null;
}

export type UnavailableReason = 'not_configured' | 'no_plan' | 'email_unverified';

export class ComputerUnavailableError extends Error {
  constructor(readonly reason: UnavailableReason) {
    super(`computer unavailable: ${reason}`);
    this.name = 'ComputerUnavailableError';
  }
}

/** Wake refused: this month's hours are used up (they reset on `hours.resetsAt`). */
export class ComputerHoursExhaustedError extends Error {
  constructor(readonly hours: ComputerHours) {
    super('computer hours exhausted');
    this.name = 'ComputerHoursExhaustedError';
  }
}

async function hoursOrNull(
  userId: string,
  resources: ComputerResources
): Promise<ComputerHours | null> {
  try {
    return await computerHours(userId, resources);
  } catch {
    return null;
  }
}

/** A computer needs a verified email when the instance asks for it (REQUIRE_EMAIL_VERIFICATION). */
export async function needsVerifiedEmail(userId: string): Promise<boolean> {
  return requiresEmailVerification(userId);
}

/** The resources this user's computer runs with, or null (none on this edition / plan). */
export async function computerResourcesFor(userId: string): Promise<ComputerResources | null> {
  switch (getEdition()) {
    case 'self_host':
      return selfHostPool();
    default:
      // Desktop: the desktop app is the computer.
      return null;
  }
}

const VIEW_STATE: Record<ComputerState['state'], ComputerViewState> = {
  absent: 'absent',
  creating: 'creating',
  running: 'awake',
  stopped: 'asleep',
};

/** Keeps the UserComputer row in step with what the service reported. */
async function record(userId: string, s: ComputerState): Promise<void> {
  const data = {
    planId: s.plan?.id ?? null,
    state: s.state,
    containerId: s.container ?? null,
    volume: s.volume ?? null,
    lastActiveAt: s.lastActiveAt ? new Date(s.lastActiveAt) : null,
  };
  try {
    await prisma.userComputer.upsert({
      where: { userId },
      create: { userId, ...data },
      update: data,
    });
  } catch {
    /* a cache: never fail the request over it */
  }
}

async function ready(
  userId: string
): Promise<{ client: ComputerClient; resources: ComputerResources }> {
  const client = computerClient();
  if (!client) throw new ComputerUnavailableError('not_configured');
  const resources = await computerResourcesFor(userId);
  if (!resources) throw new ComputerUnavailableError('no_plan');
  if (await needsVerifiedEmail(userId)) throw new ComputerUnavailableError('email_unverified');
  return { client, resources };
}

/** State (and live use when awake) for Ajustes → Computadora. */
export async function computerView(
  userId: string,
  { withUsage = true }: { withUsage?: boolean } = {}
): Promise<ComputerView> {
  const client = computerClient();
  const resources = client ? await computerResourcesFor(userId) : null;
  if (!client || !resources) {
    return {
      available: false,
      reason: client ? 'no_plan' : 'not_configured',
      state: 'unavailable',
      resources,
      usage: null,
      lastActiveAt: null,
      hours: null,
    };
  }
  if (await needsVerifiedEmail(userId)) {
    return {
      available: false,
      reason: 'email_unverified',
      state: 'unavailable',
      resources,
      usage: null,
      lastActiveAt: null,
      hours: null,
    };
  }
  const s = await client.state(userId);
  let usage: ComputerView['usage'] = null;
  if (withUsage && s.state === 'running') {
    const st = await client.stats(userId).catch(() => null);
    if (st) usage = { cpuPercent: st.cpuPercent, memory: st.memory, disk: st.disk };
  }
  return {
    available: true,
    state: VIEW_STATE[s.state] ?? 'asleep',
    resources,
    usage,
    lastActiveAt: s.lastActiveAt ?? null,
    hours: await hoursOrNull(userId, resources),
  };
}

/**
 * «Despertar»: creates it the first time, applies the current plan, starts
 * it. Cloud: refused until the email is verified (`email_unverified`).
 * Refused when this month's hours are used up (`ComputerHoursExhaustedError`).
 */
export async function wakeComputer(userId: string): Promise<ComputerView> {
  const { client, resources } = await ready(userId);
  const before = await client.state(userId).catch(() => null);
  if (before && before.state !== 'running') {
    // A session left open by a crash ends where it was last seen awake
    // (before the cap check, so the gap is never counted).
    await closeStaleSessions(userId).catch(() => 0);
  }
  if (resources.monthlyHours !== null) {
    // The cap must be checked for real: an error here refuses the wake.
    const hours = await computerHours(userId, resources);
    if (hours.exhausted) throw new ComputerHoursExhaustedError(hours);
  }
  const s = await client.wake(userId, resources);
  await record(userId, s);
  await openSession(userId, resources, computerProviderId()).catch(() => undefined);
  return computerView(userId);
}

/** «Dormir»: stops it; the files in /home stay (wiped on a plan without persistent disk). */
export async function sleepComputer(userId: string, reason = 'sleep'): Promise<ComputerView> {
  const client = computerClient();
  if (!client) throw new ComputerUnavailableError('not_configured');
  const s = await client.sleep(userId);
  await closeSessions(userId, s.wiped ? `${reason}:wiped` : reason).catch(() => 0);
  if (s.state === 'absent') {
    await prisma.userComputer.deleteMany({ where: { userId } }).catch(() => undefined);
  } else await record(userId, s);
  return computerView(userId, { withUsage: false });
}

/** Deletes the computer AND its files (volume). */
export async function deleteComputer(userId: string): Promise<void> {
  const client = computerClient();
  if (!client) throw new ComputerUnavailableError('not_configured');
  await client.remove(userId);
  await closeSessions(userId, 'deleted').catch(() => 0);
  await prisma.userComputer.deleteMany({ where: { userId } });
}

/** Default idle minutes when the plan does not set them (API-driven idle: fly). */
function defaultIdleMinutes(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.COMPUTER_IDLE_MINUTES);
  return Number.isFinite(n) && n >= 1 && n <= 24 * 60 ? n : 15;
}

/**
 * One minute of the watcher: reconciles awake sessions with the provider,
 * sleeps computers past this month's hours, and (providers whose idle the API
 * drives: fly) sleeps computers idle longer than their plan allows, never
 * while a command runs. Returns what it put to sleep.
 */
export async function watchComputersOnce(
  client: ComputerClient,
  provider: string = computerProviderId()
): Promise<Array<{ userId: string; reason: 'cap' | 'idle' }>> {
  const running = await reconcileSessions(await client.list(), provider);
  const slept: Array<{ userId: string; reason: 'cap' | 'idle' }> = [];
  for (const userId of running) {
    const resources = await computerResourcesFor(userId).catch(() => null);
    if (!resources) continue;
    if (resources.monthlyHours !== null) {
      const hours = await computerHours(userId, resources).catch(() => null);
      if (hours?.exhausted) {
        await sleepComputer(userId, 'cap').catch(() => undefined);
        slept.push({ userId, reason: 'cap' });
        continue;
      }
    }
    if (client.idle) {
      const idle = await client.idle(userId).catch(() => null);
      const limitMs = (resources.idleMinutes ?? defaultIdleMinutes()) * 60_000;
      if (idle && !idle.busy && idle.idleMs >= limitMs) {
        await sleepComputer(userId, 'idle').catch(() => undefined);
        slept.push({ userId, reason: 'idle' });
      }
    }
  }
  return slept;
}

/**
 * Deleted accounts: removes the computers (and volumes) of users that no
 * longer exist, by the service's list and by the UserComputer rows. The
 * service's own reaper handles its local orphans (networks, half-created
 * containers, old orphan volumes).
 */
export async function reapOrphanComputers(
  db: PrismaClient,
  client: ComputerClient
): Promise<number> {
  const listed = (await client.list()).map((c) => c.userId).filter((u): u is string => !!u);
  const rows = (await db.userComputer.findMany({ select: { userId: true } })).map((r) => r.userId);
  const candidates = [...new Set([...listed, ...rows])];
  if (candidates.length === 0) return 0;
  const alive = new Set(
    (await db.user.findMany({ where: { id: { in: candidates } }, select: { id: true } })).map(
      (u) => u.id
    )
  );
  let removed = 0;
  for (const userId of candidates) {
    if (alive.has(userId)) continue;
    await client.remove(userId);
    await db.userComputer.deleteMany({ where: { userId } });
    removed++;
  }
  return removed;
}

const DAY = 24 * 60 * 60 * 1000;

/**
 * Startup + daily orphan sweep, and the minute watcher (hours cap, idle,
 * crash reconciliation), only when a computer provider is configured.
 */
export function startComputerReaper(db: PrismaClient, logger: ToolLogger): void {
  const client = computerClient();
  if (!client) return;
  const sweep = () =>
    reapOrphanComputers(db, client)
      .then(async (count) => {
        if (count) logger.warn({ count }, 'computer: removed computers of deleted accounts');
      })
      .catch((err) => logger.error({ err: String(err) }, 'computer: orphan sweep failed'));
  setTimeout(() => void sweep(), 60_000).unref();
  setInterval(() => void sweep(), DAY).unref();
  let busy = false;
  setInterval(() => {
    if (busy) return;
    busy = true;
    watchComputersOnce(client)
      .then((slept) => {
        for (const s of slept) logger.info({ reason: s.reason }, 'computer: put to sleep');
      })
      .catch((err) => logger.error({ err: String(err) }, 'computer: watcher failed'))
      .finally(() => {
        busy = false;
      });
  }, 60_000).unref();
}
