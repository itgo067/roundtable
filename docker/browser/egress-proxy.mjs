// Egress proxy of the browser service (docs/browser-agent.md, «Network»).
//
// Chromium is launched with `--proxy-server` pointing here and
// `--proxy-bypass-list=<-loopback>` (so not even localhost skips it), with
// QUIC and non-proxied WebRTC UDP disabled. Every connection the browser
// makes therefore comes through this proxy, which:
//
//   1. checks the target name and port (`isBlockedHostname`, 80 / 443 only);
//   2. resolves the name ONCE and refuses when ANY answer is not a public
//      unicast address (private, loopback, link-local / cloud metadata,
//      CGNAT, the compose networks, multicast, IPv6 forms embedding those);
//   3. dials exactly the address it judged, so a DNS answer that changes
//      between the check and the connection (rebinding) cannot reach an
//      internal service.
//
// Plain-HTTP requests are forwarded the same way (to the judged address, with
// the original Host header). Anything refused gets a 403 and is counted, so
// the service can tell the agent «this site points to a private network».

import dns from 'node:dns';
import http from 'node:http';
import net from 'node:net';
import { ALLOWED_PORTS, isBlockedHostname, isBlockedIp, isIpLiteral } from './net-guard.mjs';

/** Header on the proxy's own refusals (plain HTTP), so the service can tell them apart. */
export const BLOCKED_HEADER = 'x-roundtable-egress-blocked';

/** Default resolver: every address of the name. */
function defaultLookup(hostname) {
  return new Promise((resolve, reject) =>
    dns.lookup(hostname, { all: true, verbatim: true }, (err, list) =>
      err ? reject(err) : resolve(list)
    )
  );
}

/**
 * Judges `host:port`. Resolves to `{ ok: true, address, family }` (the one
 * address to dial) or `{ ok: false, reason }`.
 */
export async function resolveTarget(host, port, lookup = defaultLookup) {
  const name = String(host || '')
    .replace(/^\[|\]$/g, '')
    .toLowerCase();
  if (!ALLOWED_PORTS.has(Number(port))) return { ok: false, reason: 'port_not_allowed' };
  if (isBlockedHostname(name)) return { ok: false, reason: 'private_network' };
  if (isIpLiteral(name)) return { ok: true, address: name, family: name.includes(':') ? 6 : 4 };
  let list;
  try {
    list = await lookup(name);
  } catch {
    return { ok: false, reason: 'dns_failed' };
  }
  if (!Array.isArray(list) || list.length === 0) return { ok: false, reason: 'dns_empty' };
  if (list.some((a) => isBlockedIp(a.address))) return { ok: false, reason: 'private_network' };
  return { ok: true, address: list[0].address, family: list[0].family };
}

function splitHostPort(authority, fallbackPort) {
  const m = /^\[([^\]]+)\](?::(\d+))?$/.exec(authority) || /^([^:]+)(?::(\d+))?$/.exec(authority);
  if (!m) return null;
  return { host: m[1], port: m[2] ? Number(m[2]) : fallbackPort };
}

/**
 * Starts the proxy on `host` (127.0.0.1 by default; random port unless given). Returns
 * `{ port, close(), stats }`. `onBlocked(host, reason)` is called for every
 * refused connection. `maxBytes` is the session's bandwidth cap (both
 * directions): past it every open connection is cut, new ones are refused and
 * `onCapExceeded(bytes)` is called (the service then closes the session).
 */
export function startEgressProxy({
  port = 0,
  // Address to listen on. The browser keeps the default (its own loopback);
  // the computer service binds each user's proxy to its address on that
  // user's private network (docker/computer).
  host = '127.0.0.1',
  lookup = defaultLookup,
  onBlocked,
  maxBytes = Infinity,
  onCapExceeded,
  // Test seam: the verdict for host:port (default: resolveTarget with `lookup`).
  resolve = (host, p) => resolveTarget(host, p, lookup),
} = {}) {
  const stats = { allowed: 0, blocked: 0, bytes: 0 };
  const sockets = new Set();
  let capped = false;
  /** Counts bytes both ways; past `maxBytes` every connection is cut and new ones refused. */
  const meter = (stream) => {
    stream.on('data', (chunk) => {
      stats.bytes += chunk.length;
      if (!capped && stats.bytes > maxBytes) {
        capped = true;
        for (const sock of sockets) sock.destroy();
        onCapExceeded?.(stats.bytes);
      }
    });
  };
  const track = (sock) => {
    sockets.add(sock);
    sock.on('close', () => sockets.delete(sock));
  };
  const refuse = (host, reason) => {
    stats.blocked++;
    onBlocked?.(host, reason);
  };

  const server = http.createServer(async (req, res) => {
    // Absolute-form request (plain http through the proxy).
    let url;
    try {
      url = new URL(req.url);
    } catch {
      res.writeHead(400).end();
      return;
    }
    if (url.protocol !== 'http:') {
      res.writeHead(400).end();
      return;
    }
    const verdict = capped
      ? { ok: false, reason: 'bandwidth_cap' }
      : await resolve(url.hostname, url.port || 80);
    if (!verdict.ok) {
      refuse(url.hostname, verdict.reason);
      res
        .writeHead(403, { 'content-type': 'text/plain', [BLOCKED_HEADER]: verdict.reason })
        .end('blocked');
      return;
    }
    stats.allowed++;
    const headers = { ...req.headers };
    delete headers['proxy-connection'];
    delete headers['proxy-authorization'];
    const upstream = http.request(
      {
        host: verdict.address,
        family: verdict.family,
        port: Number(url.port || 80),
        method: req.method,
        path: `${url.pathname}${url.search}`,
        headers: { ...headers, host: url.host },
        setHost: false,
        timeout: 30_000,
      },
      (up) => {
        res.writeHead(up.statusCode || 502, up.headers);
        meter(up);
        up.pipe(res);
        // Cut upstream (bandwidth cap, reset): cut the browser's side too.
        up.on('close', () => {
          if (!up.complete) res.destroy();
        });
      }
    );
    upstream.on('timeout', () => upstream.destroy(new Error('timeout')));
    upstream.on('error', () => {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
    upstream.on('socket', track);
    track(req.socket);
    meter(req);
    req.pipe(upstream);
  });

  // HTTPS (and WebSockets over TLS): CONNECT host:443.
  server.on('connect', async (req, client, head) => {
    const target = splitHostPort(req.url || '', 443);
    if (!target) {
      client.end('HTTP/1.1 400 Bad Request\r\n\r\n');
      return;
    }
    const verdict = capped
      ? { ok: false, reason: 'bandwidth_cap' }
      : await resolve(target.host, target.port);
    if (!verdict.ok) {
      refuse(target.host, verdict.reason);
      client.end('HTTP/1.1 403 Forbidden\r\n\r\n');
      return;
    }
    stats.allowed++;
    const upstream = net.connect({
      host: verdict.address,
      port: target.port,
      family: verdict.family,
    });
    upstream.setTimeout(60_000, () => upstream.destroy());
    upstream.once('connect', () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head && head.length) upstream.write(head);
      track(upstream);
      track(client);
      meter(upstream);
      meter(client);
      upstream.pipe(client);
      client.pipe(upstream);
    });
    upstream.on('error', () => client.destroy());
    client.on('error', () => upstream.destroy());
  });

  return new Promise((resolve) => {
    server.listen(port, host, () => {
      resolve({
        port: server.address().port,
        stats,
        close: () =>
          new Promise((r) => {
            for (const sock of sockets) sock.destroy();
            server.close(() => r());
            server.closeAllConnections?.();
          }),
      });
    });
  });
}
