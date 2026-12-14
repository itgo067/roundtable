/* ------------------------------------------------------------------ */
/*  useChatActions — handleSend, handleRegenerate, handleStopStream.   */
/*  All three share a common prefs-builder (selectedModel/effort).     */
/* ------------------------------------------------------------------ */

import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import i18n from '../i18n';
import { storage } from '../lib/storage';
import { apiPost } from '../lib/api-client';
import { parseSelectedModel } from '../lib/chat-format';
import type { ChatMessage, CouncilInfo, EffortSpec, MultiInfo } from '../types/chat';
import type { Attachment, UserProvider } from '@chat/sdk';
import type { StartStreamFn } from './useSSE';

interface ActionArgs {
  messages: ChatMessage[];
  setMessages: React.Dispatch<React.SetStateAction<ChatMessage[]>>;
  setError: React.Dispatch<React.SetStateAction<string | null>>;
  setMultiInfo: React.Dispatch<React.SetStateAction<MultiInfo | null>>;
  setCouncilInfo: React.Dispatch<React.SetStateAction<CouncilInfo | null>>;
  setFiles: React.Dispatch<React.SetStateAction<File[]>>;
  setInputText: React.Dispatch<React.SetStateAction<string>>;
  selectedModel: string | null;
  multiMode: boolean;
  mixinMode?: boolean;
  /** Imagine: a team of agents builds the request (`/chat/imagine`). */
  imagineMode?: boolean;
  /** Mezcla's seated models ("provider:modelId"); undefined: the automatic group. */
  mixinModelIds?: string[];
  /** The mesa's own Council seats ("provider:modelId"); undefined: the default config. */
  councilModelIds?: string[];
  incognito: boolean;
  /** Connected providers — drives the defensive send gate (2026-06-14). */
  userProviders: UserProvider[];
  effortSpec: EffortSpec | null;
  selectedEffort: string;
  conversationId: string | null;
  files: File[];
  startStream: StartStreamFn;
  stopStream: () => void;
}

export function buildPrefs(args: {
  selectedModel: string | null;
  multiMode: boolean;
  mixinMode?: boolean;
  imagineMode?: boolean;
  mixinModelIds?: string[];
  councilModelIds?: string[];
  incognito: boolean;
  effortSpec: EffortSpec | null;
  selectedEffort: string;
  /** UI language, forwarded so server tools/prompt know the user's locale. */
  locale?: string;
}): Record<string, unknown> {
  const prefs: Record<string, unknown> = {
    multiMode: args.multiMode,
    mixinMode: args.mixinMode,
    ...(args.imagineMode ? { imagineMode: true } : {}),
    // «Decídelo tú»: the user's default for NEW Imagine projects.
    ...(args.imagineMode && storage.get('imagineDecide') === 'true' ? { imagineDecide: true } : {}),
    incognito: args.incognito,
    memoryEnabled: storage.get('memoryEnabled') !== 'false',
    interfaceLanguage: resolveInterfaceLanguage(),
  };
  // Forward the browser timezone so the API can give the model the user's
  // current date/local time, and use the zone as a privacy-free location
  // proxy (mejora #4). The API runs in UTC, so it can't infer this itself.
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (tz) prefs.timezone = tz;
  } catch {
    // Intl unavailable (ancient runtime): skip — the API falls back to UTC.
  }
  if (args.locale) prefs.locale = args.locale;
  // Mezcla with the models the user seated (else the API picks the group).
  if (args.mixinMode && args.mixinModelIds && args.mixinModelIds.length > 0) {
    prefs.mixinModelIds = args.mixinModelIds;
  }
  // The Council with the seats of THIS mesa (else the user's default config).
  if (args.multiMode && args.councilModelIds && args.councilModelIds.length > 0) {
    prefs.councilModelIds = args.councilModelIds;
  }
  // In Council or Mixing mode the orchestrator picks the participating models;
  // forcing a model would defeat the purpose, so we omit it.
  if (args.selectedModel && !args.multiMode && !args.mixinMode && !args.imagineMode) {
    const parsedModel = parseSelectedModel(args.selectedModel);
    if (parsedModel) {
      prefs.forceProvider = parsedModel.provider;
      prefs.forceModel = parsedModel.modelId;
    }
  }
  if (
    !args.multiMode &&
    !args.mixinMode &&
    !args.imagineMode &&
    args.effortSpec &&
    args.selectedEffort !== 'default'
  ) {
    prefs.effort = args.selectedEffort;
  }
  return prefs;
}

