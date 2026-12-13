import type { ComputerClient, ComputerExecResult } from '../../../lib/computer/client';
import {
  FACTORY_DIR,
  assertWritable,
  isProjectDir,
  pathEscapes,
  relativeToProject,
  resolveInProject,
  sq,
} from './paths';

/**
 * Everything the factory does in a project, as calls to `ComputerClient`
 * only (exec / readFile / writeFile / listDir / preview). Nothing here runs
 * on the API host, and the same calls work on any computer service
 * (design §1, «La computadora es una sola y transparente»).
 */

/** What the model sees of one command's output (tail). */
export const MAX_OUTPUT_CHARS = 8_000;
/** Bytes the computer service keeps of one command. */
export const MAX_OUTPUT_BYTES = 64 * 1024;
/** Largest file the file tools read or write. */
export const MAX_FILE_BYTES = 1024 * 1024;
/** Default and ceiling of one command. */
export const EXEC_DEFAULT_SEC = 120;
export const EXEC_MAX_SEC = 600;

export const PROC_DIR = `${FACTORY_DIR}/proc`;
export const SHOTS_DIR = `${FACTORY_DIR}/shots`;

const PROC_NAME = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const GIT_REF = /^[A-Za-z0-9._/~^-]{1,80}$/;

export const VIEWPORTS = {
  desktop: { width: 1280, height: 800 },
  mobile: { width: 390, height: 844 },
} as const;

export class OpsError extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message);
    this.name = 'OpsError';
  }
}

/** Terminal colour and cursor codes: noise that costs tokens on every step. */
// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007]*\u0007/g;
export const stripAnsi = (text: string) => text.replace(ANSI, '');

export const tail = (text: string, max = MAX_OUTPUT_CHARS) => {
  const clean = stripAnsi(text);
  return clean.length > max ? `…${clean.slice(clean.length - max)}` : clean;
};

export interface ProjectOps {
  readonly projectDir: string;
  exec(
    command: string,
    opts?: { cwd?: string; timeoutSec?: number; env?: Record<string, string> }
  ): Promise<ComputerExecResult>;
  readText(path: string): Promise<string>;
  writeText(path: string, content: string): Promise<{ path: string; bytes: number }>;
  edit(
    path: string,
    oldString: string,
    newString: string,
    replaceAll?: boolean
  ): Promise<{ path: string; replacements: number }>;
  list(path: string): Promise<Array<{ name: string; type: string; size: number }>>;
  procStart(input: {
    name: string;
    command: string;
    cwd?: string;
    port?: number;
    readyTimeoutSec?: number;
  }): Promise<ProcStatus & { ready: boolean | null; log: string }>;
  procStop(name: string): Promise<{ name: string; stopped: boolean }>;
  procLogs(name: string, lines?: number): Promise<ProcStatus & { log: string }>;
  checkpoint(message: string): Promise<{ commit: string | null; changed: boolean }>;
  diff(input?: {
    from?: string;
    path?: string;
    stat?: boolean;
  }): Promise<{ diff: string; truncated: boolean }>;
  fetch(input: {
    port: number;
    path?: string;
    method?: string;
    body?: string;
    contentType?: string;
  }): Promise<{
    status: number;
    contentType: string | null;
    body: string;
    truncated: boolean;
  }>;
  waitForPort(port: number, timeoutSec: number): Promise<boolean>;
  screenshot(input: {
    port: number;
    path?: string;
    viewport?: keyof typeof VIEWPORTS;
    name?: string;
  }): Promise<{ artifact: string; bytes: number; viewport: keyof typeof VIEWPORTS }>;
}

export interface ProcStatus {
  name: string;
  pid: number | null;
  running: boolean;
}

