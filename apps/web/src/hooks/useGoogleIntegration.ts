import { useCallback, useEffect, useState } from 'react';
import { api, apiDelete } from '../lib/api-client';
import { storage } from '../lib/storage';

/** `GET /integrations/google` (see apps/api/src/routes/integrations.ts). */
export interface GoogleIntegrationStatus {
  /** The instance enabled the integration (Calendar). */
  available: boolean;
  /** The instance also enabled Gmail readonly. */
  gmailAvailable: boolean;
  connected: boolean;
  email: string | null;
  connectedAt: string | null;
  calendar: boolean;
  gmail: boolean;
  /** Gmail was enabled after the user connected: reconnect to grant it. */
  needsReconnect: boolean;
}

export interface UseGoogleIntegration {
  status: GoogleIntegrationStatus | null;
  loading: boolean;
  /** True while redirecting to Google or disconnecting. */
  busy: boolean;
  error: boolean;
  connect: () => Promise<void>;
  disconnect: () => Promise<void>;
  refetch: () => void;
}

/** Status + connect/disconnect for the Google integration (Settings > Connectors). */
export function useGoogleIntegration(): UseGoogleIntegration {
  const [status, setStatus] = useState<GoogleIntegrationStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);

  const refetch = useCallback(() => {
    if (!storage.get('token')) {
      setLoading(false);
      return;
    }
    setLoading(true);
    api<GoogleIntegrationStatus>('/integrations/google', { method: 'GET', skipCache: true })
      .then((data) => {
        setStatus(data && typeof data === 'object' ? data : null);
        setError(false);
      })
      // An API without the integration (older server) just hides the section.
      .catch(() => setStatus(null))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    refetch();
  }, [refetch]);

  const connect = useCallback(async () => {
    setBusy(true);
    setError(false);
    try {
      const { url } = await api<{ url: string }>('/integrations/google/connect', {
        method: 'POST',
      });
      // Only ever follow a Google consent URL.
      if (!url || !url.startsWith('https://accounts.google.com/')) throw new Error('bad url');
      window.location.assign(url);
    } catch {
      setError(true);
      setBusy(false);
    }
  }, []);

  const disconnect = useCallback(async () => {
    setBusy(true);
    setError(false);
    try {
      await apiDelete('/integrations/google');
      refetch();
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }, [refetch]);

  return { status, loading, busy, error, connect, disconnect, refetch };
}