function resolveInterfaceLanguage(): 'zh' | 'en' | 'es' {
  const candidates = [
    i18n.resolvedLanguage,
    i18n.language,
    storage.get('roundtable:lang'),
    typeof navigator !== 'undefined' ? navigator.language : undefined,
  ];

  for (const candidate of candidates) {
    if (typeof candidate !== 'string') continue;
    const normalized = candidate.toLowerCase();
    if (normalized === 'zh' || normalized.startsWith('zh-')) return 'zh';
    if (normalized === 'en' || normalized.startsWith('en-')) return 'en';
    if (normalized === 'es' || normalized.startsWith('es-')) return 'es';
  }

  return 'zh';
}

export function resolveRequestConversationId(
  conversationId: string | null,
  incognito: boolean
): string | undefined {
  return incognito ? undefined : (conversationId ?? undefined);
}

export function useChatActions({
  messages,
  setMessages,
  setError,
  setMultiInfo,
  setCouncilInfo,
  setFiles,
  setInputText,
  selectedModel,
  multiMode: multiModeState,
  mixinMode: mixinModeState,
  imagineMode: imagineModeState = false,
  mixinModelIds,
  councilModelIds,
  incognito,
  userProviders,
  effortSpec,
  selectedEffort,
  conversationId,
  files,
  startStream,
  stopStream,
}: ActionArgs) {
  const { t, i18n } = useTranslation();
  const handleSend = useCallback(
    (
      text: string,
      override?: { multiMode: boolean; mixinMode: boolean; imagineMode?: boolean }
    ) => {
      if (!text.trim() && files.length === 0) return;
      // A one-tap mode suggestion re-runs the request in another mode without
      // waiting for the mode state to settle.
      const multiMode = override ? override.multiMode : multiModeState;
      const mixinMode = override ? override.mixinMode : mixinModeState;
      const imagineMode = override ? Boolean(override.imagineMode) : imagineModeState;

      // Onboarding UX gate (2026-06-14): defensive check. The visual gate
      // in `ChatInputBar` already disables the send button when these
      // conditions hold, but this belt-and-suspenders path covers Enter
      // from the keyboard, programmatic clicks, or any route that bypasses
      // the disabled state. Without this, the user sees a cryptic 400
      // "No API key configured for any candidate provider" instead of a
      // helpful hint.
      if (userProviders.length === 0) {
        setError(t('chat.errors.noProvidersConnected'));
        return;
      }

      setError(null);
      setMultiInfo(null);
      if (multiMode || mixinMode) setCouncilInfo(null);

      // Carry the attachments on the optimistic user message so the image/file
      // shows in the conversation immediately (object URLs = instant, no async
      // read). On reload the backend-persisted data URIs take over.
      const optimisticAttachments: Attachment[] = files.map((f) => ({
        type: f.type.startsWith('image/') ? 'image' : 'file',
        url: URL.createObjectURL(f),
        mimeType: f.type,
        name: f.name,
      }));

      const userMsg: ChatMessage = {
        id: `user-${Date.now()}`,
        role: 'user',
        content: text || (files.length > 0 ? t('chat.message.placeholder') : ''),
        ...(optimisticAttachments.length ? { attachments: optimisticAttachments } : {}),
      };
      // Insert a pending assistant placeholder immediately so the UI shows the
      // typing/thinking indicator from the very first moment, before the model
      // sends its first token (which can take several seconds).
      const pendingMsg: ChatMessage = {
        id: `pending-${Date.now()}`,
        role: 'assistant',
        content: '',
        provider: multiMode ? 'council' : mixinMode ? 'mixin' : imagineMode ? 'imagine' : undefined,
      };
      setMessages((prev) => [...prev, userMsg, pendingMsg]);

      const token = storage.get('token');
      if (!token) {
        setMessages((prev) => [
          ...prev,
          {
            id: `err-${Date.now()}`,
            role: 'assistant',
            content: t('auth.errors.pleaseLogin'),
            isError: true,
          },
        ]);
        return;
      }

      const prefs = buildPrefs({
        selectedModel,
        multiMode,
        mixinMode,
        imagineMode,
        mixinModelIds,
        councilModelIds,
        incognito,
        effortSpec,
        selectedEffort,
        locale: i18n.language,
      });
      const allMessages = [...messages, userMsg].map((m) => ({ role: m.role, content: m.content }));

      startStream(
        token,
        allMessages,
        prefs,
        resolveRequestConversationId(conversationId, incognito),
        files.length > 0 ? files : undefined
      );
      setFiles([]);
      setInputText('');
    },
    [
      messages,
      selectedModel,
      multiModeState,
      mixinModeState,
      imagineModeState,
      mixinModelIds,
      councilModelIds,
      incognito,
      userProviders,
      effortSpec,
      selectedEffort,
      startStream,
      conversationId,
      i18n.language,
      files,
      setMessages,
      setError,
      setMultiInfo,
      setCouncilInfo,
      setFiles,
      setInputText,
      t,
    ]
  );

  const handleRegenerate = useCallback(
    (messageIndex: number) => {
      const multiMode = multiModeState;
      const mixinMode = mixinModeState;
      const imagineMode = imagineModeState;
      setError(null);
      setMultiInfo(null);
      if (multiMode || mixinMode) setCouncilInfo(null);

      const keptMessages = messages.slice(0, messageIndex);
      setMessages(keptMessages);

      const token = storage.get('token');
      if (!token) {
        setMessages((prev) => [
          ...prev,
          {
            id: `err-${Date.now()}`,
            role: 'assistant',
            content: t('auth.errors.pleaseLogin'),
            isError: true,
          },
        ]);
        return;
      }

      const prefs = buildPrefs({
        selectedModel,
        multiMode,
        mixinMode,
        imagineMode,
        mixinModelIds,
        councilModelIds,
        incognito,
        effortSpec,
        selectedEffort,
        locale: i18n.language,
      });
      // Router learning: the server credits a regeneration to the reply replaced.
      prefs.regenerate = true;
      const allMessages = keptMessages.map((m) => ({ role: m.role, content: m.content }));

      const pendingMsg: ChatMessage = {
        id: `pending-${Date.now()}`,
        role: 'assistant',
        content: '',
        provider: multiMode ? 'council' : mixinMode ? 'mixin' : imagineMode ? 'imagine' : undefined,
      };
      setMessages((prev) => [...prev, pendingMsg]);

      startStream(
        token,
        allMessages,
        prefs,
        resolveRequestConversationId(conversationId, incognito),
        undefined
      );
    },
    [
      messages,
      selectedModel,
      multiModeState,
      mixinModeState,
      imagineModeState,
      mixinModelIds,
      councilModelIds,
      incognito,
      effortSpec,
      selectedEffort,
      startStream,
      conversationId,
      i18n.language,
      setMessages,
      setError,
      setMultiInfo,
      setCouncilInfo,
      t,
    ]
  );

  // Wraps stopStream so we don't leave an empty placeholder behind when the
  // user aborts before the first token arrives.
  // Stop means stop: disconnecting alone no longer ends a background
  // generation (StreamHub), so ask the server to abort it too.
  const handleStopStream = useCallback(() => {
    stopStream();
    if (conversationId && !incognito) {
      void apiPost(`/chat/stream/${encodeURIComponent(conversationId)}/stop`, {}).catch(() => {});
    }
    setMessages((prev) => {
      const last = prev[prev.length - 1];
      if (
        last &&
        last.role === 'assistant' &&
        last.content === '' &&
        last.id.startsWith('pending-')
      ) {
        return prev.slice(0, -1);
      }
      return prev;
    });
  }, [stopStream, setMessages, conversationId, incognito]);

  return { handleSend, handleRegenerate, handleStopStream };
}
