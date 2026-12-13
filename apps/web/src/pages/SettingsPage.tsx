import { storage } from '../lib/storage';
import { useState, useMemo, useCallback, useRef, useEffect, type KeyboardEvent } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useTranslation, Trans } from 'react-i18next';
import { useProviders } from '../hooks/useProviders';
import { useProvidersHealth } from '../hooks/useProvidersHealth';
import { useSettings } from '../hooks/useSettings';
import { useModels } from '../hooks/useModels';
import { useCouncilConfig } from '../hooks/useCouncilConfig';
import { useGoogleIntegration } from '../hooks/useGoogleIntegration';
import { CouncilMembersModal } from '../components/CouncilMembersModal';
import { ActiveModelsModal } from '../components/ActiveModelsModal';
import { MemorySettingsSection } from '../components/MemorySettingsSection';
import { SkillsSettingsSection } from '../components/SkillsSettingsSection';
import { ConfirmActionModal } from '../components/ConfirmActionModal';
import { ConnectorsSection } from '../components/connectors/ConnectorsSection';
import type { GoogleOAuthNotice } from '../components/connectors/GoogleConnector';
import {
  AppearanceSection,
  ProfileSection,
  SessionsSection,
  useProfileLocaleSync,
} from '../components/settings/AccountSections';
import { ProvidersSection } from '../components/settings/ProvidersSection';
import { CouncilSection, ModelsSection } from '../components/settings/ModelSections';
import { SectionHead } from '../components/settings/SectionHead';
import { SectionBoundary } from '../components/settings/SectionBoundary';
import { DataSection } from '../components/settings/DataSection';
import { ComputerSection } from '../components/settings/ComputerSection';
import { useCapabilities } from '../hooks/useCapabilities';
import UsagePage from './UsagePage';
import {
  SETTINGS_TAB_GROUPS,
  resolveInitialSettingsTab,
  visibleSettingsTabs,
  settingsTabPath,
  type SettingsTab,
} from '../lib/settings-tabs';

const GROUP_START = new Set(SETTINGS_TAB_GROUPS.slice(1).map((group) => group[0]));

/** `?google=connected|error&reason=...` set by the Google connector callback. */
function readGoogleNotice(search: string): GoogleOAuthNotice | null {
  const params = new URLSearchParams(search);
  const google = params.get('google');
  if (google === 'connected') return { type: 'connected' };
  if (google === 'error') return { type: 'error', reason: params.get('reason') ?? undefined };
  return null;
}

function emailFromToken(token: string | null): string {
  if (!token) return '';
  try {
    const payload = JSON.parse(atob(token.split('.')[1]));
    return typeof payload.email === 'string' ? payload.email : '';
  } catch {
    return '';
  }
}

/**
 * Settings: a side list of sections on desktop (a scrollable strip above the
 * content on small screens) and one section at a time. Every section is
 * deep-linkable with `?tab=` (see lib/settings-tabs.ts).
 */
