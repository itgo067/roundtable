import { namespacedToolName } from './names';

/** One tool as cached from `tools/list` (stored in `McpServer.toolsCache`). */
export interface McpToolInfo {
  name: string;
  title?: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  annotations?: {
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
    idempotentHint?: boolean;
    openWorldHint?: boolean;
    title?: string;
  };
}

/** The fields of an `McpServer` row the policy needs. */
export interface McpServerPolicyRow {
  slug: string;
  toolsCache: unknown;
  disabledTools: string[];
  autoApprovedTools: string[];
}

export interface McpToolState extends McpToolInfo {
  /** Name the model sees: `mcp__<server>__<tool>`. */
  exposedName: string;
  /** Server-declared `readOnlyHint === true`. */
  readOnly: boolean;
  /** Server-declared `destructiveHint === true`. */
  destructive: boolean;
  /** User did not switch it off. */
  enabled: boolean;
  /** User allowed this non-read-only tool to run without review. */
  autoApproved: boolean;
  /** Offered to the model this turn: every enabled tool. */
  offered: boolean;
  /**
   * Enabled, may modify data, and not auto-approved: each call waits for the
   * user's Allow / Deny in chat before it runs.
   */
  needsApproval: boolean;
}

const MAX_DESCRIPTION = 2_000;
/** Largest serialized `inputSchema` kept for one tool; bigger tools are skipped. */
export const MAX_TOOL_SCHEMA_BYTES = 32 * 1024;
/** Largest total of serialized tools cached for one server. */
export const MAX_TOOLS_CACHE_BYTES = 1024 * 1024;

function jsonBytes(value: unknown): number {
  try {
    return Buffer.byteLength(JSON.stringify(value) ?? '', 'utf8');
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * Normalises a raw `tools/list` entry (untrusted server data) into the shape
 * we store. Returns null for entries without a usable name.
 */
export function normalizeTool(raw: unknown): McpToolInfo | null {
  const obj = asRecord(raw);
  if (!obj || typeof obj.name !== 'string' || !obj.name.trim() || obj.name.length > 128) {
    return null;
  }
  // `$schema`/`$id` add nothing for the model and some providers reject them.
  const { $schema: _s, $id: _i, ...schema } = asRecord(obj.inputSchema) ?? {};
  if (jsonBytes(schema) > MAX_TOOL_SCHEMA_BYTES) return null;
  const ann = asRecord(obj.annotations);
  const bool = (v: unknown) => (typeof v === 'boolean' ? v : undefined);
  const info: McpToolInfo = {
    name: obj.name,
    inputSchema: { ...schema, type: 'object' },
  };
  if (typeof obj.title === 'string') info.title = obj.title.slice(0, 200);
  if (typeof obj.description === 'string') {
    info.description = obj.description.slice(0, MAX_DESCRIPTION);
  }
  if (ann) {
    info.annotations = {
      readOnlyHint: bool(ann.readOnlyHint),
      destructiveHint: bool(ann.destructiveHint),
      idempotentHint: bool(ann.idempotentHint),
      openWorldHint: bool(ann.openWorldHint),
      ...(typeof ann.title === 'string' ? { title: ann.title.slice(0, 200) } : {}),
    };
  }
  return info;
}

export function readToolsCache(value: unknown): McpToolInfo[] {
  if (!Array.isArray(value)) return [];
  return value.map(normalizeTool).filter((t): t is McpToolInfo => t !== null);
}

/**
 * Approval policy (see docs/mcp.md): every enabled tool is offered to the
 * model. Tools declared read-only by the server (`readOnlyHint: true`) and
 * tools the user marked "Always allow" run directly; any other tool waits for
 * the user's Allow / Deny on each call.
 */
export function toolStates(server: McpServerPolicyRow): McpToolState[] {
  const disabled = new Set(server.disabledTools);
  const approved = new Set(server.autoApprovedTools);
  return readToolsCache(server.toolsCache).map((tool) => {
    const readOnly = tool.annotations?.readOnlyHint === true;
    const enabled = !disabled.has(tool.name);
    const autoApproved = !readOnly && approved.has(tool.name);
    return {
      ...tool,
      exposedName: namespacedToolName(server.slug, tool.name),
      readOnly,
      destructive: tool.annotations?.destructiveHint === true,
      enabled,
      autoApproved,
      offered: enabled,
      needsApproval: enabled && !readOnly && !autoApproved,
    };
  });
}
