/**
 * Voices: one identity colour per seated model or agent (DESIGN.md, the
 * refined design system's «La mesa se ve plural»). The voice is FIXED per
 * model family, never by seat order or list position: Claude 1, GPT 2,
 * Gemini 3, Llama 4, DeepSeek 5; any other family cycles by its name, so the
 * same model always has the same voice everywhere it is painted (composer
 * chips, the Mesa strip, Council and Mixing cards, usage, settings, tabs).
 * Imagine's agents have a fixed voice per role. A voice is never text, never
 * a card fill, never without its name; cobalt is never a model.
 */

export type VoiceIndex = 0 | 1 | 2 | 3 | 4;

/** CSS custom properties of the five voices (voice-1..3 are also model-1..3). */
export const VOICE_VARS = [
  'var(--voice-1)',
  'var(--voice-2)',
  'var(--voice-3)',
  'var(--voice-4)',
  'var(--voice-5)',
] as const;

/** Family → voice, checked against the model id, its name and its provider. */
const FAMILIES: ReadonlyArray<[RegExp, VoiceIndex]> = [
  [/claude|anthropic/, 0],
  [/gpt|openai|chatgpt|(^|[^a-z0-9])o[134](-|$|[^a-z0-9])/, 1],
  [/gemini|gemma|google|vertex/, 2],
  [/llama|meta/, 3],
  [/deepseek/, 4],
];

/** A model as the app knows it: any of id, display name and provider. */
export interface VoiceSubject {
  id?: string | null;
  name?: string | null;
  provider?: string | null;
}

function familyOf(text: string): VoiceIndex | null {
  const low = text.toLowerCase();
  for (const [re, i] of FAMILIES) if (re.test(low)) return i;
  return null;
}

/**
 * The family token of an unknown model: its id without the provider prefix,
 * up to the first separator or digit («mistral-large-latest» → «mistral»),
 * so every model of one family shares a voice.
 */
function familyToken(text: string): string {
  const low = text.toLowerCase().trim();
  const cut = Math.max(low.lastIndexOf('/'), low.lastIndexOf(':'));
  const bare = cut >= 0 ? low.slice(cut + 1) : low;
  return bare.split(/[-_.\s\d]/)[0] || bare;
}

/** Stable small hash of a family (the same family always lands on the same voice). */
function cycle(text: string): VoiceIndex {
  const name = familyToken(text);
  if (!name) return 0;
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  return (hash % 5) as VoiceIndex;
}

/**
 * The fixed voice (0-based) of a model. The model's own id or name decides
 * first (a Llama served by Groq is still Llama), then its provider; an
 * unknown family cycles by its name.
 */
export function voiceIndex(model: VoiceSubject | string): VoiceIndex {
  const raw: VoiceSubject = typeof model === 'string' ? { name: model } : model;
  // A seat id («gpt-4o#2», a model seated again) has its model's voice.
  const m: VoiceSubject = raw.id ? { ...raw, id: raw.id.replace(/#\d+$/, '') } : raw;
  const own = familyOf(`${m.id ?? ''} ${m.name ?? ''}`);
  if (own !== null) return own;
  const byProvider = m.provider ? familyOf(m.provider) : null;
  if (byProvider !== null) return byProvider;
  return cycle(m.id || m.name || m.provider || '');
}

/** The CSS colour of a model's voice («var(--voice-1)»…). */
export function voiceOf(model: VoiceSubject | string): string {
  return VOICE_VARS[voiceIndex(model)];
}

/** Imagine's five agents, each with its fixed voice. */
export const IMAGINE_ROLES = ['plan', 'design', 'build', 'review', 'publish'] as const;
export type ImagineRole = (typeof IMAGINE_ROLES)[number];
const ROLE_VOICE: Record<ImagineRole, VoiceIndex> = {
  plan: 0,
  design: 3,
  build: 1,
  review: 2,
  publish: 4,
};

/** Voice of an Imagine agent by role: Planifica 1, Diseña 4, Construye 2, Revisa 3, Publica 5. */
export function roleVoice(role: ImagineRole): string {
  return VOICE_VARS[ROLE_VOICE[role]];
}

/** The team's voices in seating order (Planifica, Diseña, Construye, Revisa, Publica). */
export const IMAGINE_TEAM_VOICES: readonly string[] = IMAGINE_ROLES.map(roleVoice);

/**
 * A short family name for compact labels («Claude · GPT · Gemini»): the
 * family when the model belongs to a known one, else its display name.
 */
export function familyName(model: VoiceSubject): string {
  const text = `${model.id ?? ''} ${model.name ?? ''}`.toLowerCase();
  if (/claude/.test(text)) return 'Claude';
  if (/gpt|chatgpt|(^|[^a-z0-9])o[134](-|$|[^a-z0-9])/.test(text)) return 'GPT';
  if (/gemini/.test(text)) return 'Gemini';
  if (/gemma/.test(text)) return 'Gemma';
  if (/llama/.test(text)) return 'Llama';
  if (/deepseek/.test(text)) return 'DeepSeek';
  return model.name || model.id || '';
}