export function createProjectOps({
  userId,
  projectDir,
  computer,
  signal,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
}: {
  userId: string;
  projectDir: string;
  computer: ComputerClient;
  signal?: AbortSignal;
  sleep?: (ms: number) => Promise<void>;
}): ProjectOps {
  if (!isProjectDir(projectDir)) throw new OpsError('bad_project_dir', projectDir);
  const at = (p: string) => resolveInProject(projectDir, p);

  async function exec(
    command: string,
    opts: { cwd?: string; timeoutSec?: number; env?: Record<string, string> } = {}
  ): Promise<ComputerExecResult> {
    const timeoutSec = Math.min(EXEC_MAX_SEC, Math.max(1, opts.timeoutSec ?? EXEC_DEFAULT_SEC));
    return computer.exec(
      userId,
      {
        command,
        cwd: opts.cwd ? at(opts.cwd) : projectDir,
        timeoutMs: timeoutSec * 1000,
        maxOutputBytes: MAX_OUTPUT_BYTES,
        // Plain output for the model: no colours, no progress bars.
        env: { NO_COLOR: '1', FORCE_COLOR: '0', CI: '1', ...(opts.env ?? {}) },
      },
      signal
    );
  }

  /** A short internal command that must succeed (stdout returned). */
  async function sh(command: string, timeoutSec = 30): Promise<string> {
    const r = await exec(command, { timeoutSec });
    if (r.exitCode !== 0) {
      throw new OpsError('command_failed', tail(`${r.stderr}${r.stdout}`.trim(), 2000));
    }
    return r.stdout;
  }

  function procName(name: string): string {
    if (!PROC_NAME.test(name)) {
      throw new OpsError('bad_name', 'Process name: lowercase letters, digits, «-» or «_».');
    }
    return name;
  }
  const pidFile = (name: string) => `${projectDir}/${PROC_DIR}/${name}.pid`;
  const logFile = (name: string) => `${projectDir}/${PROC_DIR}/${name}.log`;

  /** Bash that prints «<pid> <running 0|1>» for a proc. */
  const statusScript = (name: string) =>
    `p=$(cat ${sq(pidFile(name))} 2>/dev/null || true); ` +
    `if [ -n "$p" ] && kill -0 "$p" 2>/dev/null; then echo "$p 1"; else echo "\${p:-none} 0"; fi`;

  function parseStatus(name: string, out: string): ProcStatus {
    const [pid, running] = out.trim().split(/\s+/);
    const n = Number(pid);
    return { name, pid: Number.isInteger(n) && n > 0 ? n : null, running: running === '1' };
  }

  async function readLog(name: string, lines: number): Promise<string> {
    const n = Math.min(500, Math.max(1, Math.floor(lines)));
    const out = await sh(`tail -n ${n} ${sq(logFile(name))} 2>/dev/null || true`);
    return tail(out);
  }

  async function fetchPreview(input: {
    port: number;
    path?: string;
    method?: string;
    body?: string;
    contentType?: string;
  }) {
    const port = Number(input.port);
    if (!Number.isInteger(port) || port < 1024 || port > 65535) {
      throw new OpsError('bad_port', 'Port must be between 1024 and 65535.');
    }
    const path = input.path ?? '/';
    if (!path.startsWith('/') || pathEscapes(path.split('?')[0]!)) {
      throw new OpsError('bad_path', 'Path must start with «/» and stay inside the server.');
    }
    const method = (input.method ?? 'GET').toUpperCase();
    const res = await computer.preview(userId, port, path, {
      method,
      headers: {
        accept: '*/*',
        ...(input.body !== undefined
          ? { 'content-type': input.contentType ?? 'application/json' }
          : {}),
      },
      ...(input.body !== undefined ? { body: input.body } : {}),
    });
    const text = method === 'HEAD' ? '' : await res.text().catch(() => '');
    return {
      status: res.status,
      contentType: res.headers.get('content-type'),
      body: text.length > MAX_OUTPUT_CHARS ? text.slice(0, MAX_OUTPUT_CHARS) : text,
      truncated: text.length > MAX_OUTPUT_CHARS,
    };
  }

  /** The computer service answers 502 `preview_unreachable` while nothing listens. */
  async function portAnswers(port: number): Promise<boolean> {
    try {
      const res = await computer.preview(userId, port, '/', { method: 'GET' });
      if (res.status !== 502) {
        await res.body?.cancel().catch(() => undefined);
        return true;
      }
      const data = (await res.json().catch(() => null)) as { error?: string } | null;
      return data?.error !== 'preview_unreachable';
    } catch {
      return false;
    }
  }

  async function procLogs(name: string, lines = 80): Promise<ProcStatus & { log: string }> {
    procName(name);
    const status = parseStatus(name, await sh(statusScript(name)));
    return { ...status, log: await readLog(name, lines) };
  }

  async function waitForPort(port: number, timeoutSec: number): Promise<boolean> {
    const deadline = Date.now() + Math.min(300, Math.max(1, timeoutSec)) * 1000;
    for (;;) {
      if (signal?.aborted) return false;
      if (await portAnswers(port)) return true;
      if (Date.now() >= deadline) return false;
      await sleep(1000);
    }
  }

  return {
    projectDir,
    exec,

    async readText(path) {
      const abs = at(path);
      const buf = await computer.readFile(userId, abs);
      if (buf.length > MAX_FILE_BYTES) {
        throw new OpsError('too_large', `File is larger than ${MAX_FILE_BYTES} bytes.`);
      }
      return buf.toString('utf8');
    },

    async writeText(path, content) {
      const abs = at(path);
      assertWritable(projectDir, abs);
      const data = Buffer.from(content, 'utf8');
      if (data.length > MAX_FILE_BYTES) {
        throw new OpsError('too_large', `File is larger than ${MAX_FILE_BYTES} bytes.`);
      }
      const dir = abs.slice(0, abs.lastIndexOf('/'));
      if (dir !== projectDir) await sh(`mkdir -p ${sq(dir)}`);
      await computer.writeFile(userId, abs, data);
      return { path: relativeToProject(projectDir, abs), bytes: data.length };
    },

    async edit(path, oldString, newString, replaceAll = false) {
      if (!oldString) throw new OpsError('bad_edit', '`old_string` must not be empty.');
      const abs = at(path);
      assertWritable(projectDir, abs);
      const text = (await computer.readFile(userId, abs)).toString('utf8');
      const count = text.split(oldString).length - 1;
      if (count === 0) throw new OpsError('no_match', '`old_string` was not found in the file.');
      if (count > 1 && !replaceAll) {
        throw new OpsError(
          'ambiguous',
          `\`old_string\` appears ${count} times; add context or set replace_all.`
        );
      }
      const next = replaceAll
        ? text.split(oldString).join(newString)
        : text.replace(oldString, () => newString);
      await computer.writeFile(userId, abs, Buffer.from(next, 'utf8'));
      return { path: relativeToProject(projectDir, abs), replacements: replaceAll ? count : 1 };
    },

    async list(path) {
      const res = await computer.listDir(userId, at(path));
      return res.entries.map((e) => ({ name: e.name, type: e.type, size: e.size }));
    },

    async procStart({ name, command, cwd, port, readyTimeoutSec }) {
      procName(name);
      const dir = cwd ? at(cwd) : projectDir;
      const current = parseStatus(name, await sh(statusScript(name)));
      if (current.running) {
        throw new OpsError(
          'already_running',
          `Process «${name}» is already running (pid ${current.pid}). Stop it first.`
        );
      }
      const envs = [
        // The self-host preview reaches the computer by its network address,
        // so servers must listen on every interface, not only on loopback.
        'HOST=0.0.0.0',
        ...(port ? [`PORT=${Number(port)}`] : []),
      ].join(' ');
      // `setsid` gives the process its own session (process group), so the
      // exec's timeout (which kills the command's group) never takes it down,
      // and proc_stop kills the whole group (npm → node → children).
      // Separate lines on purpose: `a && b &` would background the whole list
      // (a subshell that waits on the server), not just the server.
      const script = [
        `mkdir -p ${sq(`${projectDir}/${PROC_DIR}`)} || exit 1`,
        `cd ${sq(dir)} || exit 1`,
        `: > ${sq(logFile(name))}`,
        `${envs} setsid nohup bash -lc ${sq(command)} >> ${sq(logFile(name))} 2>&1 < /dev/null &`,
        `echo $! > ${sq(pidFile(name))}`,
        'sleep 1',
        statusScript(name),
      ].join('\n');
      const status = parseStatus(name, await sh(script, 30));
      let ready: boolean | null = null;
      if (port) ready = await waitForPort(port, readyTimeoutSec ?? 60);
      return { ...status, ...(await procLogs(name, 40)), ready };
    },

    async procStop(name) {
      procName(name);
      const p = sq(pidFile(name));
      const out = await sh(
        `p=$(cat ${p} 2>/dev/null || true); if [ -z "$p" ]; then echo none; exit 0; fi; ` +
          `kill -TERM -- -"$p" 2>/dev/null || kill -TERM "$p" 2>/dev/null; ` +
          `for i in 1 2 3 4 5 6 7 8 9 10; do kill -0 "$p" 2>/dev/null || break; sleep 0.5; done; ` +
          `kill -KILL -- -"$p" 2>/dev/null; rm -f ${p}; echo stopped`
      );
      return { name, stopped: out.trim() === 'stopped' };
    },

    procLogs,

    async checkpoint(message) {
      const msg = message.replace(/[\r\n]+/g, ' ').slice(0, 200) || 'checkpoint';
      const out = await sh(
        [
          'set -e',
          '[ -d .git ] || git init -q -b main',
          'git config user.email >/dev/null || git config user.email factory@roundtable.local',
          'git config user.name >/dev/null || git config user.name "Roundtable"',
          // The runtime's own files and installed deps never go in a checkpoint.
          "grep -qxF '.factory/' .git/info/exclude 2>/dev/null || printf '.factory/\\nnode_modules/\\n' >> .git/info/exclude",
          'git add -A',
          `if git diff --cached --quiet 2>/dev/null && git rev-parse -q --verify HEAD >/dev/null; then echo "NOCHANGE $(git rev-parse HEAD)"; ` +
            `elif git diff --cached --quiet 2>/dev/null; then echo "EMPTY"; ` +
            `else git commit -q -m ${sq(msg)} && echo "COMMIT $(git rev-parse HEAD)"; fi`,
        ].join('\n'),
        60
      );
      const [kind, sha] = out.trim().split(/\s+/).slice(-2);
      if (kind === 'COMMIT') return { commit: sha ?? null, changed: true };
      if (kind === 'NOCHANGE') return { commit: sha ?? null, changed: false };
      return { commit: null, changed: false };
    },

    async diff({ from, path, stat } = {}) {
      if (from !== undefined && !GIT_REF.test(from)) {
        throw new OpsError('bad_ref', 'Not a valid git reference.');
      }
      const target = path ? ` -- ${sq(relativeToProject(projectDir, at(path)))}` : '';
      const r = await exec(
        `[ -d .git ] || { echo 'No checkpoints yet (no git repository).'; exit 0; }; ` +
          `git add -A -N . 2>/dev/null; git --no-pager diff --no-color ${stat ? '--stat ' : ''}${from ? sq(from) : 'HEAD'}${target} 2>&1 || git --no-pager diff --no-color${target}`,
        { timeoutSec: 60 }
      );
      const out = r.stdout || r.stderr;
      return { diff: out.slice(0, 20_000), truncated: out.length > 20_000 || r.truncated };
    },

    fetch: fetchPreview,

    waitForPort,

    async screenshot({ port, path = '/', viewport = 'desktop', name }) {
      const p = Number(port);
      if (!Number.isInteger(p) || p < 1024 || p > 65535) {
        throw new OpsError('bad_port', 'Port must be between 1024 and 65535.');
      }
      if (!path.startsWith('/') || pathEscapes(path.split('?')[0]!)) {
        throw new OpsError('bad_path', 'Path must start with «/».');
      }
      const size = VIEWPORTS[viewport];
      const base = (name ?? `shot-${Date.now()}`).replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 60);
      const rel = `${SHOTS_DIR}/${base}-${viewport}.png`;
      const abs = `${projectDir}/${rel}`;
      // Headless Chromium of the computer image (docker/computer/box). It
      // loads the app from loopback inside the computer, exactly the server
      // the preview shows. Profile in /tmp (tmpfs), no sandbox (unprivileged
      // container), short virtual-time budget so client rendering settles.
      const r = await exec(
        [
          // «Esta máquina» on a Mac: the installed Chrome app.
          'B=$(command -v chromium || command -v chromium-browser || command -v google-chrome || true)',
          'M="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"; if [ -z "$B" ] && [ -x "$M" ]; then B="$M"; fi',
          'if [ -z "$B" ]; then echo NO_BROWSER; exit 3; fi',
          `mkdir -p ${sq(`${projectDir}/${SHOTS_DIR}`)}`,
          'D=$(mktemp -d /tmp/rt-shot-XXXXXX)',
          `"$B" --headless=new --no-sandbox --disable-gpu --disable-dev-shm-usage --hide-scrollbars ` +
            `--no-first-run --no-default-browser-check --user-data-dir="$D" ` +
            `--window-size=${size.width},${size.height} --virtual-time-budget=8000 ` +
            `--screenshot=${sq(abs)} ${sq(`http://127.0.0.1:${p}${path}`)} >/dev/null 2>"$D/err"; s=$?`,
          'rm -rf "$D"',
          `if [ -s ${sq(abs)} ]; then echo "OK $(wc -c < ${sq(abs)})"; else echo FAILED; exit 4; fi`,
        ].join('\n'),
        { timeoutSec: 90 }
      );
      if (r.stdout.includes('NO_BROWSER')) {
        throw new OpsError(
          'screenshot_unavailable',
          'The computer image has no headless browser (rebuild docker/computer/box).'
        );
      }
      const m = /OK\s+(\d+)/.exec(r.stdout);
      if (r.exitCode !== 0 || !m) {
        throw new OpsError('screenshot_failed', tail(`${r.stderr}${r.stdout}`.trim(), 1000));
      }
      return { artifact: abs, bytes: Number(m[1]), viewport };
    },
  };
}
