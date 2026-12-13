import fs from 'node:fs';
import os from 'node:os';
/**
 * Cloud computer configuration (docs/computer.md). Read at call time so
 * tests and tooling can set the env first.
 *
 *   COMPUTER_SERVICE_URL     `self`: the service (compose: http://computer:3000;
 *                            production: the worker box's PRIVATE address).
 *                            Unset = no computers.
 *   COMPUTER_SERVICE_TOKEN   `self`: shared secret with the service (32+ chars);
 *                            it also keys the per-request grants.
 *
 * Who gets what (resources never come from the client):
 *   - one shared pool the instance admin turns on, every user with
 *     the same admin limits, no plans and no payments:
 *       COMPUTER_POOL_ENABLED=true, COMPUTER_POOL_VCPU (1), COMPUTER_POOL_RAM_GB (2),
 *       COMPUTER_POOL_DISK_GB (10), COMPUTER_POOL_IDLE_MINUTES (the service's
 *       default), COMPUTER_POOL_MONTHLY_HOURS (empty = no cap);
 *     how many run at once is the service's COMPUTER_MAX_RUNNING;
 *   - nothing is ever «always on»: every computer sleeps when idle.
 *   - desktop: none (the desktop app is the computer).
 */

/**
 * Who runs the computers: always our computer service (docker/computer), on
 * the instance's own server or on the person's machine («Esta máquina»).
 * Roundtable rents no computers from anyone: no vendor adapters.
 */
export const COMPUTER_PROVIDERS = ['self'] as const;
export type ComputerProviderId = (typeof COMPUTER_PROVIDERS)[number];

/** The resources one computer runs with (a plan, or the self-host pool). */
export interface ComputerResources {
  id: string;
  /** The plan's display name (cloud), shown in Ajustes → Computadora; absent for the pool. */
  name?: string;
  vcpu: number;
  ramGb: number;
  /** Disk size; persistent (survives sleep) only when `persistent`. */
  diskGb: number;
  /**
   * false: nothing survives sleep (the free plan): the computer and its files
   * are wiped when it sleeps, and nothing is billed while it sleeps.
   */
  persistent: boolean;
  /** Minutes without use before it sleeps (null = the provider's default). */
  idleMinutes: number | null;
  /** Awake hours per calendar month (UTC) before wake is refused (null = no cap). */
  monthlyHours: number | null;
  /**
   * Self-host only: no limits, the computer uses the whole server. vcpu /
   * ramGb / diskGb are then this host's, for display; the computer service
   * applies its own host's.
   */
  full?: boolean;
}

export interface ComputerConfig {
  provider: ComputerProviderId;
  serviceUrl: string;
  token: string;
}

export function computerProviderId(): ComputerProviderId {
  return 'self';
}

/** The settings, or null when no computer provider is configured. */
export function getComputerConfig(env: NodeJS.ProcessEnv = process.env): ComputerConfig | null {
  const provider = computerProviderId();
  const serviceUrl = (env.COMPUTER_SERVICE_URL ?? '').trim().replace(/\/+$/, '');
  const token = env.COMPUTER_SERVICE_TOKEN ?? '';
  if (!/^https?:\/\/[^\s]+$/.test(serviceUrl) || token.length < 32) {
    return null;
  }
  return { provider, serviceUrl, token };
}

function positive(raw: string | undefined, fallback: number, max: number): number {
  const n = Number(raw);
  return raw !== undefined && raw.trim() !== '' && Number.isFinite(n) && n > 0 && n <= max
    ? n
    : fallback;
}

/**
 * Self-host computers. On by default when a computer service is configured
 * (`COMPUTER_POOL_ENABLED=false` turns them off). Without COMPUTER_POOL_VCPU /
 * _RAM_GB / _DISK_GB each computer gets the whole server; setting all three
 * caps every user's computer at those limits.
 */
export function selfHostPool(env: NodeJS.ProcessEnv = process.env): ComputerResources | null {
  const flag = (env.COMPUTER_POOL_ENABLED ?? '').trim().toLowerCase();
  if (flag === 'false') return null;
  if (flag !== 'true' && !(env.COMPUTER_SERVICE_URL ?? '').trim()) return null;
  const set = (k: string) => (env[k] ?? '').trim() !== '';
  const capped =
    set('COMPUTER_POOL_VCPU') && set('COMPUTER_POOL_RAM_GB') && set('COMPUTER_POOL_DISK_GB');
  return {
    id: 'pool',
    vcpu: capped ? positive(env.COMPUTER_POOL_VCPU, 1, 256) : hostVcpu(),
    ramGb: capped ? positive(env.COMPUTER_POOL_RAM_GB, 2, 4096) : hostRamGb(),
    diskGb: capped ? positive(env.COMPUTER_POOL_DISK_GB, 10, 100_000) : hostDiskGb(),
    persistent: true,
    idleMinutes: (env.COMPUTER_POOL_IDLE_MINUTES ?? '').trim()
      ? positive(env.COMPUTER_POOL_IDLE_MINUTES, 15, 24 * 60)
      : null,
    monthlyHours: (env.COMPUTER_POOL_MONTHLY_HOURS ?? '').trim()
      ? positive(env.COMPUTER_POOL_MONTHLY_HOURS, 744, 744)
      : null,
    ...(capped ? {} : { full: true }),
  };
}

const GiB = 1024 ** 3;

function hostVcpu(): number {
  return Math.max(1, os.availableParallelism?.() ?? os.cpus().length);
}

function hostRamGb(): number {
  return Math.max(0.5, Math.floor((os.totalmem() / GiB) * 2) / 2);
}

function hostDiskGb(): number {
  try {
    const s = fs.statfsSync('/');
    return Math.max(1, Math.floor((s.blocks * s.bsize) / GiB));
  } catch {
    return 100;
  }
}
