import { tool, type ToolSet } from 'ai';
import { z } from 'zod';
import type { ToolModule } from './types';

/**
 * `suggest_mode`: the agent SUGGESTS moving the request to a multi-model mode
 * (Consejo, Mezcla, or Imagine when enabled). It never switches by itself:
 * the call is only a signal. It is published live as a `tool.event`
 * (`name: 'mode.suggest'`, `data: { mode, reason }`) and, like every tool call,
 * persisted in `Message.toolCalls`, so it survives a reload. The web renders it
 * as a one-tap chip that re-runs the last request in that mode.
 *
 * Single mode only and only with a live stream (`ctx.interactive`): a
 * suggestion nobody can tap is noise.
 */

export type SuggestableMode = 'council' | 'mixin' | 'imagine';

export const MAX_SUGGEST_REASON = 140;

/** True when the Imagine mode is enabled on this deployment (`IMAGINE_ENABLED=true`). */
export function imagineEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.IMAGINE_ENABLED === 'true';
}

/** Modes the agent may suggest right now. `imagine` only when the flag is on. */
export function suggestableModes(env: NodeJS.ProcessEnv = process.env): SuggestableMode[] {
  return imagineEnabled(env) ? ['council', 'mixin', 'imagine'] : ['council', 'mixin'];
}

/**
 * `PromptContext.modeSuggestion` for a turn: set only when `suggest_mode` is
 * among the active modules, so the prompt never mentions a tool the model
 * was not given.
 */
export function modeSuggestionState(
  activeModules: readonly string[],
  env: NodeJS.ProcessEnv = process.env
): { modes: readonly string[] } | undefined {
  return activeModules.includes('suggest_mode') ? { modes: suggestableModes(env) } : undefined;
}

export const suggestModeModule: ToolModule = {
  id: 'suggest_mode',
  toolNames: ['suggest_mode'],
  modes: ['single'],
  timeoutMs: 5_000,
  isAvailable: (ctx) => ctx.interactive === true,
  guidance: {
    capability:
      '- `suggest_mode`: sugiere al usuario llevar la petición a un modo de varios modelos (un botón que él decide pulsar; nunca cambia de modo por sí solo).',
  },
  create(ctx): ToolSet {
    const modes = suggestableModes();
    const schema = z.object({
      mode: z.enum(modes as [SuggestableMode, ...SuggestableMode[]]),
      reason: z.string().trim().min(1).max(MAX_SUGGEST_REASON),
    });
    return {
      suggest_mode: tool({
        description: `Suggest that the user re-run the current request in a multi-model mode. Shows a one-tap button; it never switches the mode. Call it at most once, after your answer. Allowed modes: ${modes.join(', ')}.`,
        inputSchema: z.object({
          mode: schema.shape.mode.describe('Mode to suggest.'),
          reason: z
            .string()
            .describe(
              `Why that mode helps here, in the user's language, max ${MAX_SUGGEST_REASON} characters.`
            ),
        }),
        execute: async (input) => {
          const parsed = schema.safeParse(input);
          if (!parsed.success) {
            return {
              error: `invalid suggestion: mode must be one of ${modes.join(', ')} and reason 1-${MAX_SUGGEST_REASON} characters`,
            };
          }
          const { mode, reason } = parsed.data;
          ctx.emit({ name: 'mode.suggest', data: { mode, reason } });
          return { suggested: true, mode };
        },
      }),
    };
  },
};
