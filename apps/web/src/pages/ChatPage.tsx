import {
  useState,
  useCallback,
  useRef,
  useEffect,
  useLayoutEffect,
  useMemo,
  lazy,
  Suspense,
} from 'react';
import { OnboardingWizard } from '../components/OnboardingWizard';
import { useParams, useNavigate, useLocation, Link } from 'react-router-dom';
import { extractFileRefs, restoreFileRefs } from '../lib/file-refs';
import { storage } from '../lib/storage';
import { useTranslation } from 'react-i18next';
import { useSSE } from '../hooks/useSSE';
import { useChatStreamHandlers } from '../hooks/useChatStreamHandlers';
import { useChatActions } from '../hooks/useChatActions';
import { useModels } from '../hooks/useModels';
import { useSettings } from '../hooks/useSettings';
import { useOnboarding } from '../hooks/useOnboarding';
import { useSeating } from '../hooks/useSeating';
import { useMesaComposer } from '../hooks/useMesaComposer';
import { useStreaming } from '../lib/streaming-context';
import { emitIncognitoChanged } from '../lib/incognito-events';
import {
  useNewChatListener,
  useRouteNewChatTrigger,
  usePasteToAttach,
} from '../hooks/chat-page-hooks';
import { useProfile } from '../hooks/useProfile';
import { useConversationLoader } from '../hooks/useConversationLoader';
import { useEffortVariants } from '../hooks/useEffortVariants';
import { ChatInputBar } from '../components/ChatInputBar';
import { ChatErrorBanner } from '../components/ChatErrorBanner';
import { Icon } from '../components/ui/Icon';
import { ModeSuggestionChip } from '../components/conversation/ModeSuggestionChip';
import { settingsTabPath } from '../lib/settings-tabs';
import { findModeSuggestion, modeFlags, replyMode, type ComposerMode } from '../lib/modes';
import { useOpenMesas } from '../hooks/useOpenMesas';
import { voiceOf } from '../lib/voices';
import { messageSeats } from '../lib/seating';
import type { ThreadIntent } from '../lib/thread-intent';
import { apiBlob, apiGet } from '../lib/api-client';
import { useMesa } from '../hooks/useMesa';
import { useStickToBottom } from '../hooks/useStickToBottom';
import { HomeSuggestions } from '../components/conversation/HomeSuggestions';
import { questionOf } from '../components/tool-cards/QuestionCard';
import type { ChatMessage, MultiInfo, EffortSpec, CouncilInfo } from '../types/chat';
import { IMAGINE_ENABLED } from '../lib/features';
import { answerQuestion, queueFollowUp, type ImaginePublish } from '../lib/imagine';
import { ImagineActionsContext } from '../lib/imagine-actions';
import { FactoryActionsContext, type FactoryActions } from '../lib/imagine-factory-actions';
import {
  controlFactory,
  decideApproval,
  raiseFactoryLimits,
  requestLivePreview,
} from '../lib/imagine-factory';
import { ImagineLimits } from '../components/imagine/ImagineLimits';

// The conversation (markdown, tool cards, Council) is its own chunk so a
// fresh canvas does not pay for it.
const Exchanges = lazy(() =>
  import('../components/conversation/Exchanges').then((m) => ({ default: m.Exchanges }))
);

/**
 * The conversation canvas, which is also the home. A conversation is ONE
 * Mesa frame (the landing's hero frame): the conversation on the left, every
 * result it produced on the right (after each request on phones). The Mesa
 * fills the view and never scrolls (its columns do); the composer floats
 * over its bottom edge. A fresh conversation shows a calm
 * greeting with personalized next steps.
 */

