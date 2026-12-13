import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { getInitials } from '../lib/initials';
import { CODEX_ENABLED } from '../lib/features';
import { getProviderGuide } from '../lib/provider-guides';
import { keyTestError } from '../lib/settings-errors';
import type { ProviderHealth } from '../hooks/useProvidersHealth';
import { Icon } from './ui/Icon';

const DEFAULT_ENDPOINTS: Record<string, string> = {
  groq: 'https://api.groq.com/openai/v1',
  mistral: 'https://api.mistral.ai/v1',
  togetherai: 'https://api.together.xyz/v1',
  'fireworks-ai': 'https://api.fireworks.ai/inference/v1',
  deepseek: 'https://api.deepseek.com/v1',
  openrouter: 'https://openrouter.ai/api/v1',
  perplexity: 'https://api.perplexity.ai',
  cohere: 'https://api.cohere.ai/compatibility/v1',
  xai: 'https://api.x.ai/v1',
  minimax: 'https://api.minimax.chat/v1',
  'minimax-coding-plan': 'https://api.minimax.chat/v1',
  azure: 'https://api.openai.azure.com',
};

export interface ProviderRowProps {
  provider: {
    id: string;
    name: string;
    npm: string;
    doc: string;
    env: string[];
    modelCount: number;
    popular?: boolean;
    models?: Array<{
      id: string;
      name: string;
      description: string;
      capabilities: string[];
    }>;
  };
  isConnected: boolean;
  /** Live health of this provider (only meaningful when connected). */
  health?: ProviderHealth;
  /** True while the health map is still loading — renders a "checking" dot. */
  healthLoading?: boolean;
  maskedKey: string;
  userOptions?: string;
  apiKey: string;
  showKey: boolean;
  onToggleShowKey: () => void;
  onApiKeyChange: (val: string) => void;
  onConnect: () => void;
  onTestConnection: () => void;
  onRequestDisconnect: () => void;
  onCodexConnect: () => void;
  saving: boolean;
  testing: boolean;
  codexConnecting: boolean;
  message: { text: string; type: 'success' | 'error' } | null;
  advancedOpen: boolean;
  onToggleAdvanced: () => void;
  options: { baseURL?: string; headers?: string; endpoint?: string };
  onOptionsChange: (opts: { baseURL?: string; headers?: string; endpoint?: string }) => void;
  /** Opens the "Modelos activos" dialog for this connected provider. */
  onManageModels?: () => void;
  /** «Activo / Inactivo» (connected only). Undefined/true = active. */
  enabled?: boolean;
  /** Switches the provider on or off without disconnecting it. */
  onToggleEnabled?: (enabled: boolean) => void;
  /** «N de M modelos activos» for a connected provider (from /providers/connected). */
  modelSummary?: { total: number; active: number };
  /**
   * Whether the key form starts open. Long lists keep rows collapsed (one
   * «Añadir clave» button each); a single highlighted provider opens.
   */
  defaultOpen?: boolean;
}

function providerLogoUrl(providerId: string): string {
  return `https://models.dev/logos/${providerId}.svg`;
}

