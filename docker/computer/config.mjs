// Configuration of the computer service (docs/computer.md, «Configuration»).
// Every value is read once at startup; tests build their own.

import fs from 'node:fs';
import os from 'node:os';

const GiB = 1024 ** 3;

function num(raw, fallback, min, max) {
  const n = Number(raw);
  return raw !== undefined && raw !== '' && Number.isFinite(n) && n >= min && n <= max
    ? n
    : fallback;
}

/** This host's processor count (at least 1). */
export function hostVcpu() {
  return Math.max(1, os.availableParallelism?.() ?? os.cpus().length);
}

/** This host's memory in GB, rounded down to 0.5 (at least 0.5). */
export function hostRamGb() {
  return Math.max(0.5, Math.floor((os.totalmem() / GiB) * 2) / 2);
}

/** This host's root disk in GB (100 when it cannot be read). */
export function hostDiskGb() {
  try {
    const s = fs.statfsSync('/');
    return Math.max(1, Math.floor((s.blocks * s.bsize) / GiB));
  } catch {
    return 100;
  }
}

export function loadConfig(env = process.env) {
  const runtime = (env.COMPUTER_RUNTIME || 'runc').trim().toLowerCase();
  return {
    port: num(env.COMPUTER_PORT, 3000, 1, 65535),
    /**
     * containers (default): one Docker computer per person. host: this
     * machine itself, for desktop and single-owner self-host (host.mjs).
     */
    backend: (env.COMPUTER_BACKEND || 'containers').trim().toLowerCase(),
    /** host: the folder the computer's home maps to. */
    hostRoot: env.COMPUTER_HOST_ROOT || `${os.homedir()}/Roundtable`,
    /**
     * host: where the service listens. 127.0.0.1 by default (desktop); a
     * self-host API in Docker reaches it at host.docker.internal, so set
     * COMPUTER_HOST_LISTEN to the Docker bridge address there.
     */
    hostListen: env.COMPUTER_HOST_LISTEN || '127.0.0.1',
    /** host: the only accounts (user ids) this machine serves. */
    hostUsers: (env.COMPUTER_HOST_USERS || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    token: env.COMPUTER_SERVICE_TOKEN || '',
    socketPath: env.DOCKER_SOCKET || '/var/run/docker.sock',
    /** Image of every computer (docker/computer/box). */
    image: env.COMPUTER_IMAGE || 'roundtable-computer-box:1',
    /** `runsc` (gVisor) when installed on the host, else `runc`. */
    runtime: runtime === 'runsc' ? 'runsc' : 'runc',
    /** This service's own container (to join each user's network). */
    selfContainer: env.COMPUTER_SELF_CONTAINER || os.hostname(),
    /** Private range carved into one /28 per computer. */
    subnetPool: env.COMPUTER_SUBNET_POOL || '10.213.0.0/16',
    /** A computer sleeps after this long without activity (unless its plan sets its own minutes). */
    idleMs: num(env.COMPUTER_IDLE_MINUTES, 15, 1, 24 * 60) * 60_000,
    /** Computers awake at once on this host (capacity guard). */
    maxRunning: num(env.COMPUTER_MAX_RUNNING, 20, 1, 1000),
    pidsLimit: num(env.COMPUTER_PIDS_LIMIT, 512, 64, 32768),
    /**
     * Ceilings a grant may never exceed, whatever the API signs. By default
     * the whole host: a self-host «full» grant runs with exactly these.
     */
    maxVcpu: num(env.COMPUTER_MAX_VCPU, hostVcpu(), 0.1, 256),
    maxRamGb: num(env.COMPUTER_MAX_RAM_GB, hostRamGb(), 0.25, 4096),
    maxDiskGb: num(env.COMPUTER_MAX_DISK_GB, hostDiskGb(), 1, 100_000),
    /**
     * `soft` (default): the service measures each volume and refuses file
     * writes over the plan's disk. `volume-opt`: the volume is created with
     * the local driver's `size` option (needs a backing filesystem with
     * project quotas, e.g. XFS + pquota; verify on the host).
     */
    diskQuota: env.COMPUTER_DISK_QUOTA === 'volume-opt' ? 'volume-opt' : 'soft',
    diskCheckMs: num(env.COMPUTER_DISK_CHECK_MINUTES, 10, 1, 24 * 60) * 60_000,
    execDefaultMs: num(env.COMPUTER_EXEC_DEFAULT_SECONDS, 60, 1, 3600) * 1000,
    execMaxMs: num(env.COMPUTER_EXEC_MAX_SECONDS, 600, 1, 3600) * 1000,
    execMaxOutputBytes: num(env.COMPUTER_EXEC_MAX_OUTPUT_KB, 1024, 1, 65536) * 1024,
    fileMaxBytes: num(env.COMPUTER_FILE_MAX_MB, 5, 1, 100) * 1024 * 1024,
    /** Port of each computer's egress proxy (on the service's address in that network). */
    proxyPort: 3128,
    /** Bytes one awake computer may move through its proxy; 0 = no cap. */
    egressMaxBytes: num(env.COMPUTER_EGRESS_MAX_MB, 0, 0, 1e7) * 1024 * 1024,
    sweepMs: 60_000,
    reapMs: 24 * 60 * 60_000,
    /** A volume left without its computer is removed after this long. */
    orphanVolumeMs: num(env.COMPUTER_ORPHAN_VOLUME_DAYS, 7, 1, 365) * 24 * 60 * 60_000,
  };
}

export { GiB };

// ---------------------------------------------------------------- addresses

function ipToInt(ip) {
  const p = ip.split('.').map(Number);
  if (p.length !== 4 || p.some((x) => !Number.isInteger(x) || x < 0 || x > 255)) {
    throw new Error(`invalid IPv4 address: ${ip}`);
  }
  return ((p[0] << 24) | (p[1] << 16) | (p[2] << 8) | p[3]) >>> 0;
}
const intToIp = (n) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');

/** `10.213.0.0/16` → `{ base, prefix, slots }` (one /28 per computer). */
export function parsePool(cidr) {
  const [ip, bits] = String(cidr).split('/');
  const prefix = Number(bits);
  if (!Number.isInteger(prefix) || prefix < 8 || prefix > 28) {
    throw new Error(`COMPUTER_SUBNET_POOL must be a /8–/28 range: ${cidr}`);
  }
  const mask = (~0 << (32 - prefix)) >>> 0;
  return { base: (ipToInt(ip) & mask) >>> 0, prefix, slots: 2 ** (28 - prefix) };
}

/** Slot `i` of the pool: .1 gateway (unassigned on the host), .2 service, .3 computer. */
export function slotAddresses(pool, i) {
  const net = pool.base + i * 16;
  return {
    subnet: `${intToIp(net)}/28`,
    gateway: intToIp(net + 1),
    service: intToIp(net + 2),
    computer: intToIp(net + 3),
  };
}

/** Addresses of an existing /28 (from the network's IPAM config). */
export function addressesOfSubnet(subnet) {
  const [ip] = String(subnet).split('/');
  const net = ipToInt(ip);
  return {
    subnet,
    gateway: intToIp(net + 1),
    service: intToIp(net + 2),
    computer: intToIp(net + 3),
  };
}

export function inPool(pool, address) {
  const ip = String(address || '').replace(/^::ffff:/, '');
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(ip)) return false;
  const mask = (~0 << (32 - pool.prefix)) >>> 0;
  return (ipToInt(ip) & mask) >>> 0 === pool.base;
}
