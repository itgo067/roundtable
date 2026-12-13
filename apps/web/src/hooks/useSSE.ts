import { useState, useEffect, useRef } from 'react';
import { apiStream } from '../lib/api-client';
import type { RouteReason, RunReceipt } from '../types/chat';
import { isImagineEvent } from '../lib/imagine';

export type StartStreamFn = (
  token: string,
  messages: Array<{ role: string; content: string }>,
  preferences?: Record<string, unknown>,
  conversationId?: string,
  files?: File[]
) => void;

/** Error payload shape received from the backend SSE error envelope. The
 *  backend tags terminal errors with `errorKind` so the frontend can pick
 *  the right i18n key; `provider` is the display name of the last candidate
 *  the loop tried (e.g. "Google"); `attemptsTried` distinguishes
 *  multi-provider exhaustion (>= 2) from a single-provider quota (=== 1). */
export interface SSEErrorKind {
  kind?: 'quota' | 'rate-limit' | 'not-found' | 'other';
  provider?: string;
  attemptsTried?: number;
  /** The server's error code (e.g. `IMAGINE_NO_COMPUTER`). */
  code?: string;
}

export type ChatStreamError = Error & SSEErrorKind;

/** A receipt as the server sends it (`run.receipt`), or null when it is not one. */
export function parseReceipt(raw: unknown): RunReceipt | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  if (!Array.isArray(r.models)) return null;
  const models = r.models.flatMap((m) => {
    if (!m || typeof m !== 'object') return [];
    const x = m as Record<string, unknown>;
    if (typeof x.provider !== 'string' || typeof x.modelId !== 'string') return [];
    return [
      {
        provider: x.provider,
        modelId: x.modelId,
        inputTokens: num(x.inputTokens),
        outputTokens: num(x.outputTokens),
        costUsd: typeof x.costUsd === 'number' ? x.costUsd : null,
        ...(x.local === true ? { local: true } : {}),
        ...(typeof x.seatId === 'string' ? { seatId: x.seatId } : {}),
        ...(typeof x.angle === 'string' ? { angle: x.angle } : {}),
      },
    ];
  });
  return {
    models,
    inputTokens: num(r.inputTokens),
    outputTokens: num(r.outputTokens),
    costUsd: typeof r.costUsd === 'number' ? r.costUsd : null,
    durationMs: num(r.durationMs),
  };
}

export interface SSEOptions {
  onMessage: (token: string, metadata?: { provider?: string; model?: string }) => void;
  /** Fired for reasoning/thinking deltas (empty-token chunks with a reasoning field). */
  onReasoning?: (reasoning: string, metadata?: { provider?: string; model?: string }) => void;
  onFinish: (extra?: Record<string, unknown>) => void;
  onError: (error: ChatStreamError) => void;
  onMultiStatus?: (status: {
    type: 'started' | 'plan' | 'contributors';
    plan?: string[];
    contributors?: Array<{ task: string; provider: string; model: string }>;
  }) => void;
  onCouncilEvent?: (event: Record<string, unknown>) => void;
  /** Mixing progress: `mixin.start` (how many models), `mixin.member` (one
   *  model's own answer), `mixin.member.error`. */
  onMixinEvent?: (event: Record<string, unknown>) => void;
  /** Imagine: every `imagine.*` event (each carries the run's whole state). */
  onImagineEvent?: (event: Record<string, unknown>) => void;
  /** Fired as soon as the backend persists the conversation (before the answer). */
  onConversationCreated?: (conversationId: string) => void;
  /** Fired when the backend generates a readable title for the conversation. */
  onTitleUpdated?: (conversationId: string, title: string) => void;
  /** Fired when the model invokes a tool (e.g. web_search). The UI uses this
   *  to render the "searched the web" chip on the assistant message. */
  onToolCall?: (call: { name: string; args: unknown; id?: string }) => void;
  /** Fired while the model is still writing a tool call's arguments
   *  (`tool.preparing`): its id, name and, once readable, filename/format. */
  onToolPreparing?: (call: ToolPreparingEvent) => void;
  /** Fired as soon as the server resolved who answers (`model.selected`),
   *  before the first token; again after a silent fallback swap. */
  onModelSelected?: (meta: {
    provider: string;
    model: string;
    /** Why Auto picked it (tooltip on the Auto chip). */
    reason?: RouteReason;
    /** Persisted assistant message id (thumbs up/down target). */
    messageId?: string;
  }) => void;
  /** Fired when a tool's execute function returns a result. Pairs with the
   *  most recent onToolCall by tool name (the AI SDK doesn't echo the
   *  toolCallId back in the SSE event today). */
  onToolResult?: (result: { name: string; result: unknown; ms?: number }) => void;
  /** The run's receipt (`run.receipt`): models, tokens, estimated cost, time. */
  onReceipt?: (receipt: RunReceipt) => void;
  /** Fired when a running tool pushes a custom event (`tool.event`). `tool`
   *  is the tool module id, which equals the tool name for built-in tools. */
  onToolEvent?: (event: { tool: string; name: string; data?: unknown }) => void;
  /** Agent-core stream events: tool-loop step progress, context compaction
   *  marker, and the cleaned final text (fake tool payloads stripped). */
  onAgentEvent?: (event: AgentStreamEvent) => void;
  /** Re-attach found no live generation (it finished while the user was away). */
  onInactive?: () => void;
  /**
   * Asks the server whether the conversation still has a live generation.
   * Used as a watchdog on a re-attached stream that goes silent: when the
   * answer is no, the stream settles (Stop and spinners go away).
   */
  probeActive?: (conversationId: string) => Promise<boolean>;
  /** Silence before a live stream is probed (ms). Defaults to LIVE_SILENCE_MS. */
  liveSilenceMs?: number;
}

