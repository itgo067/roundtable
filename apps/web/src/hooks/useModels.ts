import { storage } from '../lib/storage';
import { useState, useEffect, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import type { ModelInfo } from '@chat/sdk';
import { apiGet } from '../lib/api-client';
import { PROVIDERS_CHANGED_EVENT } from '../lib/provider-events';

export interface UseModelsReturn {
  models: ModelInfo[];
  loading: boolean;
  error: string | null;
  searchModels: (query: string) => ModelInfo[];
  refetch: () => Promise<void>;
}

export function useModels(): UseModelsReturn {
  const { t } = useTranslation();
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fetchModels = useCallback(async () => {
    setLoading(true);
    setError(null);

    const token = storage.get('token');
    if (!token) {
      setModels([]);
      setLoading(false);
      return;
    }

    try {
      const data = await apiGet<{ models: ModelInfo[] }>('/providers/connected');
      setModels(data.models ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('chat.errors.loadModelsFailed'));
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

  // Onboarding Fase 2.1 (2026-06-14): keep the visible model list in sync
  // with connect/disconnect events. useSettings emits the event; we refetch.
  // Listener is added once per mount and removed on unmount.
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
    loading,
    error,
    searchModels,
    refetch: fetchModels,
  };
}
