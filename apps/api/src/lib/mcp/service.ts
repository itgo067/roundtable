import { decrypt } from '@chat/crypto';
import type { McpConfig } from './config';
import {
  connectMcp,
  describeMcpError,
  listMcpTools,
  withTimeout,
  type McpEndpoint,
  type McpTransportKind,
} from './client';
import type { McpToolInfo } from './catalog';
import { formatMcpToolResult, type McpToolResultForModel } from './result';
import type { FetchLike } from './guarded-fetch';
import { oauthHeaders, type McpOAuthStore } from './oauth';
import { prismaOAuthStore } from './oauth-store';

export type McpAuthType = 'none' | 'bearer' | 'header' | 'oauth';

/** Headers a user may NOT set as the auth header (transport-owned or hop-by-hop). */
const RESERVED_HEADERS = new Set([
  'host',
  'content-length',
  'content-type',
  'accept',
  'connection',
  'transfer-encoding',
  'upgrade',
  'te',
  'trailer',
  'keep-alive',
  'proxy-authorization',
  'mcp-session-id',
  'mcp-protocol-version',
  'last-event-id',
]);

export function isValidAuthHeaderName(name: string): boolean {
  return /^[A-Za-z0-9-]{1,64}$/.test(name) && !RESERVED_HEADERS.has(name.toLowerCase());
}

export function buildAuthHeaders(
  authType: string,
  headerName: string | null | undefined,
  secret: string | null | undefined
): Record<string, string> {
  if (!secret) return {};
  if (authType === 'bearer') return { Authorization: `Bearer ${secret}` };
  if (authType === 'header' && headerName && isValidAuthHeaderName(headerName)) {
    return { [headerName]: secret };
  }
  return {};
}

/** The `McpServer` columns needed to talk to the server. */
export interface McpServerConnRow {
  url: string;
  transport: string;
  authType: string;
  authHeaderName: string | null;
  encryptedSecret: string | null;
}

/** Decrypts the stored token / header value (null when there is none). */
export function readSecret(row: Pick<McpServerConnRow, 'encryptedSecret'>): string | null {
  return row.encryptedSecret ? decrypt(row.encryptedSecret) : null;
}

export function endpointFromRow(row: McpServerConnRow): McpEndpoint {
  const secret = readSecret(row);
  const transport: McpTransportKind =
    row.transport === 'sse' || row.transport === 'streamable-http' ? row.transport : 'auto';
  return {
    url: row.url,
    transport,
    headers: buildAuthHeaders(row.authType, row.authHeaderName, secret),
  };
}

/**
 * Like `endpointFromRow`, but for OAuth servers it loads (and refreshes when
 * needed) the access token. Throws `McpOAuthError('reconnect')` when the user
 * has to connect the service again.
 */
export async function resolveEndpoint(
  row: McpServerConnRow & { id: string },
  opts: { store?: McpOAuthStore; fetch?: FetchLike; force?: boolean } = {}
): Promise<McpEndpoint> {
  if (row.authType !== 'oauth') return endpointFromRow(row);
  const store = opts.store ?? prismaOAuthStore;
  const headers = await oauthHeaders(row.id, store, { fetch: opts.fetch, force: opts.force });
  return { ...endpointFromRow({ ...row, authType: 'none', encryptedSecret: null }), headers };
}

export type ProbeResult =
  | { ok: true; transport: 'streamable-http' | 'sse'; tools: McpToolInfo[] }
  | { ok: false; error: string };

/** Connects, lists tools and disconnects. Never throws. */
export async function probeMcpServer(
  endpoint: McpEndpoint,
  config: McpConfig,
  opts: { signal?: AbortSignal; fetch?: FetchLike } = {}
): Promise<ProbeResult> {
  try {
    const session = await connectMcp(endpoint, {
      allowPrivate: config.allowPrivateNetworks,
      connectTimeoutMs: config.connectTimeoutMs,
      signal: opts.signal,
      fetch: opts.fetch,
    });
    try {
      const tools = await listMcpTools(session, {
        maxTools: config.maxToolsPerServer,
        signal: withTimeout(opts.signal, config.connectTimeoutMs),
        timeoutMs: config.connectTimeoutMs,
      });
      return { ok: true, transport: session.transport, tools };
    } finally {
      await session.close();
    }
  } catch (err) {
    return { ok: false, error: describeMcpError(err) };
  }
}

/**
 * Runs one `tools/call` on a fresh connection (connect → call → close), so
 * the SSRF checks and DNS pinning run again on every call. Errors (network,
 * timeout, protocol) come back as a result object, never as a throw.
 */
export async function callMcpTool(
  endpoint: McpEndpoint,
  call: { serverName: string; toolName: string; args: Record<string, unknown> },
  config: McpConfig,
  opts: { signal?: AbortSignal; fetch?: FetchLike } = {}
): Promise<McpToolResultForModel | { server: string; tool: string; error: string }> {
  const base = { server: call.serverName, tool: call.toolName };
  try {
    const session = await connectMcp(endpoint, {
      allowPrivate: config.allowPrivateNetworks,
      connectTimeoutMs: config.connectTimeoutMs,
      signal: opts.signal,
      fetch: opts.fetch,
    });
    try {
      const raw = await session.client.callTool(
        { name: call.toolName, arguments: call.args },
        undefined,
        { signal: withTimeout(opts.signal, config.toolTimeoutMs), timeout: config.toolTimeoutMs }
      );
      return formatMcpToolResult(raw, { ...base, maxChars: config.maxOutputChars });
    } finally {
      await session.close();
    }
  } catch (err) {
    return { ...base, error: describeMcpError(err) };
  }
}