/** A re-attached stream silent for this long is probed (and settled if dead). */
export const RESUME_PROBE_MS = 10_000;
/** A live stream silent this long is probed; without a conversation, settled. */
export const LIVE_SILENCE_MS = 45_000;

export interface ToolPreparingEvent {
  toolCallId: string;
  name: string;
  filename?: string;
  format?: string;
}

/** Parses a `tool.preparing` payload; null when it is not one. Exported for tests. */
export function parseToolPreparing(json: Record<string, unknown>): ToolPreparingEvent | null {
  if (
    json.type !== 'tool.preparing' ||
    typeof json.toolCallId !== 'string' ||
    typeof json.name !== 'string'
  )
    return null;
  return {
    toolCallId: json.toolCallId,
    name: json.name,
    ...(typeof json.filename === 'string' ? { filename: json.filename } : {}),
    ...(typeof json.format === 'string' ? { format: json.format } : {}),
  };
}

export type AgentStreamEvent =
  | { type: 'agent.step'; step: number; maxSteps: number }
  | { type: 'context.compacted'; summarizedCount: number }
  | { type: 'assistant.content'; content: string };

/** Parses an agent-core SSE payload; null when it is not one. Exported for tests. */
export function parseAgentEvent(json: Record<string, unknown>): AgentStreamEvent | null {
  if (
    json.type === 'agent.step' &&
    typeof json.step === 'number' &&
    typeof json.maxSteps === 'number'
  ) {
    return { type: 'agent.step', step: json.step, maxSteps: json.maxSteps };
  }
  if (json.type === 'context.compacted' && typeof json.summarizedCount === 'number') {
    return { type: 'context.compacted', summarizedCount: json.summarizedCount };
  }
  if (json.type === 'assistant.content' && typeof json.content === 'string') {
    return { type: 'assistant.content', content: json.content };
  }
  return null;
}

