/**
 * Turns an MCP `tools/call` result (untrusted server data) into the compact,
 * size-capped object handed back to the model as the tool result.
 */

export interface McpToolResultForModel {
  /** Display name of the server the output came from. */
  server: string;
  tool: string;
  /** Always true: reminds the model the text below is external data. */
  untrusted: true;
  isError?: boolean;
  /** Text content (images/audio are summarised, not inlined). */
  content: string;
  /** True when `content` was cut to the configured cap. */
  truncated?: boolean;
}

function stringify(value: unknown): string {
  try {
    return JSON.stringify(value) ?? '';
  } catch {
    return String(value);
  }
}

function blockToText(block: unknown): string {
  if (!block || typeof block !== 'object') return stringify(block);
  const b = block as Record<string, unknown>;
  switch (b.type) {
    case 'text':
      return typeof b.text === 'string' ? b.text : '';
    case 'image':
    case 'audio':
      return `[${b.type} omitted${typeof b.mimeType === 'string' ? `: ${b.mimeType}` : ''}]`;
    case 'resource': {
      const r = (b.resource ?? {}) as Record<string, unknown>;
      if (typeof r.text === 'string') return r.text;
      return `[binary resource omitted${typeof r.uri === 'string' ? `: ${r.uri}` : ''}]`;
    }
    case 'resource_link':
      return `[resource link: ${typeof b.name === 'string' ? b.name : ''} ${
        typeof b.uri === 'string' ? b.uri : ''
      }]`.replace(/\s+\]/, ']');
    default:
      return stringify(b);
  }
}

export function formatMcpToolResult(
  raw: unknown,
  { server, tool, maxChars }: { server: string; tool: string; maxChars: number }
): McpToolResultForModel {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  let text: string;
  if (Array.isArray(r.content) && r.content.length > 0) {
    text = r.content.map(blockToText).filter(Boolean).join('\n\n');
  } else if (r.structuredContent !== undefined) {
    text = stringify(r.structuredContent);
  } else if ('toolResult' in r) {
    // Pre-2025 compatibility shape.
    text = stringify(r.toolResult);
  } else {
    text = '';
  }
  const out: McpToolResultForModel = { server, tool, untrusted: true, content: text };
  if (r.isError === true) out.isError = true;
  if (text.length > maxChars) {
    out.content = `${text.slice(0, maxChars)}\n[... output truncated: ${text.length - maxChars} more characters]`;
    out.truncated = true;
  }
  return out;
}