export default function ChatPage() {
  const { conversationId: routeConversationId } = useParams<{ conversationId?: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const { t } = useTranslation();

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [incognito, setIncognito] = useState(false);
  const [wizardOpen, setWizardOpen] = useState(false);
  const [conversationId, setConversationId] = useState<string | null>(routeConversationId ?? null);
  const [conversationTitleState, setConversationTitleState] = useState<string | null>(null);
  const [inputText, setInputText] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const { profile, loading: profileLoading } = useProfile();
  const userName = profile?.displayName || profile?.name || '';
  const [error, setError] = useState<string | null>(null);
  const [loadingConversation, setLoadingConversation] = useState(false);
  // «Reintentar» on a mesa that could not be loaded (not one that is gone).
  const [reloadKey, setReloadKey] = useState(0);
  // The composer's mode, fixed model and seats belong to the mesa on screen
  // (switching tabs restores them; a new mesa starts from the defaults).
  const mesaId = routeConversationId ?? conversationId ?? null;
  const lastReply = [...messages].reverse().find((m) => m.role === 'assistant');
  const {
    mode,
    setMode,
    selectedModel,
    setSelectedModel,
    own: ownSeats,
    setOwn: setOwnSeats,
  } = useMesaComposer({
    userId: incognito ? null : (profile?.id ?? null),
    mesaId: incognito ? null : mesaId,
    lastMode: replyMode(lastReply),
    lastSeats: lastReply?.councilInfo
      ? lastReply.councilInfo.members.map((m) => `${m.provider}:${m.modelId}`)
      : lastReply?.mixinMembers?.map((m) => `${m.provider}:${m.modelId}`),
    historyReady: !loadingConversation && conversationId === mesaId && messages.length > 0,
  });
  const { multiMode, mixinMode, imagineMode = false } = modeFlags(mode);
  const [multiInfo, setMultiInfo] = useState<MultiInfo | null>(null);
  const [effortSpec, setEffortSpec] = useState<EffortSpec | null>(null);
  const [selectedEffort, setSelectedEffort] = useState('default');
  const [, setEffortLoading] = useState(false);
  const [, setIsEffortDropdownOpen] = useState(false);
  const [, setEffortSearch] = useState('');
  const [newMessageIds, setNewMessageIds] = useState<Set<string>>(new Set());
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const messageIdSetRef = useRef<Set<string>>(new Set());
  const justLoadedRef = useRef(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const { models, autoSeats, loading: modelsLoading, refetch: refetchModels } = useModels();
  const { userProviders, userProvidersLoading, userProvidersError, fetchUserProviders } =
    useSettings();
  const { onboarding } = useOnboarding({ userProviders, userProvidersLoading, modelsLoading });
  const [councilInfo, setCouncilInfo] = useState<CouncilInfo | null>(null);

  useEffect(() => {
    if (!councilInfo) return;
    setMessages((prev) => {
      const last = prev[prev.length - 1];
      if (!last) return prev;
      // A Council re-attached mid-run (its persisted partial turn was
      // dropped): its live reply starts with the deliberation, so La Ronda
      // shows from the first event, not only once the answer streams.
      if (last.role !== 'assistant')
        return councilInfo.status === 'running'
          ? [
              ...prev,
              {
                id: `stream-${Date.now()}`,
                role: 'assistant',
                content: '',
                provider: 'council',
                councilInfo,
              },
            ]
          : prev;
      // Only a Council turn (or the live placeholder) takes the Council data:
      // a later Mixing or Single turn must never be painted as a Council.
      if (last.provider && last.provider !== 'council' && last.provider !== 'consensus')
        return prev;
      const updated = [...prev];
      updated[updated.length - 1] = { ...last, provider: 'council', councilInfo };
      return updated;
    });
  }, [councilInfo]);

  const { setStreaming } = useStreaming();

  const streamHandlers = useChatStreamHandlers({
    setMessages,
    setConversationId,
    setConversationTitleState,
    setMultiInfo,
    setCouncilInfo,
    navigate,
    routeConversationId,
  });
  // A conversation reopened mid-run (e.g. after signing in again) drops its
  // persisted partial turn to replay the live stream. If the run already
  // finished, the persisted turn comes back, settled (no call in flight).
  const droppedTurnRef = useRef<ChatMessage | null>(null);
  const { streaming, startStream, resumeStream, stopStream } = useSSE({
    ...streamHandlers,
    probeActive: (id) =>
      apiGet<{ isStreaming?: boolean }>(`/conversations/${encodeURIComponent(id)}`).then(
        (d) => d.isStreaming === true
      ),
    onInactive: () => {
      const turn = droppedTurnRef.current;
      droppedTurnRef.current = null;
      if (turn)
        setMessages((prev) => (prev.some((m) => m.id === turn.id) ? prev : [...prev, turn]));
    },
  });

  const resetToNewChat = useCallback(() => {
    // Leaving a running conversation only detaches the view: the generation
    // keeps running in the background (StreamHub) and can be resumed.
    stopStream();
    setConversationId(null);
    setConversationTitleState(null);
    setMessages([]);
    setMultiInfo(null);
    setCouncilInfo(null);
    setError(null);
    setLoadingConversation(false);
    setInputText('');
    setFiles([]);
  }, [stopStream]);

  const handleIncognitoChange = useCallback(
    (nextIncognito: boolean) => {
      if (nextIncognito === incognito) return;
      resetToNewChat();
      setIncognito(nextIncognito);
      emitIncognitoChanged(nextIncognito);
      navigate('/', { replace: true });
    },
    [incognito, navigate, resetToNewChat]
  );

  useNewChatListener(resetToNewChat);
  // Prefill from Pendientes or the bell ("open in chat"): navigate('/', { state: { draft } }).
  // File ids hidden from the composer, re-attached on send (lib/file-refs).
  const fileRefsRef = useRef<Map<string, string>>(new Map());
  const draftState = location.state as {
    draft?: string;
    draftAt?: number;
    carry?: { label: string; from: string };
  } | null;
  // A result brought from another mesa («Mover a…» or dropped on a tab).
  const [carried, setCarried] = useState<{ label: string; from: string } | null>(null);
  useEffect(() => {
    if (draftState?.draft) {
      const { text, refs } = extractFileRefs(draftState.draft);
      fileRefsRef.current = refs;
      setInputText(text);
      setCarried(draftState.carry ?? null);
      textareaRef.current?.focus();
      // Consume the draft: a later remount of this route (after sending, or
      // the new mesa's own navigation) must never put the text back.
      navigate(location.pathname, { replace: true, state: null });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftState?.draft, draftState?.draftAt]);

  useRouteNewChatTrigger(location.state as { newChatAt?: number } | null, resetToNewChat);
  usePasteToAttach(setFiles);

  // Auto-resize the textarea (fallback for browsers without field-sizing).
  useEffect(() => {
    const ta = textareaRef.current;
    if (ta) {
      ta.style.height = 'auto';
      ta.style.height = `${Math.min(ta.scrollHeight, 224)}px`;
    }
  }, [inputText]);

  // Only incognito streams are lost when leaving (they cannot be resumed), so
  // only those ask for confirmation.
  useEffect(() => {
    setStreaming(streaming && incognito);
    return () => setStreaming(false);
  }, [streaming, incognito, setStreaming]);

  // Track newly-added message IDs for the entrance motion (not on history load).
  useEffect(() => {
    if (loadingConversation) {
      justLoadedRef.current = true;
      return;
    }
    if (justLoadedRef.current) {
      justLoadedRef.current = false;
      messageIdSetRef.current = new Set(messages.map((m) => m.id));
      setNewMessageIds(new Set());
      return;
    }
    const currentIds = new Set(messages.map((m) => m.id));
    const added = new Set<string>();
    for (const id of currentIds) if (!messageIdSetRef.current.has(id)) added.add(id);
    messageIdSetRef.current = currentIds;
    if (added.size > 0) {
      setNewMessageIds(added);
      const timer = setTimeout(() => setNewMessageIds(new Set()), 700);
      return () => clearTimeout(timer);
    }
  }, [messages, loadingConversation]);

  useConversationLoader({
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
    reloadKey,
  });

  useEffortVariants({
    selectedModel,
    multiMode: multiMode || mixinMode,
    setIsEffortDropdownOpen,
    setEffortSearch,
    setEffortSpec,
    setSelectedEffort,
    setEffortLoading,
  });

  // Who sits at the mesa in Mezcla / Consejo (the composer's model chip):
  // this mesa's own seats, else the user's defaults.
  const seating = useSeating({
    auto: autoSeats,
    models,
    setMode,
    setSelectedModel,
    own: ownSeats,
    setOwn: setOwnSeats,
  });

  const { handleSend, handleRegenerate, handleStopStream } = useChatActions({
    messages,
    setMessages,
    setError,
    setMultiInfo,
    setCouncilInfo,
    setFiles,
    setInputText,
    selectedModel,
    multiMode,
    mixinMode,
    imagineMode,
    mixinModelIds: seating.mixinModelIds,
    councilModelIds: seating.councilModelIds,
    incognito,
    userProviders,
    effortSpec,
    selectedEffort,
    conversationId,
    files,
    startStream,
    stopStream,
  });

  // Imagine: while the team works, what the user writes is queued for its
  // next step (the server shows it back as a bubble in the exchange).
  const imagineRunning = streaming && Boolean(conversationId) && lastReply?.provider === 'imagine';
  // The question the team waits on (the run is paused): the composer shows
  // it with its options, and what the user writes answers it.
  const imagineQuestion = imagineRunning ? (lastReply?.imagine?.question ?? null) : null;
  const answerTeam = (text: string) => {
    if (!conversationId) return;
    answerQuestion(conversationId, text).catch(() => {
      setInputText(text);
      setError(t('app.imagine.ask.failed'));
    });
  };
  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (imagineRunning) {
      const text = inputText.trim();
      if (!text || !conversationId) return;
      setInputText('');
      if (imagineQuestion) {
        answerTeam(text);
        return;
      }
      queueFollowUp(conversationId, text).catch(() => {
        setInputText(text);
        setError(t('app.imagine.followUp.failed'));
      });
      return;
    }
    if (!inputText.trim() && files.length === 0) return;
    handleSend(restoreFileRefs(inputText, fileRefsRef.current));
    fileRefsRef.current = new Map();
    setCarried(null);
  };

  /** One-tap mode suggestion: re-run the last request in that mode. */
  const acceptSuggestion = useCallback(
    (next: ComposerMode) => {
      const lastUser = [...messages].reverse().find((m) => m.role === 'user');
      setMode(next);
      if (!lastUser?.content || streaming) return;
      handleSend(lastUser.content, {
        multiMode: next === 'council',
        mixinMode: next === 'mixin',
        imagineMode: next === 'imagine',
      });
    },
    [messages, streaming, handleSend, setMode]
  );

  // Intents from the bell's «Te necesita»: re-run a failed request, or put
  // the cursor in the composer to answer a question.
  const intent = location.state as ThreadIntent | null;
  const intentDoneRef = useRef(false);
  useEffect(() => {
    if (intentDoneRef.current || !routeConversationId || loadingConversation) return;
    if (!intent || messages.length === 0) return;
    intentDoneRef.current = true;
    if (intent.rerunMode) {
      if (streaming) return;
      acceptSuggestion(intent.rerunMode);
    } else if (intent.focusReply) {
      textareaRef.current?.focus();
    }
  }, [
    intent,
    routeConversationId,
    loadingConversation,
    messages.length,
    streaming,
    acceptSuggestion,
  ]);

  // Onboarding wizard (Fase 2.3) — called when the user finishes the
  // 4-step wizard. Sets the selected model so the chat is ready to send.
  const handleWizardCompleted = async (providerId: string, modelId: string) => {
    const key = `${providerId}:${modelId}`;
    setSelectedModel(key);
    storage.set('selectedModel', key);
    await Promise.all([fetchUserProviders(), refetchModels()]);
  };

  // A stored model the current user can no longer use would make sends fail
  // with a misleading 400: clear it once the model list proves it invalid.
  useEffect(() => {
    if (!selectedModel || modelsLoading || models.length === 0) return;
    const stillValid = models.some((m) => `${m.provider}:${m.id}` === selectedModel);
    if (!stillValid) setSelectedModel(null);
  }, [selectedModel, modelsLoading, models, setSelectedModel]);

  // The conversation is its own scroll pane (the page never scrolls). It
  // sticks to the bottom while the agent works, unless the user scrolled up;
  // then «Ir al final» brings them back.
  // Only while the user is at the end: once they scroll up, NOTHING moves
  // the pane until they come back down or press «Ir al final».
  const scrollRef = useRef<HTMLElement | null>(null);
  const { attach, pinnedRef, showJump, jumpToEnd, follow } = useStickToBottom(scrollRef);
  const lastRole = messages[messages.length - 1]?.role;
  const messageCount = messages.length;
  useEffect(() => {
    // A new request always pins (the user just asked for something).
    if (lastRole === 'user') jumpToEnd(false);
  }, [messageCount, lastRole, jumpToEnd]);
  useEffect(() => {
    if (pinnedRef.current) follow();
  }, [messages, pinnedRef, follow]);
  // Opening another mesa starts at its end.
  useEffect(() => {
    jumpToEnd(false);
  }, [routeConversationId, jumpToEnd]);

  const firstUserMessage = messages.find((m) => m.role === 'user');
  const derivedTitle = firstUserMessage?.content?.replace(/\s+/g, ' ').trim();
  const conversationTitle = incognito
    ? t('app.thread.incognitoTitle')
    : (conversationTitleState ?? derivedTitle ?? t('shell.newChat'));

  // A question the agent is waiting on: the composer shows what it answers.
  const pendingQuestion = (() => {
    if (imagineQuestion)
      return {
        question: imagineQuestion.text,
        options: imagineQuestion.options,
        multi: imagineQuestion.multi,
      };
    const last = messages[messages.length - 1];
    if (streaming || !last || last.role !== 'assistant' || last.isError) return null;
    for (const c of [...(last.toolCalls ?? [])].reverse()) {
      const q = questionOf(c);
      if (q) return q;
    }
    return null;
  })();

  // The agent's latest suggestion to switch modes («¿Lo llevo al Consejo?»).
  const lastAssistant = [...messages].reverse().find((m) => m.role === 'assistant');
  const suggestion =
    !streaming && lastAssistant && !lastAssistant.isError
      ? findModeSuggestion(lastAssistant.toolCalls)
      : null;

  // Único with a fixed model: the strip names just the model.
  const fixedModel =
    mode === 'single' && selectedModel
      ? models.find((m) => `${m.provider}:${m.id}` === selectedModel)
      : undefined;

  // The open mesa on screen tells its tab its title, mode, seats and state.
  const openMesas = useOpenMesas();
  const reportMesa = openMesas?.report;
  const lastMsg = messages[messages.length - 1];
  // A request left without a reply (failed before answering, or stopped
  // before its first word) is a failed run, never a «done» one.
  const liveState = imagineQuestion
    ? 'needs'
    : streaming
      ? 'running'
      : pendingQuestion
        ? 'needs'
        : lastMsg?.isError || lastMsg?.role === 'user'
          ? 'failed'
          : 'done';
  const tabSeatsKey = JSON.stringify(messageSeats(messages));
  const lastMode = replyMode(lastAssistant) ?? 'single';
  // The tab can (re)appear after the first report (the open mesas load once
  // the profile is known): report again then, or it keeps «Mesa sin título».
  const tabOpen = Boolean(conversationId && openMesas?.tabs.some((x) => x.id === conversationId));
  useEffect(() => {
    if (!reportMesa || !conversationId || incognito || messages.length === 0) return;
    reportMesa({
      id: conversationId,
      title: conversationTitleState ?? undefined,
      mode: lastMode,
      seats: JSON.parse(tabSeatsKey) as ReturnType<typeof messageSeats>,
      state: liveState,
    });
  }, [
    reportMesa,
    conversationId,
    incognito,
    messages.length,
    conversationTitleState,
    lastMode,
    tabSeatsKey,
    liveState,
    tabOpen,
  ]);

  // Imagine publishes something that lasts: never in incognito.
  useEffect(() => {
    if (incognito && mode === 'imagine') setMode('single');
  }, [incognito, mode, setMode]);

  // A publish approved / declined from the board updates its reply in place;
  // «Decidí» changes go to the team (queued while it works, else a new request).
  const tellTeam = useCallback(
    async (text: string): Promise<boolean> => {
      if (imagineRunning && conversationId)
        return queueFollowUp(conversationId, text).then(
          () => true,
          () => false
        );
      if (streaming) return false;
      handleSend(text, { multiMode: false, mixinMode: false, imagineMode: true });
      return true;
    },
    [imagineRunning, conversationId, streaming, handleSend]
  );
  const imagineActions = useMemo(
    () => ({
      tellTeam,
      onPublishChange: (projectId: string, publish: ImaginePublish) =>
        setMessages((prev) => {
          let at = -1;
          prev.forEach((m, i) => {
            if (m.imagine?.projectId === projectId) at = i;
          });
          if (at === -1) return prev;
          const next = [...prev];
          next[at] = { ...next[at]!, imagine: { ...next[at]!.imagine!, publish } };
          return next;
        }),
    }),
    [tellTeam]
  );

  // Imagine's factory: this mesa's run controls. A run that waited for an
  // approval continues on a new stream: re-attach to it.
  const factoryActions = useMemo<FactoryActions>(
    () =>
      conversationId && !incognito
        ? {
            livePreview: requestLivePreview,
            decide: async (approvalId, approved) => {
              const r = await decideApproval(conversationId, approvalId, approved);
              if (!streaming) resumeStream(conversationId);
              return r;
            },
            raiseLimits: async (limits) => {
              const r = await raiseFactoryLimits(conversationId, limits);
              // A run stopped on «presupuesto agotado» continues on a new stream.
              if (!streaming) resumeStream(conversationId);
              return r;
            },
            loadShot: async (path) =>
              URL.createObjectURL(
                await apiBlob(
                  `/chat/imagine/${encodeURIComponent(conversationId)}/factory/shot?path=${encodeURIComponent(path)}`
                )
              ),
            control: (action) => controlFactory(conversationId, action),
          }
        : { livePreview: requestLivePreview },
    [conversationId, incognito, streaming, resumeStream]
  );

  // The Mesa's server state (e.g. a reminder cancelled after its turn).
  const mesa = useMesa(conversationId, messages, { incognito, streaming });

  // A failed provider list is not «no provider»: never ask a configured user
  // to connect one because the API was briefly unreachable.
  const needsProvider =
    !userProvidersLoading &&
    !userProvidersError &&
    (onboarding.kind === 'new' || onboarding.kind === 'returning');
  const empty = messages.length === 0 && !loadingConversation && !routeConversationId;
  // A conversation on screen: the Mesa panel fills the view between the top
  // bar and the composer (below it, outside the panel); only its board scrolls.
  const mesaView = !empty && !loadingConversation;

  // The first request of a new mesa: the composer glides from the centered
  // home down to its place while the mesa appears (FLIP on the dock). Measured
  // only while the home is empty and once at the switch, never per token.
  const dockRef = useRef<HTMLDivElement>(null);
  const homeDockTop = useRef<number | null>(null);
  const wasEmpty = useRef(empty);
  useLayoutEffect(() => {
    const el = dockRef.current;
    if (!el) return;
    if (empty) {
      homeDockTop.current = el.getBoundingClientRect().top;
    } else if (wasEmpty.current && homeDockTop.current !== null) {
      const dy = homeDockTop.current - el.getBoundingClientRect().top;
      const calm = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      if (!calm && Math.abs(dy) > 4 && typeof el.animate === 'function') {
        const ease = 'cubic-bezier(0.22, 1, 0.36, 1)';
        el.animate([{ transform: `translateY(${dy}px)` }, { transform: 'translateY(0)' }], {
          duration: 480,
          easing: ease,
        });
        // The mesa fades in behind it, a beat later.
        el.parentElement?.querySelector('.canvas__scroll')?.animate(
          [
            { opacity: 0, transform: 'translateY(8px)' },
            { opacity: 1, transform: 'none' },
          ],
          { duration: 420, delay: 120, easing: ease, fill: 'backwards' }
        );
      }
      homeDockTop.current = null;
    }
    wasEmpty.current = empty;
  }, [empty]);

  // «Ir al final»: in a Mesa, a strip at the panel's bottom edge (inside it,
  // below the board, so it never covers a card).
  const jumpButton = (
    <button type="button" className="jump-end" onClick={() => jumpToEnd()}>
      <Icon name="arrow-down" size={14} />
      {t('app.turn.toEnd')}
    </button>
  );
  // First name only: «¿Qué hacemos hoy, Elías?»
  const greetingName =
    !profileLoading && !incognito
      ? (profile?.displayName || profile?.name || '').trim().split(/\s+/)[0] || ''
      : '';

  return (
    <div
      className="canvas"
      data-empty={empty || undefined}
      data-mesa={mesaView || undefined}
      data-incognito={incognito || undefined}
    >
      <div className="canvas__main">
        <h1 className="sr-only">{empty ? t('app.empty.srTitle') : conversationTitle}</h1>

        <div className="canvas__scroll" ref={mesaView ? undefined : attach}>
          <div className="canvas__body">
            {error && (
              <div className="canvas__notice">
                <ChatErrorBanner message={error} onDismiss={() => setError(null)} />
              </div>
            )}

            {userProvidersError && !userProvidersLoading && (
              <div className="notice canvas__notice" data-tone="danger" role="alert">
                <p className="min-w-0 flex-1">{t('app.home.loadError')}</p>
                <button type="button" className="btn-secondary btn-sm" onClick={fetchUserProviders}>
                  {t('app.home.retry')}
                </button>
              </div>
            )}

            {needsProvider && (
              <section
                className="connect-panel rt-resolve"
                data-testid="onboarding-cta"
                aria-labelledby="connect-h"
              >
                <div className="min-w-0 flex-1">
                  <h2 id="connect-h" className="connect-panel__title">
                    {t('app.home.connect.title')}
                  </h2>
                  <p className="connect-panel__body">{t('app.home.connect.body')}</p>
                </div>
                <div className="flex items-center gap-2 flex-wrap">
                  <button type="button" className="btn-primary" onClick={() => setWizardOpen(true)}>
                    {t('app.home.connect.cta')}
                  </button>
                  <Link to={settingsTabPath('providers')} className="btn-ghost">
                    {t('app.home.connect.settings')}
                  </Link>
                </div>
              </section>
            )}

            {empty ? (
              <section className="hello" aria-labelledby="hello-h">
                <h2 id="hello-h" className="hello__title rt-resolve">
                  {greetingName
                    ? t('app.empty.titleNamed', { name: greetingName })
                    : t('app.empty.title')}
                </h2>
              </section>
            ) : loadingConversation ? (
              <div className="exchanges" aria-busy="true" role="status">
                <span className="sr-only">{t('shell.loading')}</span>
                {[0, 1].map((i) => (
                  <div key={i} className="grid gap-3 py-4">
                    <div className="h-14 rounded-[10px] w-3/4 animate-shimmer" />
                    <div className="h-3 rounded w-5/6 animate-shimmer" />
                    <div className="h-3 rounded w-1/2 animate-shimmer" />
                  </div>
                ))}
              </div>
            ) : messages.length === 0 && routeConversationId && error ? (
              // The mesa could not be opened: the banner says why; no empty
              // frame. Gone (deleted, not yours): one way out. Not loaded
              // (network, server): «Reintentar» first, home second.
              <section className="hello hello--actions" aria-live="polite">
                {error !== t('chat.errors.mesaGone') && (
                  <button
                    type="button"
                    className="btn-primary"
                    onClick={() => {
                      setError(null);
                      setReloadKey((k) => k + 1);
                    }}
                  >
                    <Icon name="refresh" size={14} />
                    {t('app.error.retry')}
                  </button>
                )}
                <Link to="/" className="btn-secondary">
                  {t('chat.errors.goHome')}
                </Link>
              </section>
            ) : (
              <>
                <Suspense
                  fallback={
                    <p className="canvas__loading" role="status">
                      {t('shell.loading')}
                    </p>
                  }
                >
                  <ImagineActionsContext.Provider value={imagineActions}>
                    <FactoryActionsContext.Provider value={factoryActions}>
                      <Exchanges
                        messages={messages}
                        userName={userName}
                        streaming={streaming}
                        newMessageIds={newMessageIds}
                        auto={selectedModel === null && mode === 'single'}
                        onRegenerate={handleRegenerate}
                        modelName={(id) => models.find((m) => m.id === id)?.name}
                        multiInfo={multiInfo}
                        mesa={mesa}
                        flowRef={attach}
                        footer={showJump ? jumpButton : null}
                        incognito={incognito}
                        mesaId={incognito ? null : conversationId}
                        fixedName={fixedModel?.name}
                        fixedVoice={fixedModel ? voiceOf(fixedModel) : undefined}
                      />
                    </FactoryActionsContext.Provider>
                  </ImagineActionsContext.Provider>
                </Suspense>
              </>
            )}
            <div ref={messagesEndRef} className="canvas__end" />
          </div>
        </div>
        <div className="dock" ref={dockRef}>
          <div className="dock__in">
            {/* Home / loading only: in a Mesa it sits at the panel's bottom edge. */}
            {showJump && !mesaView && jumpButton}
            {suggestion && (
              <ModeSuggestionChip
                mode={suggestion.mode}
                reason={suggestion.reason}
                onAccept={() => acceptSuggestion(suggestion.mode)}
              />
            )}
            <ChatInputBar
              inputText={inputText}
              setInputText={setInputText}
              handleSubmit={handleSubmit}
              fileInputRef={fileInputRef}
              files={files}
              setFiles={setFiles}
              selectedModel={selectedModel}
              setSelectedModel={setSelectedModel}
              models={models}
              modelsLoading={modelsLoading}
              mode={mode}
              setMode={setMode}
              userProviders={userProviders}
              incognito={incognito}
              setIncognito={handleIncognitoChange}
              textareaRef={textareaRef}
              seating={seating}
              carried={carried}
              onDropCarried={() => {
                setCarried(null);
                setInputText('');
                fileRefsRef.current = new Map();
              }}
              streaming={streaming}
              canQueue={imagineRunning}
              below={
                IMAGINE_ENABLED && mode === 'imagine' && !incognito ? (
                  <ImagineLimits refreshKey={streaming} />
                ) : null
              }
              stopStream={handleStopStream}
              question={pendingQuestion}
              onAnswer={(text) => (imagineQuestion ? answerTeam(text) : handleSend(text))}
              variant={empty ? 'home' : 'reply'}
              onRejectedFiles={(rejected: File[]) => {
                const names = rejected.map((f) => f.name).join(', ');
                setError(
                  rejected.length === 1
                    ? t('chat.rejectedOne', { names })
                    : t('chat.rejectedMany', { count: rejected.length, names })
                );
              }}
            />
            {/* Empty home: the examples sit under the centered composer. */}
            {empty && (
              <HomeSuggestions
                onPrefill={(raw) => {
                  const { text, refs } = extractFileRefs(raw);
                  fileRefsRef.current = refs;
                  setInputText(text);
                  textareaRef.current?.focus();
                }}
              />
            )}
          </div>
        </div>
      </div>

      <OnboardingWizard
        open={wizardOpen}
        onClose={() => setWizardOpen(false)}
        onCompleted={handleWizardCompleted}
      />
    </div>
  );
}
