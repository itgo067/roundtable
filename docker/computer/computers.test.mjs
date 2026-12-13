import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createComputerManager, homePath, hostConfigFor, namesFor } from './computers.mjs';
import { inPool, loadConfig, parsePool, slotAddresses } from './config.mjs';
import { createFakeDocker, createFakeProxies } from './fake-docker.mjs';
import { readFirstEntry } from './tar.mjs';

const GiB = 1024 ** 3;
const FREE = { id: 'free', vcpu: 0.5, ramGb: 1, diskGb: 5, persistent: true, idleMinutes: null };
const BASIC = { id: 'basica', vcpu: 1, ramGb: 2, diskGb: 20, persistent: true, idleMinutes: 30 };
// The hosted free plan: no persistent disk, wiped on sleep.
const EPHEMERAL = {
  id: 'gratis',
  vcpu: 1,
  ramGb: 1,
  diskGb: 2,
  persistent: false,
  idleMinutes: 10,
};
const USER = 'user-123';

function setup({ env = {}, runtimes, clock } = {}) {
  const docker = createFakeDocker({ runtimes });
  const proxies = createFakeProxies();
  const config = {
    ...loadConfig({ COMPUTER_SERVICE_TOKEN: 'x'.repeat(40), ...env }),
    selfContainer: 'svc',
  };
  const time = clock ?? { t: 1_000_000 };
  const manager = createComputerManager({
    docker,
    config,
    startProxy: proxies.factory,
    now: () => time.t,
  });
  return { docker, proxies, config, manager, time };
}

test('hostConfigFor applies the plan exactly and every hardening flag', () => {
  const hc = hostConfigFor(FREE, { runtime: 'runc', network: 'n', volume: 'v', pidsLimit: 512 });
  assert.equal(hc.NanoCpus, 500_000_000);
  assert.equal(hc.Memory, 1 * GiB);
  assert.equal(hc.MemorySwap, 1 * GiB, 'no swap beyond the plan');
  assert.equal(hc.PidsLimit, 512);
  assert.equal(hc.ReadonlyRootfs, true);
  assert.deepEqual(hc.CapDrop, ['ALL']);
  assert.deepEqual(hc.SecurityOpt, ['no-new-privileges:true']);
  assert.equal(
    hc.SecurityOpt.some((s) => s.includes('unconfined')),
    false
  );
  assert.equal(hc.Privileged, false);
  assert.equal(hc.Init, true);
  assert.deepEqual(hc.Mounts, [{ Type: 'volume', Source: 'v', Target: '/home' }]);
  assert.match(hc.Tmpfs['/tmp'], /size=256m/);
  assert.equal(hc.NetworkMode, 'n');
  assert.equal(hc.PublishAllPorts, false);
  assert.equal(hc.PortBindings, undefined, 'no inbound ports');
  assert.deepEqual(hc.RestartPolicy, { Name: 'no' });
  const big = hostConfigFor(BASIC, { runtime: 'runsc', network: 'n', volume: 'v', pidsLimit: 512 });
  assert.equal(big.NanoCpus, 1_000_000_000);
  assert.equal(big.Memory, 2 * GiB);
  assert.equal(big.Runtime, 'runsc');
  assert.deepEqual(big.RestartPolicy, { Name: 'no' }, 'nothing is always on');
});

test('pool: one /28 per computer, .2 service and .3 computer', () => {
  const pool = parsePool('10.213.0.0/16');
  assert.equal(pool.slots, 4096);
  assert.deepEqual(slotAddresses(pool, 1), {
    subnet: '10.213.0.16/28',
    gateway: '10.213.0.17',
    service: '10.213.0.18',
    computer: '10.213.0.19',
  });
  assert.equal(inPool(pool, '::ffff:10.213.4.3'), true);
  assert.equal(inPool(pool, '172.18.0.4'), false);
  assert.throws(() => parsePool('10.0.0.0/30'));
});

