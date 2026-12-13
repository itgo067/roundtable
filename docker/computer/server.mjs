// Roundtable computer service: per-user «computadoras en la nube» on this
// host, driven through the Docker Engine API (docs/computer.md). Internal
// only: the API reaches it over a private network with a shared secret and
// signs, per request, the user and the plan's resources.
//
//   GET    /health                                   -> 200 { status, running }
//   GET    /computers                                -> [{ userId, state, planId }]   (grant sub '*')
//   GET    /computers/:user                          -> state
//   POST   /computers/:user/wake                     -> state (create on first use; grant carries the plan)
//   POST   /computers/:user/sleep                    -> state (stop; files stay)
//   DELETE /computers/:user                          -> container, network AND volume removed
//   GET    /computers/:user/stats                    -> cpu %, memory, disk, pids, egress bytes
//   POST   /computers/:user/exec                     -> { command, cwd?, timeoutMs?, maxOutputBytes?, env?, stream? }
//   GET    /computers/:user/files?path=              -> file bytes (inside /home)
//   PUT    /computers/:user/files?path=              -> write file bytes (raw body)
//   GET    /computers/:user/files/list?path=         -> directory entries
//   *      /computers/:user/preview/:port/<path>     -> HTTP to that port of the computer
//
// The Docker socket is mounted ONLY into this service. Requests from a
// computer's own network are refused (a computer can reach this service's
// address on its /28, but never its control API).

import http from 'node:http';
import { startEgressProxy } from '../browser/egress-proxy.mjs';
import { createComputerManager, HttpError } from './computers.mjs';
import { createHostManager } from './host.mjs';
import { inPool, loadConfig, parsePool } from './config.mjs';
import { createDockerClient, DockerError } from './docker-api.mjs';
import { tokenMatches, USER_ID_RE, verifyGrant } from './grant.mjs';

const MAX_JSON = 64 * 1024;

export const log = (level, msg, extra = {}) =>
  console.log(JSON.stringify({ level, msg, time: new Date().toISOString(), ...extra }));

function send(res, status, body) {
  if (res.headersSent) {
    res.end();
    return;
  }
  const data = body === undefined ? '' : JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(data),
  });
  res.end(data);
}

