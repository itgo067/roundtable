import { useRef } from 'react';
/* ------------------------------------------------------------------ */
/*  useChatStreamHandlers — builds the SSE callback object for useSSE. */
/*  All 10 handlers (onMessage, onReasoning, onToolCall, onToolResult, */
/*  onFinish, onConversationCreated, onTitleUpdated, onError,          */
/*  onMultiStatus, onCouncilEvent) live here, mutating the shared      */
/*  state via setters passed in by the page.                           */
/* ------------------------------------------------------------------ */

import type { NavigateFunction } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type {
  ChatMessage,
  CouncilInfo,
  CouncilMember,
  CouncilVote,
  MixinMember,
  MultiInfo,
  ToolCallRecord,
} from '../types/chat';
import type { ChatStreamError, SSEOptions, ToolPreparingEvent } from './useSSE';
import { renderErrorMessage } from './renderErrorMessage';
import { markSummarizedBefore } from '../lib/context-compaction';
import { pairToolResult } from '../lib/tool-calls';
import { parseImagineState } from '../lib/imagine';
import { applyFactoryEvent, isFactoryEvent } from '../lib/imagine-factory';

/**
 * Applies `fn` to the in-flight assistant message (the last one, unless it is
 * a finalized message), creating it when the turn has not produced one yet.
 */
export function withLiveAssistant(
  prev: ChatMessage[],
  fn: (m: ChatMessage) => ChatMessage
): ChatMessage[] {
  const last = prev[prev.length - 1];
  if (last && last.role === 'assistant' && !last.id.startsWith('final-')) {
    const updated = [...prev];
    updated[updated.length - 1] = fn(last);
    return updated;
  }
  return [...prev, fn({ id: `stream-${Date.now()}`, role: 'assistant', content: '' })];
}

/**
 * One Mixing event applied to the live reply: `mixin.start` sets how many
 * models answer, `mixin.member` / `mixin.member.error` add or replace that
 * model's row (by id). Exported for tests.
 */
export function applyMixinEvent(
  m: ChatMessage,
  event: Record<string, unknown>
): Pick<ChatMessage, 'mixinMembers' | 'mixinCount'> {
  if (event.type === 'mixin.start')
    return {
      mixinCount: typeof event.modelCount === 'number' ? event.modelCount : m.mixinCount,
      mixinMembers: m.mixinMembers,
    };
  if (typeof event.modelId !== 'string') return {};
  const row: MixinMember = {
    modelId: event.modelId,
    ...(typeof event.model === 'string' ? { model: event.model } : {}),
    provider: typeof event.provider === 'string' ? event.provider : '',
    ...(typeof event.name === 'string' ? { name: event.name } : {}),
    ...(event.type === 'mixin.member.error' && typeof event.message === 'string'
      ? { error: event.message }
      : {}),
    ...(event.type === 'mixin.member' && typeof event.answer === 'string' && event.answer.trim()
      ? { answer: event.answer }
      : { failed: true }),
  };
  const rows = m.mixinMembers ?? [];
  return {
    mixinCount: m.mixinCount,
    mixinMembers: rows.some((r) => r.modelId === row.modelId)
      ? rows.map((r) => (r.modelId === row.modelId ? row : r))
      : [...rows, row],
  };
}

/**
 * A call the model is still writing (`tool.preparing`): a pending record with
 * only what is readable so far, updated in place by id. Exported for tests.
 */
export function placePreparing(
  calls: readonly ToolCallRecord[] | undefined,
  p: ToolPreparingEvent
): ToolCallRecord[] {
  const list = [...(calls ?? [])];
  const known = {
    ...(p.filename ? { filename: p.filename } : {}),
    ...(p.format ? { format: p.format } : {}),
  };
  const idx = list.findIndex((c) => c.id === p.toolCallId);
  if (idx !== -1) {
    const c = list[idx]!;
    // The real call already landed: nothing to prepare anymore.
    if (!c.preparing) return list;
    list[idx] = { ...c, args: { ...((c.args as object | undefined) ?? {}), ...known } };
    return list;
  }
  list.push({ name: p.name, id: p.toolCallId, args: known, preparing: true });
  return list;
}

/**
 * The real call replaces its preparing record (same id; without an id, the
 * oldest preparing record of that tool), keeping its place; otherwise it is
 * appended. Exported for tests.
 */
