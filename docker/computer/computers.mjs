// Per-user computers on this host (docs/computer.md).
//
// One computer = one container + one volume (/home) + one private network:
//
//   rt-computer-<key>   the container: the plan's CPU / RAM, a pids cap,
//                       read-only root, cap-drop ALL, no-new-privileges,
//                       Docker's default seccomp, runsc when installed
//   rt-home-<key>       the user's files (survive sleep; removed on delete)
//   rt-cnet-<key>       an INTERNAL /28 bridge with no host address: the
//                       computer (.3) and this service (.2) only. No route
//                       out; the only way out is the user's egress proxy on
//                       .2:3128, which applies the browser's net-guard rules
//                       (no private / link-local / metadata / our addresses,
//                       80 and 443 only, so no SMTP).
//
// <key> = sha256(userId)[0..20]. The service is stateless besides Docker:
// labels say whose a computer is; what it may use comes from the grant.

import crypto from 'node:crypto';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { addressesOfSubnet, GiB, parsePool, slotAddresses } from './config.mjs';
import { createDemuxer, DockerError, expectOk } from './docker-api.mjs';
import { readFirstEntry, tarOneFile } from './tar.mjs';

export const HOME = '/home/dev';
const UID = '1000:1000';
const LABEL = 'rt.computer';

export class HttpError extends Error {
  constructor(status, code, message) {
    super(message || code);
    this.status = status;
    this.code = code;
  }
}

export function keyFor(userId) {
  return crypto.createHash('sha256').update(String(userId)).digest('hex').slice(0, 20);
}

export function namesFor(userId) {
  const key = keyFor(userId);
  return {
    key,
    container: `rt-computer-${key}`,
    volume: `rt-home-${key}`,
    network: `rt-cnet-${key}`,
  };
}

/** /tmp size: a quarter of the RAM (tmpfs counts against it), 64–512 MB. */
export function tmpSizeMb(plan) {
  return Math.max(64, Math.min(512, Math.round((plan.ramGb * 1024) / 4)));
}

/**
 * The container's HostConfig for a plan: exactly its CPU and RAM (no swap),
 * the pids cap and every hardening flag. Pure, so tests check it field by field.
 */
export function hostConfigFor(plan, { runtime, network, volume, pidsLimit }) {
  const memory = Math.round(plan.ramGb * GiB);
  return {
    Runtime: runtime,
    NanoCpus: Math.round(plan.vcpu * 1e9),
    Memory: memory,
    MemorySwap: memory,
    PidsLimit: pidsLimit,
    ReadonlyRootfs: true,
    CapDrop: ['ALL'],
    // Docker's default seccomp profile stays on (never seccomp=unconfined).
    SecurityOpt: ['no-new-privileges:true'],
    Privileged: false,
    Init: true,
    Mounts: [{ Type: 'volume', Source: volume, Target: '/home' }],
    Tmpfs: { '/tmp': `rw,nosuid,nodev,size=${tmpSizeMb(plan)}m,mode=1777` },
    NetworkMode: network,
    PublishAllPorts: false,
    // Nothing is «always on»: every computer sleeps when idle.
    RestartPolicy: { Name: 'no' },
    LogConfig: { Type: 'json-file', Config: { 'max-size': '1m', 'max-file': '2' } },
    Ulimits: [{ Name: 'nofile', Soft: 4096, Hard: 4096 }],
  };
}

/** The resources a container runs with, read back from Docker. */
function planOf(info, known) {
  const labels = info?.Config?.Labels ?? {};
  const hc = info?.HostConfig ?? {};
  return {
    id: known?.id ?? labels['rt.plan'] ?? null,
    vcpu: hc.NanoCpus ? hc.NanoCpus / 1e9 : null,
    ramGb: hc.Memory ? Math.round((hc.Memory / GiB) * 1000) / 1000 : null,
    diskGb: known?.diskGb ?? (Number(labels['rt.diskGb']) || null),
    persistent: known ? known.persistent !== false : labels['rt.persistent'] !== '0',
    idleMinutes: known ? (known.idleMinutes ?? null) : Number(labels['rt.idleMin']) || null,
  };
}

/** The labels that record a plan's sleep behaviour (set at creation). */
function sleepLabels(plan) {
  return {
    'rt.persistent': plan.persistent === false ? '0' : '1',
    'rt.idleMin': plan.idleMinutes ? String(plan.idleMinutes) : '',
  };
}

