import { VOICE_VARS, voiceIndex } from '../../lib/voices';

/**
 * The brand primitives' view of the fixed voices. The rule lives in ONE
 * place, `lib/voices.ts` (Claude 1, GPT 2, Gemini 3, Llama 4, DeepSeek 5;
 * other families cycle by name; the model decides before its provider);
 * this module only speaks in voice NUMBERS (1…5) for FirmaDeMesa / Anillo.
 */

export type Voice = 1 | 2 | 3 | 4 | 5;

/** Voice (1…5) of a model; the provider is the fallback. */
export function voiceOf(modelId?: string | null, provider?: string | null): Voice {
  return (voiceIndex({ id: modelId ?? undefined, provider: provider ?? undefined }) + 1) as Voice;
}

/** The CSS color of a voice (`--voice-N`). */
export function voiceColor(v: Voice): string {
  return VOICE_VARS[v - 1]!;
}

/** Shorthand: the CSS color of a model's voice. */
export function modelVoiceColor(modelId?: string | null, provider?: string | null): string {
  return voiceColor(voiceOf(modelId, provider));
}