export function placeToolCall(
  calls: readonly ToolCallRecord[] | undefined,
  call: { name: string; args: unknown; id?: string }
): ToolCallRecord[] {
  const list = [...(calls ?? [])];
  const record: ToolCallRecord = {
    name: call.name,
    args: call.args,
    ...(call.id ? { id: call.id } : {}),
  };
  let idx = call.id ? list.findIndex((c) => c.preparing && c.id === call.id) : -1;
  if (idx === -1) idx = list.findIndex((c) => c.preparing && c.name === call.name);
  if (idx === -1) list.push(record);
  else list[idx] = record;
  return list;
}

interface HandlerArgs {
  setMessages: React.Dispatch<React.SetStateAction<ChatMessage[]>>;
  setConversationId: React.Dispatch<React.SetStateAction<string | null>>;
  setConversationTitleState: React.Dispatch<React.SetStateAction<string | null>>;
  setMultiInfo: React.Dispatch<React.SetStateAction<MultiInfo | null>>;
  setCouncilInfo: React.Dispatch<React.SetStateAction<CouncilInfo | null>>;
  navigate: NavigateFunction;
  routeConversationId: string | undefined;
}

export function useChatStreamHandlers({
  setMessages,
  setConversationId,
  setConversationTitleState,
  setMultiInfo,
  setCouncilInfo,
  navigate,
  routeConversationId,
}: HandlerArgs): SSEOptions {
  const { t } = useTranslation();
  const createdIdRef = useRef<string | null>(null);
  return {
    onMessage: (token, metadata) => {
      setMessages((prev) => {
        const last = prev[prev.length - 1];
        if (last && last.role === 'assistant' && !last.id.startsWith('final-')) {
          const updated = [...prev];
          updated[updated.length - 1] = {
            ...last,
            content: last.content + token,
            provider: metadata?.provider ?? last.provider,
            model: metadata?.model ?? last.model,
          };
          return updated;
        }
        return [
          ...prev,
          {
            id: `stream-${Date.now()}`,
            role: 'assistant',
            content: token,
            provider: metadata?.provider,
            model: metadata?.model,
          },
        ];
      });
    },
    onReasoning: (reasoning, metadata) => {
      setMessages((prev) => {
        const last = prev[prev.length - 1];
        if (last && last.role === 'assistant' && !last.id.startsWith('final-')) {
          const updated = [...prev];
          updated[updated.length - 1] = {
            ...last,
            reasoning: (last.reasoning ?? '') + reasoning,
            provider: metadata?.provider ?? last.provider,
            model: metadata?.model ?? last.model,
          };
          return updated;
        }
        return [
          ...prev,
          {
            id: `stream-${Date.now()}`,
            role: 'assistant',
            content: '',
            reasoning,
            provider: metadata?.provider,
            model: metadata?.model,
          },
        ];
      });
    },
    onToolCall: (call) => {
      setMessages((prev) =>
        withLiveAssistant(prev, (m) => ({ ...m, toolCalls: placeToolCall(m.toolCalls, call) }))
      );
    },
    onToolPreparing: (p) => {
      setMessages((prev) =>
        withLiveAssistant(prev, (m) => ({ ...m, toolCalls: placePreparing(m.toolCalls, p) }))
      );
    },
    onModelSelected: ({ provider, model, reason, messageId }) => {
      setMessages((prev) =>
        withLiveAssistant(prev, (m) => ({
          ...m,
          provider,
          model,
          ...(reason ? { routeReason: reason, routed: !reason.key.startsWith('forced') } : {}),
          ...(messageId ? { serverId: messageId } : {}),
        }))
      );
    },
    onToolResult: (result) => {
      setMessages((prev) => {
        const last = prev[prev.length - 1];
        if (!last || last.role !== 'assistant') return prev;
        const updated = [...prev];
        const calls = pairToolResult(last.toolCalls ?? [], result.name, result.result, result.ms);
        updated[updated.length - 1] = { ...last, toolCalls: calls };
        return updated;
      });
    },
    onReceipt: (receipt) => {
      setMessages((prev) => {
        const last = prev[prev.length - 1];
        if (!last || last.role !== 'assistant') return prev;
        const updated = [...prev];
        updated[updated.length - 1] = { ...last, receipt };
        return updated;
      });
    },
    onToolEvent: (event) => {
      // Attach the event to the most recent call of that tool (same name-based
      // pairing as tool.result). Events for a tool not yet called are dropped.
      setMessages((prev) => {
        const last = prev[prev.length - 1];
        if (!last || last.role !== 'assistant' || !last.toolCalls) return prev;
        // Module-level events (e.g. MCP approvals, tool id `mcp`) name the exact
        // tool in `data.toolName`, since the module id is not a tool name.
        const target =
          typeof (event.data as { toolName?: unknown } | undefined)?.toolName === 'string'
            ? (event.data as { toolName: string }).toolName
            : event.tool;
        const idx = last.toolCalls.map((c) => c.name).lastIndexOf(target);
        if (idx === -1) return prev;
        const calls = [...last.toolCalls];
        const call = calls[idx]!;
        calls[idx] = {
          ...call,
          events: [...(call.events ?? []), { name: event.name, data: event.data }],
        };
        const updated = [...prev];
        updated[updated.length - 1] = { ...last, toolCalls: calls };
        return updated;
      });
    },
    onAgentEvent: (event) => {
      if (event.type === 'context.compacted') {
        // Mark where the verbatim history now starts. The index counts the
        // history the client sent, which is the visible list before the
        // in-flight assistant placeholder.
        setMessages((prev) => markSummarizedBefore(prev, event.summarizedCount));
        return;
      }
      setMessages((prev) => {
        const last = prev[prev.length - 1];
        if (!last || last.role !== 'assistant') return prev;
        const updated = [...prev];
        updated[updated.length - 1] =
          event.type === 'agent.step'
            ? { ...last, agentStep: { step: event.step, maxSteps: event.maxSteps } }
            : { ...last, content: event.content };
        return updated;
      });
    },
    onFinish: (extra) => {
      // Several stream endings carry no payload ([DONE], turn.done): fall
      // back to the id the server announced at the start, so a mesa begun on
      // the home always lands on /c/:id and opens as a tab.
      const newId =
        extra && typeof extra.conversationId === 'string'
          ? extra.conversationId
          : createdIdRef.current;
      createdIdRef.current = null;
      if (newId) {
        if (!routeConversationId || routeConversationId !== newId) {
          setConversationId(newId);
          navigate(`/c/${newId}`, { replace: true });
        }
      }
      window.dispatchEvent(new CustomEvent('conversation:updated'));
    },
    onConversationCreated: (id) => {
      createdIdRef.current = id;
      setConversationId(id);
      window.dispatchEvent(new CustomEvent('conversation:updated'));
    },
    onTitleUpdated: (_id, title) => {
      setConversationTitleState(title);
      window.dispatchEvent(new CustomEvent('conversation:updated'));
    },
    onError: (err: ChatStreamError) => {
      setMessages((prev) => {
        const last = prev[prev.length - 1];
        const errMsg: ChatMessage = {
          id: `err-${Date.now()}`,
          role: 'assistant',
          content: renderErrorMessage(err, t),
          isError: true,
          ...(err.code ? { errorCode: err.code } : {}),
        };
        if (
          last &&
          last.role === 'assistant' &&
          last.content === '' &&
          last.id.startsWith('pending-')
        ) {
          const updated = [...prev];
          updated[updated.length - 1] = errMsg;
          return updated;
        }
        return [...prev, errMsg];
      });
    },
    onMultiStatus: (status) => {
      if (status.type === 'plan' && status.plan) {
        setMultiInfo({ plan: status.plan });
      } else if (status.type === 'contributors' && status.contributors) {
        setMultiInfo((prev) => ({ ...(prev ?? {}), contributors: status.contributors }));
      }
    },
    onImagineEvent: (event) => {
      // The factory: each `imagine.factory.*` event carries the whole
      // FactoryState and its revision; an older revision changes nothing.
      if (isFactoryEvent(event)) {
        setMessages((prev) =>
          withLiveAssistant(prev, (m) => {
            const next = applyFactoryEvent(m.imagineFactory, event);
            // `imagine.factory.saved` names the saved reply.
            const serverId =
              event.type === 'imagine.factory.saved' && typeof event.messageId === 'string'
                ? event.messageId
                : undefined;
            if (!next || (next === m.imagineFactory && !serverId)) return m;
            return {
              ...m,
              provider: 'imagine',
              model: 'imagine',
              imagineFactory: next,
              ...(serverId ? { serverId } : {}),
            };
          })
        );
        return;
      }
      // Imagine: every event carries the run's whole state (a re-attach or a
      // late event draws the same); `imagine.saved` names the saved reply.
      const state = parseImagineState(event.state);
      if (!state) return;
      setMessages((prev) =>
        withLiveAssistant(prev, (m) => ({
          ...m,
          provider: 'imagine',
          model: 'imagine',
          imagine: state,
          ...(event.type === 'imagine.saved' && typeof event.messageId === 'string'
            ? { serverId: event.messageId }
            : {}),
        }))
      );
    },
    onMixinEvent: (event) => {
      // The Mixing frame: how many models, then each one's own answer.
      setMessages((prev) =>
        withLiveAssistant(prev, (m) => ({
          ...m,
          provider: 'mixin',
          ...applyMixinEvent(m, event),
        }))
      );
    },
    onCouncilEvent: (event) => {
      const type = typeof event.type === 'string' ? event.type : '';

      if (type === 'council.start') {
        setCouncilInfo({
          members: (event.members as CouncilMember[]) ?? [],
          winnerModelId: '',
          tally: { for: 0, total: 0 },
          consensus: false,
          votes: [],
          answer: '',
          plannedRounds: typeof event.plannedRounds === 'number' ? event.plannedRounds : 3,
          currentRound: 1,
          currentRoundKind: 'proposals',
          status: 'running',
        });
        return;
      }

      if (type === 'round.start') {
        setCouncilInfo((prev) =>
          prev
            ? {
                ...prev,
                currentRound: event.round as number,
                currentRoundKind: event.kind as CouncilInfo['currentRoundKind'],
                status: 'running',
              }
            : prev
        );
        return;
      }

      if (type === 'voice.proposal') {
        setCouncilInfo((prev) => {
          if (!prev) return null;
          const member = prev.members.find((m) => m.modelId === event.modelId);
          const sources = Array.isArray(event.sources)
            ? event.sources.filter(
                (s): s is { title: string; url: string; snippet: string } =>
                  typeof s === 'object' &&
                  s !== null &&
                  typeof (s as Record<string, unknown>).title === 'string' &&
                  typeof (s as Record<string, unknown>).url === 'string' &&
                  typeof (s as Record<string, unknown>).snippet === 'string'
              )
            : undefined;
          const nextVote: CouncilVote = {
            modelId: event.modelId as string,
            provider: member?.provider || 'unknown',
            displayName: member?.displayName || (event.modelId as string),
            approachLabel: (event.approachLabel as string) || '',
            proposalText: typeof event.proposalText === 'string' ? event.proposalText : undefined,
            angle: typeof event.angle === 'string' ? event.angle : undefined,
            sources,
            reasoning: typeof event.reasoning === 'string' ? event.reasoning : undefined,
            tier: member?.tier,
            vote: prev.votes.find((v) => v.modelId === event.modelId)?.vote ?? 'pending',
            isWinner: false,
          };
          return {
            ...prev,
            votes: prev.votes.some((v) => v.modelId === nextVote.modelId)
              ? prev.votes.map((v) => (v.modelId === nextVote.modelId ? { ...v, ...nextVote } : v))
              : [...prev.votes, nextVote],
          };
        });
        return;
      }

      if (type === 'voice.reasoning') {
        setCouncilInfo((prev) => {
          if (!prev) return null;
          return {
            ...prev,
            votes: prev.votes.some((v) => v.modelId === event.modelId)
              ? prev.votes.map((v) =>
                  v.modelId === event.modelId
                    ? {
                        ...v,
                        reasoning:
                          typeof event.reasoning === 'string' ? event.reasoning : v.reasoning,
                      }
                    : v
                )
              : prev.votes,
          };
        });
        return;
      }

      if (type === 'voice.debate') {
        setCouncilInfo((prev) => {
          if (!prev) return null;
          const member = prev.members.find((m) => m.modelId === event.modelId);
          const existing = prev.votes.find((v) => v.modelId === event.modelId);
          const debateText = typeof event.debateText === 'string' ? event.debateText : undefined;
          const nextVote: CouncilVote = {
            modelId: event.modelId as string,
            provider: member?.provider || existing?.provider || 'unknown',
            displayName: member?.displayName || existing?.displayName || (event.modelId as string),
            approachLabel: existing?.approachLabel || '',
            proposalText: existing?.proposalText,
            debateText,
            tier: member?.tier,
            vote: existing?.vote ?? 'pending',
            isWinner: existing?.isWinner ?? false,
          };
          return {
            ...prev,
            votes: prev.votes.some((v) => v.modelId === nextVote.modelId)
              ? prev.votes.map((v) => (v.modelId === nextVote.modelId ? { ...v, ...nextVote } : v))
              : [...prev.votes, nextVote],
          };
        });
        return;
      }

      if (type === 'vote.cast') {
        setCouncilInfo((prev) => {
          if (!prev) return null;
          const member = prev.members.find((m) => m.modelId === event.modelId);
          const existing = prev.votes.find((v) => v.modelId === event.modelId);
          const confidenceValue =
            event.confidence === 'high' ||
            event.confidence === 'medium' ||
            event.confidence === 'low'
              ? event.confidence
              : undefined;
          const nextVote: CouncilVote = {
            modelId: event.modelId as string,
            provider: member?.provider || 'unknown',
            displayName: member?.displayName || (event.modelId as string),
            approachLabel: existing?.approachLabel || '',
            proposalText: existing?.proposalText,
            debateText: existing?.debateText,
            voteReason: typeof event.reason === 'string' ? event.reason : existing?.voteReason,
            voteImprovement:
              typeof event.improvement === 'string' ? event.improvement : existing?.voteImprovement,
            confidence: confidenceValue,
            risk: typeof event.risk === 'string' ? event.risk : existing?.risk,
            tier: member?.tier,
            vote: event.vote as CouncilVote['vote'],
            targetModelId:
              typeof event.targetModelId === 'string'
                ? event.targetModelId
                : existing?.targetModelId,
            isWinner: false,
          };
          return {
            ...prev,
            votes: prev.votes.some((v) => v.modelId === nextVote.modelId)
              ? prev.votes.map((v) => (v.modelId === nextVote.modelId ? { ...v, ...nextVote } : v))
              : [...prev.votes, nextVote],
          };
        });
        return;
      }

      if (type === 'council.decision') {
        setCouncilInfo((prev) => {
          if (!prev) return null;
          const confidenceValue =
            event.confidence === 'high' ||
            event.confidence === 'medium' ||
            event.confidence === 'low'
              ? event.confidence
              : undefined;
          return {
            ...prev,
            winnerModelId: event.winnerModelId as string,
            tally: event.tally as { for: number; total: number },
            consensus: event.consensus as boolean,
            confidence: confidenceValue,
            currentRound: prev.plannedRounds ?? 3,
            currentRoundKind: 'synthesis',
            votes: prev.votes.map((v) => ({
              ...v,
              vote:
                v.modelId === event.winnerModelId
                  ? 'for'
                  : v.vote === 'pending'
                    ? 'changed'
                    : v.vote,
              isWinner: v.modelId === event.winnerModelId,
            })),
          };
        });
        return;
      }

      if (type === 'council.answer.delta') {
        setCouncilInfo((prev) =>
          prev
            ? {
                ...prev,
                answer: `${prev.answer}${String(event.textDelta ?? '')}`,
                currentRound: prev.plannedRounds ?? 3,
                currentRoundKind: 'synthesis',
                status: 'running',
              }
            : prev
        );
        return;
      }

      if (type === 'council.answer.done') {
        setCouncilInfo((prev) =>
          prev
            ? {
                ...prev,
                ...(typeof event.summary === 'string' && event.summary.trim()
                  ? { summary: event.summary }
                  : {}),
                status: 'done',
                currentRound: prev.plannedRounds ?? 3,
                currentRoundKind: 'synthesis',
              }
            : prev
        );
        return;
      }

      if (type === 'turn.error') {
        setCouncilInfo((prev) => (prev ? { ...prev, status: 'error' } : prev));
        return;
      }

      if (type === 'voice.error') {
        setCouncilInfo((prev) => {
          if (!prev) return null;
          const member = prev.members.find((m) => m.modelId === event.modelId);
          if (!member) return prev;
          const fallbackRow: CouncilVote = {
            modelId: member.modelId,
            provider: member.provider,
            displayName: member.displayName,
            // One plain sentence; the raw provider error stays in the logs.
            approachLabel: t('chat.errors.councilVoiceError'),
            proposalText: undefined,
            tier: member.tier,
            vote: 'against',
            isWinner: false,
          };
          return {
            ...prev,
            votes: prev.votes.some((vote) => vote.modelId === member.modelId)
              ? prev.votes.map((vote) =>
                  vote.modelId === member.modelId ? { ...vote, ...fallbackRow } : vote
                )
              : [...prev.votes, fallbackRow],
          };
        });
      }
    },
  };
}
