/* ------------------------------------------------------------------ */
/*  Pure helpers + SVG icons extracted from ChatPage.                  */
/*  No React, no hooks, no side effects — testable in isolation.      */
/* ------------------------------------------------------------------ */

import type { CouncilInfo, CouncilVote } from '../types/chat';
import { voiceOf } from './voices';

export const NEW_CHAT_EVENT = 'roundtable:new-chat';

/** Time-of-day bucket; the caller maps it to a localized greeting via i18n. */
export function getGreeting(): 'morning' | 'afternoon' | 'evening' {
  const hour = new Date().getHours();
  if (hour < 12) return 'morning';
  if (hour < 18) return 'afternoon';
  return 'evening';
}

/**
 * Compose the welcome greeting text. Pure function — no hooks, no i18n
 * instance. The caller supplies the translated time-of-day prefix.
 *
 * Rules (Capability 9):
 * - `profileLoading === true` → just the prefix (no name, no decision yet).
 * - `incognito === true` → just the prefix (generic greeting in incognito).
 * - Otherwise → prefix + ", " + displayName (when displayName is non-empty).
 */
export function buildGreeting(
  prefix: string,
  displayName: string,
  profileLoading: boolean,
  incognito: boolean
): string {
  if (profileLoading || incognito) return prefix;
  return displayName ? `${prefix}, ${displayName}` : prefix;
}

/** A Council member's voice: fixed per model family (lib/voices), never by seat. */
export function getCouncilVoice(member: {
  modelId: string;
  provider: string;
  displayName?: string;
}): string {
  return voiceOf({ id: member.modelId, name: member.displayName, provider: member.provider });
}

export function getCouncilPreviewCount(
  models: Array<{ provider: string; capabilities?: string[] }>,
  connectedProviderCount: number
): number {
  const grouped = new Map<string, number>();

  for (const model of models) {
    if (model.capabilities && !model.capabilities.includes('text')) continue;
    grouped.set(model.provider, (grouped.get(model.provider) ?? 0) + 1);
  }

  const counted = Array.from(grouped.values()).reduce(
    (total, count) => total + Math.min(2, count),
    0
  );
  if (counted > 0) return counted;
  return connectedProviderCount > 0 ? connectedProviderCount * 2 : 0;
}

/** Number used by the Mixing notice before the API applies the same eight-model cap. */
export function getMixinEligibleCount(models: Array<{ capabilities?: string[] }>): number {
  return models.filter((model) => !model.capabilities || model.capabilities.includes('text'))
    .length;
}

export function mapPersistedCouncilInfo(message: {
  councilTurn?: {
    winnerModelId: string;
    tallyFor: number;
    tallyTotal: number;
    consensus: boolean;
    answer: string;
    confidence?: string | null;
    voices: Array<{
      modelId: string;
      provider: string;
      displayName: string;
      approachLabel: string;
      angle?: string | null;
      vote: string;
      targetModelId?: string | null;
      proposalText?: string | null;
      sources?: unknown;
      debateText?: string | null;
      voteReason?: string | null;
      voteImprovement?: string | null;
      confidence?: string | null;
      risk?: string | null;
      reasoning?: string | null;
    }>;
  } | null;
}): CouncilInfo | undefined {
  if (!message.councilTurn) return undefined;

  const voices = message.councilTurn.voices ?? [];

  const safeSources = (
    raw: unknown
  ): Array<{ title: string; url: string; snippet: string }> | undefined => {
    if (!Array.isArray(raw)) return undefined;
    return raw.filter(
      (item): item is { title: string; url: string; snippet: string } =>
        typeof item === 'object' &&
        item !== null &&
        typeof (item as Record<string, unknown>).title === 'string' &&
        typeof (item as Record<string, unknown>).url === 'string' &&
        typeof (item as Record<string, unknown>).snippet === 'string'
    );
  };

  const safeConfidence = (raw: unknown): CouncilVote['confidence'] => {
    if (raw === 'high' || raw === 'medium' || raw === 'low') return raw;
    return undefined;
  };

  return {
    members: voices.map((voice) => ({
      modelId: voice.modelId,
      provider: voice.provider,
      displayName: voice.displayName,
      color: getCouncilVoice(voice),
    })),
    winnerModelId: message.councilTurn.winnerModelId,
    tally: {
      for: message.councilTurn.tallyFor,
      total: message.councilTurn.tallyTotal,
    },
    consensus: message.councilTurn.consensus,
    confidence: safeConfidence(message.councilTurn.confidence),
    votes: voices.map((voice) => ({
      modelId: voice.modelId,
      provider: voice.provider,
      displayName: voice.displayName,
      approachLabel: voice.approachLabel,
      angle: voice.angle ?? undefined,
      vote: (['pending', 'for', 'changed', 'against'].includes(voice.vote)
        ? voice.vote
        : 'pending') as CouncilVote['vote'],
      // Older turns saved only whether the vote backed the winner («for»).
      targetModelId:
        voice.targetModelId ??
        (voice.vote === 'for' ? message.councilTurn?.winnerModelId : undefined) ??
        undefined,
      isWinner: voice.modelId === message.councilTurn?.winnerModelId,
      proposalText: voice.proposalText ?? undefined,
      sources: safeSources(voice.sources),
      debateText: voice.debateText ?? undefined,
      voteReason: voice.voteReason ?? undefined,
      voteImprovement: voice.voteImprovement ?? undefined,
      confidence: safeConfidence(voice.confidence),
      risk: voice.risk ?? undefined,
      reasoning: voice.reasoning ?? undefined,
    })),
    answer: message.councilTurn.answer,
    plannedRounds: 3,
    currentRound: 3,
    currentRoundKind: 'synthesis',
    status: 'done',
  };
}