test('wake creates volume, internal network, container with the plan, proxy and starts it', async () => {
  const { docker, proxies, manager } = setup();
  const s = await manager.wake(USER, FREE);
  assert.equal(s.state, 'running');
  const n = namesFor(USER);
  const net = docker.networks.get(n.network);
  assert.equal(net.Internal, true);
  assert.equal(net.Options['com.docker.network.bridge.inhibit_ipv4'], 'true');
  assert.equal(net.IPAM.Config[0].Subnet, '10.213.0.0/28');
  const c = docker.containers.get(n.container);
  assert.equal(c.HostConfig.NanoCpus, 500_000_000);
  assert.equal(c.HostConfig.Memory, GiB);
  assert.equal(c.HostConfig.Runtime, 'runc');
  assert.equal(c.Config.User, '1000:1000');
  assert.equal(c.Config.Labels['rt.user'], USER);
  assert.ok(c.Config.Env.includes('HTTPS_PROXY=http://10.213.0.2:3128'));
  assert.equal(c.NetworkingConfig.EndpointsConfig[n.network].IPAMConfig.IPv4Address, '10.213.0.3');
  assert.ok(docker.volumes.has(n.volume));
  assert.equal(docker.volumes.get(n.volume).DriverOpts, undefined, 'soft quota by default');
  // The service joined the user's network at .2 and opened the proxy there.
  assert.deepEqual(net.Containers.svc, { IPv4Address: '10.213.0.2/28' });
  assert.equal(proxies.opened.length, 1);
  assert.equal(proxies.opened[0].opts.host, '10.213.0.2');
  assert.equal(proxies.opened[0].opts.port, 3128);
  // A second user gets the next /28.
  await manager.wake('other-user', FREE);
  assert.equal(
    docker.networks.get(namesFor('other-user').network).IPAM.Config[0].Subnet,
    '10.213.0.16/28'
  );
});

test('runsc is used only when installed', async () => {
  const a = setup({ env: { COMPUTER_RUNTIME: 'runsc' }, runtimes: ['runc', 'runsc'] });
  await a.manager.wake(USER, FREE);
  assert.equal(a.docker.containers.get(namesFor(USER).container).HostConfig.Runtime, 'runsc');
  const b = setup({ env: { COMPUTER_RUNTIME: 'runsc' }, runtimes: ['runc'] });
  await b.manager.wake(USER, FREE);
  assert.equal(b.docker.containers.get(namesFor(USER).container).HostConfig.Runtime, 'runc');
});

test('volume-opt quota mode passes the plan disk size to the volume driver', async () => {
  const { docker, manager } = setup({ env: { COMPUTER_DISK_QUOTA: 'volume-opt' } });
  await manager.wake(USER, FREE);
  assert.deepEqual(docker.volumes.get(namesFor(USER).volume).DriverOpts, { size: '5120m' });
});

test('plans above the service ceilings or without resources are refused', async () => {
  const { manager } = setup({ env: { COMPUTER_MAX_VCPU: '2' } });
  await assert.rejects(manager.wake(USER, { ...FREE, vcpu: 3 }), { code: 'plan_exceeds_limits' });
  await assert.rejects(manager.wake(USER, null), { code: 'plan_required' });
});

test('a full (self-host) plan runs with the service ceilings, the whole host', async () => {
  const { docker, manager } = setup({
    env: { COMPUTER_MAX_VCPU: '6', COMPUTER_MAX_RAM_GB: '12', COMPUTER_MAX_DISK_GB: '200' },
  });
  const s = await manager.wake(USER, { ...FREE, vcpu: 99, ramGb: 999, diskGb: 9999, full: true });
  assert.equal(s.state, 'running');
  const c = [...docker.containers.values()][0];
  assert.equal(c.HostConfig.NanoCpus, 6e9);
  assert.equal(c.HostConfig.Memory, 12 * 1024 ** 3);
});

test('capacity: no more computers awake than COMPUTER_MAX_RUNNING', async () => {
  const { manager } = setup({ env: { COMPUTER_MAX_RUNNING: '1' } });
  await manager.wake('a', FREE);
  await assert.rejects(manager.wake('b', FREE), { code: 'capacity' });
  // Waking the one already running is fine.
  assert.equal((await manager.wake('a', FREE)).state, 'running');
});

test('sleep stops and keeps the volume; wake reuses it; a plan change updates limits', async () => {
  const { docker, proxies, manager } = setup();
  await manager.wake(USER, FREE);
  const n = namesFor(USER);
  const slept = await manager.sleep(USER);
  assert.equal(slept.state, 'stopped');
  assert.ok(docker.volumes.has(n.volume));
  assert.equal(proxies.opened[0].closed, true);
  assert.equal(docker.networks.get(n.network).Containers.svc, undefined);
  const woke = await manager.wake(USER, BASIC);
  assert.equal(woke.state, 'running');
  const update = docker.calls.find((c) => c.path === `/containers/${n.container}/update`);
  assert.deepEqual(update.body, {
    NanoCpus: 1_000_000_000,
    Memory: 2 * GiB,
    MemorySwap: 2 * GiB,
    PidsLimit: 512,
    RestartPolicy: { Name: 'no' },
  });
  assert.equal(woke.plan.idleMinutes, 30);
  assert.equal(woke.plan.ramGb, 2);
  assert.equal(docker.calls.filter((c) => c.path === '/containers/create').length, 1);
});