function parseProviderOptions(options?: string): Record<string, unknown> {
  if (!options) return {};
  try {
    const parsed = JSON.parse(options);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function ProviderLogo({ id, name }: { id: string; name: string }) {
  const [failed, setFailed] = useState(false);
  return (
    <span className="provider__logo" aria-hidden>
      {failed ? (
        <span>{getInitials(name)}</span>
      ) : (
        <img src={providerLogoUrl(id)} alt="" onError={() => setFailed(true)} />
      )}
    </span>
  );
}

/**
 * Health of a connected provider: reachable, failing (the label carries the
 * error) or still checking. Renders nothing until there is a signal.
 */
function HealthDot({ health, loading }: { health?: ProviderHealth; loading?: boolean }) {
  const { t } = useTranslation();
  if (!health) {
    if (!loading) return null;
    return (
      <span
        role="img"
        aria-label={t('settings.providerRow.health.checking')}
        title={t('settings.providerRow.health.checkingTitle')}
        className="health-dot"
        data-tone="checking"
      />
    );
  }
  const label = health.ok
    ? t('settings.providerRow.health.operational')
    : t('settings.providerRow.health.unavailable', {
        error: keyTestError(health.error),
      });
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className="health-dot"
      data-tone={health.ok ? 'ok' : 'error'}
    />
  );
}

export function ProviderRow({
  provider,
  isConnected,
  health,
  healthLoading,
  maskedKey,
  userOptions,
  apiKey,
  showKey,
  onToggleShowKey,
  onApiKeyChange,
  onConnect,
  onTestConnection,
  onRequestDisconnect,
  onCodexConnect,
  saving,
  testing,
  codexConnecting,
  message,
  advancedOpen,
  onToggleAdvanced,
  options,
  onOptionsChange,
  onManageModels,
  enabled = true,
  onToggleEnabled,
  modelSummary,
  defaultOpen = false,
}: ProviderRowProps) {
  const { t } = useTranslation();
  const ids = useId();
  const [open, setOpen] = useState(defaultOpen);
  const connectedOptions = parseProviderOptions(userOptions);
  const usesCodex = connectedOptions.authType === 'codex';
  const primaryEnv = provider.env[0];
  const guide = getProviderGuide(provider.id);
  // A typed key or a pending message keeps the form visible.
  const formOpen = !isConnected && (open || Boolean(apiKey) || Boolean(message));
  const titleId = `${ids}-title`;
  const formId = `${ids}-form`;

  return (
    <li
      className="provider"
      aria-labelledby={titleId}
      data-connected={isConnected}
      data-enabled={isConnected ? enabled : undefined}
    >
      <div className="provider__head">
        <ProviderLogo id={provider.id} name={provider.name} />
        <div className="row__main">
          <div className="connector__name">
            <h3 id={titleId} className="row__title">
              {provider.name}
            </h3>
            {isConnected && enabled && (
              // «Conectado» is always the success green; only a failing key
              // says so in danger, with its own words (never a red «Conectado»).
              <span className="provider__state" data-tone={health && !health.ok ? 'error' : 'ok'}>
                <HealthDot health={health} loading={healthLoading} />
                {health && !health.ok
                  ? t('settings.providerRow.connectionError')
                  : t('settings.providerRow.connected')}
              </span>
            )}
            {isConnected && !enabled && (
              <span className="provider__state" data-tone="off">
                {t('settings.providerRow.inactive')}
              </span>
            )}
            {usesCodex && <span className="chip">{t('settings.providerRow.chatGptOAuth')}</span>}
            {!isConnected && guide?.freeTier && (
              <span className="chip">{t('settings.providerRow.freeTierChip')}</span>
            )}
          </div>
          <p className="row__meta">
            {isConnected && modelSummary
              ? t('settings.providerRow.activeOfTotal', {
                  active: modelSummary.active,
                  count: modelSummary.total,
                })
              : t(
                  `settings.providerRow.modelCount_${provider.modelCount === 1 ? 'one' : 'other'}`,
                  {
                    count: provider.modelCount,
                  }
                )}
            {isConnected && (
              <>
                {' · '}
                <span className="provider__key">{maskedKey}</span>
                {userOptions && !usesCodex && ` · ${t('settings.providerRow.customConfig')}`}
              </>
            )}
            {provider.doc && (
              <>
                {' · '}
                <a href={provider.doc} target="_blank" rel="noopener noreferrer" className="link">
                  {t('settings.providerRow.docs')}
                  <span className="sr-only"> {t('onboarding.wizard.opensNewTab')}</span>
                </a>
              </>
            )}
          </p>
          {/* A failing key says why and what to do, in words (not only in the dot's tooltip). */}
          {isConnected && enabled && health && !health.ok && (
            <p className="row__meta provider__health-error">{keyTestError(health.error)}</p>
          )}
        </div>
        <div className="row__actions">
          {isConnected ? (
            <>
              {onToggleEnabled && (
                <span className="provider__switch">
                  <span className="provider__switch-label" aria-hidden>
                    {enabled
                      ? t('settings.providerRow.active')
                      : t('settings.providerRow.inactive')}
                  </span>
                  <button
                    type="button"
                    role="switch"
                    className="switch"
                    aria-checked={enabled}
                    aria-label={t('settings.providerRow.enabledAria', { name: provider.name })}
                    title={
                      enabled
                        ? t('settings.providerRow.disableHint')
                        : t('settings.providerRow.enableHint')
                    }
                    disabled={saving}
                    onClick={() => onToggleEnabled(!enabled)}
                  />
                </span>
              )}
              {onManageModels && (
                <button type="button" className="btn-secondary btn-sm" onClick={onManageModels}>
                  {t('settings.providerRow.activeModels')}
                </button>
              )}
              <button
                type="button"
                onClick={onRequestDisconnect}
                disabled={saving}
                className="btn-ghost btn-sm"
                aria-label={t('settings.providerRow.disconnectAria')}
              >
                {saving ? '…' : t('settings.providerRow.disconnect')}
              </button>
            </>
          ) : (
            !formOpen && (
              <button
                type="button"
                className="btn-secondary btn-sm"
                aria-expanded={false}
                aria-controls={formId}
                onClick={() => setOpen(true)}
              >
                {t('settings.providerRow.addKey')}
              </button>
            )
          )}
        </div>
      </div>

      {formOpen && (
        <div id={formId} className="provider__body">
          {provider.id === 'openai' && CODEX_ENABLED && (
            <div className="notice" data-tone="info">
              <div>
                <p className="row__title">{t('settings.providerRow.codexTitle')}</p>
                <p className="row__meta">{t('settings.providerRow.codexBody')}</p>
              </div>
              <button
                type="button"
                onClick={onCodexConnect}
                disabled={codexConnecting}
                className="btn-primary btn-sm"
              >
                {codexConnecting
                  ? t('settings.providerRow.codexConnecting')
                  : t('settings.providerRow.codexConnect')}
              </button>
            </div>
          )}

          {guide?.keyUrl && (
            <p data-testid={`provider-get-key-${provider.id}`} className="provider__guide">
              <a href={guide.keyUrl} target="_blank" rel="noopener noreferrer" className="link">
                {t('settings.providerRow.getKey', { name: provider.name })}
                <span className="sr-only"> {t('onboarding.wizard.opensNewTab')}</span>
                <Icon name="arrow-right" size={13} className="provider__out" />
              </a>
              {' · '}
              {t('settings.providerRow.billedByProvider', { name: provider.name })}
              {guide.freeTier && ` ${t('settings.providerRow.freeTier')}`}
            </p>
          )}

          <form
            className="provider__form"
            onSubmit={(e) => {
              e.preventDefault();
              if (apiKey.trim() && !saving) onConnect();
            }}
          >
            <div className="provider__key-field">
              <input
                type={showKey ? 'text' : 'password'}
                value={apiKey}
                autoComplete="off"
                spellCheck={false}
                onChange={(e) => onApiKeyChange(e.target.value)}
                aria-label={t('settings.providerRow.apiKeyAria', { name: provider.name })}
                aria-invalid={message?.type === 'error' ? true : undefined}
                placeholder={
                  primaryEnv
                    ? t('settings.providerRow.apiKeyPlaceholder', { env: primaryEnv })
                    : t('settings.providerRow.apiKeyPlaceholderGeneric')
                }
                className="input"
              />
              {apiKey && (
                <button
                  type="button"
                  onClick={onToggleShowKey}
                  className="provider__reveal"
                  title={
                    showKey ? t('settings.providerRow.hideKey') : t('settings.providerRow.showKey')
                  }
                  aria-label={
                    showKey ? t('settings.providerRow.hideKey') : t('settings.providerRow.showKey')
                  }
                  aria-pressed={showKey}
                >
                  <Icon name={showKey ? 'eye-off' : 'eye'} size={16} />
                </button>
              )}
            </div>
            <button type="submit" disabled={!apiKey.trim() || saving} className="btn-primary">
              {saving ? t('settings.providerRow.connecting') : t('settings.providerRow.connect')}
            </button>
            {apiKey.trim() && !saving && (
              <button
                type="button"
                onClick={onTestConnection}
                disabled={testing}
                className="btn-secondary"
              >
                {testing ? t('settings.providerRow.testing') : t('settings.providerRow.test')}
              </button>
            )}
          </form>

          {message && (
            <p
              role={message.type === 'error' ? 'alert' : 'status'}
              className="status"
              data-tone={message.type === 'success' ? 'ok' : 'error'}
            >
              {message.text}
            </p>
          )}

          <button
            type="button"
            onClick={onToggleAdvanced}
            className="link-btn"
            data-tone="quiet"
            aria-expanded={advancedOpen}
          >
            <Icon name={advancedOpen ? 'chevron-down' : 'chevron-right'} size={14} />
            {advancedOpen
              ? t('settings.providerRow.advancedHide')
              : t('settings.providerRow.advancedShow')}
          </button>

          {advancedOpen && (
            <div className="provider__advanced">
              <dl className="provider__facts">
                <div>
                  <dt>{t('settings.providerRow.package')}</dt>
                  <dd>
                    <code>{provider.npm}</code>
                  </dd>
                </div>
                <div>
                  <dt>{t('settings.providerRow.defaultEndpoint')}</dt>
                  <dd>
                    <code>
                      {DEFAULT_ENDPOINTS[provider.id] ?? t('settings.providerRow.standardEndpoint')}
                    </code>
                  </dd>
                </div>
              </dl>
              <div className="field">
                <label htmlFor={`${ids}-base`} className="field__label">
                  {t('settings.providerRow.customBaseUrl')}
                </label>
                <input
                  id={`${ids}-base`}
                  type="text"
                  value={options.baseURL ?? ''}
                  onChange={(e) => onOptionsChange({ ...options, baseURL: e.target.value })}
                  placeholder="https://api.example.com/v1"
                  className="input"
                />
              </div>
              <div className="field">
                <label htmlFor={`${ids}-endpoint`} className="field__label">
                  {t('settings.providerRow.customEndpointPath')}
                </label>
                <input
                  id={`${ids}-endpoint`}
                  type="text"
                  value={options.endpoint ?? ''}
                  onChange={(e) => onOptionsChange({ ...options, endpoint: e.target.value })}
                  placeholder="/v1/chat/completions"
                  className="input"
                />
              </div>
              <div className="field">
                <label htmlFor={`${ids}-headers`} className="field__label">
                  {t('settings.providerRow.customHeadersJson')}
                </label>
                <textarea
                  id={`${ids}-headers`}
                  value={options.headers ?? ''}
                  onChange={(e) => onOptionsChange({ ...options, headers: e.target.value })}
                  placeholder='{"X-Custom-Header": "value"}'
                  rows={3}
                  className="input provider__code"
                />
              </div>
            </div>
          )}
        </div>
      )}
    </li>
  );
}
