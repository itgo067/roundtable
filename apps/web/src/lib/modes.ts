import { providerName } from './model-labels';
import { IMAGINE_ENABLED } from './features';

/**
 * Modes describe how the agent works, not how it replies (PRODUCT.md). All
 * share the same capabilities; they change mid-conversation freely.
 *   single  «Único»   one model talks and acts (default)
 *   mixin   «Mezcla»  several models in parallel, best of each combined
 *   council «Consejo» models propose, debate, vote and synthesize a decision
 *   imagine «Imagine» a team of agents builds a project (next phase; hidden
 *                      behind VITE_IMAGINE_ENABLED)
 */
export type ComposerMode = 'single' | 'mixin' | 'council' | 'imagine';

export const ALL_MODES: readonly ComposerMode[] = ['single', 'mixin', 'council', 'imagine'];

/** Modes the selector offers in this build. */
export function availableModes(imagineEnabled: boolean = IMAGINE_ENABLED): ComposerMode[] {
  return ALL_MODES.filter((m) => m !== 'imagine' || imagineEnabled);
}

/** True for the modes where several models take part (they cost more). */
export function isMultiModel(mode: ComposerMode): boolean {
  return mode === 'mixin' || mode === 'council';
}

/** Maps a persisted provider id (message.providerId) to the mode that produced it. */
export function modeFromProvider(provider: string | null | undefined): ComposerMode {
  if (provider === 'council' || provider === 'consensus') return 'council';
  if (provider === 'mixin') return 'mixin';
  if (provider === 'imagine') return 'imagine';
  return 'single';
}

/**
 * The mode a reply was made in. An Imagine reply is Imagine even before it is
 * saved with its provider (a factory run re-attached mid-way); a reply with
 * no provider yet is unknown (null), never «Único».
 */
export function replyMode(
  m: { provider?: string; imagine?: unknown; imagineFactory?: unknown } | undefined
): ComposerMode | null {
  if (!m) return null;
  if (m.imagineFactory || m.imagine) return 'imagine';
  return m.provider ? modeFromProvider(m.provider) : null;
}

/** The `preferences` flags the chat routes understand for each mode. */
export function modeFlags(mode: ComposerMode): {
  multiMode: boolean;
  mixinMode: boolean;
  imagineMode?: boolean;
} {
  return {
    multiMode: mode === 'council',
    mixinMode: mode === 'mixin',
    ...(mode === 'imagine' ? { imagineMode: true } : {}),
  };
}

/** Whether a suggested mode can be offered in this build. */
export function isSuggestableMode(
  mode: unknown,
  imagineEnabled: boolean = IMAGINE_ENABLED
): mode is Exclude<ComposerMode, 'single'> {
  return mode === 'council' || mode === 'mixin' || (mode === 'imagine' && imagineEnabled);
}

/** Extracts the agent's mode suggestion from an assistant turn's tool calls. */
export function findModeSuggestion(
  toolCalls: ReadonlyArray<{ name: string; args?: unknown }> | undefined,
  imagineEnabled: boolean = IMAGINE_ENABLED
): { mode: Exclude<ComposerMode, 'single'>; reason: string } | null {
  if (!toolCalls) return null;
  for (let i = toolCalls.length - 1; i >= 0; i--) {
    const call = toolCalls[i]!;
    if (call.name !== 'suggest_mode') continue;
    const args = (call.args ?? {}) as { mode?: unknown; reason?: unknown };
    if (!isSuggestableMode(args.mode, imagineEnabled)) return null;
    return { mode: args.mode, reason: typeof args.reason === 'string' ? args.reason : '' };
  }
  return null;
}

/** i18n key of a mode's user-facing name («Único», «Mezcla», «Consejo», «Imagine»). */
export function modeLabelKey(mode: ComposerMode): string {
  return `app.mode.${mode}`;
}

/**
 * User-facing name for a stored provider id. The synthetic ids the API uses
 * for multi-model turns ("mixin", "council", "consensus") are internal and
 * must never reach the UI: they become the mode's name. Real providers keep
 * their id (callers may map it to a display name).
 */
export function providerDisplayName(
  provider: string | null | undefined,
  t: (key: string) => string
): string {
  if (!provider) return '';
  const mode = modeFromProvider(provider);
  return mode === 'single' ? providerName(provider) : t(modeLabelKey(mode));
}
