import { Trans, useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import type { AvailableProvider, ProviderModelSummary } from '@chat/sdk';
import type { CouncilConfig } from '../../hooks/useCouncilConfig';
import { cleanModelName, prettyModelId } from '../../lib/model-labels';
import { settingsTabPath } from '../../lib/settings-tabs';
import { manualCouncilStatus, type SeatStatus } from '../../lib/seating';
import { modelVoiceColor } from '../brand/voices';
import { SectionHead } from './SectionHead';
import { LoadError } from './LoadError';

/**
 * Settings > Modelos activos: per connected provider, how many of its models
 * the pickers show («N de M activos») and whether the provider is on at all.
 * Opens the per-provider dialog.
 */
export function ModelsSection({
  headingId,
  connected,
  summaries,
  onManage,
  loadError = false,
  onRetry,
}: {
  headingId: string;
  connected: Array<Pick<AvailableProvider, 'id' | 'name'>>;
  summaries: ProviderModelSummary[];
  onManage: (providerId: string) => void;
  /** The provider or model list failed to load. */
  loadError?: boolean;
  onRetry?: () => void;
}) {
  const { t } = useTranslation();
  return (
    <section aria-labelledby={headingId}>
      <SectionHead
        id={headingId}
        title={t('settings.tabs.models')}
        description={t('settings.models.desc')}
      />
      {loadError ? (
        <LoadError message={t('settings.models.loadError')} onRetry={onRetry} />
      ) : connected.length === 0 ? (
        <div className="empty">
          <p className="empty__title">{t('settings.empty.title')}</p>
          <p className="empty__body">{t('settings.models.emptyBody')}</p>
          <div className="empty__actions">
            <Link to={settingsTabPath('providers')} className="btn-primary">
              {t('settings.models.goProviders')}
            </Link>
          </div>
        </div>
      ) : (
        <ul className="panel rows" aria-label={t('settings.tabs.models')}>
          {connected.map((p) => {
            const summary = summaries.find((s) => s.id === p.id);
            const enabled = summary?.enabled !== false;
            return (
              <li key={p.id} className="row" data-enabled={enabled}>
                <div className="row__main">
                  <p className="row__title">
                    {p.name}
                    {!enabled && (
                      <span className="status ml-2">{t('settings.providerRow.inactive')}</span>
                    )}
                  </p>
                  <p className="row__meta">
                    {summary
                      ? t('settings.providerRow.activeOfTotal', {
                          active: summary.active,
                          count: summary.total,
                        })
                      : '…'}
                    {!enabled && ` · ${t('settings.models.inactiveHint')}`}
                  </p>
                </div>
                <button
                  type="button"
                  className="btn-secondary btn-sm"
                  onClick={() => onManage(p.id)}
                  aria-label={t('settings.models.chooseAria', { name: p.name })}
                >
                  {t('settings.models.choose')}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/**
 * Settings > Consejo: who sits at the table, automatic or hand-picked. The
 * list is what will really deliberate: a hand-picked seat whose provider is
 * «Inactivo» (or that is no longer available) is shown and labelled, never
 * counted; when fewer than two usable seats from two providers remain, the
 * Council runs its automatic selection (said here, not discovered later).
 */
export function CouncilSection({
  headingId,
  config,
  models,
  providers,
  autoIds,
  enabledCount,
  onEdit,
  onReset,
  loadError = false,
  onRetry,
}: {
  /** The provider or model list failed to load. */
  loadError?: boolean;
  onRetry?: () => void;
  headingId: string;
  config: CouncilConfig | null;
  models: Array<{ id: string; name: string; provider: string }>;
  /** Connected providers with their «Activo / Inactivo» switch. */
  providers: ReadonlyArray<{ id: string; enabled: boolean }>;
  /** The automatic seats, as the API computes them. */
  autoIds: readonly string[];
  /** Connected providers switched «Activo» (the Council needs two). */
  enabledCount: number;
  onEdit: () => void;
  onReset: () => void;
}) {
  const { t } = useTranslation();
  const manual = config?.mode === 'manual' && config.modelIds.length > 0;
  const status = manual ? manualCouncilStatus(config!.modelIds, models, providers) : null;
  const runsManual = Boolean(status?.holds);
  // Nothing connected (or every provider «Inactivo») and nothing to seat: the
  // Council has no one to convene, so the one action is to connect a provider.
  const noProviders = enabledCount < 1 && models.length === 0;
  const blocked = status ? status.seats.length - status.usable.length : 0;
  const seats = manual
    ? status!.seats
    : autoIds.map((key) => ({ key, status: 'ok' as SeatStatus }));
  const nameOf = (key: string) => {
    const m = models.find((mm) => `${mm.provider}:${mm.id}` === key || mm.id === key);
    const at = key.indexOf(':');
    return cleanModelName(m?.name ?? prettyModelId(at > 0 ? key.slice(at + 1) : key));
  };
  return (
    <section aria-labelledby={headingId}>
      <SectionHead
        id={headingId}
        title={t('settings.tabs.council')}
        description={t('settings.council.membersDesc')}
      />
      {loadError ? (
        <LoadError message={t('settings.models.loadError')} onRetry={onRetry} />
      ) : (
        <div className="panel">
          <div className="row">
            <div className="row__main">
              <p className="row__title">{t('settings.council.participatingNow')}</p>
              <p className="row__meta">
                {manual ? (
                  <>
                    {t('settings.council.manualBadge', { count: status!.usable.length })}
                    {blocked > 0 &&
                      ` · ${t('settings.council.notParticipating', { count: blocked })}`}
                  </>
                ) : noProviders ? (
                  t('settings.council.nobody')
                ) : (
                  <Trans
                    i18nKey="settings.council.autoSelection"
                    values={{ count: autoIds.length }}
                    components={{ accent: <span className="council__auto" /> }}
                  />
                )}
              </p>
            </div>
            {!noProviders && (
              <span className="status" data-tone={manual ? 'active' : undefined}>
                {manual ? t('settings.council.manual') : t('settings.council.auto')}
              </span>
            )}
          </div>
          {manual && !runsManual && (
            <div className="notice settings-block mx-4" data-tone="warning" role="status">
              <span>{t('settings.council.fallsBackToAuto')}</span>
            </div>
          )}
          {seats.length > 0 && (
            <ul className="council__seats" aria-label={t('settings.council.participatingNow')}>
              {seats.map(({ key, status: seat }) => {
                const at = key.indexOf(':');
                const provider = at > 0 ? key.slice(0, at) : undefined;
                return (
                  <li key={key} className="council__seat" data-status={seat}>
                    {/* The model's fixed voice (its family), never its seat order. */}
                    <span
                      aria-hidden
                      className="council__dot"
                      style={{ background: modelVoiceColor(key, provider) }}
                    />
                    {nameOf(key)}
                    {seat !== 'ok' && (
                      <span className="council__seat-flag">
                        {t(`settings.councilMembers.status.${seat}`)}
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          <div className="panel__foot">
            {noProviders ? (
              <Link to={settingsTabPath('providers')} className="btn-primary">
                {t('settings.models.goProviders')}
              </Link>
            ) : (
              <button type="button" className="btn-primary" onClick={onEdit}>
                {t('settings.council.membersButton')}
              </button>
            )}
            {config?.mode === 'manual' && (
              <button type="button" className="btn-ghost" onClick={onReset}>
                {t('settings.council.resetAuto')}
              </button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
