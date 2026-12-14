import { storage } from '../lib/storage';
import { useState, useEffect, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import type { AutoSeatsPreview, ModelInfo, ProviderModelSummary } from '@chat/sdk';
import { apiGet } from '../lib/api-client';
import { friendlyError } from '../lib/settings-errors';
import { PROVIDERS_CHANGED_EVENT } from '../lib/provider-events';

export interface UseModelsReturn {
  /**
   * Every model the user can use right now: each active chat model of each
   * connected AND enabled provider (the API's single source of truth).
   */
  models: ModelInfo[];
  /** «N de M activos» per connected provider (inactive ones included). */
  providerSummaries: ProviderModelSummary[];
  /** Who Consejo / Mezcla seat on their own, as the API will run them. */
  autoSeats: AutoSeatsPreview;
  loading: boolean;
  error: string | null;
  searchModels: (query: string) => ModelInfo[];
  refetch: () => Promise<void>;
}

const NO_AUTO: AutoSeatsPreview = { council: [], mixin: [], mixinEligible: 0 };

interface ConnectedResponse {
  models?: ModelInfo[];
  providers?: ProviderModelSummary[];
  auto?: AutoSeatsPreview;
}

export function useModels(): UseModelsReturn {
  const { t } = useTranslation();
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [providerSummaries, setProviderSummaries] = useState<ProviderModelSummary[]>([]);
  const [autoSeats, setAutoSeats] = useState<AutoSeatsPreview>(NO_AUTO);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fetchModels = useCallback(async () => {
    setLoading(true);
    setError(null);

    const token = storage.get('token');
    if (!token) {
      setModels([]);
      setProviderSummaries([]);
      setAutoSeats(NO_AUTO);
      setLoading(false);
      return;
    }

    try {
      const data = await apiGet<ConnectedResponse>('/providers/connected');
      setModels(data.models ?? []);
      setProviderSummaries(data.providers ?? []);
      setAutoSeats(data.auto ?? NO_AUTO);
    } catch (err) {
      setError(friendlyError(err, t('chat.errors.loadModelsFailed')));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void fetchModels();
  }, [fetchModels]);

  // Keep an open tab current after the server refreshes Models.dev. A provider
  // can ship a model without the user reconnecting or manually refreshing.
  useEffect(() => {
    const timer = window.setInterval(
      () => {
        void fetchModels();
      },
      15 * 60 * 1000
    );
    return () => window.clearInterval(timer);
  }, [fetchModels]);

  // Keep the visible model list in sync with connect / disconnect, the
  // «Activo / Inactivo» switch and «Modelos activos» saves: they all emit the
  // providers-changed event and every consumer refetches.
  useEffect(() => {
    const handler = () => {
      void fetchModels();
    };
    window.addEventListener(PROVIDERS_CHANGED_EVENT, handler);
    return () => {
      window.removeEventListener(PROVIDERS_CHANGED_EVENT, handler);
    };
  }, [fetchModels]);

  const searchModels = useCallback(
    (query: string) => {
      if (!query.trim()) return models;
      const q = query.toLowerCase();
      return models.filter(
        (m) =>
          m.name.toLowerCase().includes(q) ||
          m.provider.toLowerCase().includes(q) ||
          m.description.toLowerCase().includes(q)
      );
    },
    [models]
  );

  return {
    models,
    providerSummaries,
    autoSeats,
    loading,
    error,
    searchModels,
    refetch: fetchModels,
  };
}
