import { storage } from '../lib/storage';
import { useState, useEffect, useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type { UserProvider } from '@chat/sdk';
import { apiGet, apiPost, apiDelete, apiPatch } from '../lib/api-client';
import { friendlyError, keyTestError } from '../lib/settings-errors';
import { clearIsNewFlag } from '../lib/onboarding-helpers';
import { emitProvidersChanged, PROVIDERS_CHANGED_EVENT } from '../lib/provider-events';

export interface StrictOption {
  strict?: boolean;
}

/** The error a provider test answers with `200 { success: false, error }`. */
export class ProviderTestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProviderTestError';
  }
}

export interface UseSettingsReturn {
  userProviders: UserProvider[];
  userProvidersLoading: boolean;
  /**
   * GET /providers failed (API down, offline). The list then reads empty, so
   * callers must not take it as «no provider connected».
   */
  userProvidersError: boolean;
  userProviderMap: Map<string, UserProvider>;
  saveMessages: Record<string, { text: string; type: 'success' | 'error' }>;
  saving: Record<string, boolean>;
  testing: Record<string, boolean>;
  codexConnecting: boolean;
  codexNotice: { text: string; type: 'success' | 'error' } | null;
  pendingDisconnect: { providerId: string; name: string } | null;
  fetchUserProviders: () => Promise<void>;
  /**
   * Shows the result in `saveMessages`. With `{ strict: true }` (the first-run
   * wizard) it also rejects when the provider refused the key, so the caller
   * can never report a failed test as a success.
   */
  testConnection: (providerId: string, apiKey: string, opts?: StrictOption) => Promise<void>;
  /** Same contract as testConnection: `{ strict: true }` rejects on failure. */
  handleConnect: (
    providerId: string,
    apiKey: string,
    options?: Record<string, unknown>,
    opts?: StrictOption
  ) => Promise<void>;
  requestDisconnect: (providerId: string) => void;
  handleDisconnectConfirmed: () => Promise<void>;
  setPendingDisconnect: React.Dispatch<
    React.SetStateAction<{ providerId: string; name: string } | null>
  >;
  handleCodexStart: () => Promise<void>;
  /**
   * «Activo / Inactivo»: switches a connected provider without disconnecting
   * it (the key and its model selection are kept). Rejects on failure.
   */
  setProviderEnabled: (providerId: string, enabled: boolean) => Promise<void>;
  setSaveMessages: React.Dispatch<
    React.SetStateAction<Record<string, { text: string; type: 'success' | 'error' }>>
  >;
  setCodexNotice: React.Dispatch<
    React.SetStateAction<{ text: string; type: 'success' | 'error' } | null>
  >;
}

