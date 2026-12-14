import { useEffect, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { useProviders } from '../hooks/useProviders';
import { useSettings } from '../hooks/useSettings';
import { Icon } from './ui/Icon';
import { EyeIcon } from './auth/EyeIcon';

interface OnboardingConnectModalProps {
  /** Whether the modal is visible. */
  open: boolean;
  /** Called when the modal should close (backdrop click, Cancel, ESC, success). */
  onClose: () => void;
}

/**
 * "Conectar proveedor" — modal presentacional que aparece desde el CTA de
 * Onboarding Fase 1 (Fase 2.2). El usuario elige un provider popular y
 * pega una API key sin salir del welcome.
 *
 * Reusa `useSettings.handleConnect` (que ya hace POST /providers +
 * `clearIsNewFlag` + `emitProvidersChanged` del event bus de Fase 2.1).
 * Cero backend, cero migración.
 */
export function OnboardingConnectModal({ open, onClose }: OnboardingConnectModalProps) {
  const { t } = useTranslation();
  const { popularProviders, loading: providersLoading, error: providersError } = useProviders();
  const { handleConnect } = useSettings();

  const [providerId, setProviderId] = useState<string | null>(null);
  const [apiKey, setApiKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Reset state every time the modal opens. The dependency is `open`
  // only — NOT `popularProviders`, which is a fresh array reference on
  // every render (and would re-trigger the reset after every state
  // change, wiping user input).
  useEffect(() => {
    if (!open) return;
    setApiKey('');
    setError(null);
    setShowKey(false);
    setSubmitting(false);
  }, [open]);

  // Auto-pick the first popular provider when available. Separate effect
  // so it can react to `popularProviders` (e.g. if the list is still
  // loading on open) without clobbering user input. Only fires when no
  // provider is selected yet.
  useEffect(() => {
    if (open && !providerId && popularProviders[0]) {
      setProviderId(popularProviders[0].id);
    }
  }, [open, popularProviders, providerId]);

  if (!open) return null;

  const selectedProvider = popularProviders.find((p) => p.id === providerId) ?? null;
  // Button is always clickable. Empty/missing state is validated in
  // `handleSubmit` and shown as an inline error — same pattern as
  // `ConfirmActionModal`. Disabled by `submitting` (in-flight) only.
  const submittingBlocked = submitting;

  const handleSubmit = async () => {
    if (!providerId || !apiKey.trim()) {
      setError(t('onboarding.connect.errorEmpty'));
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      await handleConnect(providerId, apiKey.trim());
      // On success: handleConnect updates userProviders → onboarding.kind
      // becomes "hidden" → the CTA unmounts. We close the modal so the
      // user can see the (now populated) model selector immediately.
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('onboarding.connect.errorFallback'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      data-testid="onboarding-connect-modal"
      role="dialog"
      aria-modal="true"
      aria-label={t('onboarding.connect.aria')}
      className="dialog-scrim"
      onClick={() => {
        if (!submitting) onClose();
      }}
    >
      <div onClick={(e) => e.stopPropagation()} className="dialog">
        <div className="dialog__head" style={{ display: 'block' }}>
          <h2 className="dialog__title">{t('onboarding.connect.title')}</h2>
          <p className="dialog__desc">{t('onboarding.connect.body')}</p>
        </div>

        <div className="dialog__body">
          {/* Provider picker */}
          <p className="field__label mb-2">{t('onboarding.connect.providerLabel')}</p>
          {providersLoading && (
            <p role="status" className="field__hint">
              {t('onboarding.connect.loading')}
            </p>
          )}
          {providersError && !providersLoading && (
            <div role="alert" className="notice" data-tone="danger">
              <p>
                {providersError}.{' '}
                <Trans
                  i18nKey="onboarding.connect.errorSuffix"
                  components={{
                    link: (
                      <a
                        href="/settings"
                        className="underline underline-offset-2 font-medium"
                        style={{ color: 'var(--accent-text)' }}
                      />
                    ),
                  }}
                />
              </p>
            </div>
          )}
          {!providersLoading && !providersError && popularProviders.length === 0 && (
            <p className="field__hint">
              <Trans
                i18nKey="onboarding.connect.empty"
                components={{
                  link: (
                    <a
                      href="/settings"
                      className="underline underline-offset-2 font-medium"
                      style={{ color: 'var(--accent-text)' }}
                    />
                  ),
                }}
              />
            </p>
          )}
          {!providersLoading && popularProviders.length > 0 && (
            <div className="flex flex-wrap gap-2 mb-5">
              {popularProviders.map((p) => {
                const isSel = p.id === providerId;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => {
                      setProviderId(p.id);
                      setError(null);
                    }}
                    aria-pressed={isSel}
                    className="segmented__option"
                    style={{ border: '1px solid var(--border)' }}
                  >
                    {p.name}
                  </button>
                );
              })}
            </div>
          )}

          {/* API key input */}
          <div className="field">
            <label htmlFor="onboarding-connect-key" className="field__label">
              {t('onboarding.connect.apiKeyLabel')}
              {selectedProvider
                ? ` ${t('onboarding.connect.apiKeyOf', { name: selectedProvider.name })}`
                : ''}
            </label>
            <div className="input-wrap">
              <input
                id="onboarding-connect-key"
                data-testid="api-key-input"
                type={showKey ? 'text' : 'password'}
                value={apiKey}
                onChange={(e) => {
                  setApiKey(e.target.value);
                  if (error) setError(null);
                }}
                placeholder="sk-…"
                autoComplete="off"
                spellCheck={false}
                aria-invalid={error ? true : undefined}
                className="input"
                style={{ fontFamily: 'var(--font-mono)' }}
              />
              <button
                type="button"
                onClick={() => setShowKey((s) => !s)}
                aria-label={
                  showKey ? t('onboarding.connect.hideKey') : t('onboarding.connect.showKey')
                }
                className="icon-btn input-wrap__btn"
              >
                {showKey ? <Icon name="eye-off" size={16} /> : <EyeIcon />}
              </button>
            </div>
          </div>

          {error && (
            <p data-testid="onboarding-connect-error" role="alert" className="field__error mt-2">
              {error}
            </p>
          )}
        </div>

        <div className="dialog__foot">
          <button
            type="button"
            onClick={onClose}
            disabled={submittingBlocked}
            className="btn-ghost"
          >
            {t('onboarding.connect.cancel')}
          </button>
          <button
            type="button"
            onClick={handleSubmit}
            disabled={submittingBlocked}
            data-testid="onboarding-connect-submit"
            className="btn-primary"
          >
            {submittingBlocked
              ? t('onboarding.connect.submitLoading')
              : t('onboarding.connect.submit')}
          </button>
        </div>
      </div>
    </div>
  );
}