test('delete removes container, network and volume', async () => {
  const { docker, manager } = setup();
  await manager.wake(USER, FREE);
  const out = await manager.remove(USER);
  assert.deepEqual(out.removed, { container: true, volume: true });
  const n = namesFor(USER);
  assert.equal(docker.containers.has(n.container), false);
  assert.equal(docker.networks.has(n.network), false);
  assert.equal(docker.volumes.has(n.volume), false);
  assert.equal((await manager.state(USER)).state, 'absent');
});

test("idle sweep uses each plan's idle minutes, never during a command", async () => {
  const { manager, time, docker } = setup({ env: { COMPUTER_IDLE_MINUTES: '15' } });
  await manager.wake('sleepy', FREE);
  await manager.wake('patient', BASIC);
  time.t += 10 * 60_000;
  assert.deepEqual(await manager.sweepIdle(), []);
  time.t += 6 * 60_000;
  assert.deepEqual(await manager.sweepIdle(), ['sleepy']);
  assert.equal((await manager.state('sleepy')).state, 'stopped');
  assert.equal((await manager.state('patient')).state, 'running');
  time.t += 15 * 60_000;
  assert.deepEqual(await manager.sweepIdle(), ['patient'], 'its plan says 30 minutes');
  // A running command keeps it awake.
  await manager.wake('sleepy', FREE);
  docker.execScript = () => ({ frames: [], hang: true });
  const pending = manager.exec('sleepy', { command: 'sleep 999', timeoutMs: 600_000 });
  await new Promise((r) => setTimeout(r, 20));
  time.t += 60 * 60_000;
  assert.deepEqual(await manager.sweepIdle(), []);
  docker.endHanging();
  await pending;
});

test('a computer found running after a restart gets its proxy back and a fresh idle clock', async () => {
  const clock = { t: 5_000_000 };
  const first = setup({ clock });
  await first.manager.wake(USER, FREE);
  // New manager over the same Docker: as after a restart of the service.
  const proxies = createFakeProxies();
  const again = createComputerManager({
    docker: first.docker,
    config: first.config,
    startProxy: proxies.factory,
    now: () => clock.t,
  });
  clock.t += 60 * 60_000;
  assert.deepEqual(await again.sweepIdle(), []);
  assert.equal(proxies.opened.length, 1);
  clock.t += 16 * 60_000;
  assert.deepEqual(await again.sweepIdle(), [USER]);
});

test('reaper removes orphan networks, half-created containers and old orphan volumes', async () => {
  const { docker, manager, time } = setup();
  await manager.wake(USER, FREE);
  // Orphan network (its computer is gone) and an old orphan volume.
  docker.networks.set('rt-cnet-dead', {
    Name: 'rt-cnet-dead',
    Id: 'netdead',
    Labels: { 'rt.computer': '1', 'rt.user': 'gone' },
    IPAM: { Config: [{ Subnet: '10.213.9.0/28' }] },
    Containers: {},
  });
  docker.volumes.set('rt-home-dead', {
    Name: 'rt-home-dead',
    Labels: { 'rt.computer': '1' },
    CreatedAt: new Date(time.t - 30 * 24 * 60 * 60_000).toISOString(),
  });
  docker.volumes.set('rt-home-recent', {
    Name: 'rt-home-recent',
    Labels: { 'rt.computer': '1' },
    CreatedAt: new Date(time.t).toISOString(),
  });
  docker.containers.set('rt-computer-half', {
    Id: 'half',
    Name: 'rt-computer-half',
    CreatedUnix: Math.floor(time.t / 1000) - 2 * 3600,
    Config: { Labels: { 'rt.computer': '1', 'rt.user': 'half' } },
    HostConfig: {},
    State: { Running: false, Status: 'created' },
  });
  const report = await manager.reap();
  assert.equal(report.networks, 1);
  assert.equal(report.containers, 1);
  assert.equal(report.volumes, 1);
  assert.equal(docker.networks.has('rt-cnet-dead'), false);
  assert.equal(docker.volumes.has('rt-home-dead'), false);
  assert.equal(docker.volumes.has('rt-home-recent'), true, 'recent orphan volumes stay');
  assert.equal(docker.containers.has('rt-computer-half'), false);
  const n = namesFor(USER);
  assert.ok(
    docker.containers.has(n.container) &&
      docker.networks.has(n.network) &&
      docker.volumes.has(n.volume)
  );
});

