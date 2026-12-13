/* ------------------------------------------------------------------ */
/*  useConversationLoader — fetches /conversations/:id when the route  */
/*  param changes. Handles abort on unmount, resumes background         */
/*  streams, and resets state when navigating to a fresh chat ("/").   */
/* ------------------------------------------------------------------ */

import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { storage } from '../lib/storage';
import { apiGet } from '../lib/api-client';
import { mapPersistedCouncilInfo } from '../lib/chat-page-helpers';
import { markSummarizedBefore } from '../lib/context-compaction';
import { legacyReceipt } from '../lib/receipt';
import { parseReceipt } from './useSSE';
import { parseImagineState } from '../lib/imagine';
import { parseFactoryState } from '../lib/imagine-factory';
import type { ChatMessage, CouncilInfo, MixinMember, MultiInfo } from '../types/chat';
import type { Attachment } from '@chat/sdk';

interface LoaderArgs {
  routeConversationId: string | undefined;
  setConversationId: React.Dispatch<React.SetStateAction<string | null>>;
  setConversationTitleState: React.Dispatch<React.SetStateAction<string | null>>;
  setMessages: React.Dispatch<React.SetStateAction<ChatMessage[]>>;
  setMultiInfo: React.Dispatch<React.SetStateAction<MultiInfo | null>>;
  setCouncilInfo: React.Dispatch<React.SetStateAction<CouncilInfo | null>>;
  setError: React.Dispatch<React.SetStateAction<string | null>>;
  setLoadingConversation: React.Dispatch<React.SetStateAction<boolean>>;
  resumeStream: (id: string) => void;
  /**
   * Holds the persisted in-progress turn dropped for a resume, so it can be
   * restored if the generation already finished (stream.inactive).
   */
  droppedTurnRef?: { current: ChatMessage | null };
  stopStream: () => void;
  /** Bumped by «Reintentar» when the mesa could not be loaded. */
  reloadKey?: number;
}

interface PersistedMessage {
  id: string;
  role: string;
  content: string;
  providerId: string;
  modelId: string;
  attachments?: Attachment[] | null;
  reasoning?: string | null;
  toolCalls?: Array<{ name: string; args?: unknown; result?: unknown }> | null;
  councilTurn?: Parameters<typeof mapPersistedCouncilInfo>[0]['councilTurn'];
  /** Mixing: each model's own answer (null on older replies). */
  mixinMembers?: MixinMember[] | null;
  feedback?: 'up' | 'down' | null;
  /** Auto's task type when Auto picked the model (null: the user did). */
  routedTask?: string | null;
  /** The run's receipt (null on replies saved before it). */
  receipt?: unknown;
  /** Imagine: the run's saved state (null elsewhere). */
  imagine?: unknown;
  inputTokens?: number | null;
  outputTokens?: number | null;
  latencyMs?: number | null;
}

interface PersistedConversation {
  title?: string;
  isStreaming?: boolean;
  messages: PersistedMessage[];
  /** Latest context compaction: how many leading messages were summarized. */
  contextCompaction?: { summarizedCount: number } | null;
}

export function useConversationLoader({
  routeConversationId,
  setConversationId,
  setConversationTitleState,
  setMessages,
  setMultiInfo,
  setCouncilInfo,
  setError,
  setLoadingConversation,
  resumeStream,
  stopStream,
  droppedTurnRef,
  reloadKey = 0,
}: LoaderArgs): void {
  const { t } = useTranslation();
  useEffect(() => {
    const id = routeConversationId ?? null;
    if (id === null) {
      setConversationId(null);
      setConversationTitleState(null);
      setMessages([]);
      setMultiInfo(null);
      setCouncilInfo(null);
      setError(null);
      setLoadingConversation(false);
      return;
    }

    const token = storage.get('token');
    if (!token) return;

    let aborted = false;
    setLoadingConversation(true);
    setError(null);
    apiGet<PersistedConversation>(`/conversations/${id}`)
      .then((data) => {
        if (aborted) return;
        if (data.messages) {
          const hydratedMessages: ChatMessage[] = data.messages.map((m) => ({
            id: m.id,
            role: m.role as 'user' | 'assistant' | 'system',
            content: m.content,
            provider: m.providerId,
            model: m.modelId,
            attachments: m.attachments ?? undefined,
            reasoning: m.reasoning ?? undefined,
            toolCalls: m.toolCalls ?? undefined,
            councilInfo: mapPersistedCouncilInfo({ councilTurn: m.councilTurn ?? null }),
            mixinMembers: Array.isArray(m.mixinMembers) ? m.mixinMembers : undefined,
            ...(m.feedback ? { feedback: m.feedback } : {}),
            // Whether Auto picked this reply's model («Auto · X»), per reply.
            ...(m.role === 'assistant' && m.routedTask !== undefined
              ? { routed: Boolean(m.routedTask) }
              : {}),
            // The run's receipt; older replies get one from their own tokens.
            receipt: parseReceipt(m.receipt) ?? legacyReceipt(m),
            ...(m.imagine ? { imagine: parseImagineState(m.imagine) ?? undefined } : {}),
            // The factory's run is saved on the same field (its own shape).
            ...(m.imagine ? { imagineFactory: parseFactoryState(m.imagine) ?? undefined } : {}),
          }));

          // If a generation is still running in the background (the user left
          // mid-stream and came back), drop the in-progress assistant message so
          // the re-attached live replay rebuilds it from scratch instead of
          // appending onto a persisted partial (which would duplicate). (P.1)
          const resuming = data.isStreaming === true;
          const visibleMessages =
            resuming && hydratedMessages[hydratedMessages.length - 1]?.role === 'assistant'
              ? hydratedMessages.slice(0, -1)
              : hydratedMessages;

          setMessages(
            markSummarizedBefore(visibleMessages, data.contextCompaction?.summarizedCount ?? 0)
          );
          setConversationId(id);
          setConversationTitleState(data.title ?? null);
          setMultiInfo(null);
          setCouncilInfo(
            resuming
              ? null
              : ([...hydratedMessages].reverse().find((message) => message.councilInfo)
                  ?.councilInfo ?? null)
          );

          if (droppedTurnRef) {
            droppedTurnRef.current =
              visibleMessages.length < hydratedMessages.length
                ? hydratedMessages[hydratedMessages.length - 1]!
                : null;
          }
          if (resuming) {
            // Re-attach to the live stream. If the backend has since finished,
            // it replies stream.inactive and the hook exits quietly.
            resumeStream(id);
          }
        }
      })
      .catch((err) => {
        if (aborted) return;
        const status = (err as { status?: number } | null)?.status;
        // Always words a person can act on: the raw message («HTTP 500»,
        // «Failed to fetch») is never shown.
        setError(
          status === 404 ? t('chat.errors.mesaGone') : t('chat.errors.loadConversationFailed')
        );
        setMessages([]);
      })
      .finally(() => {
        if (!aborted) setLoadingConversation(false);
      });

    return () => {
      aborted = true;
      // Abort any in-flight SSE stream so it doesn't keep writing into the
      // outgoing message state after we've moved on to a different conversation.
      // The App.tsx `key={conversationId}` already remounts the whole ChatPage
      // (which triggers the useSSE cleanup that aborts the AbortController);
      // this is belt-and-suspenders: it keeps the behavior correct even if the
      // `key` is removed in a future refactor. (Regression fixed 2026-06-11.)
      stopStream();
    };
    // resumeStream is stable enough for our purposes; re-running this loader on
    // every render would refetch the conversation in a loop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeConversationId, reloadKey]);
}
