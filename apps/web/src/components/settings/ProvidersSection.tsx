import { AgentProviders } from './AgentProviders';
import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { AvailableProvider, ProviderModelSummary } from '@chat/sdk';
import type { UseSettingsReturn } from '../../hooks/useSettings';
import type { ProviderHealth } from '../../hooks/useProvidersHealth';
import { sortProvidersForOnboarding } from '../../lib/provider-guides';
import { ProviderRow } from '../ProviderRow';
import { Icon } from '../ui/Icon';
import { SectionHead } from './SectionHead';
import { LoadError } from './LoadError';

type ProviderFilter = 'all' | 'connected' | 'popular';
type ProviderOptions = { baseURL?: string; headers?: string; endpoint?: string };

/**
 * Settings > Proveedores: bring your own key. Connected providers first, then
 * the popular ones (simple key + free tier first), the long tail behind
 * «Ver todos». Each row explains where to get a key and who bills usage.
 */
export function ProvidersSection({
  headingId,
  settings,
  providers,
  popularProviders,
  otherProviders,
  providersLoading,
  providersError,
  health,
  healthLoading,
  onManageModels,
  modelSummaries = [],
  onRetry,
}: {
  /** Loads the provider list again after a failure. */
  onRetry?: () => void;
  headingId: string;
  settings: UseSettingsReturn;
  providers: AvailableProvider[];
  popularProviders: AvailableProvider[];
  otherProviders: AvailableProvider[];
  providersLoading: boolean;
  providersError: string | null;
  health: Record<string, ProviderHealth>;
  healthLoading: boolean;
  onManageModels: (providerId: string) => void;
  /** «N de M activos» per connected provider. */
  modelSummaries?: ProviderModelSummary[];
}) {
  const { t } = useTranslation();
  const {
    userProviders,
    userProvidersLoading,
    userProviderMap,
    saveMessages,
    saving,
    testing,
    codexConnecting,
    codexNotice,
    testConnection,
    handleConnect,
    requestDisconnect,
    handleCodexStart,
    setCodexNotice,
    setProviderEnabled,
  } = settings;
  const [switchError, setSwitchError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [providerFilter, setProviderFilter] = useState<ProviderFilter>('all');
  const [apiKeys, setApiKeys] = useState<Record<string, string>>({});
  const [showKeys, setShowKeys] = useState<Record<string, boolean>>({});
  const [advancedOpen, setAdvancedOpen] = useState<Record<string, boolean>>({});
  const [providerOptions, setProviderOptions] = useState<Record<string, ProviderOptions>>({});
  const [showAllProviders, setShowAllProviders] = useState(false);

  const connectedCount = userProviders.length;
  const inactiveCount = userProviders.filter((p) => p.enabled === false).length;
  const summaryOf = (id: string) => modelSummaries.find((s) => s.id === id);
  const isConnected = useCallback(
    (providerId: string) => userProviderMap.has(providerId),
    [userProviderMap]
  );

  const filterProviders = useCallback(
    (list: AvailableProvider[]) => {
      let result = list;
      if (providerFilter === 'connected') result = result.filter((p) => isConnected(p.id));
      if (providerFilter === 'popular') result = result.filter((p) => p.popular);
      if (!searchQuery.trim()) return result;
      const q = searchQuery.toLowerCase();
      return result.filter(
        (p) => p.name.toLowerCase().includes(q) || p.id.toLowerCase().includes(q)
      );
    },
    [isConnected, providerFilter, searchQuery]
  );

  const filteredPopular = filterProviders(sortProvidersForOnboarding(popularProviders));
  const filteredOther = filterProviders(otherProviders);
  const isPopularProvider = (id: string) => popularProviders.some((p) => p.id === id);
  const connectedList = [...filteredPopular, ...filteredOther].filter((p) => isConnected(p.id));
  const popularUnconnected = filteredPopular.filter((p) => !isConnected(p.id));
  const otherUnconnected = filteredOther.filter((p) => !isConnected(p.id));
  const isBrowsing = Boolean(searchQuery.trim()) || providerFilter !== 'all';
  const loading = providersLoading || userProvidersLoading;
  const nothingFound =
    !loading &&
    isBrowsing &&
    connectedList.length + popularUnconnected.length + otherUnconnected.length === 0;

  const renderRow = (provider: AvailableProvider, withCodex: boolean, defaultOpen = false) => (
    <ProviderRow
      key={provider.id}
      provider={provider}
      isConnected={isConnected(provider.id)}
      health={health[provider.id]}
      healthLoading={healthLoading}
      maskedKey={userProviderMap.get(provider.id)?.maskedKey ?? ''}
      apiKey={apiKeys[provider.id] || ''}
      onApiKeyChange={(val) => setApiKeys((prev) => ({ ...prev, [provider.id]: val }))}
      showKey={showKeys[provider.id] || false}
      onToggleShowKey={() =>
        setShowKeys((prev) => ({ ...prev, [provider.id]: !prev[provider.id] }))
      }
      saving={saving[provider.id] || false}
      message={saveMessages[provider.id] || null}
      onConnect={() =>
        handleConnect(provider.id, apiKeys[provider.id]?.trim() || '', providerOptions[provider.id])
      }
      onRequestDisconnect={() => requestDisconnect(provider.id)}
      onTestConnection={() => {
        const key = apiKeys[provider.id]?.trim();
        if (key) void testConnection(provider.id, key);
      }}
      testing={testing[provider.id] || false}
      options={providerOptions[provider.id] || {}}
      onOptionsChange={(opts) => setProviderOptions((prev) => ({ ...prev, [provider.id]: opts }))}
      advancedOpen={advancedOpen[provider.id] || false}
      onToggleAdvanced={() =>
        setAdvancedOpen((prev) => ({ ...prev, [provider.id]: !prev[provider.id] }))
      }
      codexConnecting={withCodex ? codexConnecting : false}
      onCodexConnect={withCodex ? handleCodexStart : () => {}}
      onManageModels={isConnected(provider.id) ? () => onManageModels(provider.id) : undefined}
      enabled={userProviderMap.get(provider.id)?.enabled !== false}
      onToggleEnabled={(on) => {
        setSwitchError(null);
        setProviderEnabled(provider.id, on).catch(() =>
          setSwitchError(t('settings.providerRow.switchError', { name: provider.name }))
        );
      }}
      modelSummary={summaryOf(provider.id)}
      defaultOpen={defaultOpen}
    />
  );

  return (
    <section aria-labelledby={headingId}>
      <SectionHead
        id={headingId}
        title={t('settings.tabs.providers')}
        description={t('settings.providers.desc')}
      />

      {codexNotice && (
        <div
          className="notice settings-block"
          data-tone={codexNotice.type === 'error' ? 'danger' : 'success'}
          role={codexNotice.type === 'error' ? 'alert' : 'status'}
        >
          <span>{codexNotice.text}</span>
          <button
            type="button"
            onClick={() => setCodexNotice(null)}
            className="notice__close"
            aria-label={t('settings.dismissNotice')}
          >
            <Icon name="x" size={16} />
          </button>
        </div>
      )}

      <AgentProviders />

      {/* Nothing to count or search when the list failed to load. */}
      {!providersError && (
        <div className="providers__toolbar settings-block">
          {/* Counts only once they are true (never «0 de 0» while loading). */}
          <p
            className="providers__count"
            style={loading ? { visibility: 'hidden' } : undefined}
            aria-hidden={loading || undefined}
          >
            <span className="status" data-tone={connectedCount > 0 ? 'ok' : undefined}>
              {t('settings.connectedCount', { count: connectedCount })}
            </span>
            {inactiveCount > 0 && (
              <span className="row__meta">
                {t('settings.inactiveCount', { count: inactiveCount })}
              </span>
            )}
            <span className="row__meta">{t('settings.ofTotal', { total: providers.length })}</span>
          </p>
          <div className="providers__filters">
            <div className="providers__search">
              <Icon name="search" size={15} />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={t('settings.searchProviders')}
                aria-label={t('settings.searchProviders')}
                className="input"
              />
            </div>
            <div role="radiogroup" aria-label={t('settings.filter.label')} className="segmented">
              {(['all', 'connected', 'popular'] as const).map((f) => (
                <button
                  key={f}
                  type="button"
                  role="radio"
                  aria-checked={providerFilter === f}
                  onClick={() => setProviderFilter(f)}
                  className="segmented__option"
                >
                  {t(`settings.filter.${f}`)}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {switchError && (
        <div className="notice settings-block" data-tone="danger" role="alert">
          <span>{switchError}</span>
        </div>
      )}

      {providersError && (
        <LoadError
          className="settings-block"
          message={t('settings.providers.loadError')}
          onRetry={onRetry}
        />
      )}

      {loading && filteredPopular.length === 0 && filteredOther.length === 0 && (
        <div className="panel rows" aria-hidden>
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="row">
              <div
                className="animate-shimmer"
                style={{ height: 40, width: '100%', borderRadius: 8 }}
              />
            </div>
          ))}
        </div>
      )}

      {connectedCount === 0 && !loading && !isBrowsing && !providersError && (
        <div className="notice settings-block" data-tone="info">
          <div>
            <p className="row__title">{t('settings.empty.title')}</p>
            <p className="row__meta">{t('settings.empty.body')}</p>
          </div>
        </div>
      )}

      {nothingFound && (
        <div className="empty">
          <p className="empty__body">{t('settings.providers.noResults')}</p>
        </div>
      )}

      {connectedList.length > 0 && (
        <div className="settings-block">
          <h3 className="group-label">{t('settings.group.connected')}</h3>
          <ul className="panel rows">
            {connectedList.map((p) => renderRow(p, isPopularProvider(p.id)))}
          </ul>
        </div>
      )}

      {popularUnconnected.length > 0 && (
        <div className="settings-block">
          <h3 className="group-label">{t('settings.group.popular')}</h3>
          <ul className="panel rows">
            {popularUnconnected.map((p, i) =>
              renderRow(p, true, connectedCount === 0 && !isBrowsing && i === 0)
            )}
          </ul>
        </div>
      )}

      {otherUnconnected.length > 0 &&
        (isBrowsing || showAllProviders ? (
          <div className="settings-block">
            <h3 className="group-label">
              {isBrowsing ? t('settings.group.results') : t('settings.group.all')}
            </h3>
            <ul className="panel rows">{otherUnconnected.map((p) => renderRow(p, false))}</ul>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setShowAllProviders(true)}
            className="btn-secondary providers__more"
          >
            <Icon name="chevron-down" size={16} />
            {t('settings.showAll', { count: otherUnconnected.length })}
          </button>
        ))}
    </section>
  );
}