export function useSSE({
  onMessage,
  onReasoning,
  onFinish,
  onError,
  onMultiStatus,
  onCouncilEvent,
  onMixinEvent,
  onImagineEvent,
  onConversationCreated,
  onInactive,
  probeActive,
  liveSilenceMs = LIVE_SILENCE_MS,
  onTitleUpdated,
  onToolCall,
  onToolResult,
  onReceipt,
  onToolEvent,
  onAgentEvent,
  onToolPreparing,
  onModelSelected,
}: SSEOptions) {
  const [streaming, setStreaming] = useState(false);
  const [abortController, setAbortController] = useState<AbortController | null>(null);
  // Last time any event arrived (the resume watchdog reads it).
  const lastEventAt = useRef(0);
  // The conversation of the live stream (set by conversation.created).
  const liveConversationId = useRef<string | null>(null);

  /**
   * Watchdog shared by live and re-attached streams: when nothing arrives
   * for `silenceMs`, ask the server whether the generation is still running;
   * when it is not (or there is no conversation to ask about and the silence
   * doubled), settle: Stop, rings and spinners go away.
   */
  const watch = (ctrl: AbortController, getId: () => string | null, silenceMs: number) => {
    let probing = false;
    lastEventAt.current = Date.now();
    const settle = () => {
      ctrl.abort();
      setStreaming(false);
      onInactive?.();
    };
    return window.setInterval(
      () => {
        if (probing || ctrl.signal.aborted) return;
        const silent = Date.now() - lastEventAt.current;
        if (silent < silenceMs) return;
        const id = getId();
        if (!id || !probeActive) {
          if (silent >= silenceMs * 2) settle();
          return;
        }
        probing = true;
        probeActive(id)
          .then((active) => {
            if (!active && !ctrl.signal.aborted) settle();
          })
          .catch(() => {})
          .finally(() => {
            probing = false;
            lastEventAt.current = Date.now();
          });
      },
      Math.min(2_000, Math.max(10, silenceMs / 4))
    );
  };

  // Shared SSE reader: parses the event stream from a Response and routes each
  // event through the callbacks. Used by both a fresh POST stream and a GET
  // re-attach to a background generation (P.1), so the event handling lives in
  // exactly one place.
  const consume = async (res: Response) => {
    const reader = res.body?.getReader();
    if (!reader) throw new Error('No stream reader');

    const decoder = new TextDecoder();
    let buffer = '';

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        lastEventAt.current = Date.now();
        buffer += decoder.decode(value, { stream: true });

        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith('data: ')) continue;
          const payload = trimmed.slice(6);
          if (payload === '[DONE]') {
            onFinish();
            setStreaming(false);
            return;
          }
          try {
            const json = JSON.parse(payload);

            // Re-attach probe: there is no live generation for this conversation.
            // Not an error — the caller just falls back to the persisted messages.
            if (json.type === 'stream.inactive') {
              setStreaming(false);
              onInactive?.();
              return;
            }

            // Early persistence signal — the conversation + user message are
            // already saved; surface it so the sidebar can refresh.
            if (json.type === 'conversation.created' && typeof json.conversationId === 'string') {
              liveConversationId.current = json.conversationId;
              onConversationCreated?.(json.conversationId);
              continue;
            }

            if (
              json.type === 'title.updated' &&
              typeof json.conversationId === 'string' &&
              typeof json.title === 'string'
            ) {
              onTitleUpdated?.(json.conversationId, json.title);
              continue;
            }

            // Tool calling: the model invoked a tool (e.g. web_search). The
            // AI SDK doesn't echo the toolCallId back in the SSE event today
            // (only the tool name + args/result), so the consumer pairs
            // tool.call with the most recent matching tool.result by name.
            if (json.type === 'tool.call' && typeof json.name === 'string') {
              onToolCall?.({
                name: json.name,
                args: json.args,
                ...(typeof json.toolCallId === 'string' ? { id: json.toolCallId } : {}),
              });
              continue;
            }
            const preparing = parseToolPreparing(json);
            if (preparing) {
              onToolPreparing?.(preparing);
              continue;
            }
            if (
              json.type === 'model.selected' &&
              typeof json.model === 'string' &&
              typeof json.provider === 'string'
            ) {
              onModelSelected?.({
                provider: json.provider,
                model: json.model,
                ...(json.reason && typeof json.reason.key === 'string'
                  ? { reason: json.reason as RouteReason }
                  : {}),
                ...(typeof json.messageId === 'string' ? { messageId: json.messageId } : {}),
              });
              continue;
            }
            if (json.type === 'tool.result' && typeof json.name === 'string') {
              onToolResult?.({
                name: json.name,
                result: json.result,
                ...(typeof json.ms === 'number' ? { ms: json.ms } : {}),
              });
              continue;
            }
            if (
              json.type === 'tool.event' &&
              typeof json.tool === 'string' &&
              typeof json.name === 'string'
            ) {
              onToolEvent?.({ tool: json.tool, name: json.name, data: json.data });
              continue;
            }
            if (json.type === 'run.receipt') {
              const receipt = parseReceipt(json.receipt);
              if (receipt) onReceipt?.(receipt);
              continue;
            }
            const agentEvent = parseAgentEvent(json);
            if (agentEvent) {
              onAgentEvent?.(agentEvent);
              continue;
            }

            const councilEventTypes = new Set([
              'turn.start',
              'turn.done',
              'turn.error',
              'council.start',
              'round.start',
              'round.end',
              'voice.delta',
              'voice.proposal',
              'voice.reasoning',
              'voice.debate',
              'voice.error',
              'vote.cast',
              'council.decision',
              'council.answer.delta',
              'council.answer.done',
            ]);

            // Handle council events
            if (typeof json.type === 'string' && councilEventTypes.has(json.type)) {
              onCouncilEvent?.(json);
              if (json.type === 'turn.error' && json.message) {
                const err = Object.assign(new Error(String(json.message)) as ChatStreamError, {
                  kind: typeof json.errorKind === 'string' ? json.errorKind : 'other',
                  provider: typeof json.errorProvider === 'string' ? json.errorProvider : undefined,
                  attemptsTried: typeof json.attemptsTried === 'number' ? json.attemptsTried : 1,
                  ...(typeof json.code === 'string' ? { code: json.code } : {}),
                });
                throw err;
              }
              if (json.type === 'council.answer.delta' && json.textDelta) {
                onMessage(json.textDelta, { provider: 'council', model: 'council' });
              }
              continue;
            }

            if (isImagineEvent(json)) {
              onImagineEvent?.(json);
              continue;
            }

            if (
              json.type === 'mixin.start' ||
              json.type === 'mixin.member' ||
              json.type === 'mixin.member.error'
            ) {
              onMixinEvent?.(json);
              continue;
            }

            // Handle multi status messages
            if (json.multiStatus === 'started' && json.plan) {
              onMultiStatus?.({ type: 'plan', plan: json.plan });
              continue;
            }
            if (json.multiStatus === 'complete' && json.contributors) {
              onMultiStatus?.({ type: 'contributors', contributors: json.contributors });
            }

            // Reasoning/thinking deltas arrive as empty-token chunks carrying a
            // `reasoning` field — route them separately so the answer text stays
            // clean while the thinking trace builds in its own block.
            if (json.reasoning) {
              onReasoning?.(json.reasoning, {
                provider: json.provider,
                model: json.model,
              });
            }

            // Handle token streaming
            if (json.token) {
              onMessage(json.token, {
                provider: json.provider,
                model: json.model,
              });
            }

            if (json.isFinished) {
              onFinish(json);
              setStreaming(false);
              return;
            }
            if (json.error) {
              // Backend tags the terminal error with the SSE error envelope
              // (errorKind, errorProvider, attemptsTried) so the frontend can
              // pick a localized message. `attemptsTried === 1` means
              // single-provider exhaustion (use `allCandidatesExhausted`),
              // `> 1` means multi-provider exhaustion (use
              // `rateLimitExceeded`). Default `kind: 'other'` keeps legacy
              // error paths rendering the raw message.
              const err = Object.assign(new Error(String(json.error)) as ChatStreamError, {
                kind: typeof json.errorKind === 'string' ? json.errorKind : 'other',
                provider: typeof json.errorProvider === 'string' ? json.errorProvider : undefined,
                attemptsTried: typeof json.attemptsTried === 'number' ? json.attemptsTried : 1,
              });
              throw err;
            }
          } catch (err) {
            if (err instanceof SyntaxError) {
              // ignore malformed JSON chunks only
              continue;
            }
            throw err;
          }
        }
      }
    } finally {
      reader.releaseLock();
    }
    onFinish();
    setStreaming(false);
  };

  const handleStreamError = (err: ChatStreamError) => {
    if (err.name !== 'AbortError') {
      onError(err);
    }
    setStreaming(false);
  };

  const startStream = (
    token: string,
    messages: Array<{ role: string; content: string }>,
    preferences?: Record<string, unknown>,
    conversationId?: string,
    files?: File[]
  ) => {
    const ctrl = new AbortController();
    setAbortController(ctrl);
    setStreaming(true);

    // Build request body: FormData when files exist, JSON otherwise
    const hasFiles = files && files.length > 0;
    let body: string | FormData;
    const extraHeaders: Record<string, string> = {};

    if (hasFiles) {
      const formData = new FormData();
      formData.append('messages', JSON.stringify(messages));
      if (preferences) formData.append('preferences', JSON.stringify(preferences));
      if (conversationId) formData.append('conversationId', conversationId);
      for (const file of files!) {
        formData.append('files', file, file.name);
      }
      body = formData;
    } else {
      body = JSON.stringify({
        messages,
        preferences,
        ...(conversationId ? { conversationId } : {}),
      });
      extraHeaders['Content-Type'] = 'application/json';
    }

    const url = preferences?.imagineMode
      ? '/chat/imagine'
      : preferences?.mixinMode
        ? '/chat/mixin'
        : preferences?.multiMode
          ? '/chat/multi'
          : '/chat/stream';

    liveConversationId.current = conversationId ?? null;
    const timer = watch(ctrl, () => liveConversationId.current, liveSilenceMs);
    apiStream(url, {
      method: 'POST',
      headers: extraHeaders,
      signal: ctrl.signal,
      body,
    })
      .then(consume)
      .catch((err: unknown) => handleStreamError(err as ChatStreamError))
      .finally(() => window.clearInterval(timer));
  };

  // Re-attach to a generation that is still running in the background for this
  // conversation (P.1). If the backend says the stream is inactive, `consume`
  // exits quietly and the caller keeps the already-loaded persisted messages.
  const resumeStream = (conversationId: string) => {
    const ctrl = new AbortController();
    setAbortController(ctrl);
    setStreaming(true);
    lastEventAt.current = Date.now();

    const timer = watch(ctrl, () => conversationId, RESUME_PROBE_MS);

    apiStream(`/chat/stream/${conversationId}/live`, {
      method: 'GET',
      signal: ctrl.signal,
    })
      .then(consume)
      .catch((err: unknown) => handleStreamError(err as ChatStreamError))
      .finally(() => window.clearInterval(timer));
  };

  const stopStream = () => {
    abortController?.abort();
    setStreaming(false);
  };

  useEffect(() => {
    return () => {
      abortController?.abort();
    };
  }, [abortController]);

  return { streaming, startStream, resumeStream, stopStream };
}
