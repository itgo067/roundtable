// «Esta máquina» (COMPUTER_BACKEND=host): the computer service running on
// the person's own machine instead of creating containers, for desktop and
// single-owner self-host (openspec/changes/use-your-agent). Same interface
// as the container manager (computers.mjs), so the API and the factory use
// it unchanged — and the coding agents the person already has installed and
// signed in to on this machine (Claude Code, Codex…) are right there.
//
// Like computer use, this runs on the real machine with the person's own
// permissions, so it serves ONLY the accounts listed in COMPUTER_HOST_USERS
// and confines files to COMPUTER_HOST_ROOT (default ~/Roundtable). The API
// speaks of the computer's home as `/home/dev`; here that maps to the root,
// in paths and in the commands the API sends.

import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { HttpError, homePath } from './computers.mjs';

/** The computer's home as the API names it. */
export const VIRTUAL_HOME = '/home/dev';

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const RESERVED_ENV = /^(HOME|USER|PATH|HTTPS?_PROXY|https?_proxy|NO_PROXY|no_proxy)$/;

/**
 * `setsid` for systems that lack it (macOS): the factory starts servers and
 * agents in their own session so stopping them kills the whole group.
 */
const SETSID_SHIM = `#!/bin/sh
exec perl -MPOSIX -e 'POSIX::setsid(); exec @ARGV or die "exec: $!"' "$@"
`;

