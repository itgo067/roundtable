import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, apiPost } from '../lib/api-client';
import { friendlyError } from '../lib/settings-errors';

export type ComputerState = 'unavailable' | 'absent' | 'creating' | 'awake' | 'asleep';

/** This month's awake hours (apps/api/src/lib/computer/usage.ts). */
export interface ComputerHoursView {
  period: string;
  usedSeconds: number;
  limitSeconds: number | null;
  planHours: number | null;
  resetsAt: string;
  exhausted: boolean;
}

/** GET /computer (apps/api/src/routes/computer.ts). */
export interface ComputerView {
  available: boolean;
  reason?: 'not_configured' | 'no_plan' | 'email_unverified';
  state: ComputerState;
  resources: {
    id: string;
    vcpu: number;
    ramGb: number;
    /** Self-host: no limits, the whole server. */
    full?: boolean;
    diskGb: number;
    persistent: boolean;
    idleMinutes: number | null;
    monthlyHours: number | null;
  } | null;
  usage: {
    cpuPercent: number | null;
    memory: { usedBytes: number; limitBytes: number | null } | null;
    disk: { usedBytes: number | null; limitBytes: number | null; overQuota: boolean };
  } | null;
  lastActiveAt: string | null;
  hours: ComputerHoursView | null;
}

/** How often the live use refreshes while the computer is on and the page visible. */
export const COMPUTER_POLL_MS = 15_000;

function message(err: unknown, fallback: string): string {
  return friendlyError(err, fallback);
}

/**
 * The user's computer (Ajustes → Computadora, docs/computer.md): real state,
 * live use (CPU, RAM, disk) and «Encender» / «Apagar» / «Borrar archivos».
 * `enabled` is false where there is nothing to ask the API for (desktop, or a
 * self-host instance whose admin has not turned the pool on).
 */
export function useComputer(enabled: boolean) {
  const { t } = useTranslation();
  const [view, setView] = useState<ComputerView | null>(null);
  const [loading, setLoading] = useState(enabled);
  const [busy, setBusy] = useState<'wake' | 'sleep' | 'delete' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const alive = useRef(true);

  const refresh = useCallback(async () => {
    try {
      const next = await api<ComputerView>('/computer', { skipCache: true });
      if (alive.current) {
        setView(next);
        setError(null);
      }
    } catch (err) {
      if (alive.current) setError(message(err, t('settings.computer.errors.load')));
    } finally {
      if (alive.current) setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    alive.current = true;
    if (enabled) void refresh();
    else setLoading(false);
    return () => {
      alive.current = false;
    };
  }, [enabled, refresh]);

  const awake = view?.state === 'awake' || view?.state === 'creating';
  useEffect(() => {
    if (!enabled || !awake) return;
    const id = window.setInterval(() => {
      if (document.visibilityState === 'visible') void refresh();
    }, COMPUTER_POLL_MS);
    return () => window.clearInterval(id);
  }, [enabled, awake, refresh]);

  const act = useCallback(
    async (kind: 'wake' | 'sleep' | 'delete') => {
      setBusy(kind);
      setError(null);
      if (kind === 'wake') setView((v) => (v ? { ...v, state: 'creating' } : v));
      try {
        if (kind === 'delete') {
          await api('/computer', { method: 'DELETE', body: JSON.stringify({ confirm: true }) });
          await refresh();
        } else {
          setView(await apiPost<ComputerView>(`/computer/${kind}`, {}));
        }
        return true;
      } catch (err) {
        // Back to the real state first, then the reason (refresh clears errors).
        await refresh();
        setError(message(err, t(`settings.computer.errors.${kind}`)));
        return false;
      } finally {
        setBusy(null);
      }
    },
    [refresh, t]
  );

  return {
    view,
    loading,
    busy,
    error,
    refresh,
    wake: () => act('wake'),
    sleep: () => act('sleep'),
    remove: () => act('delete'),
  };
}
