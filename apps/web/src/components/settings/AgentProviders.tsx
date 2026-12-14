import { useCallback, useEffect, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { apiGet, apiPut } from '../../lib/api-client';

/** GET /providers/agents (apps/api/src/routes/provider-agents.ts). */
export interface AgentsView {
  enabled: boolean;
  computer: 'none' | 'asleep' | 'running' | 'unavailable';
  agents: Array<{ id: string; label: string; installed: boolean; signedIn: boolean; on: boolean }>;
}

/**
 * «Agentes de tu computadora» in Providers (openspec/changes/use-your-agent):
 * the coding agents the person already has on their computer (Claude Code,
 * Codex), used like one more provider. Only a switch per agent: Roundtable
 * decides which one builds and which one reviews, with the person's own
 * subscription, and never sees their credentials. Hidden unless the instance
 * enables it (desktop / self-host).
 */
export function AgentProviders() {
  const { t } = useTranslation();
  const [view, setView] = useState<AgentsView | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState(false);

  const load = useCallback(async (wake = false) => {
    setError(false);
    try {
      setView(await apiGet<AgentsView>(`/providers/agents${wake ? '?wake=1' : ''}`));
    } catch {
      setError(true);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  if (!view?.enabled) return null;

  const toggle = async (id: string, on: boolean) => {
    setBusy(id);
    setError(false);
    setView({ ...view, agents: view.agents.map((a) => (a.id === id ? { ...a, on } : a)) });
    try {
      await apiPut(`/providers/agents/${id}`, { on });
    } catch {
      setError(true);
      setView(view);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="panel agents settings-block" aria-labelledby="agents-title">
      <div className="agents__head">
        <h3 id="agents-title" className="agents__title">
          {t('settings.providers.agents.title')}
        </h3>
        <p className="row__meta">{t('settings.providers.agents.body')}</p>
      </div>

      {view.computer === 'asleep' ? (
        <p className="row__meta agents__note">
          {t('settings.providers.agents.asleep')}{' '}
          <button type="button" className="link" onClick={() => void load(true)}>
            {t('settings.providers.agents.check')}
          </button>
        </p>
      ) : view.computer !== 'running' ? (
        <p className="row__meta agents__note">{t('settings.providers.agents.unavailable')}</p>
      ) : (
        <ul className="agents__list">
          {view.agents.map((a) => {
            const state = a.signedIn ? 'signedIn' : a.installed ? 'signedOut' : 'missing';
            return (
              <li key={a.id} className="agents__row">
                <span className="agents__name">
                  <span className="agents__label">{a.label}</span>
                  <span
                    className="status"
                    data-tone={a.signedIn ? 'ok' : a.installed ? 'warn' : undefined}
                  >
                    {t(`settings.providers.agents.${state}`)}
                  </span>
                </span>
                <button
                  type="button"
                  role="switch"
                  className="switch"
                  aria-checked={a.on}
                  aria-label={t('settings.providers.agents.toggle', { name: a.label })}
                  disabled={!a.installed || busy === a.id}
                  onClick={() => void toggle(a.id, !a.on)}
                />
              </li>
            );
          })}
        </ul>
      )}
      {view.agents.some((a) => a.installed && !a.signedIn) && (
        <p className="row__meta agents__note">
          <Trans i18nKey="settings.providers.agents.signInHow" components={{ code: <code /> }} />
        </p>
      )}
      {error && (
        <p className="row__meta agents__note" role="alert">
          {t('settings.providers.agents.error')}
        </p>
      )}
    </div>
  );
}

export default AgentProviders;
