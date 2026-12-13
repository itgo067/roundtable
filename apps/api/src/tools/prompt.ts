import type { Message } from '@chat/sdk';
import type { MemoryRecord } from '../lib/memory';
import type { TodoItem } from '../lib/conversation-plan';
import type { ChatMode, ToolGuidance } from './types';

/**
 * System prompt contributor seam.
 *
 * The system prompt of a turn is a list of short, independent instruction
 * blocks (persona, date/time, tool usage guidance, recalled memory…). Each block
 * comes from a `PromptContributor`; the registry order is the order the blocks
 * reach the model. Contributors are pure and synchronous: anything that needs
 * I/O (e.g. memory recall) is resolved by the route first and handed over in
 * `PromptContext`. Single, Council and Mixin all build their system messages
 * through `buildSystemMessages`. See docs/agent-tools.md.
 */
export interface PromptContext {
  mode: ChatMode;
  now: Date;
  /** IANA timezone from the browser (validated by the contributor). */
  timezone?: string;
  /** UI language of the user, when known. */
  locale?: string;
  /** Guidance of the tool modules that are active this turn. */
  toolGuidance: readonly ToolGuidance[];
  /** Memories recalled for this turn (empty in incognito / when disabled). */
  memories: readonly MemoryRecord[];
  /**
   * Planning state. Present only when the `todo_write` tool is active this
   * turn; `items` is the conversation's current checklist (may be empty).
   */
  plan?: { items: readonly TodoItem[] };
  /**
   * Mode suggestions. Present only when the `suggest_mode` tool is active this
   * turn; `modes` are the modes it may suggest (`imagine` only when enabled).
   */
  modeSuggestion?: { modes: readonly string[] };
  /**
   * Summary of the older turns that context compaction folded away (the
   * history the model receives starts after them). See lib/context-compaction.
   */
  historySummary?: string;
}

export interface PromptContributor {
  id: string;
  /** Modes this block is added in. Omitted = every mode. */
  modes?: readonly ChatMode[];
  /** Returns the block text, or null/empty to add nothing this turn. */
  contribute(ctx: PromptContext): string | null | undefined;
}

/**
 * Renders the "internal tools" block from the active modules' guidance. Returns
 * null when no tool is active so we never advertise a capability the model was
 * not given.
 */
export function composeToolGuidance(guidance: readonly ToolGuidance[]): string | null {
  if (guidance.length === 0) return null;
  return [
    'Herramientas internas disponibles este turno (no las menciones ni las enumeres al usuario; úsalas en silencio solo cuando la tarea lo requiera):',
    ...guidance.map((g) => g.capability),
    'Reglas de uso:',
    '- Cuando la respuesta dependa de una de estas capacidades, LLAMA a la herramienta y básate en su resultado real, sin anunciar que la usas.',
    // Deduplicated: related modules may share a rule (e.g. untrusted-data framing).
    ...new Set(guidance.flatMap((g) => g.rules ?? [])),
  ].join('\n');
}

/**
 * Applies the contributors in order and returns one `system` message per
 * non-empty block. A contributor that throws is skipped: a broken optional
 * block must never take the chat down.
 */
export function buildSystemMessages(
  ctx: PromptContext,
  contributors: readonly PromptContributor[]
): Message[] {
  const out: Message[] = [];
  for (const c of contributors) {
    if (c.modes && !c.modes.includes(ctx.mode)) continue;
    let text: string | null | undefined;
    try {
      text = c.contribute(ctx);
    } catch {
      continue;
    }
    if (text && text.trim()) out.push({ role: 'system', content: text });
  }
  return out;
}
