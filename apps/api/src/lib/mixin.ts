import type { Message, ModelCapability } from '@chat/sdk';

/** Mixin fans out to every eligible active model, but never beyond this cost and latency guardrail. */
export const MAX_MIXIN_MODELS = 8;

const MAX_SYNTHESIS_SOURCE_CHARS = 8_000;

/**
 * Keep model selection deterministic so the same active catalogue produces the
 * same capped Mixin group. More capable, larger-context models lead the group
 * and are therefore preferred for the final synthesis too.
 */
export function rankMixinModels(models: ModelCapability[]): ModelCapability[] {
  return [...models].sort(
    (a, b) =>
      b.features.length - a.features.length ||
      (b.contextWindow ?? 0) - (a.contextWindow ?? 0) ||
      a.provider.localeCompare(b.provider) ||
      a.modelId.localeCompare(b.modelId)
  );
}

/**
 * The Mixin group. With `seated` (the models the user sat at the mesa, as
 * "provider:modelId"), only those that are still eligible take part, in the
 * user's order; the same model may sit several times (each seat answers as
 * its own instance; seat ids in lib/seats.ts). When none of them is eligible
 * (a provider disconnected since), the automatic group, ranked from
 * `autoPool` (default: `models`), is used instead so the request still runs.
 */
export function selectMixinModels(
  models: ModelCapability[],
  seated?: readonly string[] | null,
  autoPool: ModelCapability[] = models
): ModelCapability[] {
  if (seated && seated.length > 0) {
    const byKey = new Map(models.map((m) => [`${m.provider}:${m.modelId}`, m]));
    const picked = seated
      .map((key) => byKey.get(key))
      .filter((m): m is ModelCapability => Boolean(m));
    if (picked.length > 0) return picked.slice(0, MAX_MIXIN_MODELS);
  }
  return rankMixinModels(autoPool).slice(0, MAX_MIXIN_MODELS);
}

/**
 * Reads the seats a mesa sent (`preferences.mixinModelIds`, or
 * `preferences.councilModelIds` for the Council): a list of
 * "provider:modelId", or null.
 */
export function seatedMixinModels(
  preferences: Record<string, unknown>,
  key: 'mixinModelIds' | 'councilModelIds' | 'imagineModelIds' = 'mixinModelIds'
): string[] | null {
  const raw = preferences[key];
  if (!Array.isArray(raw)) return null;
  const ids = raw.filter((x): x is string => typeof x === 'string' && x.includes(':'));
  return ids.length > 0 ? ids : null;
}

/**
 * Builds the message variant for text-only Mixin members: image attachments are
 * removed (some providers throw on image parts they can't consume) and any
 * message that carried an image gets a notice so the model doesn't claim "no
 * image attached". Vision-capable members keep the original messages instead.
 *
 * Returns the input untouched when there are no images, so callers can share a
 * single array across all members in the common case.
 */
export function stripImagesForTextOnly(messages: Message[], imageCount: number): Message[] {
  if (imageCount <= 0) return messages;
  return messages.map((message) => {
    if (!message.attachments?.length) return message;
    const hadImage = message.attachments.some((att) => att.type === 'image');
    const kept = message.attachments.filter((att) => att.type !== 'image');
    const notice = hadImage
      ? `\n\n[Nota: el usuario adjuntó ${imageCount} ${
          imageCount === 1 ? 'imagen' : 'imágenes'
        } que tú no puedes ver. Otros modelos con visión las analizarán; no afirmes que no se adjuntó imagen.]`
      : '';
    return {
      ...message,
      content: message.content + notice,
      attachments: kept.length ? kept : undefined,
    };
  });
}

/**
 * Synthesis is deliberately a separate final pass, not a Council vote. It
 * combines independent answers while preventing runaway prompt growth from a
 * verbose individual provider.
 */
export function buildMixinSynthesisPrompt(
  responses: Array<{ provider: string; modelId: string; content: string }>
): string {
  const contributions = responses
    .map(
      ({ provider, modelId, content }) =>
        `Fuente interna (${provider}/${modelId}):\n${content.slice(0, MAX_SYNTHESIS_SOURCE_CHARS)}`
    )
    .join('\n\n');

  return [
    'Redacta una única respuesta final clara, correcta y accionable a la solicitud del usuario.',
    'Integra los aportes independientes, corrige contradicciones y conserva los detalles útiles.',
    'No menciones modelos, fuentes internas ni el proceso de síntesis.',
    '',
    contributions,
  ].join('\n');
}

/** Longest member answer kept for the Mixing frame (the UI shows ~2 lines,
 *  the rest behind «Ver más»). */
export const MAX_MEMBER_ANSWER_CHARS = 4000;

/** One seat's own answer in a Mixing turn, as the frame shows it and as it
 *  is persisted (`Message.mixinMembers`). `modelId` is the SEAT id (the model
 *  id for a model's first seat, «modelId#n» after; lib/seats.ts), `model` the
 *  real model (older messages have none: their seat id is the model id). */
export interface MixinMember {
  modelId: string;
  model?: string;
  provider: string;
  /** Catalogue display name when known (the UI prettifies the id otherwise). */
  name?: string;
  answer?: string;
  failed?: boolean;
}

export function mixinMember(
  model: Pick<ModelCapability, 'modelId' | 'provider' | 'name'>,
  answer: string | null,
  seatId: string = model.modelId
): MixinMember {
  const base = {
    modelId: seatId,
    ...(seatId !== model.modelId ? { model: model.modelId } : {}),
    provider: model.provider,
    ...(model.name ? { name: model.name } : {}),
  };
  const text = (answer ?? '').trim();
  return !text
    ? { ...base, failed: true }
    : { ...base, answer: text.slice(0, MAX_MEMBER_ANSWER_CHARS) };
}
