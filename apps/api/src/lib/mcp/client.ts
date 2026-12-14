import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { MAX_TOOLS_CACHE_BYTES, normalizeTool, type McpToolInfo } from './catalog';
import { createGuardedFetch, McpNetworkError, type FetchLike } from './guarded-fetch';

export type McpTransportKind = 'auto' | 'streamable-http' | 'sse';

export interface McpEndpoint {
  url: string;
  transport: McpTransportKind;
  /** Auth headers (already decrypted). Never logged. */
  headers: Record<string, string>;
}

export interface McpConnectOptions {
  allowPrivate: boolean;
  connectTimeoutMs: number;
  signal?: AbortSignal;
  /** Test seam; defaults to the SSRF-guarded fetch. */
  fetch?: FetchLike;
}

export interface McpSession {
  client: Client;
  transport: 'streamable-http' | 'sse';
  close(): Promise<void>;
}

const CLIENT_INFO = { name: 'roundtable', version: '1.0.0' };

/** Combines the caller's signal with a timeout into one AbortSignal. */
export function withTimeout(signal: AbortSignal | undefined, ms: number): AbortSignal {
  const timeout = AbortSignal.timeout(ms);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

function isAuthError(err: unknown): boolean {
  const text = String((err as { message?: unknown })?.message ?? err);
  const code = (err as { code?: unknown })?.code;
  return code === 401 || code === 403 || /\b(401|403)\b|unauthori[sz]ed|forbidden/i.test(text);
}

async function connectWith(
  kind: 'streamable-http' | 'sse',
  endpoint: McpEndpoint,
  fetchImpl: FetchLike,
  signal: AbortSignal,
  timeoutMs: number
): Promise<McpSession> {
  const url = new URL(endpoint.url);
  const requestInit: RequestInit = { headers: endpoint.headers };
  const transport: Transport =
    kind === 'streamable-http'
      ? new StreamableHTTPClientTransport(url, { fetch: fetchImpl, requestInit })
      : new SSEClientTransport(url, { fetch: fetchImpl, requestInit });
  const client = new Client(CLIENT_INFO, { capabilities: {} });
  const onAbort = () => void client.close().catch(() => undefined);
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    await client.connect(transport, { signal, timeout: timeoutMs });
    if (signal.aborted) throw signal.reason ?? new Error('aborted');
  } catch (err) {
    await client.close().catch(() => undefined);
    throw err;
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
  return {
    client,
    transport: kind,
    close: () => client.close().catch(() => undefined),
  };
}

/** Finds an `McpNetworkError` anywhere in an error's `cause` chain. */
export function findNetworkError(err: unknown): McpNetworkError | undefined {
  let current: unknown = err;
  for (let depth = 0; depth < 5 && current; depth++) {
    if (current instanceof McpNetworkError) return current;
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

/**
 * Opens an MCP session: Streamable HTTP first, then the legacy HTTP+SSE
 * transport when `transport` is `auto` and the first attempt failed for a
 * non-auth, non-network-policy reason. Every attempt goes through the guarded
 * fetch, so the SSRF checks run again on each connection.
 */
export async function connectMcp(
  endpoint: McpEndpoint,
  options: McpConnectOptions
): Promise<McpSession> {
  const fetchImpl = options.fetch ?? createGuardedFetch({ allowPrivate: options.allowPrivate });
  const signal = withTimeout(options.signal, options.connectTimeoutMs);
  const ms = options.connectTimeoutMs;
  if (endpoint.transport === 'sse') return connectWith('sse', endpoint, fetchImpl, signal, ms);
  try {
    return await connectWith('streamable-http', endpoint, fetchImpl, signal, ms);
  } catch (err) {
    if (
      endpoint.transport === 'streamable-http' ||
      signal.aborted ||
      findNetworkError(err) ||
      isAuthError(err)
    ) {
      throw err;
    }
    return connectWith('sse', endpoint, fetchImpl, signal, ms);
  }
}

/** Lists the server's tools (follows pagination up to `maxTools`). */
export async function listMcpTools(
  session: McpSession,
  { maxTools, signal, timeoutMs }: { maxTools: number; signal?: AbortSignal; timeoutMs: number }
): Promise<McpToolInfo[]> {
  const tools: McpToolInfo[] = [];
  let cursor: string | undefined;
  let cacheBytes = 0;
  for (let page = 0; page < 20 && tools.length < maxTools; page++) {
    const res = await session.client.listTools(cursor ? { cursor } : undefined, {
      signal,
      timeout: timeoutMs,
    });
    for (const raw of res.tools ?? []) {
      const tool = normalizeTool(raw);
      if (tool && !tools.some((t) => t.name === tool.name)) {
        // Bound the per-server cache (stored in the DB, sent to the model).
        cacheBytes += Buffer.byteLength(JSON.stringify(tool), 'utf8');
        if (cacheBytes > MAX_TOOLS_CACHE_BYTES) return tools;
        tools.push(tool);
      }
      if (tools.length >= maxTools) break;
    }
    cursor = typeof res.nextCursor === 'string' && res.nextCursor ? res.nextCursor : undefined;
    if (!cursor) break;
  }
  return tools;
}

/** Short, secret-free description of a connection error for the UI/model. */
export function describeMcpError(err: unknown): string {
  const network = findNetworkError(err);
  if (network) return network.message;
  const e = err as { name?: string; message?: string; code?: unknown };
  if (e?.name === 'TimeoutError' || e?.name === 'AbortError') return 'Timed out';
  if (isAuthError(err)) return 'Authentication failed (401/403): check the token or header';
  const cause = (err as { cause?: unknown })?.cause;
  const causeMessage = (cause as { message?: string } | undefined)?.message;
  const message = typeof e?.message === 'string' && e.message ? e.message : String(err);
  const text =
    causeMessage && !message.includes(causeMessage) ? `${message}: ${causeMessage}` : message;
  return text.replace(/\s+/g, ' ').slice(0, 300);
}
