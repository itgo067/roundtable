// In-memory stand-in for the Docker Engine API, for the service's tests.
// It records every call and keeps just enough state (containers, networks,
// volumes, execs) for the lifecycle to behave like the real engine.

import { PassThrough } from 'node:stream';
import { tarOneFile } from './tar.mjs';

function frame(kind, text) {
  const data = Buffer.from(text);
  const header = Buffer.alloc(8);
  header[0] = kind === 'stderr' ? 2 : 1;
  header.writeUInt32BE(data.length, 4);
  return Buffer.concat([header, data]);
}

export function createFakeDocker({ runtimes = ['runc'] } = {}) {
  const calls = [];
  const containers = new Map(); // name -> info
  const networks = new Map(); // name -> { Name, Labels, IPAM, Containers }
  const volumes = new Map(); // name -> { Name, Labels, CreatedAt, DriverOpts }
  const execs = new Map(); // id -> { Cmd, exitCode, running }
  const files = new Map(); // `${container}:${path}` -> Buffer
  let nextId = 1;
  const fake = {
    calls,
    containers,
    networks,
    volumes,
    execs,
    files,
    volumeSizes: new Map(),
    /** The computers' image id (a rebuild changes it). */
    imageId: 'sha256:image-1',
    /** (cmd: string[]) => { frames: [kind, text][], exitCode, hang? } */
    execScript: () => ({ frames: [], exitCode: 0 }),
    stats: null,
    hanging: [],
    endHanging() {
      for (const s of fake.hanging.splice(0)) s.destroy();
    },
  };

  const res = (status, data, headers = {}) => ({
    status,
    data,
    headers,
    buffer: Buffer.from(data ? JSON.stringify(data) : ''),
  });

  async function json(method, path, opts = {}) {
    calls.push({ method, path, query: opts.query, body: opts.body });
    let m;
    if (method === 'GET' && path === '/info') {
      return res(200, { Runtimes: Object.fromEntries(runtimes.map((r) => [r, {}])) });
    }
    if (method === 'GET' && (m = path.match(/^\/containers\/([^/]+)\/json$/))) {
      const c = containers.get(m[1]);
      return c ? res(200, c) : res(404, { message: 'No such container' });
    }
    if (method === 'GET' && path === '/containers/json') {
      const status = opts.query?.filters?.status;
      const list = [...containers.values()]
        .filter((c) => !status || (status.includes('running') && c.State.Running))
        .map((c) => ({
          Id: c.Id,
          Names: [`/${c.Name}`],
          Labels: c.Config.Labels,
          State: c.State.Running ? 'running' : c.State.Status,
          Created: c.CreatedUnix,
        }));
      return res(200, list);
    }
    if (method === 'POST' && path === '/containers/create') {
      const name = opts.query.name;
      if (fake.missingImage) {
        fake.missingImage = false;
        return res(404, { message: 'No such image' });
      }
      const { HostConfig, NetworkingConfig, ...Config } = opts.body;
      containers.set(name, {
        Id: `id${nextId++}`,
        Name: name,
        Created: new Date().toISOString(),
        CreatedUnix: Math.floor(Date.now() / 1000),
        Config,
        Image: fake.imageId,
        HostConfig: structuredClone(HostConfig),
        NetworkingConfig,
        State: { Running: false, Status: 'created' },
      });
      return res(201, { Id: containers.get(name).Id });
    }
    if (method === 'POST' && path === '/images/create') return res(200, {});
    if (method === 'GET' && (m = path.match(/^\/images\/([^/]+)\/json$/)))
      return res(200, { Id: fake.imageId });
    if (method === 'POST' && (m = path.match(/^\/containers\/([^/]+)\/(start|stop|update)$/))) {
      const c = containers.get(m[1]);
      if (!c) return res(404, { message: 'No such container' });
      if (m[2] === 'start') {
        if (c.State.Running) return res(304, null);
        c.State = { Running: true, Status: 'running', StartedAt: new Date().toISOString() };
        return res(204, null);
      }
      if (m[2] === 'stop') {
        if (!c.State.Running) return res(304, null);
        c.State = { Running: false, Status: 'exited' };
        return res(204, null);
      }
      Object.assign(c.HostConfig, opts.body);
      return res(200, { Warnings: [] });
    }
    if (method === 'DELETE' && (m = path.match(/^\/containers\/([^/]+)$/))) {
      const name = [...containers.keys()].find((k) => k === m[1] || containers.get(k).Id === m[1]);
      if (!name) return res(404, { message: 'No such container' });
      containers.delete(name);
      return res(204, null);
    }
    if (method === 'GET' && (m = path.match(/^\/containers\/([^/]+)\/stats$/))) {
      return res(200, fake.stats);
    }
    if (method === 'GET' && path === '/networks') {
      return res(200, [...networks.values()]);
    }
    if (method === 'GET' && (m = path.match(/^\/networks\/([^/]+)$/))) {
      const n = networks.get(m[1]);
      return n ? res(200, n) : res(404, { message: 'not found' });
    }
    if (method === 'POST' && path === '/networks/create') {
      const b = opts.body;
      if ([...networks.values()].some((n) => n.IPAM.Config[0].Subnet === b.IPAM.Config[0].Subnet)) {
        return res(403, { message: 'Pool overlaps' });
      }
      networks.set(b.Name, { ...b, Id: `net${nextId++}`, Containers: {} });
      return res(201, { Id: networks.get(b.Name).Id });
    }
    if (method === 'POST' && (m = path.match(/^\/networks\/([^/]+)\/(connect|disconnect)$/))) {
      const n = networks.get(m[1]);
      if (!n) return res(404, { message: 'not found' });
      if (m[2] === 'connect') {
        n.Containers[opts.body.Container] = {
          IPv4Address: `${opts.body.EndpointConfig.IPAMConfig.IPv4Address}/28`,
        };
      } else delete n.Containers[opts.body.Container];
      return res(200, null);
    }
    if (method === 'DELETE' && (m = path.match(/^\/networks\/([^/]+)$/))) {
      const name = [...networks.keys()].find((k) => k === m[1] || networks.get(k).Id === m[1]);
      if (!name) return res(404, { message: 'not found' });
      networks.delete(name);
      return res(204, null);
    }
    if (method === 'GET' && path === '/volumes') {
      return res(200, { Volumes: [...volumes.values()] });
    }
    if (method === 'GET' && (m = path.match(/^\/volumes\/([^/]+)$/))) {
      const v = volumes.get(m[1]);
      return v ? res(200, v) : res(404, { message: 'no such volume' });
    }
    if (method === 'POST' && path === '/volumes/create') {
      volumes.set(opts.body.Name, { ...opts.body, CreatedAt: new Date().toISOString() });
      return res(201, volumes.get(opts.body.Name));
    }
    if (method === 'DELETE' && (m = path.match(/^\/volumes\/([^/]+)$/))) {
      if (!volumes.has(m[1])) return res(404, { message: 'no such volume' });
      volumes.delete(m[1]);
      return res(204, null);
    }
    if (method === 'GET' && path === '/system/df') {
      return res(200, {
        Volumes: [...volumes.values()].map((v) => ({
          Name: v.Name,
          Labels: v.Labels,
          UsageData: { Size: fake.volumeSizes.get(v.Name) ?? 0 },
        })),
      });
    }
    if (method === 'POST' && (m = path.match(/^\/containers\/([^/]+)\/exec$/))) {
      const id = `exec${nextId++}`;
      execs.set(id, { ...opts.body, container: m[1], exitCode: null, running: true });
      return res(201, { Id: id });
    }
    if (method === 'GET' && (m = path.match(/^\/exec\/([^/]+)\/json$/))) {
      const e = execs.get(m[1]);
      return res(200, { ExitCode: e.exitCode, Running: e.running });
    }
    if (method === 'PUT' && (m = path.match(/^\/containers\/([^/]+)\/archive$/))) {
      if (!containers.has(m[1])) return res(404, { message: 'no such container' });
      fake.lastTar = opts.body;
      fake.lastArchiveQuery = opts.query;
      return res(200, null);
    }
    return res(500, { message: `fake docker: unhandled ${method} ${path}` });
  }

  async function raw(method, path, opts = {}) {
    calls.push({ method, path, query: opts.query, body: opts.body, raw: true });
    let m;
    if (method === 'POST' && (m = path.match(/^\/exec\/([^/]+)\/start$/))) {
      const e = execs.get(m[1]);
      const stream = new PassThrough();
      stream.statusCode = 200;
      stream.headers = {};
      const script = fake.execScript(e.Cmd);
      // Killing the process group (our kill exec) ends every hanging command.
      if (/^kill -KILL/.test(String(e.Cmd?.[2] ?? ''))) fake.endHanging();
      setImmediate(() => {
        for (const [kind, text] of script.frames ?? []) stream.write(frame(kind, text));
        if (script.hang) fake.hanging.push(stream);
        if (!script.hang) {
          e.exitCode = script.exitCode ?? 0;
          e.running = false;
          stream.end();
        } else {
          stream.on('close', () => {
            e.exitCode = script.exitCodeOnKill ?? 137;
            e.running = false;
          });
        }
      });
      return stream;
    }
    if (method === 'GET' && (m = path.match(/^\/containers\/([^/]+)\/archive$/))) {
      const stream = new PassThrough();
      const data = files.get(`${m[1]}:${opts.query.path}`);
      if (!data) {
        stream.statusCode = 404;
        stream.headers = {};
        stream.end();
        return stream;
      }
      stream.statusCode = 200;
      const stat = { name: 'x', size: data.length, mode: 0o644 };
      stream.headers = {
        'x-docker-container-path-stat': Buffer.from(JSON.stringify(stat)).toString('base64'),
      };
      stream.end(tarOneFile('x', data));
      return stream;
    }
    throw new Error(`fake docker: unhandled raw ${method} ${path}`);
  }

  fake.json = json;
  fake.raw = raw;
  return fake;
}

/** A fake egress proxy factory that records where it listened. */
export function createFakeProxies() {
  const opened = [];
  const factory = async (opts) => {
    const p = {
      opts,
      stats: { bytes: 1234 },
      closed: false,
      close: async () => {
        p.closed = true;
      },
    };
    opened.push(p);
    return p;
  };
  return { opened, factory };
}