export default function SettingsPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const { t } = useTranslation();
  useProfileLocaleSync();
  const capabilities = useCapabilities();
  const TAB_ORDER = visibleSettingsTabs();

  const {
    providers,
    popularProviders,
    otherProviders,
    loading: providersLoading,
    error: providersError,
    refetch: refetchProviders,
  } = useProviders();
  const settings = useSettings();
  const { userProviders, userProviderMap, saving, pendingDisconnect } = settings;
  const {
    models,
    providerSummaries,
    autoSeats,
    error: modelsError,
    refetch: refetchModels,
  } = useModels();
  // Models and Council read both lists: a failure in either is said as such
  // (never as «Sin proveedores conectados»), with one «Reintentar» for both.
  const listsError = Boolean(providersError || modelsError);
  const retryLists = useCallback(() => {
    refetchProviders();
    refetchModels();
  }, [refetchProviders, refetchModels]);
  const { health, loading: healthLoading } = useProvidersHealth();
  const { config: councilConfig, updateConfig, deleteConfig } = useCouncilConfig();
  const googleIntegration = useGoogleIntegration();

  const [activeTab, setActiveTabState] = useState<SettingsTab>(() =>
    resolveInitialSettingsTab(location.pathname, location.search)
  );
  // Keep the URL in sync (replace, not push) so a reload or a shared link
  // reopens the same section without polluting history.
  const setActiveTab = useCallback(
    (tab: SettingsTab) => {
      setActiveTabState(tab);
      navigate(settingsTabPath(tab), { replace: true });
    },
    [navigate]
  );

  const [googleNotice, setGoogleNotice] = useState<GoogleOAuthNotice | null>(() =>
    readGoogleNotice(location.search)
  );
  // Drop the one-shot OAuth result params (and any legacy tab id) from the URL.
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const tab = params.get('tab');
    if (readGoogleNotice(location.search) || tab === 'integrations' || tab === 'mcp') {
      navigate(
        {
          pathname: '/settings',
          search: `?tab=${resolveInitialSettingsTab(location.pathname, location.search)}`,
        },
        { replace: true }
      );
    }
  }, [location.pathname, location.search, navigate]);

  const tabRefs = useRef<Partial<Record<SettingsTab, HTMLButtonElement | null>>>({});
  // WAI-ARIA tabs (vertical list on desktop, horizontal strip on mobile): the
  // arrow keys of both axes, Home and End move between sections.
  const onTabKeyDown = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let next: number | null = null;
    if (e.key === 'ArrowDown' || e.key === 'ArrowRight') next = (index + 1) % TAB_ORDER.length;
    else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft')
      next = (index - 1 + TAB_ORDER.length) % TAB_ORDER.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = TAB_ORDER.length - 1;
    if (next === null) return;
    e.preventDefault();
    const tab = TAB_ORDER[next]!;
    setActiveTab(tab);
    tabRefs.current[tab]?.focus();
  };
  // Keep the active item visible in the mobile strip.
  useEffect(() => {
    tabRefs.current[activeTab]?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [activeTab]);

  const [showCouncilModal, setShowCouncilModal] = useState(false);
  const [activeModelsProvider, setActiveModelsProvider] = useState<string | null>(null);

  const userEmail = useMemo(() => emailFromToken(storage.get('token')), []);
  const connectedProviders = useMemo(
    () => providers.filter((p) => userProviderMap.has(p.id)),
    [providers, userProviderMap]
  );
  const headingId = `settings-heading-${activeTab}`;

  return (
    <div className="page page--wide settings">
      <header className="page__head">
        <h1 className="page__title">{t('settings.title')}</h1>
      </header>

      <div className="settings__layout">
        <nav className="settings__nav" aria-label={t('settings.sectionsAria')}>
          <div role="tablist" aria-orientation="vertical" className="settings__tabs">
            {TAB_ORDER.map((tab, index) => {
              const active = activeTab === tab;
              return (
                <button
                  key={tab}
                  ref={(el) => {
                    tabRefs.current[tab] = el;
                  }}
                  type="button"
                  role="tab"
                  id={`settings-tab-${tab}`}
                  aria-selected={active}
                  aria-controls={`settings-panel-${tab}`}
                  tabIndex={active ? 0 : -1}
                  data-group-start={GROUP_START.has(tab) || undefined}
                  onClick={() => setActiveTab(tab)}
                  onKeyDown={(e) => onTabKeyDown(e, index)}
                  className="settings__tab"
                >
                  {t(`settings.tabs.${tab}`)}
                </button>
              );
            })}
          </div>
        </nav>

        <div
          role="tabpanel"
          id={`settings-panel-${activeTab}`}
          aria-labelledby={`settings-tab-${activeTab}`}
          className="settings__content"
          key={activeTab}
        >
          <SectionBoundary>
            {activeTab === 'profile' && <ProfileSection email={userEmail} headingId={headingId} />}
            {activeTab === 'appearance' && <AppearanceSection headingId={headingId} />}
            {activeTab === 'sessions' && <SessionsSection headingId={headingId} />}
            {activeTab === 'providers' && (
              <ProvidersSection
                headingId={headingId}
                settings={settings}
                providers={providers}
                popularProviders={popularProviders}
                otherProviders={otherProviders}
                providersLoading={providersLoading}
                providersError={providersError}
                onRetry={refetchProviders}
                health={health}
                healthLoading={healthLoading}
                onManageModels={setActiveModelsProvider}
                modelSummaries={providerSummaries}
              />
            )}
            {activeTab === 'models' && (
              <ModelsSection
                headingId={headingId}
                connected={connectedProviders}
                summaries={providerSummaries}
                onManage={setActiveModelsProvider}
                loadError={listsError}
                onRetry={retryLists}
              />
            )}
            {activeTab === 'council' && (
              <CouncilSection
                headingId={headingId}
                config={councilConfig}
                models={models}
                providers={providerSummaries}
                autoIds={autoSeats.council}
                enabledCount={userProviders.filter((p) => p.enabled !== false).length}
                onEdit={() => setShowCouncilModal(true)}
                onReset={() => void deleteConfig()}
                loadError={listsError}
                onRetry={retryLists}
              />
            )}
            {activeTab === 'connectors' && (
              <ConnectorsSection
                headingId={headingId}
                google={googleIntegration}
                notice={googleNotice}
                onDismissNotice={() => setGoogleNotice(null)}
              />
            )}
            {activeTab === 'computer' && (
              <ComputerSection
                headingId={headingId}
                kind={capabilities.computerKind}
                edition={capabilities.edition}
                pool={capabilities.computerPool}
                ready={capabilities.loaded}
              />
            )}
            {activeTab === 'skills' && <SkillsSettingsSection headingId={headingId} />}
            {activeTab === 'memory' && <MemorySettingsSection headingId={headingId} />}
            {activeTab === 'data' && <DataSection headingId={headingId} />}
            {activeTab === 'usage' && (
              <section aria-labelledby={headingId}>
                <SectionHead
                  id={headingId}
                  title={t('settings.tabs.usage')}
                  description={t('settings.usage.desc')}
                />
                <UsagePage embedded />
              </section>
            )}
          </SectionBoundary>
        </div>
      </div>

      <CouncilMembersModal
        open={showCouncilModal}
        onClose={() => setShowCouncilModal(false)}
        models={models}
        providers={providerSummaries}
        autoIds={autoSeats.council}
        currentConfig={councilConfig}
        onSave={(modelIds, mode) => updateConfig(modelIds, mode)}
        onReset={() => deleteConfig()}
      />

      <ActiveModelsModal
        providerId={activeModelsProvider}
        providerName={
          providers.find((p) => p.id === activeModelsProvider)?.name ?? activeModelsProvider ?? ''
        }
        onClose={() => setActiveModelsProvider(null)}
      />

      {pendingDisconnect && (
        <ConfirmActionModal
          title={t('settings.disconnect.title')}
          message={
            <Trans
              i18nKey="settings.disconnect.message"
              values={{
                name:
                  providers.find((p) => p.id === pendingDisconnect.providerId)?.name ??
                  pendingDisconnect.name,
              }}
              components={{ strong: <strong style={{ color: 'var(--text-1)' }} /> }}
            />
          }
          confirmLabel={t('settings.disconnect.confirm')}
          cancelLabel={t('settings.disconnect.cancel')}
          destructive
          loading={saving[pendingDisconnect.providerId] || false}
          onCancel={() => settings.setPendingDisconnect(null)}
          onConfirm={settings.handleDisconnectConfirmed}
        />
      )}
    </div>
  );
}