/** Normalizes a path inside /home (relative paths are from /home/dev). */
export function homePath(raw) {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 1024 || raw.includes('\0')) {
    throw new HttpError(400, 'bad_path');
  }
  const abs = path.posix.normalize(raw.startsWith('/') ? raw : `${HOME}/${raw}`);
  if (abs !== '/home' && !abs.startsWith('/home/')) throw new HttpError(400, 'outside_home');
  return abs.replace(/\/+$/, '') || '/home';
}

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const RESERVED_ENV = /^(HOME|USER|PATH|HTTPS?_PROXY|https?_proxy|NO_PROXY|no_proxy)$/;

export function createComputerManager({
  docker,
  config,
  startProxy,
  log = () => {},
  now = () => Date.now(),
}) {
  const pool = parsePool(config.subnetPool);
  /** userId → { lastActive, execs, proxy, creating, plan } */
  const live = new Map();
  const locks = new Map();
  let allocLock = Promise.resolve();
  let runtime = null;
  let df = { at: 0, sizes: new Map() };

  function entry(userId) {
    let e = live.get(userId);
    if (!e) {
      e = { lastActive: now(), execs: 0, proxy: null, creating: false, plan: null };
      live.set(userId, e);
    }
    return e;
  }
  const touch = (userId) => {
    entry(userId).lastActive = now();
  };

  /** Serializes the lifecycle operations of one user. */
  function withLock(userId, fn) {
    const prev = locks.get(userId) ?? Promise.resolve();
    const run = prev.catch(() => {}).then(fn);
    const tail = run.catch(() => {});
    locks.set(userId, tail);
    tail.then(() => {
      if (locks.get(userId) === tail) locks.delete(userId);
    });
    return run;
  }

  async function inspect(name) {
    const r = await docker.json('GET', `/containers/${name}/json`);
    if (r.status === 404) return null;
    return expectOk(r, 'inspect container').data;
  }

  /** The id of the computers' image as built now (null when it cannot be read). */
  async function currentImageId() {
    const r = await docker.json('GET', `/images/${encodeURIComponent(config.image)}/json`);
    return r.status === 200 ? (r.data?.Id ?? null) : null;
  }

  async function resolveRuntime() {
    if (runtime) return runtime;
    if (config.runtime === 'runsc') {
      const info = expectOk(await docker.json('GET', '/info'), 'docker info').data;
      if (info?.Runtimes && 'runsc' in info.Runtimes) runtime = 'runsc';
      else {
        log('warn', 'COMPUTER_RUNTIME=runsc but gVisor is not installed: using runc');
        runtime = 'runc';
      }
    } else runtime = 'runc';
    return runtime;
  }

  function checkPlan(plan) {
    if (!plan) throw new HttpError(400, 'plan_required');
    if (plan.full) {
      return { ...plan, vcpu: config.maxVcpu, ramGb: config.maxRamGb, diskGb: config.maxDiskGb };
    }
    if (
      plan.vcpu > config.maxVcpu ||
      plan.ramGb > config.maxRamGb ||
      plan.diskGb > config.maxDiskGb ||
      plan.ramGb < 0.25
    ) {
      throw new HttpError(400, 'plan_exceeds_limits');
    }
    return plan;
  }

  const labelFilter = (extra = {}) => ({ filters: { label: [`${LABEL}=1`], ...extra } });

  async function runningComputers() {
    const r = await docker.json('GET', '/containers/json', {
      query: labelFilter({ status: ['running'] }),
    });
    return expectOk(r, 'list containers').data ?? [];
  }

  // ------------------------------------------------------------- networking

  async function networkAddresses(name) {
    const r = await docker.json('GET', `/networks/${name}`);
    if (r.status === 404) return null;
    const net = expectOk(r, 'inspect network').data;
    const subnet = net?.IPAM?.Config?.[0]?.Subnet;
    return subnet ? { ...addressesOfSubnet(subnet), net } : null;
  }

  /** The user's /28 (created on first use from the first free slot of the pool). */
  async function ensureNetwork(n, userId) {
    const existing = await networkAddresses(n.network);
    if (existing) return existing;
    const run = allocLock.then(async () => {
      const again = await networkAddresses(n.network);
      if (again) return again;
      const r = await docker.json('GET', '/networks', { query: labelFilter() });
      const used = new Set(
        (expectOk(r, 'list networks').data ?? []).map((x) => x?.IPAM?.Config?.[0]?.Subnet)
      );
      for (let i = 0; i < pool.slots; i++) {
        const addrs = slotAddresses(pool, i);
        if (used.has(addrs.subnet)) continue;
        const created = await docker.json('POST', '/networks/create', {
          body: {
            Name: n.network,
            Driver: 'bridge',
            // No route out: the only exit is the user's egress proxy.
            Internal: true,
            Attachable: false,
            EnableIPv6: false,
            Labels: { [LABEL]: '1', 'rt.user': userId },
            IPAM: { Driver: 'default', Config: [{ Subnet: addrs.subnet, Gateway: addrs.gateway }] },
            Options: {
              // The host gets no address on this bridge: the computer cannot reach it.
              'com.docker.network.bridge.inhibit_ipv4': 'true',
              'com.docker.network.bridge.enable_ip_masquerade': 'false',
            },
          },
        });
        // Overlap with a network outside our labels: try the next slot.
        if (created.status === 400 || created.status === 403) {
          log('warn', 'subnet unavailable, trying the next', { subnet: addrs.subnet });
          used.add(addrs.subnet);
          continue;
        }
        expectOk(created, 'create network');
        return { ...addrs, net: null };
      }
      throw new HttpError(503, 'no_subnet_left');
    });
    allocLock = run.catch(() => {});
    return run;
  }

  /** Joins this service to the user's network at .2 and opens the user's egress proxy there. */
  async function attachService(userId, n, addrs) {
    const e = entry(userId);
    const net = addrs.net ?? (await networkAddresses(n.network))?.net;
    const attached = Object.values(net?.Containers ?? {}).some((c) =>
      String(c?.IPv4Address ?? '').startsWith(`${addrs.service}/`)
    );
    if (!attached) {
      const r = await docker.json('POST', `/networks/${n.network}/connect`, {
        body: {
          Container: config.selfContainer,
          EndpointConfig: { IPAMConfig: { IPv4Address: addrs.service } },
        },
      });
      expectOk(
        r,
        'connect service to network',
        [200, 403, 409].includes(r.status) ? [r.status] : undefined
      );
    }
    if (!e.proxy) {
      let lastErr;
      for (let attempt = 0; attempt < 10; attempt++) {
        try {
          e.proxy = await startProxy({
            host: addrs.service,
            port: config.proxyPort,
            maxBytes: config.egressMaxBytes > 0 ? config.egressMaxBytes : Infinity,
            onBlocked: (host, reason) =>
              log('warn', 'egress blocked', { user: n.key, host, reason }),
            onCapExceeded: (bytes) => log('warn', 'egress cap reached', { user: n.key, bytes }),
          });
          break;
        } catch (err) {
          // The interface may take a moment to get its address.
          lastErr = err;
          await new Promise((r) => setTimeout(r, 100));
        }
      }
      if (!e.proxy) throw lastErr ?? new Error('egress proxy did not start');
    }
  }

  async function detachService(userId, n) {
    const e = live.get(userId);
    if (e?.proxy) {
      await e.proxy.close().catch(() => {});
      e.proxy = null;
    }
    const r = await docker.json('POST', `/networks/${n.network}/disconnect`, {
      body: { Container: config.selfContainer, Force: true },
    });
    // Not connected / no such network: nothing to undo.
    if (![200, 404, 403, 500].includes(r.status)) expectOk(r, 'disconnect service');
  }

  // --------------------------------------------------------------- lifecycle

  async function ensureVolume(n, plan, userId) {
    const r = await docker.json('GET', `/volumes/${n.volume}`);
    if (r.status === 200) return;
    const body = { Name: n.volume, Labels: { [LABEL]: '1', 'rt.user': userId } };
    if (config.diskQuota === 'volume-opt') {
      body.Driver = 'local';
      body.DriverOpts = { size: `${Math.round(plan.diskGb * 1024)}m` };
    }
    expectOk(await docker.json('POST', '/volumes/create', { body }), 'create volume');
  }

  async function createContainer(userId, n, plan, addrs) {
    const proxy = `http://${addrs.service}:${config.proxyPort}`;
    const body = {
      Image: config.image,
      User: UID,
      Hostname: 'computer',
      WorkingDir: HOME,
      Cmd: ['sleep', 'infinity'],
      Env: [
        `HOME=${HOME}`,
        'USER=dev',
        `HTTP_PROXY=${proxy}`,
        `HTTPS_PROXY=${proxy}`,
        `http_proxy=${proxy}`,
        `https_proxy=${proxy}`,
        'NO_PROXY=localhost,127.0.0.1',
        'no_proxy=localhost,127.0.0.1',
      ],
      Labels: {
        [LABEL]: '1',
        'rt.user': userId,
        'rt.plan': plan.id,
        'rt.diskGb': String(plan.diskGb),
        ...sleepLabels(plan),
      },
      HostConfig: hostConfigFor(plan, {
        runtime: await resolveRuntime(),
        network: n.network,
        volume: n.volume,
        pidsLimit: config.pidsLimit,
      }),
      NetworkingConfig: {
        EndpointsConfig: { [n.network]: { IPAMConfig: { IPv4Address: addrs.computer } } },
      },
    };
    let r = await docker.json('POST', '/containers/create', { query: { name: n.container }, body });
    if (r.status === 404) {
      // Image not on the host yet: pull it once (registry images), then retry.
      const pull = await docker.json('POST', '/images/create', {
        query: { fromImage: config.image },
        timeoutMs: 10 * 60_000,
      });
      if (pull.status !== 200)
        throw new HttpError(503, 'image_missing', `image ${config.image} is not available`);
      r = await docker.json('POST', '/containers/create', { query: { name: n.container }, body });
    }
    expectOk(r, 'create container');
  }

  /** Applies a changed plan to an existing container (upgrade / downgrade). */
  async function applyPlan(n, info, plan) {
    const want = hostConfigFor(plan, {
      runtime: info.HostConfig?.Runtime,
      network: n.network,
      volume: n.volume,
      pidsLimit: config.pidsLimit,
    });
    const hc = info.HostConfig ?? {};
    const same =
      hc.NanoCpus === want.NanoCpus &&
      hc.Memory === want.Memory &&
      hc.MemorySwap === want.MemorySwap &&
      hc.PidsLimit === want.PidsLimit &&
      (hc.RestartPolicy?.Name ?? 'no') === want.RestartPolicy.Name;
    if (same) return false;
    const r = await docker.json('POST', `/containers/${n.container}/update`, {
      body: {
        NanoCpus: want.NanoCpus,
        Memory: want.Memory,
        MemorySwap: want.MemorySwap,
        PidsLimit: want.PidsLimit,
        RestartPolicy: want.RestartPolicy,
      },
    });
    expectOk(r, 'update container');
    return true;
  }

  async function state(userId) {
    const n = namesFor(userId);
    const e = live.get(userId);
    const info = await inspect(n.container);
    if (!info) {
      return { userId, state: e?.creating ? 'creating' : 'absent', plan: null };
    }
    const running = info.State?.Running === true;
    return {
      userId,
      state: e?.creating ? 'creating' : running ? 'running' : 'stopped',
      plan: planOf(info, e?.plan),
      container: n.container,
      volume: n.volume,
      runtime: info.HostConfig?.Runtime ?? null,
      image: info.Config?.Image ?? null,
      createdAt: info.Created ?? null,
      startedAt: running ? (info.State?.StartedAt ?? null) : null,
      lastActiveAt: e ? new Date(e.lastActive).toISOString() : null,
    };
  }

  /** Creates (first time) or starts the computer with the grant's plan. */
  function wake(userId, plan) {
    return withLock(userId, async () => {
      plan = checkPlan(plan);
      const n = namesFor(userId);
      const e = entry(userId);
      e.plan = plan;
      let info = await inspect(n.container);
      if (!info?.State?.Running) {
        const running = await runningComputers();
        if (running.length >= config.maxRunning) throw new HttpError(503, 'capacity');
      }
      try {
        let addrs;
        const labels = info?.Config?.Labels ?? {};
        const wanted = sleepLabels(plan);
        // A rebuilt image (new tools, e.g. the browser for captures) reaches
        // existing computers on their next wake, like a plan change.
        const imageId = info && !info.State?.Running ? await currentImageId() : null;
        const staleImage = Boolean(imageId && info?.Image && info.Image !== imageId);
        if (
          info &&
          !info.State?.Running &&
          (staleImage || (labels['rt.persistent'] ?? '1') !== wanted['rt.persistent'])
        ) {
          // Persistence or image changed: the container is stateless
          // (read-only root), so it is recreated; the volume stays.
          expectOk(
            await docker.json('DELETE', `/containers/${n.container}`, { query: { force: true } }),
            'remove container',
            [204, 404]
          );
          info = null;
        }
        if (!info) {
          e.creating = true;
          await ensureVolume(n, plan, userId);
          addrs = await ensureNetwork(n, userId);
          await createContainer(userId, n, plan, addrs);
          info = await inspect(n.container);
        } else {
          await applyPlan(n, info, plan);
          addrs = await ensureNetwork(n, userId);
        }
        // The proxy is up before the computer runs anything.
        await attachService(userId, n, addrs);
        if (!info?.State?.Running) {
          const r = await docker.json('POST', `/containers/${n.container}/start`);
          expectOk(r, 'start container', [204, 304]);
        }
      } finally {
        e.creating = false;
      }
      touch(userId);
      return state(userId);
    });
  }

  function sleep(userId) {
    return withLock(userId, async () => {
      const n = namesFor(userId);
      const info = await inspect(n.container);
      if (info?.State?.Running) {
        const r = await docker.json('POST', `/containers/${n.container}/stop`, {
          query: { t: 5 },
          timeoutMs: 30_000,
        });
        expectOk(r, 'stop container', [204, 304]);
      }
      if (info) await detachService(userId, n);
      // A plan without persistent disk (the free plan) keeps nothing: the
      // computer and its volume are wiped when it sleeps.
      if (info && info.Config?.Labels?.['rt.persistent'] === '0') {
        await destroy(userId, n);
        return { userId, state: 'absent', plan: null, wiped: true };
      }
      return state(userId);
    });
  }

  /** Container, network AND volume (the user's files). Call inside the lock. */
  async function destroy(userId, n) {
    const c = await docker.json('DELETE', `/containers/${n.container}`, {
      query: { force: true },
      timeoutMs: 30_000,
    });
    expectOk(c, 'remove container', [204, 404]);
    await detachService(userId, n);
    expectOk(await docker.json('DELETE', `/networks/${n.network}`), 'remove network', [204, 404]);
    const v = await docker.json('DELETE', `/volumes/${n.volume}`);
    expectOk(v, 'remove volume', [204, 404]);
    live.delete(userId);
    return { container: c.status === 204, volume: v.status === 204 };
  }

  /** Removes the computer, its network AND its volume (the user's files). */
  function remove(userId) {
    return withLock(userId, async () => {
      const removed = await destroy(userId, namesFor(userId));
      return { userId, state: 'absent', removed };
    });
  }

  async function list() {
    const r = await docker.json('GET', '/containers/json', {
      query: { all: true, ...labelFilter() },
    });
    return (expectOk(r, 'list containers').data ?? []).map((c) => ({
      userId: c.Labels?.['rt.user'] ?? null,
      state: c.State === 'running' ? 'running' : 'stopped',
      planId: c.Labels?.['rt.plan'] ?? null,
    }));
  }

  // ------------------------------------------------------------------ usage

  async function volumeSizes() {
    if (now() - df.at < config.diskCheckMs && df.at > 0) return df.sizes;
    const r = await docker.json('GET', '/system/df', {
      query: { type: 'volume' },
      timeoutMs: 120_000,
    });
    const sizes = new Map();
    for (const v of expectOk(r, 'disk usage').data?.Volumes ?? []) {
      if (v?.Labels?.[LABEL] === '1' || String(v?.Name).startsWith('rt-home-')) {
        sizes.set(v.Name, Number(v.UsageData?.Size ?? -1));
      }
    }
    df = { at: now(), sizes };
    return sizes;
  }

  async function diskUsage(userId, n, plan) {
    const used = (await volumeSizes()).get(n.volume);
    const limit = plan?.diskGb ? Math.round(plan.diskGb * GiB) : null;
    const usedBytes = used !== undefined && used >= 0 ? used : null;
    return {
      usedBytes,
      limitBytes: limit,
      overQuota: usedBytes !== null && limit !== null && usedBytes > limit,
    };
  }

  async function stats(userId) {
    const n = namesFor(userId);
    const info = await inspect(n.container);
    if (!info) throw new HttpError(404, 'absent');
    const plan = planOf(info, live.get(userId)?.plan);
    const disk = await diskUsage(userId, n, plan);
    const base = {
      userId,
      state: info.State?.Running ? 'running' : 'stopped',
      plan,
      disk,
      egressBytes: live.get(userId)?.proxy?.stats?.bytes ?? 0,
    };
    if (!info.State?.Running) return { ...base, cpuPercent: null, memory: null, pids: null };
    const r = await docker.json('GET', `/containers/${n.container}/stats`, {
      query: { stream: false },
      timeoutMs: 15_000,
    });
    const s = expectOk(r, 'container stats').data ?? {};
    const cpuDelta =
      (s.cpu_stats?.cpu_usage?.total_usage ?? 0) - (s.precpu_stats?.cpu_usage?.total_usage ?? 0);
    const sysDelta = (s.cpu_stats?.system_cpu_usage ?? 0) - (s.precpu_stats?.system_cpu_usage ?? 0);
    const online = s.cpu_stats?.online_cpus || s.cpu_stats?.cpu_usage?.percpu_usage?.length || 1;
    // Share of ONE host core, then of the plan's vCPU (0–100 of what it may use).
    const cores = sysDelta > 0 && cpuDelta > 0 ? (cpuDelta / sysDelta) * online : 0;
    const cpuPercent = plan.vcpu
      ? Math.min(100, Math.round((cores / plan.vcpu) * 1000) / 10)
      : null;
    const usage = s.memory_stats?.usage ?? 0;
    const cache = s.memory_stats?.stats?.inactive_file ?? s.memory_stats?.stats?.cache ?? 0;
    return {
      ...base,
      cpuPercent,
      memory: { usedBytes: Math.max(0, usage - cache), limitBytes: s.memory_stats?.limit ?? null },
      pids: s.pids_stats?.current ?? null,
    };
  }

  // ------------------------------------------------------------------- exec

  async function requireRunning(userId) {
    const n = namesFor(userId);
    const info = await inspect(n.container);
    if (!info) throw new HttpError(404, 'absent');
    if (!info.State?.Running) throw new HttpError(409, 'asleep');
    return { n, info };
  }

  async function execRaw(n, cmd, { cwd = HOME, env = [] } = {}) {
    const r = await docker.json('POST', `/containers/${n.container}/exec`, {
      body: {
        AttachStdin: false,
        AttachStdout: true,
        AttachStderr: true,
        Tty: false,
        User: UID,
        WorkingDir: cwd,
        Env: env,
        Cmd: cmd,
      },
    });
    return expectOk(r, 'create exec').data.Id;
  }

  /**
   * Runs `command` (bash -lc) as the computer's user, with a wall-clock limit
   * and an output cap. `onEvent({ type: 'stdout'|'stderr', data })` streams
   * output as it comes. Past the limit or the cap the process group is
   * killed. Resolves `{ exitCode, timedOut, truncated, durationMs, stdout, stderr }`
   * (stdout / stderr only when not streaming).
   */
  async function exec(userId, opts, onEvent) {
    const command = typeof opts?.command === 'string' ? opts.command : '';
    if (!command.trim() || command.length > 16_384) throw new HttpError(400, 'bad_command');
    const timeoutMs = Math.min(
      config.execMaxMs,
      Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0 ? opts.timeoutMs : config.execDefaultMs
    );
    const cap = Math.min(
      config.execMaxOutputBytes,
      Number.isFinite(opts.maxOutputBytes) && opts.maxOutputBytes > 0
        ? opts.maxOutputBytes
        : config.execMaxOutputBytes
    );
    const cwd = opts.cwd ? homePath(opts.cwd) : HOME;
    const env = [];
    for (const [k, v] of Object.entries(opts.env ?? {})) {
      if (!ENV_NAME.test(k) || RESERVED_ENV.test(k) || typeof v !== 'string' || v.length > 4096) {
        throw new HttpError(400, 'bad_env');
      }
      env.push(`${k}=${v}`);
    }
    const { n } = await requireRunning(userId);
    const e = entry(userId);
    e.execs++;
    touch(userId);
    const started = now();
    const pidFile = `/tmp/.rt-exec-${crypto.randomBytes(6).toString('hex')}`;
    const secs = Math.max(1, Math.ceil(timeoutMs / 1000));
    // `timeout` leads its own process group, so killing the group stops
    // everything the command started; the pid file lets us do that early
    // (output cap, client gone).
    const script = `timeout -k 2 ${secs} /bin/bash -lc "$0" & p=$!; echo $p > ${pidFile}; wait $p; s=$?; rm -f ${pidFile}; exit $s`;
    let bytes = 0;
    let truncated = false;
    let timedOut = false;
    let killed = false;
    const out = { stdout: [], stderr: [] };
    const decoders = { stdout: new StringDecoder('utf8'), stderr: new StringDecoder('utf8') };
    const kill = async () => {
      if (killed) return;
      killed = true;
      try {
        const id = await execRaw(n, [
          '/bin/sh',
          '-c',
          `kill -KILL -- -$(cat ${pidFile}) 2>/dev/null; rm -f ${pidFile}`,
        ]);
        const res = await docker.raw('POST', `/exec/${id}/start`, {
          body: { Detach: false, Tty: false },
        });
        res.resume();
      } catch (err) {
        log('warn', 'exec kill failed', { err: String(err) });
      }
    };
    try {
      const id = await execRaw(n, ['/bin/sh', '-c', script, command], { cwd, env });
      const res = await docker.raw('POST', `/exec/${id}/start`, {
        body: { Detach: false, Tty: false },
        timeoutMs: 0,
      });
      if (res.statusCode !== 200) {
        res.resume();
        throw new DockerError(res.statusCode, 'exec start failed');
      }
      const emit = (kind, text) => {
        if (!text) return;
        if (onEvent) onEvent({ type: kind, data: text });
        else out[kind].push(text);
      };
      const demux = createDemuxer((kind, chunk) => {
        if (truncated) return;
        const room = cap - bytes;
        if (chunk.length > room) {
          emit(kind, decoders[kind].write(chunk.subarray(0, room)));
          bytes = cap;
          truncated = true;
          void kill();
          return;
        }
        bytes += chunk.length;
        emit(kind, decoders[kind].write(chunk));
      });
      await new Promise((resolve) => {
        // Backstop past `timeout -k`: the process group is killed and the stream cut.
        const timer = setTimeout(() => {
          timedOut = true;
          void kill();
          res.destroy();
        }, timeoutMs + 5_000);
        res.on('data', demux);
        res.on('error', () => {});
        res.on('close', () => {
          clearTimeout(timer);
          resolve();
        });
        opts.signal?.addEventListener?.('abort', () => {
          void kill();
          res.destroy();
        });
      });
      for (const kind of ['stdout', 'stderr']) emit(kind, decoders[kind].end());
      const inspectRes = await docker.json('GET', `/exec/${id}/json`);
      let exitCode = inspectRes.data?.ExitCode ?? null;
      if (inspectRes.data?.Running) exitCode = null;
      if (exitCode === 124) timedOut = true;
      const durationMs = now() - started;
      if (durationMs >= timeoutMs) timedOut = timedOut || exitCode === 137 || exitCode === null;
      const result = { exitCode, timedOut, truncated, durationMs };
      return onEvent
        ? result
        : { ...result, stdout: out.stdout.join(''), stderr: out.stderr.join('') };
    } finally {
      e.execs--;
      touch(userId);
    }
  }

  // ------------------------------------------------------------------ files

  async function readFile(userId, raw) {
    const p = homePath(raw);
    const n = namesFor(userId);
    if (!(await inspect(n.container))) throw new HttpError(404, 'absent');
    touch(userId);
    const res = await docker.raw('GET', `/containers/${n.container}/archive`, {
      query: { path: p },
    });
    if (res.statusCode === 404) {
      res.resume();
      throw new HttpError(404, 'not_found');
    }
    if (res.statusCode !== 200) {
      res.resume();
      throw new DockerError(res.statusCode, 'read archive failed');
    }
    let stat = null;
    try {
      stat = JSON.parse(
        Buffer.from(String(res.headers['x-docker-container-path-stat'] ?? ''), 'base64').toString(
          'utf8'
        )
      );
    } catch {
      stat = null;
    }
    // Directories have the high bit (os.ModeDir) set in Go's file mode.
    if (stat && stat.mode >= 2 ** 31) {
      res.resume();
      throw new HttpError(400, 'is_directory');
    }
    if (stat && Number(stat.size) > config.fileMaxBytes) {
      res.resume();
      throw new HttpError(413, 'file_too_large');
    }
    const chunks = [];
    let total = 0;
    for await (const c of res) {
      total += c.length;
      if (total > config.fileMaxBytes + 4096) {
        res.destroy();
        throw new HttpError(413, 'file_too_large');
      }
      chunks.push(c);
    }
    const first = readFirstEntry(Buffer.concat(chunks));
    if (!first || first.type !== '0') throw new HttpError(400, 'not_a_file');
    return { path: p, size: first.size, data: first.data };
  }

  async function writeFile(userId, raw, data) {
    const p = homePath(raw);
    if (p === '/home' || p === HOME) throw new HttpError(400, 'bad_path');
    if (data.length > config.fileMaxBytes) throw new HttpError(413, 'file_too_large');
    const n = namesFor(userId);
    const info = await inspect(n.container);
    if (!info) throw new HttpError(404, 'absent');
    if (config.diskQuota === 'soft') {
      const disk = await diskUsage(userId, n, planOf(info, live.get(userId)?.plan));
      if (disk.overQuota) throw new HttpError(507, 'disk_full');
    }
    touch(userId);
    const tar = tarOneFile(path.posix.basename(p), data);
    const r = await docker.json('PUT', `/containers/${n.container}/archive`, {
      query: { path: path.posix.dirname(p), copyUIDGID: 1 },
      body: tar,
    });
    if (r.status === 404) throw new HttpError(404, 'no_such_directory');
    expectOk(r, 'write archive');
    return { path: p, size: data.length };
  }

  async function listDir(userId, raw) {
    const p = homePath(raw || HOME);
    const quoted = `'${p.replace(/'/g, `'\\''`)}'`;
    const r = await exec(userId, {
      command: `test -d ${quoted} || exit 3; find ${quoted} -mindepth 1 -maxdepth 1 -printf '%y\\t%s\\t%T@\\t%f\\n' | head -n 1000`,
      timeoutMs: 15_000,
      maxOutputBytes: 512 * 1024,
    });
    if (r.exitCode === 3) throw new HttpError(404, 'not_found');
    const kinds = { d: 'dir', f: 'file', l: 'link' };
    const entries = r.stdout
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const [t, size, mtime, ...name] = line.split('\t');
        return {
          name: name.join('\t'),
          type: kinds[t] ?? 'other',
          size: Number(size),
          modifiedAt: new Date(Number(mtime) * 1000).toISOString(),
        };
      });
    return { path: p, entries, truncated: r.truncated };
  }

  // ---------------------------------------------------------------- preview

  async function previewTarget(userId, port) {
    if (!Number.isInteger(port) || port < 1024 || port > 65535 || port === config.proxyPort) {
      throw new HttpError(400, 'bad_port');
    }
    const { n } = await requireRunning(userId);
    const addrs = await networkAddresses(n.network);
    if (!addrs) throw new HttpError(409, 'no_network');
    touch(userId);
    return { host: addrs.computer, port };
  }

  // ----------------------------------------------------------- maintenance

  /**
   * Every minute: sleeps computers after their plan's idle minutes (or
   * `idleMs`) without exec / file / preview / wake activity (never while a
   * command runs), and re-attaches the service + proxy to running
   * computers after a restart of this service.
   */
  async function sweepIdle() {
    const slept = [];
    for (const c of await runningComputers()) {
      const userId = c.Labels?.['rt.user'];
      if (!userId) continue;
      const fresh = !live.has(userId);
      const e = entry(userId);
      const n = namesFor(userId);
      const info = await inspect(n.container);
      if (!info) continue;
      // The plan's idle minutes (grant, or the label after a restart), else
      // COMPUTER_IDLE_MINUTES. Nothing is «always on».
      const idleMin = e.plan?.idleMinutes ?? (Number(info.Config?.Labels?.['rt.idleMin']) || null);
      const idleMs = idleMin ? idleMin * 60_000 : config.idleMs;
      if (!fresh && e.execs === 0 && now() - e.lastActive >= idleMs) {
        await sleep(userId);
        slept.push(userId);
        log('info', 'computer slept (idle)', { user: n.key });
        continue;
      }
      if (!e.proxy) {
        const addrs = await networkAddresses(n.network);
        if (addrs)
          await attachService(userId, n, addrs).catch((err) =>
            log('error', 'reattach failed', { err: String(err) })
          );
      }
    }
    return slept;
  }

  /**
   * Daily: removes what lost its counterpart. Networks without their
   * computer, containers that never started (a create that failed half-way),
   * proxies of computers that are not running, and volumes left without a
   * computer for longer than `orphanVolumeMs`. Deleted accounts are the
   * API's side: it lists computers and deletes those of users that no
   * longer exist (DELETE removes the volume).
   */
  async function reap() {
    const report = { networks: 0, containers: 0, volumes: 0, proxies: 0 };
    const all =
      expectOk(
        await docker.json('GET', '/containers/json', { query: { all: true, ...labelFilter() } }),
        'list containers'
      ).data ?? [];
    const names = new Set(all.flatMap((c) => (c.Names ?? []).map((x) => x.replace(/^\//, ''))));
    for (const c of all) {
      if (c.State === 'created' && now() - c.Created * 1000 > 60 * 60_000) {
        await docker.json('DELETE', `/containers/${c.Id}`, { query: { force: true } });
        names.delete(String(c.Names?.[0] ?? '').replace(/^\//, ''));
        report.containers++;
      }
    }
    const nets =
      expectOk(await docker.json('GET', '/networks', { query: labelFilter() }), 'list networks')
        .data ?? [];
    for (const net of nets) {
      const key = String(net.Name).replace(/^rt-cnet-/, '');
      if (names.has(`rt-computer-${key}`)) continue;
      const userId = net.Labels?.['rt.user'];
      if (userId) await detachService(userId, namesFor(userId)).catch(() => {});
      const r = await docker.json('DELETE', `/networks/${net.Id ?? net.Name}`);
      if (r.status === 204) report.networks++;
    }
    const vols =
      expectOk(await docker.json('GET', '/volumes', { query: labelFilter() }), 'list volumes').data
        ?.Volumes ?? [];
    for (const v of vols) {
      const key = String(v.Name).replace(/^rt-home-/, '');
      if (names.has(`rt-computer-${key}`)) continue;
      const created = Date.parse(v.CreatedAt ?? '');
      if (Number.isFinite(created) && now() - created > config.orphanVolumeMs) {
        const r = await docker.json('DELETE', `/volumes/${v.Name}`);
        if (r.status === 204) report.volumes++;
      }
    }
    const running = new Set((await runningComputers()).map((c) => c.Labels?.['rt.user']));
    for (const [userId, e] of live) {
      if (e.proxy && !running.has(userId) && !e.creating) {
        await detachService(userId, namesFor(userId)).catch(() => {});
        report.proxies++;
      }
      if (!e.proxy && !running.has(userId) && e.execs === 0 && !e.creating) live.delete(userId);
    }
    return report;
  }

  return {
    state,
    wake,
    sleep,
    remove,
    list,
    stats,
    exec,
    readFile,
    writeFile,
    listDir,
    previewTarget,
    sweepIdle,
    reap,
    /** Test / ops hook: when the user was last active. */
    lastActive: (userId) => live.get(userId)?.lastActive ?? null,
    isRunningInPool: async () => (await runningComputers()).length,
  };
}