test('exec: runs bash -lc as the user with timeout, collects output and exit code', async () => {
  const { docker, manager } = setup();
  await manager.wake(USER, FREE);
  docker.execScript = (cmd) => ({
    frames: [
      ['stdout', `ran:${cmd[3]}\n`],
      ['stderr', 'warn\n'],
    ],
    exitCode: 0,
  });
  const r = await manager.exec(USER, { command: 'node -v', timeoutMs: 5000 });
  assert.equal(r.exitCode, 0);
  assert.equal(r.stdout, 'ran:node -v\n');
  assert.equal(r.stderr, 'warn\n');
  assert.equal(r.truncated, false);
  const created = [...docker.execs.values()][0];
  assert.equal(created.User, '1000:1000');
  assert.equal(created.WorkingDir, '/home/dev');
  assert.match(created.Cmd[2], /timeout -k 2 5 \/bin\/bash -lc "\$0"/);
  assert.equal(created.Cmd[3], 'node -v');
});

test('exec: output past the cap is truncated and the process group killed', async () => {
  const { docker, manager } = setup();
  await manager.wake(USER, FREE);
  docker.execScript = (cmd) =>
    cmd[2].startsWith('kill')
      ? { frames: [], exitCode: 0 }
      : { frames: [['stdout', 'a'.repeat(100)]], hang: true, exitCodeOnKill: 137 };
  const pending = manager.exec(USER, { command: 'yes', maxOutputBytes: 10, timeoutMs: 1000 });
  // The kill exec runs; the stream then closes when the fake is destroyed by the backstop.
  const r = await pending;
  assert.equal(r.truncated, true);
  assert.equal(r.stdout, 'a'.repeat(10));
  assert.ok([...docker.execs.values()].some((e) => /kill -KILL -- -\$\(cat/.test(e.Cmd[2])));
});

test('exec: a command past its time limit is reported timed out', async () => {
  const { docker, manager } = setup();
  await manager.wake(USER, FREE);
  docker.execScript = () => ({ frames: [['stdout', 'start\n']], exitCode: 124 });
  const r = await manager.exec(USER, { command: 'sleep 99', timeoutMs: 1000 });
  assert.equal(r.timedOut, true);
  assert.equal(r.exitCode, 124);
});

test('exec: limits are clamped and bad input refused; asleep computers refuse', async () => {
  const { docker, manager } = setup({ env: { COMPUTER_EXEC_MAX_SECONDS: '30' } });
  await assert.rejects(manager.exec(USER, { command: 'ls' }), { code: 'absent' });
  await manager.wake(USER, FREE);
  await manager.exec(USER, { command: 'ls', timeoutMs: 3_600_000 });
  assert.match([...docker.execs.values()][0].Cmd[2], /timeout -k 2 30 /);
  await assert.rejects(manager.exec(USER, { command: '  ' }), { code: 'bad_command' });
  await assert.rejects(manager.exec(USER, { command: 'ls', env: { PATH: '/x' } }), {
    code: 'bad_env',
  });
  await assert.rejects(manager.exec(USER, { command: 'ls', cwd: '/etc' }), {
    code: 'outside_home',
  });
  await manager.sleep(USER);
  await assert.rejects(manager.exec(USER, { command: 'ls' }), { code: 'asleep' });
});

test('files: paths stay inside /home; write sends a tar owned by the user; read returns bytes', async () => {
  assert.equal(homePath('notes.txt'), '/home/dev/notes.txt');
  assert.equal(homePath('/home/dev/a/../b'), '/home/dev/b');
  assert.throws(() => homePath('../../etc/passwd'), { code: 'outside_home' });
  assert.throws(() => homePath('/etc/passwd'), { code: 'outside_home' });
  const { docker, manager } = setup();
  await manager.wake(USER, FREE);
  const n = namesFor(USER);
  await manager.writeFile(USER, 'hello.txt', Buffer.from('hola'));
  assert.deepEqual(docker.lastArchiveQuery, { path: '/home/dev', copyUIDGID: 1 });
  const entry = readFirstEntry(docker.lastTar);
  assert.equal(entry.name, 'hello.txt');
  assert.equal(entry.data.toString(), 'hola');
  docker.files.set(`${n.container}:/home/dev/hello.txt`, Buffer.from('hola'));
  const file = await manager.readFile(USER, '/home/dev/hello.txt');
  assert.equal(file.data.toString(), 'hola');
  await assert.rejects(manager.readFile(USER, 'missing.txt'), { code: 'not_found' });
});

test('soft disk quota: writes are refused over the plan disk', async () => {
  const { docker, manager } = setup();
  await manager.wake(USER, FREE);
  docker.volumeSizes.set(namesFor(USER).volume, 6 * GiB);
  await assert.rejects(manager.writeFile(USER, 'x.txt', Buffer.from('x')), { code: 'disk_full' });
});

test('stats: CPU as a share of the plan, memory without cache, disk against the plan', async () => {
  const { docker, manager } = setup();
  await manager.wake(USER, FREE);
  docker.volumeSizes.set(namesFor(USER).volume, 512 * 1024 * 1024);
  docker.stats = {
    cpu_stats: {
      cpu_usage: { total_usage: 2_000_000_000 },
      system_cpu_usage: 20_000_000_000,
      online_cpus: 4,
    },
    precpu_stats: { cpu_usage: { total_usage: 1_750_000_000 }, system_cpu_usage: 16_000_000_000 },
    memory_stats: {
      usage: 300 * 1024 * 1024,
      limit: GiB,
      stats: { inactive_file: 100 * 1024 * 1024 },
    },
    pids_stats: { current: 7 },
  };
  const s = await manager.stats(USER);
  // 0.25e9 / 4e9 × 4 cores = 0.25 core = 50 % of a 0.5 vCPU plan.
  assert.equal(s.cpuPercent, 50);
  assert.equal(s.memory.usedBytes, 200 * 1024 * 1024);
  assert.equal(s.memory.limitBytes, GiB);
  assert.equal(s.disk.usedBytes, 512 * 1024 * 1024);
  assert.equal(s.disk.limitBytes, 5 * GiB);
  assert.equal(s.disk.overQuota, false);
  assert.equal(s.pids, 7);
  assert.equal(s.egressBytes, 1234);
});

test('preview targets the computer address on its own network; bad ports refused', async () => {
  const { manager } = setup();
  await manager.wake(USER, FREE);
  assert.deepEqual(await manager.previewTarget(USER, 5173), { host: '10.213.0.3', port: 5173 });
  await assert.rejects(manager.previewTarget(USER, 22), { code: 'bad_port' });
  await assert.rejects(manager.previewTarget(USER, 3128), { code: 'bad_port' });
});

test('a missing image is pulled once, then the create is retried', async () => {
  const { docker, manager } = setup();
  docker.missingImage = true;
  await manager.wake(USER, FREE);
  assert.ok(docker.calls.some((c) => c.path === '/images/create'));
  assert.equal((await manager.state(USER)).state, 'running');
});

test('a plan without persistent disk is wiped on sleep (container, network and volume)', async () => {
  const { docker, manager } = setup();
  const n = namesFor(USER);
  const woke = await manager.wake(USER, EPHEMERAL);
  assert.equal(woke.state, 'running');
  assert.equal(woke.plan.persistent, false);
  assert.ok(docker.volumes.has(n.volume), 'a scratch /home while awake');
  const slept = await manager.sleep(USER);
  assert.equal(slept.state, 'absent');
  assert.equal(slept.wiped, true);
  assert.equal(docker.containers.has(n.container), false);
  assert.equal(docker.volumes.has(n.volume), false);
  assert.equal(docker.networks.has(n.network), false);
  // The next wake starts from scratch.
  assert.equal((await manager.wake(USER, EPHEMERAL)).state, 'running');
});

test('a persistent plan sleeping keeps the volume; switching persistence recreates the container', async () => {
  const { docker, manager } = setup();
  const n = namesFor(USER);
  await manager.wake(USER, BASIC);
  await manager.sleep(USER);
  assert.ok(docker.volumes.has(n.volume));
  await manager.wake(USER, EPHEMERAL);
  assert.equal(docker.calls.filter((c) => c.path === '/containers/create').length, 2);
  assert.equal((await manager.sleep(USER)).state, 'absent');
});

test('a rebuilt image reaches an existing computer on its next wake; the volume stays', async () => {
  const { docker, manager } = setup();
  await manager.wake(USER, BASIC);
  await manager.sleep(USER);
  const before = docker.containers.get(namesFor(USER).container);
  assert.ok(before);
  docker.imageId = 'sha256:image-2';
  await manager.wake(USER, BASIC);
  const after = docker.containers.get(namesFor(USER).container);
  assert.equal(after.Image, 'sha256:image-2');
  assert.notEqual(after.Id, before.Id);
  assert.ok(docker.volumes.has(namesFor(USER).volume));
});