export function createHostManager({ config, log = () => {}, now = Date.now }) {
  const root = path.resolve(config.hostRoot);
  const users = new Set(config.hostUsers);
  fsSync.mkdirSync(root, { recursive: true });
  const shimDir = path.join(root, '.roundtable', 'bin');
  fsSync.mkdirSync(shimDir, { recursive: true });
  const hasSetsid = (process.env.PATH ?? '')
    .split(path.delimiter)
    .some((d) => d && fsSync.existsSync(path.join(d, 'setsid')));
  if (!hasSetsid) fsSync.writeFileSync(path.join(shimDir, 'setsid'), SETSID_SHIM, { mode: 0o755 });

  const allow = (userId) => {
    if (!users.has(userId)) throw new HttpError(403, 'not_this_machine');
  };

  /** A path the API sends (`/home/dev/...`) on this machine, confined to the root. */
  function toHost(raw) {
    const p = homePath(raw);
    if (p === '/home' || p === VIRTUAL_HOME) return root;
    if (!p.startsWith(`${VIRTUAL_HOME}/`)) throw new HttpError(400, 'outside_home');
    const abs = path.join(root, p.slice(VIRTUAL_HOME.length + 1));
    if (abs !== root && !abs.startsWith(`${root}${path.sep}`)) throw new HttpError(400, 'outside_home');
    return abs;
  }
  const toVirtual = (abs) =>
    abs === root ? VIRTUAL_HOME : `${VIRTUAL_HOME}/${path.relative(root, abs).split(path.sep).join('/')}`;
  /** The API's commands name `/home/dev/...`: the same places under the root here. */
  const translate = (command) => command.split(VIRTUAL_HOME).join(root);

  const state = async (userId) => {
    allow(userId);
    return { userId, state: 'running', plan: null };
  };

  async function exec(userId, opts, onEvent) {
    allow(userId);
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
    const env = { ...process.env, PATH: `${shimDir}${path.delimiter}${process.env.PATH ?? ''}` };
    for (const [k, v] of Object.entries(opts.env ?? {})) {
      if (!ENV_NAME.test(k) || RESERVED_ENV.test(k) || typeof v !== 'string' || v.length > 4096) {
        throw new HttpError(400, 'bad_env');
      }
      env[k] = v;
    }
    const cwd = opts.cwd ? toHost(opts.cwd) : root;
    if (!fsSync.existsSync(cwd)) throw new HttpError(404, 'no_such_directory');

    const started = now();
    // Its own process group, so a timeout or the output cap stops all it started.
    const child = spawn('/bin/bash', ['-lc', translate(command)], {
      cwd,
      env,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let bytes = 0;
    let truncated = false;
    let timedOut = false;
    const out = { stdout: [], stderr: [] };
    const decoders = { stdout: new StringDecoder('utf8'), stderr: new StringDecoder('utf8') };
    const killGroup = () => {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        /* already gone */
      }
    };
    const emit = (kind, text) => {
      if (!text) return;
      if (onEvent) onEvent({ type: kind, data: text });
      else out[kind].push(text);
    };
    const onData = (kind) => (chunk) => {
      if (truncated) return;
      const room = cap - bytes;
      if (chunk.length > room) {
        emit(kind, decoders[kind].write(chunk.subarray(0, room)));
        bytes = cap;
        truncated = true;
        killGroup();
        return;
      }
      bytes += chunk.length;
      emit(kind, decoders[kind].write(chunk));
    };
    child.stdout.on('data', onData('stdout'));
    child.stderr.on('data', onData('stderr'));
    const exitCode = await new Promise((resolve) => {
      const timer = setTimeout(() => {
        timedOut = true;
        killGroup();
      }, timeoutMs);
      opts.signal?.addEventListener?.('abort', killGroup);
      child.on('error', () => {
        clearTimeout(timer);
        resolve(127);
      });
      child.on('close', (code, signal) => {
        clearTimeout(timer);
        resolve(code ?? (signal ? 137 : null));
      });
    });
    for (const kind of ['stdout', 'stderr']) emit(kind, decoders[kind].end());
    const result = { exitCode, timedOut, truncated, durationMs: now() - started };
    return onEvent ? result : { ...result, stdout: out.stdout.join(''), stderr: out.stderr.join('') };
  }

  async function readFile(userId, raw) {
    allow(userId);
    const p = toHost(raw);
    const st = await fs.stat(p).catch(() => null);
    if (!st) throw new HttpError(404, 'not_found');
    if (st.isDirectory()) throw new HttpError(400, 'is_directory');
    if (st.size > config.fileMaxBytes) throw new HttpError(413, 'file_too_large');
    const data = await fs.readFile(p);
    return { path: toVirtual(p), size: data.length, data };
  }

  async function writeFile(userId, raw, data) {
    allow(userId);
    const p = toHost(raw);
    if (p === root) throw new HttpError(400, 'bad_path');
    if (data.length > config.fileMaxBytes) throw new HttpError(413, 'file_too_large');
    if (!fsSync.existsSync(path.dirname(p))) throw new HttpError(404, 'no_such_directory');
    await fs.writeFile(p, data);
    return { path: toVirtual(p), size: data.length };
  }

  async function listDir(userId, raw) {
    allow(userId);
    const p = toHost(raw || VIRTUAL_HOME);
    const dirents = await fs.readdir(p, { withFileTypes: true }).catch(() => null);
    if (!dirents) throw new HttpError(404, 'not_found');
    const entries = [];
    for (const d of dirents.slice(0, 1000)) {
      const st = await fs.lstat(path.join(p, d.name)).catch(() => null);
      entries.push({
        name: d.name,
        type: d.isDirectory() ? 'dir' : d.isFile() ? 'file' : d.isSymbolicLink() ? 'link' : 'other',
        size: st?.size ?? 0,
        modifiedAt: (st?.mtime ?? new Date(0)).toISOString(),
      });
    }
    return { path: toVirtual(p), entries, truncated: dirents.length > 1000 };
  }

  async function previewTarget(userId, port) {
    allow(userId);
    if (!Number.isInteger(port) || port < 1024 || port > 65535 || port === config.port) {
      throw new HttpError(400, 'bad_port');
    }
    return { host: '127.0.0.1', port };
  }

  log('info', 'host computer ready', { root, users: users.size });
  return {
    state,
    wake: state,
    sleep: state,
    remove: async (userId) => {
      allow(userId);
      // This machine is the person's own: Roundtable never wipes it.
      throw new HttpError(400, 'host_computer');
    },
    list: async () => [...users].map((userId) => ({ userId, state: 'running', planId: null })),
    stats: async (userId) => {
      allow(userId);
      return {
        cpuPercent: null,
        memory: { usedBytes: os.totalmem() - os.freemem(), limitBytes: os.totalmem() },
        disk: { usedBytes: null, limitBytes: null, overQuota: false },
        pids: null,
        egress: null,
      };
    },
    exec,
    readFile,
    writeFile,
    listDir,
    previewTarget,
    sweepIdle: async () => [],
    reap: async () => ({ host: true }),
    lastActive: () => null,
    isRunningInPool: async () => users.size,
  };
}
