import dns, { type LookupAddress, type LookupOptions } from 'node:dns';
import { checkOutboundUrl, isBlockedIp } from '@chat/sdk';
import { Agent, fetch as undiciFetch } from 'undici';
import { getMcpConfig } from './config';

/**
 * SSRF-guarded `fetch` for user-supplied MCP servers.
 *
 * Two layers, both re-run on EVERY request/connection:
 * 1. The URL itself (`checkOutboundUrl`): http(s) only, no userinfo, no
 *    internal hostnames, no non-public IP literals.
 * 2. A custom DNS `lookup` on the undici connector: every address the
 *    hostname resolves to must be public. The check happens at connect time,
 *    on the very address the socket dials, so a DNS-rebinding answer that
 *    flips to 127.0.0.1 / 169.254.169.254 after validation is still refused.
 *
 * Redirects are never followed (a 3xx becomes an error), so a public server
 * cannot bounce the request to an internal URL.
 *
 * `allowPrivate` (env `MCP_ALLOW_PRIVATE_NETWORKS=true`) disables both layers
 * for self-hosters who run MCP servers on their LAN.
 */

export class McpNetworkError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'McpNetworkError';
    this.code = code;
  }
}

type LookupCallback = (
  err: NodeJS.ErrnoException | null,
  address: string | LookupAddress[],
  family?: number
) => void;

export type Resolver = (
  hostname: string,
  options: LookupOptions & { all: true },
  callback: (err: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => void
) => void;

const defaultResolver: Resolver = (hostname, options, callback) =>
  dns.lookup(hostname, options, callback);

/** `dns.lookup`-compatible function that refuses non-public answers. */
export function createGuardedLookup(resolver: Resolver = defaultResolver) {
  return (hostname: string, options: LookupOptions, callback: LookupCallback): void => {
    resolver(hostname, { ...options, all: true }, (err, addresses) => {
      if (err) return callback(err, []);
      const list = Array.isArray(addresses) ? addresses : [];
      if (list.length === 0) {
        return callback(new McpNetworkError('dns_empty', `No address for ${hostname}`), []);
      }
      const blocked = list.find((a) => isBlockedIp(a.address));
      if (blocked) {
        return callback(
          new McpNetworkError(
            'private_network',
            `${hostname} resolves to a private or reserved address; refusing to connect`
          ),
          []
        );
      }
      if (options.all) return callback(null, list);
      return callback(null, list[0]!.address, list[0]!.family);
    });
  };
}

export type FetchLike = (url: string | URL, init?: RequestInit) => Promise<Response>;

let guardedAgent: Agent | undefined;
let openAgent: Agent | undefined;

function agentFor(allowPrivate: boolean): Agent {
  if (allowPrivate) {
    openAgent ??= new Agent({ connect: { timeout: 10_000 } });
    return openAgent;
  }
  guardedAgent ??= new Agent({
    connect: { timeout: 10_000, lookup: createGuardedLookup() as never },
  });
  return guardedAgent;
}

function toUrl(input: string | URL | Request): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

/**
 * Wraps a response body so reading more than `maxBytes` errors the stream (and
 * cancels the upstream socket). A malicious MCP server can otherwise stream a
 * multi-GB body into the shared API process. Applies to every body, including
 * long-lived SSE streams (counted cumulatively per response).
 */
export function limitBody(
  body: ReadableStream<Uint8Array>,
  maxBytes: number
): ReadableStream<Uint8Array> {
  let seen = 0;
  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        seen += chunk.byteLength;
        if (seen > maxBytes) {
          controller.error(
            new McpNetworkError(
              'response_too_large',
              `The MCP server response exceeded ${maxBytes} bytes; aborted`
            )
          );
          return;
        }
        controller.enqueue(chunk);
      },
    })
  );
}

export function createGuardedFetch({
  allowPrivate,
  resolver,
  maxResponseBytes = getMcpConfig().maxResponseBytes,
}: {
  allowPrivate: boolean;
  /** Byte cap per response body (default `MCP_MAX_RESPONSE_BYTES`, 5 MB). */
  maxResponseBytes?: number;
  /** Test seam: custom DNS resolver (gets its own connection pool). */
  resolver?: Resolver;
}): FetchLike {
  const dispatcher =
    resolver && !allowPrivate
      ? new Agent({ connect: { timeout: 10_000, lookup: createGuardedLookup(resolver) as never } })
      : agentFor(allowPrivate);
  return async (input, init) => {
    const href = toUrl(input);
    const check = checkOutboundUrl(href, { allowPrivate });
    if (!check.ok) {
      throw new McpNetworkError(check.reason, `Refusing to connect to ${href}: ${check.reason}`);
    }
    const response = await undiciFetch(check.url, {
      ...(init as Record<string, unknown>),
      redirect: 'manual',
      dispatcher,
    } as never);
    if (response.status >= 300 && response.status < 400) {
      // Drain so the socket returns to the pool.
      await response.body?.cancel().catch(() => undefined);
      throw new McpNetworkError(
        'redirect',
        `The MCP server answered with a redirect (${response.status}); redirects are not followed`
      );
    }
    if (!response.body) return response as unknown as Response;
    const declared = Number(response.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > maxResponseBytes) {
      await response.body.cancel().catch(() => undefined);
      throw new McpNetworkError(
        'response_too_large',
        `The MCP server response (${declared} bytes) exceeds the ${maxResponseBytes} byte limit`
      );
    }
    const headers = new Headers(
      response.headers as unknown as ConstructorParameters<typeof Headers>[0]
    );
    headers.delete('content-length');
    return new Response(limitBody(response.body as ReadableStream<Uint8Array>, maxResponseBytes), {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  };
}
