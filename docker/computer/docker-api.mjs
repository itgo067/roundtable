// Minimal Docker Engine API client over the unix socket (docs/computer.md).
//
// No dependencies: node:http speaks to /var/run/docker.sock. Only the
// computer service holds the socket; nothing it runs ever sees it.
//
//   raw(method, path, opts)  -> http.IncomingMessage (streams: exec, archive)
//   json(method, path, opts) -> { status, data, buffer }

import http from 'node:http';

/** Docker ≥ 25 speaks 1.44; newer engines still accept it. */
export const DOCKER_API_VERSION = 'v1.44';

function queryString(query) {
  if (!query) return '';
  const pairs = Object.entries(query).filter(([, v]) => v !== undefined && v !== null);
  if (pairs.length === 0) return '';
  return `?${new URLSearchParams(pairs.map(([k, v]) => [k, typeof v === 'object' ? JSON.stringify(v) : String(v)]))}`;
}

export function createDockerClient({
  socketPath = '/var/run/docker.sock',
  apiVersion = DOCKER_API_VERSION,
  timeoutMs = 60_000,
} = {}) {
  /**
   * One request. `body` is JSON unless it is a Buffer (sent as a tar).
   * `timeoutMs: 0` disables the socket timeout (long exec streams).
   */
  function raw(method, path, { query, body, headers = {}, timeoutMs: t } = {}) {
    return new Promise((resolve, reject) => {
      const isBuf = Buffer.isBuffer(body);
      const payload = body === undefined ? null : isBuf ? body : Buffer.from(JSON.stringify(body));
      const req = http.request(
        {
          socketPath,
          method,
          path: `/${apiVersion}${path}${queryString(query)}`,
          headers: {
            ...(payload
              ? {
                  'content-type': isBuf ? 'application/x-tar' : 'application/json',
                  'content-length': payload.length,
                }
              : {}),
            ...headers,
          },
        },
        resolve
      );
      const limit = t ?? timeoutMs;
      if (limit > 0)
        req.setTimeout(limit, () => req.destroy(new Error('docker request timed out')));
      req.on('error', reject);
      req.end(payload ?? undefined);
    });
  }

  async function json(method, path, opts) {
    const res = await raw(method, path, opts);
    const chunks = [];
    for await (const c of res) chunks.push(c);
    const buffer = Buffer.concat(chunks);
    let data = null;
    if (buffer.length) {
      try {
        data = JSON.parse(buffer.toString('utf8'));
      } catch {
        data = buffer.toString('utf8');
      }
    }
    return { status: res.statusCode ?? 0, headers: res.headers, data, buffer };
  }

  return { raw, json };
}

/** A Docker API error with the engine's status and message. */
export class DockerError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** Throws unless the status is one of `ok` (default 2xx). */
export function expectOk(res, what, ok) {
  const good = ok ? ok.includes(res.status) : res.status >= 200 && res.status < 300;
  if (good) return res;
  const msg =
    typeof res.data === 'object' && res.data?.message ? res.data.message : String(res.data ?? '');
  throw new DockerError(res.status, `${what}: ${res.status} ${msg}`.trim());
}

/**
 * Splits Docker's multiplexed stream (exec without a TTY): 8-byte frames
 * `[stream, 0, 0, 0, size(uint32 BE)]` followed by `size` bytes. Calls
 * `onFrame(kind, chunk)` with kind `stdout` | `stderr`.
 */
export function createDemuxer(onFrame) {
  let pending = Buffer.alloc(0);
  return (chunk) => {
    pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
    while (pending.length >= 8) {
      const size = pending.readUInt32BE(4);
      if (pending.length < 8 + size) break;
      const kind = pending[0] === 2 ? 'stderr' : 'stdout';
      onFrame(kind, pending.subarray(8, 8 + size));
      pending = pending.subarray(8 + size);
    }
  };
}