async function readBody(req, max) {
  const chunks = [];
  let total = 0;
  for await (const c of req) {
    total += c.length;
    if (total > max) throw new HttpError(413, 'body_too_large');
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}

async function readJson(req) {
  const buf = await readBody(req, MAX_JSON);
  if (buf.length === 0) return {};
  try {
    return JSON.parse(buf.toString('utf8'));
  } catch {
    throw new HttpError(400, 'bad_json');
  }
}

/** Hop-by-hop and credential headers never forwarded to a computer. */
const STRIP = new Set([
  'authorization',
  'cookie',
  'x-computer-grant',
  'connection',
  'keep-alive',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'host',
]);

/** The HTTP handler (exported for tests with a fake Docker). */
export function createHandler({ config, manager }) {
  const pool = parsePool(config.subnetPool);

  return async function handler(req, res) {
    try {
      const url = new URL(req.url ?? '/', 'http://computer.local');
      if (req.method === 'GET' && url.pathname === '/health') {
        send(res, 200, { status: 'up' });
        return;
      }
      // A computer can reach this service's address on its /28: never its API.
      if (inPool(pool, req.socket.remoteAddress)) throw new HttpError(403, 'forbidden');
      const bearer = String(req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
      if (!tokenMatches(bearer, config.token)) throw new HttpError(401, 'unauthorized');
      const grant = verifyGrant(String(req.headers['x-computer-grant'] ?? ''), config.token);
      if (!grant.ok) throw new HttpError(403, `grant_${grant.reason}`);

      const parts = url.pathname.split('/').filter(Boolean);
      if (parts[0] !== 'computers') throw new HttpError(404, 'not_found');

      if (parts.length === 1) {
        if (req.method !== 'GET' || grant.sub !== '*') throw new HttpError(403, 'forbidden');
        send(res, 200, { computers: await manager.list() });
        return;
      }

      const userId = decodeURIComponent(parts[1]);
      if (!USER_ID_RE.test(userId)) throw new HttpError(400, 'bad_user');
      // The grant names the user; the path must be the same one.
      if (grant.sub !== userId) throw new HttpError(403, 'grant_subject_mismatch');
      const action = parts[2] ?? '';
      const route = `${req.method} ${action}`;

      if (route === 'GET ') return send(res, 200, await manager.state(userId));
      if (route === 'DELETE ') return send(res, 200, await manager.remove(userId));
      // Resources come ONLY from the signed grant, never from the body.
      if (route === 'POST wake') return send(res, 200, await manager.wake(userId, grant.plan));
      if (route === 'POST sleep') return send(res, 200, await manager.sleep(userId));
      if (route === 'GET stats') return send(res, 200, await manager.stats(userId));

      if (route === 'POST exec') {
        const body = await readJson(req);
        const abort = new AbortController();
        res.on('close', () => {
          if (!res.writableFinished) abort.abort();
        });
        const opts = {
          command: body.command,
          cwd: body.cwd,
          timeoutMs: Number(body.timeoutMs),
          maxOutputBytes: Number(body.maxOutputBytes),
          env: body.env && typeof body.env === 'object' ? body.env : {},
          signal: abort.signal,
        };
        if (body.stream === true) {
          // NDJSON: {type:'stdout'|'stderr',data} … then {type:'exit',…}.
          let started = false;
          const start = () => {
            if (started) return;
            started = true;
            res.writeHead(200, {
              'content-type': 'application/x-ndjson',
              'cache-control': 'no-store',
            });
          };
          try {
            const result = await manager.exec(userId, opts, (event) => {
              start();
              res.write(`${JSON.stringify(event)}\n`);
            });
            start();
            res.end(`${JSON.stringify({ type: 'exit', ...result })}\n`);
          } catch (err) {
            if (!started) throw err;
            res.end(`${JSON.stringify({ type: 'error', error: err.code ?? 'exec_failed' })}\n`);
          }
          return;
        }
        return send(res, 200, await manager.exec(userId, opts));
      }

      if (action === 'files') {
        const sub = parts[3] ?? '';
        const p = url.searchParams.get('path') ?? '';
        if (req.method === 'GET' && sub === 'list') {
          return send(res, 200, await manager.listDir(userId, p));
        }
        if (req.method === 'GET' && sub === '') {
          const file = await manager.readFile(userId, p);
          res.writeHead(200, {
            'content-type': 'application/octet-stream',
            'content-length': file.data.length,
            'cache-control': 'no-store',
          });
          res.end(file.data);
          return;
        }
        if (req.method === 'PUT' && sub === '') {
          const data = await readBody(req, config.fileMaxBytes);
          return send(res, 200, await manager.writeFile(userId, p, data));
        }
      }

      if (action === 'preview') {
        const port = Number(parts[3]);
        const target = await manager.previewTarget(userId, port);
        const rest = `/${parts.slice(4).join('/')}${url.search}`;
        const headers = {};
        for (const [k, v] of Object.entries(req.headers)) if (!STRIP.has(k)) headers[k] = v;
        headers.host = `localhost:${port}`;
        const upstream = http.request(
          {
            host: target.host,
            port: target.port,
            method: req.method,
            path: rest,
            headers,
            timeout: 30_000,
          },
          (up) => {
            const out = { ...up.headers };
            delete out['set-cookie'];
            res.writeHead(up.statusCode ?? 502, out);
            up.pipe(res);
          }
        );
        upstream.on('timeout', () => upstream.destroy(new Error('timeout')));
        upstream.on('error', () => send(res, 502, { error: 'preview_unreachable' }));
        req.pipe(upstream);
        return;
      }

      throw new HttpError(404, 'not_found');
    } catch (err) {
      if (err instanceof HttpError) {
        send(res, err.status, { error: err.code });
        return;
      }
      if (err instanceof DockerError) {
        log('error', 'docker error', { status: err.status, err: err.message });
        send(res, 502, { error: 'docker', message: err.message });
        return;
      }
      log('error', 'request failed', { err: String(err?.stack ?? err) });
      send(res, 500, { error: 'internal' });
    }
  };
}

async function main() {
  const config = loadConfig();
  if (config.token.length < 32) {
    console.error(
      'COMPUTER_SERVICE_TOKEN must be set (at least 32 characters). Refusing to start.'
    );
    process.exit(1);
  }
  if (config.backend === 'host') {
    // «Esta máquina»: no containers; only the listed accounts (host.mjs).
    if (config.hostUsers.length === 0) {
      console.error('COMPUTER_BACKEND=host needs COMPUTER_HOST_USERS (the owner account ids). Refusing to start.');
      process.exit(1);
    }
    const manager = createHostManager({ config, log });
    const server = http.createServer(createHandler({ config, manager }));
    server.listen(config.port, config.hostListen ?? '127.0.0.1', () =>
      log('info', 'host computer service listening', { port: config.port })
    );
    const stop = () => server.close(() => process.exit(0));
    process.on('SIGTERM', stop);
    process.on('SIGINT', stop);
    return;
  }
  const docker = createDockerClient({ socketPath: config.socketPath });
  const manager = createComputerManager({ docker, config, startProxy: startEgressProxy, log });
  const server = http.createServer(createHandler({ config, manager }));
  server.listen(config.port, '0.0.0.0', () =>
    log('info', 'computer service listening', { port: config.port })
  );

  const sweep = () =>
    manager
      .sweepIdle()
      .then((slept) => slept.length && log('info', 'idle sweep', { slept: slept.length }))
      .catch((err) => log('error', 'idle sweep failed', { err: String(err) }));
  const reap = () =>
    manager
      .reap()
      .then((report) => log('info', 'orphan reaper', report))
      .catch((err) => log('error', 'orphan reaper failed', { err: String(err) }));
  // Re-attach proxies of computers that were running before a restart.
  void sweep();
  setInterval(sweep, config.sweepMs).unref();
  setTimeout(reap, 60_000).unref();
  setInterval(reap, config.reapMs).unref();

  const stop = () => server.close(() => process.exit(0));
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

if (import.meta.url === `file://${process.argv[1]}`) void main();
