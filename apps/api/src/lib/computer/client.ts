import type { ComputerConfig, ComputerResources } from './config';
import { signComputerGrant } from './grant';

/**
 * HTTP client of our computer service (docker/computer/server.mjs). Every
 * call carries the shared secret and a fresh grant naming the user (and, to
 * wake, the plan's resources). Injected `fetch` so tests drive it.
 */

export type ComputerRawState = 'absent' | 'creating' | 'running' | 'stopped';

export interface ComputerState {
  userId: string;
  state: ComputerRawState;
  plan: {
    id: string | null;
    vcpu: number | null;
    ramGb: number | null;
    diskGb: number | null;
    /** false: wiped on sleep (no persistent disk). */
    persistent?: boolean;
    idleMinutes?: number | null;
  } | null;
  /** Sleep of a plan without persistent disk: the computer was wiped. */
  wiped?: boolean;
  container?: string;
  volume?: string;
  runtime?: string | null;
  lastActiveAt?: string | null;
}

export interface ComputerStats {
  state: 'running' | 'stopped';
  cpuPercent: number | null;
  memory: { usedBytes: number; limitBytes: number | null } | null;
  disk: { usedBytes: number | null; limitBytes: number | null; overQuota: boolean };
  pids: number | null;
  egressBytes: number;
}

export interface ComputerExecInput {
  command: string;
  cwd?: string;
  timeoutMs?: number;
  maxOutputBytes?: number;
  env?: Record<string, string>;
}

export interface ComputerExecResult {
  exitCode: number | null;
  timedOut: boolean;
  truncated: boolean;
  durationMs: number;
  stdout: string;
  stderr: string;
}

export interface ComputerDirEntry {
  name: string;
  type: 'dir' | 'file' | 'link' | 'other';
  size: number;
  modifiedAt: string;
}

export class ComputerServiceError extends Error {
  constructor(
    readonly code: string,
    readonly status: number
  ) {
    super(`computer service: ${status} ${code}`);
    this.name = 'ComputerServiceError';
  }
}

type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export interface ComputerClient {
  state(userId: string): Promise<ComputerState>;
  wake(userId: string, plan: ComputerResources): Promise<ComputerState>;
  sleep(userId: string): Promise<ComputerState>;
  remove(userId: string): Promise<{ userId: string; state: 'absent' }>;
  stats(userId: string): Promise<ComputerStats>;
  exec(userId: string, input: ComputerExecInput, signal?: AbortSignal): Promise<ComputerExecResult>;
  readFile(userId: string, path: string): Promise<Buffer>;
  writeFile(userId: string, path: string, data: Buffer): Promise<{ path: string; size: number }>;
  listDir(userId: string, path: string): Promise<{ path: string; entries: ComputerDirEntry[] }>;
  list(): Promise<Array<{ userId: string | null; state: string; planId: string | null }>>;
  /** Raw response of an HTTP request to a port of the computer (previews). */
  preview(userId: string, port: number, path: string, init?: RequestInit): Promise<Response>;
  /**
   * How long the running computer has been unused, for providers whose idle
   * sleep the API drives (fly). Absent when the provider sleeps computers
   * itself (self: the computer service's idle sweep).
   */
  idle?(userId: string): Promise<{ idleMs: number; busy: boolean }>;
}

/**
 * A preview request body as bytes (the factory's preview_fetch and the live
 * preview send POST / PUT bodies to the app's own server). Only plain bodies:
 * strings and byte arrays.
 */
export function previewBody(body: RequestInit['body']): Buffer | undefined {
  if (body === undefined || body === null) return undefined;
  if (typeof body === 'string') return Buffer.from(body, 'utf8');
  if (Buffer.isBuffer(body)) return body;
  if (body instanceof Uint8Array) return Buffer.from(body);
  if (body instanceof ArrayBuffer) return Buffer.from(body);
  throw new TypeError('preview body must be a string or bytes');
}

export function createComputerClient(
  config: ComputerConfig,
  fetchImpl: FetchLike = (url, init) => fetch(url, init)
): ComputerClient {
  async function call(
    method: string,
    path: string,
    {
      sub,
      plan,
      body,
      timeoutMs = 30_000,
      raw = false,
      signal,
      headers = {},
    }: {
      sub: string;
      plan?: ComputerResources;
      body?: unknown;
      timeoutMs?: number;
      raw?: boolean;
      signal?: AbortSignal;
      headers?: Record<string, string>;
    }
  ): Promise<Response> {
    const timeout = AbortSignal.timeout(timeoutMs);
    const res = await fetchImpl(`${config.serviceUrl}${path}`, {
      method,
      // Never follow a redirect: a preview answer comes from a server the user
      // controls inside the computer, and following its `Location` would make
      // the API fetch any address it can reach (metadata, compose services)
      // and hand the answer back. A 3xx is returned as is.
      redirect: 'manual',
      headers: {
        authorization: `Bearer ${config.token}`,
        'x-computer-grant': signComputerGrant(config.token, sub, plan),
        ...(body !== undefined && !Buffer.isBuffer(body)
          ? { 'content-type': 'application/json' }
          : {}),
        ...headers,
      },
      body:
        body === undefined
          ? undefined
          : Buffer.isBuffer(body)
            ? new Uint8Array(body)
            : JSON.stringify(body),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (raw) return res;
    if (!res.ok) {
      const data = (await res.json().catch(() => null)) as { error?: string } | null;
      throw new ComputerServiceError(data?.error ?? 'error', res.status);
    }
    return res;
  }
  const u = (userId: string) => `/computers/${encodeURIComponent(userId)}`;
  const json = async <T>(p: Promise<Response>) => (await (await p).json()) as T;

  return {
    state: (userId) => json(call('GET', u(userId), { sub: userId })),
    // First wake may pull / create: allow time.
    wake: (userId, plan) =>
      json(call('POST', `${u(userId)}/wake`, { sub: userId, plan, timeoutMs: 180_000 })),
    sleep: (userId) => json(call('POST', `${u(userId)}/sleep`, { sub: userId, timeoutMs: 60_000 })),
    remove: (userId) => json(call('DELETE', u(userId), { sub: userId, timeoutMs: 60_000 })),
    stats: (userId) => json(call('GET', `${u(userId)}/stats`, { sub: userId })),
    exec: (userId, input, signal) =>
      json(
        call('POST', `${u(userId)}/exec`, {
          sub: userId,
          body: input,
          signal,
          timeoutMs: (input.timeoutMs ?? 60_000) + 30_000,
        })
      ),
    readFile: async (userId, path) => {
      const res = await call('GET', `${u(userId)}/files?path=${encodeURIComponent(path)}`, {
        sub: userId,
      });
      return Buffer.from(await res.arrayBuffer());
    },
    writeFile: (userId, path, data) =>
      json(
        call('PUT', `${u(userId)}/files?path=${encodeURIComponent(path)}`, {
          sub: userId,
          body: data,
          headers: { 'content-type': 'application/octet-stream' },
        })
      ),
    listDir: (userId, path) =>
      json(
        call('GET', `${u(userId)}/files/list?path=${encodeURIComponent(path)}`, { sub: userId })
      ),
    list: async () =>
      (
        await json<{
          computers: Array<{ userId: string | null; state: string; planId: string | null }>;
        }>(call('GET', '/computers', { sub: '*' }))
      ).computers,
    preview: (userId, port, path, init = {}) =>
      call((init.method ?? 'GET').toUpperCase(), `${u(userId)}/preview/${port}${path}`, {
        sub: userId,
        raw: true,
        headers: (init.headers as Record<string, string>) ?? {},
        body: previewBody(init.body),
      }),
  };
}
