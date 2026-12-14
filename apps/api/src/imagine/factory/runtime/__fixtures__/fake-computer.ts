import {
  ComputerServiceError,
  type ComputerClient,
  type ComputerExecInput,
  type ComputerExecResult,
} from '../../../../lib/computer/client';

/**
 * In-memory fake of `ComputerClient` for the factory runtime's tests. It
 * understands the runtime's own scripts (proc start / status / stop / logs,
 * git checkpoint and diff) the way the real computer would answer them, keeps
 * files in a Map, and serves `preview(port)` from the procs that «listen» on
 * a port. Every call is recorded so tests can assert what reached the computer.
 */

export interface FakeProc {
  name: string;
  pid: number;
  port: number | null;
  command: string;
  running: boolean;
  log: string;
}

export interface FakeComputer extends ComputerClient {
  files: Map<string, string>;
  procs: Map<string, FakeProc>;
  calls: Array<{ op: string; arg: unknown }>;
  execs: string[];
  commits: string[];
  /** Extra exec answers (checks of tests); undefined → default handling. */
  onExec?: (input: ComputerExecInput) => Partial<ComputerExecResult> | undefined;
  /** Extra preview answers. */
  onPreview?: (port: number, path: string, init: RequestInit) => Response | undefined;
  awake: boolean;
}

const ok = (stdout = '', exitCode = 0, stderr = ''): ComputerExecResult => ({
  exitCode,
  timedOut: false,
  truncated: false,
  durationMs: 1,
  stdout,
  stderr,
});

export function createFakeComputer(opts: { awake?: boolean } = {}): FakeComputer {
  const files = new Map<string, string>();
  const procs = new Map<string, FakeProc>();
  const calls: FakeComputer['calls'] = [];
  const execs: string[] = [];
  const commits: string[] = [];
  let nextPid = 100;
  let committedSnapshot = '';

  const procNameOf = (cmd: string) => /\.factory\/proc\/([a-z0-9_-]+)\.(?:pid|log)/.exec(cmd)?.[1];

  const fake: FakeComputer = {
    files,
    procs,
    calls,
    execs,
    commits,
    awake: opts.awake ?? true,
    state: async (userId) => {
      calls.push({ op: 'state', arg: userId });
      return { userId, state: fake.awake ? 'running' : 'stopped', plan: null };
    },
    wake: async (userId) => {
      calls.push({ op: 'wake', arg: userId });
      fake.awake = true;
      return { userId, state: 'running', plan: null };
    },
    sleep: async (userId) => ({ userId, state: 'stopped', plan: null }),
    remove: async (userId) => ({ userId, state: 'absent' as const }),
    stats: async () => {
      throw new Error('not used');
    },
    list: async () => [],
    exec: async (_userId, input, signal) => {
      calls.push({ op: 'exec', arg: input });
      if (signal?.aborted) throw new Error('aborted');
      const cmd = input.command;
      execs.push(cmd);
      const custom = fake.onExec?.(input);
      if (custom) return { ...ok(), ...custom };
      const name = procNameOf(cmd);
      if (cmd.includes('setsid nohup bash -lc') && name) {
        const port = Number(/PORT=(\d+)/.exec(cmd)?.[1]) || null;
        const command = /bash -lc '([^']*)'/.exec(cmd)?.[1] ?? '';
        const p: FakeProc = {
          name,
          pid: nextPid++,
          port,
          command,
          running: !command.includes('crash'),
          log: command.includes('crash') ? 'Error: boom\n' : `listening on ${port}\n`,
        };
        procs.set(name, p);
        return ok(`${p.pid} ${p.running ? 1 : 0}\n`);
      }
      if (cmd.includes('kill -TERM') && name) {
        const p = procs.get(name);
        if (!p) return ok('none\n');
        p.running = false;
        procs.delete(name);
        return ok('stopped\n');
      }
      if (cmd.startsWith('tail -n') && name) {
        return ok(procs.get(name)?.log ?? '');
      }
      if (cmd.includes('kill -0') && name) {
        const p = procs.get(name);
        return ok(p ? `${p.pid} ${p.running ? 1 : 0}\n` : 'none 0\n');
      }
      if (cmd.includes('git init -q -b main')) {
        const snap = JSON.stringify([...files].filter(([k]) => !k.includes('/.factory/')).sort());
        if (snap === committedSnapshot && commits.length) {
          return ok(`NOCHANGE ${commits[commits.length - 1]}\n`);
        }
        if (snap === committedSnapshot) return ok('EMPTY\n');
        committedSnapshot = snap;
        const sha = `c0ffee${String(commits.length).padStart(34, '0')}`;
        commits.push(sha);
        return ok(`COMMIT ${sha}\n`);
      }
      if (cmd.includes('git --no-pager diff')) return ok(' index.html | 1 +\n');
      return ok();
    },
    readFile: async (_userId, path) => {
      calls.push({ op: 'readFile', arg: path });
      const v = files.get(path);
      if (v === undefined) throw new ComputerServiceError('not_found', 404);
      return Buffer.from(v, 'utf8');
    },
    writeFile: async (_userId, path, data) => {
      calls.push({ op: 'writeFile', arg: path });
      files.set(path, data.toString('utf8'));
      return { path, size: data.length };
    },
    listDir: async (_userId, path) => {
      calls.push({ op: 'listDir', arg: path });
      const prefix = `${path.replace(/\/$/, '')}/`;
      const names = new Set<string>();
      for (const k of files.keys()) {
        if (k.startsWith(prefix)) names.add(k.slice(prefix.length).split('/')[0]!);
      }
      return {
        path,
        entries: [...names].sort().map((n) => ({
          name: n,
          type: files.has(`${prefix}${n}`) ? ('file' as const) : ('dir' as const),
          size: files.get(`${prefix}${n}`)?.length ?? 0,
          modifiedAt: '2026-11-14T00:00:00.000Z',
        })),
      };
    },
    preview: async (_userId, port, path, init = {}) => {
      calls.push({ op: 'preview', arg: { port, path, method: init.method ?? 'GET' } });
      const custom = fake.onPreview?.(port, path, init);
      if (custom) return custom;
      const p = [...procs.values()].find((x) => x.port === port && x.running);
      if (!p) {
        return new Response(JSON.stringify({ error: 'preview_unreachable' }), {
          status: 502,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(`ok ${init.method ?? 'GET'} ${path}`, {
        status: 200,
        headers: { 'content-type': 'text/plain' },
      });
    },
  };
  return fake;
}
