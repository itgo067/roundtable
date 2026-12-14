/**
 * Strip model-emitted fake tool payloads that some providers dump into the
 * assistant text instead of invoking the native tool API: ```json fences or
 * bare JSON blobs holding tool arguments, and raw `<tool_call>` markup.
 *
 * Roundtable is a general-purpose chat where users DO ask for JSON, so unlike
 * the original a fence is only removed when its object looks like a tool call
 * (a `{ name|tool|function, arguments|args|parameters|input }` envelope, or an
 * object made only of tool-argument keys). A plain JSON example survives.
 */

/** Keys we have seen leaked as tool arguments (ours + common calendar/task tools). */
const TOOL_ARG_KEYS = new Set(
  [
    // Roundtable tools
    'query',
    'max_results',
    'code',
    'todos',
    // Calendar / task style tools (leaks observed in practice)
    'dateFrom',
    'dateTo',
    'timeMinIso',
    'timeMaxIso',
    'dueAtIso',
    'remindAtIso',
    'needs_google',
  ].map((k) => k.toLowerCase())
);

const ENVELOPE_NAME_KEYS = ['name', 'tool', 'tool_name', 'function', 'recipient_name'];
const ENVELOPE_ARG_KEYS = ['arguments', 'args', 'parameters', 'input', 'tool_input'];

function tryParseObject(chunk: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(chunk);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/**
 * True when `chunk` is a JSON object shaped like a tool invocation. Exported
 * for tests. Unparseable text falls back to a key-pattern heuristic so a
 * slightly malformed leak is still caught.
 */
export function looksLikeToolPayload(chunk: string, toolNames: readonly string[] = []): boolean {
  const s = chunk.trim();
  if (!s.startsWith('{')) return false;
  const obj = tryParseObject(s);
  if (!obj) {
    return /"(arguments|tool_calls|tool_input)"\s*:/i.test(s);
  }
  if ('tool_calls' in obj) return true;
  const keys = Object.keys(obj);
  if (keys.length === 0) return false;
  const hasName = ENVELOPE_NAME_KEYS.some((k) => typeof obj[k] === 'string');
  const hasArgs = ENVELOPE_ARG_KEYS.some((k) => k in obj);
  if (hasName && hasArgs) return true;
  if (hasName && toolNames.some((n) => ENVELOPE_NAME_KEYS.some((k) => obj[k] === n))) return true;
  return keys.every((k) => TOOL_ARG_KEYS.has(k.toLowerCase()));
}

export interface StripOptions {
  /** Tool names active this turn; an envelope naming one of them is a leak. */
  toolNames?: readonly string[];
}

export function stripLeakedToolPayloads(raw: string, options: StripOptions = {}): string {
  if (!raw) return raw;
  const toolNames = options.toolNames ?? [];
  let text = raw;
  let changed = false;

  // Raw tool-call markup some open models print (Qwen/DeepSeek/Hermes styles).
  const markup =
    /<\s*(tool_call|tool_calls|function_call)\s*>[\s\S]*?<\s*\/\s*\1\s*>|<\|tool_calls?_begin\|>[\s\S]*?<\|tool_calls?_end\|>/gi;
  text = text.replace(markup, () => {
    changed = true;
    return '';
  });

  // Fenced blocks whose object looks like tool args / an invocation.
  text = text.replace(/```(?:json)?\s*(\{[\s\S]*?\})\s*```/gi, (match, body: string) => {
    if (!looksLikeToolPayload(body, toolNames)) return match;
    changed = true;
    return '';
  });

  // Bare JSON object as the whole message.
  const trimmed = text.trim();
  if (/^\{[\s\S]*\}$/.test(trimmed) && looksLikeToolPayload(trimmed, toolNames)) {
    return '';
  }

  // Trailing bare object after prose (common: "Voy a revisar…\n{...}").
  text = text.replace(/\n\s*(\{[^\n][\s\S]*\})\s*$/, (match, body: string) => {
    if (!looksLikeToolPayload(body, toolNames)) return match;
    changed = true;
    return '';
  });

  if (!changed) return raw;
  return text.replace(/\n{3,}/g, '\n\n').trim();
}
