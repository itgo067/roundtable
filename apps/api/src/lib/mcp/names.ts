import { createHash } from 'node:crypto';

/** Provider limit for function names (OpenAI: 64, `^[a-zA-Z0-9_-]+$`). */
export const MAX_TOOL_NAME_LENGTH = 64;
export const MCP_TOOL_PREFIX = 'mcp__';
const MAX_SLUG_LENGTH = 24;

/**
 * Server slug used in tool names: lowercase ASCII letters, digits and single
 * underscores (never `__`, which is the namespace separator).
 */
export function slugifyServerName(name: string): string {
  const slug = name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, MAX_SLUG_LENGTH)
    .replace(/_$/, '');
  return slug || 'server';
}

/** Picks `base`, `base_2`, `base_3`… — the first not in `taken`. */
export function uniqueSlug(base: string, taken: ReadonlySet<string>): string {
  if (!taken.has(base)) return base;
  for (let i = 2; i < 1000; i++) {
    const candidate = `${base.slice(0, MAX_SLUG_LENGTH - String(i).length - 1)}_${i}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `${base.slice(0, 16)}_${Date.now().toString(36)}`;
}

/**
 * Model-facing name of an MCP tool: `mcp__<server>__<tool>`. Characters a
 * provider would reject become `_`; names over 64 chars are cut and suffixed
 * with a short hash of the original so two long names stay distinct.
 */
export function namespacedToolName(serverSlug: string, toolName: string): string {
  const safeTool = toolName.replace(/[^a-zA-Z0-9_-]/g, '_') || 'tool';
  const full = `${MCP_TOOL_PREFIX}${serverSlug}__${safeTool}`;
  if (full.length <= MAX_TOOL_NAME_LENGTH && safeTool === toolName) return full;
  const hash = createHash('sha256').update(`${serverSlug}/${toolName}`).digest('hex').slice(0, 6);
  if (full.length + 7 <= MAX_TOOL_NAME_LENGTH) return `${full}_${hash}`;
  return `${full.slice(0, MAX_TOOL_NAME_LENGTH - 7)}_${hash}`;
}