export function useSettings(): UseSettingsReturn {
  const { t } = useTranslation();
  const token = storage.get('token');

  const [userProviders, setUserProviders] = useState<UserProvider[]>([]);
  const [userProvidersLoading, setUserProvidersLoading] = useState(true);
  const [userProvidersError, setUserProvidersError] = useState(false);
  const [saving, setSaving] = useState<Record<string, boolean>>({});
  const [saveMessages, setSaveMessages] = useState<
    Record<string, { text: string; type: 'success' | 'error' }>
  >({});
  const [testing, setTesting] = useState<Record<string, boolean>>({});
  const [codexConnecting, setCodexConnecting] = useState(false);
  const [codexNotice, setCodexNotice] = useState<{
    text: string;
    type: 'success' | 'error';
  } | null>(null);
  const [pendingDisconnect, setPendingDisconnect] = useState<{
    providerId: string;
    name: string;
  } | null>(null);

  const userProviderMap = useMemo(() => {
    const map = new Map<string, UserProvider>();
    for (const up of userProviders) {
      map.set(up.providerId, up);
    }
    return map;
  }, [userProviders]);

  const fetchUserProviders = useCallback(async () => {
    if (!token) {
      setUserProvidersLoading(false);
      return;
    }
    setUserProvidersLoading(true);
    try {
      const data = await apiGet<UserProvider[]>('/providers');
      setUserProviders(data ?? []);
      setUserProvidersError(false);
    } catch {
      setUserProviders([]);
      setUserProvidersError(true);
    } finally {
      setUserProvidersLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void fetchUserProviders();
  }, [fetchUserProviders]);

  // A provider connected elsewhere (the first-run wizard, another hook
  // instance) refreshes this list too: the home's «Conecta un proveedor»
  // panel must not outlive the connection.
  useEffect(() => {
    const handler = () => {
      void fetchUserProviders();
    };
    window.addEventListener(PROVIDERS_CHANGED_EVENT, handler);
    return () => window.removeEventListener(PROVIDERS_CHANGED_EVENT, handler);
  }, [fetchUserProviders]);

  // Codex OAuth callback parsing
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const codex = params.get('codex');
    if (codex === 'connected') {
      setCodexNotice({ text: t('chat.errors.openAiConnected'), type: 'success' });
      window.history.replaceState({}, '', '/settings');
      // Onboarding Fase 2.1 (2026-06-14): Codex callback created a server-side
      // provider, so the connected-model list has changed. Notify subscribers.
      emitProvidersChanged();
    }
    if (codex === 'error') {
      setCodexNotice({ text: t('chat.errors.openAiLoginFailed'), type: 'error' });
      window.history.replaceState({}, '', '/settings');
    }
  }, [t]);

  const testConnection = useCallback(
    async (providerId: string, apiKey: string, opts?: StrictOption) => {
      if (!token || !apiKey) return;
      let failure: unknown = null;

      setTesting((prev) => ({ ...prev, [providerId]: true }));
      setSaveMessages((prev) => {
        const next = { ...prev };
        delete next[providerId];
        return next;
      });

      try {
        const data = await apiPost<{ success: boolean; error?: string }>(
          '/providers/test-connection',
          { providerId, apiKey: apiKey || undefined }
        );
        setSaveMessages((prev) => ({
          ...prev,
          [providerId]: {
            text: data.success ? t('chat.errors.connectionSuccessful') : keyTestError(data.error),
            type: data.success ? 'success' : 'error',
          },
        }));
        if (!data.success) failure = new ProviderTestError(data.error ?? '');
      } catch (err) {
        failure = err;
        setSaveMessages((prev) => ({
          ...prev,
          [providerId]: {
            text: friendlyError(err, t('chat.errors.networkErrorDuringTest')),
            type: 'error',
          },
        }));
      } finally {
        setTesting((prev) => ({ ...prev, [providerId]: false }));
        setTimeout(() => {
          setSaveMessages((prev) => {
            const next = { ...prev };
            delete next[providerId];
            return next;
          });
        }, 4000);
      }
      if (failure && opts?.strict) throw failure;
    },
    [token, t]
  );

  const handleConnect = useCallback(
    async (
      providerId: string,
      apiKey: string,
      options?: Record<string, unknown>,
      opts?: StrictOption
    ) => {
      if (!token) return;
      let failure: unknown = null;

      setSaving((prev) => ({ ...prev, [providerId]: true }));
      setSaveMessages((prev) => {
        const next = { ...prev };
        delete next[providerId];
        return next;
      });

      try {
        await apiPost('/providers', {
          providerId,
          apiKey,
          options: options && Object.keys(options).length > 0 ? options : undefined,
        });
        clearIsNewFlag();
        setSaveMessages((prev) => ({
          ...prev,
          [providerId]: { text: t('chat.errors.connectedSuccessfully'), type: 'success' },
        }));
        await fetchUserProviders();
        // Every subscriber refetches (useModels, and each useSettings
        // instance, this one included, through PROVIDERS_CHANGED_EVENT).
        emitProvidersChanged();
      } catch (err) {
        failure = err;
        setSaveMessages((prev) => ({
          ...prev,
          [providerId]: {
            text: friendlyError(err, t('chat.errors.failedToConnect')),
            type: 'error',
          },
        }));
        throw err;
      } finally {
        setSaving((prev) => ({ ...prev, [providerId]: false }));
        setTimeout(() => {
          setSaveMessages((prev) => {
            const next = { ...prev };
            delete next[providerId];
            return next;
          });
        }, 4000);
      }
      if (failure && opts?.strict) throw failure;
    },
    [token, t]
  );

  const requestDisconnect = useCallback(
    (providerId: string) => {
      const up = userProviderMap.get(providerId);
      if (!up) return;
      setPendingDisconnect({ providerId, name: up.providerId });
    },
    [userProviderMap]
  );

  const handleDisconnectConfirmed = useCallback(async () => {
    if (!token || !pendingDisconnect) return;
    const { providerId } = pendingDisconnect;
    const up = userProviderMap.get(providerId);
    if (!up) {
      setPendingDisconnect(null);
      return;
    }

    setSaving((prev) => ({ ...prev, [providerId]: true }));
    try {
      await apiDelete(`/providers/${up.id}`);
      setPendingDisconnect(null);
      await fetchUserProviders();
      // Onboarding Fase 2.1 (2026-06-14): notify useModels subscribers to refetch.
      emitProvidersChanged();
    } catch {
      // keep dialog open so the user can retry
    } finally {
      setSaving((prev) => ({ ...prev, [providerId]: false }));
    }
  }, [token, pendingDisconnect, userProviderMap, fetchUserProviders]);

  const setProviderEnabled = useCallback(
    async (providerId: string, enabled: boolean) => {
      if (!token) return;
      setSaving((prev) => ({ ...prev, [providerId]: true }));
      try {
        await apiPatch(`/providers/${encodeURIComponent(providerId)}`, { enabled });
        setUserProviders((prev) =>
          prev.map((p) => (p.providerId === providerId ? { ...p, enabled } : p))
        );
        // Every model list, Auto and the Council / Mezcla previews refetch.
        emitProvidersChanged();
      } finally {
        setSaving((prev) => ({ ...prev, [providerId]: false }));
      }
    },
    [token]
  );

  const handleCodexStart = useCallback(async () => {
    if (!token) return;
    setCodexConnecting(true);
    setCodexNotice(null);

    try {
      const data = await apiPost<{ authorizationUrl?: string }>(
        '/providers/openai/codex/start',
        {}
      );
      if (!data.authorizationUrl) {
        setCodexNotice({ text: t('chat.errors.openAiLoginFailed'), type: 'error' });
        return;
      }
      window.location.href = data.authorizationUrl;
    } catch (err) {
      setCodexNotice({
        text: friendlyError(err, t('chat.errors.openAiLoginFailed')),
        type: 'error',
      });
    } finally {
      setCodexConnecting(false);
    }
  }, [token, t]);

  return {
    userProviders,
    userProvidersLoading,
    userProvidersError,
    userProviderMap,
    saveMessages,
    saving,
    testing,
    codexConnecting,
    codexNotice,
    fetchUserProviders,
    testConnection,
    handleConnect,
    pendingDisconnect,
    requestDisconnect,
    handleDisconnectConfirmed,
    setPendingDisconnect,
    handleCodexStart,
    setProviderEnabled,
    setSaveMessages,
    setCodexNotice,
  };
}
