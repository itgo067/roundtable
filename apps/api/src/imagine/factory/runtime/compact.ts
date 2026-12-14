/**
 * Context compaction for agent loops. Every step resends the whole history,
 * so old tool outputs (files read, command output) and the long contents an
 * agent wrote (fs_write) add up step after step: a frontend task spent its
 * 400 k tokens before starting its server (seen live). Before each step the
 * recent messages stay whole; older long tool payloads become a short note.
 * Nothing is lost: the files are in the computer, the agent can read again.
 *
 * Anthropic models are the exception: their thinking blocks are bound to the
 * exact history before them, so ANY client-side edit of an earlier message
 * makes the next request fail («Invalid signature in thinking block»). For
 * them the server clears old tool uses instead (context editing), which does
 * not count as an edit.
 */

/** Messages kept whole at the end of the history. */
export const KEEP_RECENT = 8;
/** A payload longer than this (characters) is replaced when it is old. */
export const LONG_PAYLOAD = 1_500;

const NOTE = (what: string, size: number) =>
  `[${what} anterior omitido para ahorrar contexto (${size} caracteres); vuelve a leerlo si lo necesitas]`;

type Part = { type?: string; [k: string]: unknown };
type Msg = { role?: string; content?: unknown; [k: string]: unknown };

const sizeOf = (v: unknown) => (typeof v === 'string' ? v.length : JSON.stringify(v ?? '').length);

function compactToolResult(part: Part): Part {
  const output = part.output as { type?: string; value?: unknown } | undefined;
  if (!output) return part;
  const size = sizeOf(output.value);
  if (size <= LONG_PAYLOAD) return part;
  return { ...part, output: { type: 'text', value: NOTE('resultado', size) } };
}

function compactToolCall(part: Part): Part {
  const input = part.input as Record<string, unknown> | undefined;
  if (!input || typeof input !== 'object') return part;
  let changed = false;
  const next: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input)) {
    if (typeof v === 'string' && v.length > LONG_PAYLOAD) {
      next[k] = NOTE('contenido', v.length);
      changed = true;
    } else next[k] = v;
  }
  return changed ? { ...part, input: next } : part;
}

/** The history to send for the next step (the same array when nothing is old). */
export function compactHistory<T extends Msg>(messages: readonly T[], keep = KEEP_RECENT): T[] {
  if (messages.length <= keep + 1) return messages as T[];
  const cut = messages.length - keep;
  return messages.map((m, i) => {
    // The task brief (first message) and the recent ones stay whole.
    if (i === 0 || i >= cut || !Array.isArray(m.content)) return m;
    const content = (m.content as Part[]).map((p) =>
      p?.type === 'tool-result'
        ? compactToolResult(p)
        : p?.type === 'tool-call'
          ? compactToolCall(p)
          : p
    );
    return { ...m, content } as T;
  });
}

/** Is this AI SDK model an Anthropic one? */
export function isAnthropicModel(model: { provider?: unknown }, id: string): boolean {
  return /anthropic/i.test(String(model.provider ?? '')) || /(^|[:/])anthropic[:/]/.test(id);
}

/** Server-side context editing for Anthropic agent loops. */
export const ANTHROPIC_CONTEXT_MANAGEMENT = {
  edits: [
    {
      type: 'clear_tool_uses_20250919' as const,
      trigger: { type: 'input_tokens' as const, value: 60_000 },
      keep: { type: 'tool_uses' as const, value: 6 },
      clearToolInputs: true,
    },
  ],
};

type Options = Record<string, Record<string, unknown>>;

/**
 * How a loop keeps its context small: provider options plus the client-side
 * `prepareStep` (null for Anthropic, which compacts on the server).
 */
export function contextPlan(
  model: { provider?: unknown },
  id: string,
  providerOptions: Options | undefined
): { providerOptions: Options | undefined; compactClientSide: boolean } {
  if (!isAnthropicModel(model, id)) return { providerOptions, compactClientSide: true };
  return {
    providerOptions: {
      ...(providerOptions ?? {}),
      anthropic: {
        ...(providerOptions?.anthropic ?? {}),
        contextManagement: ANTHROPIC_CONTEXT_MANAGEMENT,
        // Automatic prompt caching: each step rereads the history from cache.
        cacheControl: { type: 'ephemeral' },
      },
    },
    compactClientSide: false,
  };
}
