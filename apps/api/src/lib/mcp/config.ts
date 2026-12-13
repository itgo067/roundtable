/**
 * Runtime limits for the remote MCP client. All values come from env with
 * conservative defaults; see docs/mcp.md and .env.example.
 */
export interface McpConfig {
  /** `MCP_ALLOW_PRIVATE_NETWORKS=true` lets self-hosters reach LAN/loopback servers (and plain http). */
  allowPrivateNetworks: boolean;
  /** Connect + initialize handshake timeout. */
  connectTimeoutMs: number;
  /** Per tool call timeout (`tools/call`), on top of the connect timeout. */
  toolTimeoutMs: number;
  /** Max characters of tool output handed to the model (the rest is cut). */
  maxOutputChars: number;
  /** Max bytes read from one MCP HTTP response body (streamable HTTP or SSE); the stream errors past it. */
  maxResponseBytes: number;
  /** Max servers one user may register. */
  maxServersPerUser: number;
  /** Max tools kept from one server's `tools/list`. */
  maxToolsPerServer: number;
  /** Max MCP tools offered to the model in one turn (all servers together). */
  maxToolsPerTurn: number;
}

function int(value: string | undefined, fallback: number, min: number, max: number): number {
  const n = Number.parseInt(value ?? '', 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

export function getMcpConfig(env: NodeJS.ProcessEnv = process.env): McpConfig {
  return {
    allowPrivateNetworks: env.MCP_ALLOW_PRIVATE_NETWORKS?.trim().toLowerCase() === 'true',
    connectTimeoutMs: int(env.MCP_CONNECT_TIMEOUT_MS, 10_000, 1_000, 60_000),
    toolTimeoutMs: int(env.MCP_TOOL_TIMEOUT_MS, 30_000, 1_000, 300_000),
    maxOutputChars: int(env.MCP_MAX_OUTPUT_CHARS, 20_000, 1_000, 200_000),
    maxResponseBytes: int(env.MCP_MAX_RESPONSE_BYTES, 5 * 1024 * 1024, 4_096, 100 * 1024 * 1024),
    maxServersPerUser: int(env.MCP_MAX_SERVERS_PER_USER, 10, 1, 100),
    maxToolsPerServer: int(env.MCP_MAX_TOOLS_PER_SERVER, 100, 1, 500),
    maxToolsPerTurn: int(env.MCP_MAX_TOOLS_PER_TURN, 40, 1, 200),
  };
}
