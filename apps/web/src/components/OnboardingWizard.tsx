import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Link } from 'react-router-dom';
import { Trans, useTranslation } from 'react-i18next';
import { useProviders } from '../hooks/useProviders';
import { useSettings } from '../hooks/useSettings';
import { useModels } from '../hooks/useModels';
import { useDialogA11y } from '../hooks/useDialogA11y';
import { CODEX_ENABLED } from '../lib/features';
import {
  apiKeyPlaceholder,
  getProviderGuide,
  sortProvidersForOnboarding,
} from '../lib/provider-guides';
import { settingsTabPath } from '../lib/settings-tabs';
import { errorKind } from '../lib/human-error';
import { isNetworkError } from '../lib/auth-errors';
import { Icon } from './ui/Icon';
import { EyeIcon } from './auth/EyeIcon';

type WizardStep = 1 | 2 | 3 | 4;
type ValidationResult = 'idle' | 'validating' | 'success' | 'error';

interface OnboardingWizardProps {
  /** Whether the wizard is visible. */
  open: boolean;
  /** Called when the user dismisses the wizard without completing it. */
  onClose: () => void;
  /**
   * Called when the user finishes the wizard (step 4 "Empezar a chatear").
   * The parent typically sets the selected model in state + localStorage
   * and dismisses the wizard.
   */
  onCompleted: (providerId: string, modelId: string) => void | Promise<void>;
}

/**
 * "Onboarding Wizard" — modal multi-paso (4 steps) que guía al usuario nuevo
 * desde "veo el CTA" hasta "estoy chateando con un modelo" sin salir de `/`.
 *
 * Reemplaza al modal inline de Fase 2.2 (`OnboardingConnectModal`) como
 * la única vía de onboarding desde el welcome. El modal inline queda en
 * el código como quick-connect alternativo.
 *
 * Steps:
 *   1. Provider  — elegir uno de los 4-6 populares (cards, no chips)
 *   2. Auth      — API key paste, o rama OAuth para openai (Codex)
 *   3. Validate  — usa `useSettings.testConnection` (ya existe)
 *   4. Default   — auto-pick primer popular del provider, user puede cambiar
 *
 * El wizard NO persiste el progreso: cerrar = empezar de nuevo. Por eso, desde
 * el paso 2 (ya hay una clave escrita) un clic fuera del panel no lo cierra;
 * «Cancelar» / «Atrás» y Escape siguen ahí.
 *
 * El paso 3 comprueba la clave solo, al entrar: la prueba es real (el hook
 * rechaza cuando el proveedor dice que no) y su error se dice en una frase
 * humana, con el texto del proveedor plegado en «Detalles».
 */

type KeyErrorKind = 'auth' | 'quota' | 'rateLimit' | 'network' | 'timeout' | 'generic';

/** The provider's raw refusal → one of the human sentences of step 3. */
function keyErrorKind(err: unknown): KeyErrorKind {
  if (isNetworkError(err)) return 'network';
  const kind = errorKind(err instanceof Error ? err.message : '');
  return kind === 'auth' ||
    kind === 'quota' ||
    kind === 'rateLimit' ||
    kind === 'network' ||
    kind === 'timeout'
    ? kind
    : 'generic';
}

/** The raw text worth folding under «Detalles». */
function rawDetail(err: unknown): string | null {
  const text = err instanceof Error ? err.message.trim() : '';
  return text || null;
}
export function OnboardingWizard({ open, onClose, onCompleted }: OnboardingWizardProps) {
  const { t } = useTranslation();
  const {
    popularProviders: rawPopularProviders,
    loading: providersLoading,
    error: providersError,
  } = useProviders();
  // Free tiers and simple single-key sign-ups first; cloud-credential
  // providers (Bedrock, Azure) last: they are a poor first experience.
  const popularProviders = useMemo(
    () => sortProvidersForOnboarding(rawPopularProviders),
    [rawPopularProviders]
  );
  const panelRef = useRef<HTMLDivElement>(null);
  const { handleConnect, handleCodexStart, testConnection, codexConnecting } = useSettings();
  const { models, loading: modelsLoading, refetch: refetchModels } = useModels();

  // Wizard state
  const [currentStep, setCurrentStep] = useState<WizardStep>(1);
  const [selectedProvider, setSelectedProvider] = useState<string | null>(null);
  const [apiKey, setApiKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [advancedOptions, setAdvancedOptions] = useState<{
    baseURL?: string;
    headers?: string;
    endpoint?: string;
  }>({});
  const [validationResult, setValidationResult] = useState<ValidationResult>('idle');
  const [validationError, setValidationError] = useState<KeyErrorKind | null>(null);
  const [validationDetail, setValidationDetail] = useState<string | null>(null);
  const [defaultModelId, setDefaultModelId] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitDetail, setSubmitDetail] = useState<string | null>(null);
  // Tracks the step 3 → 4 in-flight connect so the Siguiente button
  // shows "Conectando…" and is disabled. (2026-06-14 fix.)
  const [connecting, setConnecting] = useState(false);

  // OAuth (Codex) is the openai path ONLY when enabled. On hosted instances
  // (VITE_CODEX_ENABLED=false) the localhost loopback callback can't work, so
  // openai falls back to the normal API-key flow like any other provider.
  const isOAuthProvider = CODEX_ENABLED && selectedProvider === 'openai';

  // Reset state on every open (close + reopen starts fresh).
  useEffect(() => {
    if (!open) return;
    setCurrentStep(1);
    setSelectedProvider(null);
    setApiKey('');
    setShowKey(false);
    setShowAdvanced(false);
    setAdvancedOptions({});
    setValidationResult('idle');
    setValidationError(null);
    setValidationDetail(null);
    setDefaultModelId(null);
    setSubmitting(false);
    setSubmitError(null);
    setSubmitDetail(null);
  }, [open]);

  // Auto-pick the first popular on step 1 if none selected.
  useEffect(() => {
    if (open && currentStep === 1 && !selectedProvider && popularProviders[0]) {
      setSelectedProvider(popularProviders[0].id);
    }
  }, [open, currentStep, popularProviders, selectedProvider]);


  // When entering step 4, auto-pick the first model of the connected
  // provider (from the most recent useModels fetch).
  useEffect(() => {
    if (currentStep !== 4 || !selectedProvider) return;
    const providerModels = models.filter((m) => m.provider === selectedProvider);
    if (providerModels.length > 0 && !defaultModelId) {
      setDefaultModelId(providerModels[0].id);
    }
  }, [currentStep, selectedProvider, models, defaultModelId]);

  // ── Step 3: validate ────────────────────────────────────────────────────

  // Only the latest check may answer (going back and editing the key while a
  // check runs must not show the old key's verdict).
  const checkRun = useRef(0);
  const handleValidate = useCallback(async () => {
    if (!selectedProvider || !apiKey.trim()) return;
    const run = ++checkRun.current;
    setValidationResult('validating');
    setValidationError(null);
    setValidationDetail(null);
    try {
      // strict: a refused key rejects (the hook alone only records it).
      await testConnection(selectedProvider, apiKey.trim(), { strict: true });
      if (run !== checkRun.current) return;
      setValidationResult('success');
    } catch (err) {
      if (run !== checkRun.current) return;
      setValidationResult('error');
      setValidationError(keyErrorKind(err));
      setValidationDetail(rawDetail(err));
    }
  }, [selectedProvider, apiKey, testConnection]);

  // Entering step 3 runs the check by itself: the step exists only to
  // confirm the key, so it never waits for a click. A new key (back to
  // step 2 and changed) checks again; StrictMode's double effect does not.
  const checkedKey = useRef<string | null>(null);
  useEffect(() => {
    if (currentStep !== 3) {
      checkedKey.current = null;
      checkRun.current += 1;
      return;
    }
    const signature = `${selectedProvider}:${apiKey.trim()}`;
    if (checkedKey.current === signature) return;
    checkedKey.current = signature;
    void handleValidate();
  }, [currentStep, selectedProvider, apiKey, handleValidate]);

  useDialogA11y({ open, dialogRef: panelRef, onClose, canClose: !submitting && !connecting });

  if (!open) return null;

  const selectedProviderData = popularProviders.find((p) => p.id === selectedProvider) ?? null;
  const selectedGuide = getProviderGuide(selectedProvider);
  const selectedName = selectedProviderData?.name ?? selectedProvider ?? '';
  const keyHelpUrl = selectedGuide?.keyUrl ?? (selectedProviderData?.doc || null);

  // ── Step navigation helpers ──────────────────────────────────────────────

  const goNext = () => {
    if (currentStep < 4) setCurrentStep((s) => (s + 1) as WizardStep);
  };
  const goBack = () => {
    if (currentStep > 1) setCurrentStep((s) => (s - 1) as WizardStep);
  };

  const handleSkipValidation = () => {
    checkRun.current += 1; // a check still running no longer answers
    setValidationResult('success'); // allow advancing
  };

  // ── Step 3 → Step 4 transition: connect the provider (2026-06-14 fix) ──
  //
  // Earlier this used to be in `handleFinish` (step 4 click). The problem
  // was that step 4 reads its model list from `useModels` (which holds
  // the user's connected providers) — so the user would arrive at
  // step 4 BEFORE the provider was connected, see an empty list
  // ("No hay modelos activos para X"), and the Empezar button would
  // be disabled. The fix: connect here in the step 3 → 4
  // transition. The Fase 2.1 event bus fires `useModels` refetch
  // automatically, and we also call `refetchModels()` explicitly as
  // belt-and-suspenders so step 4 has the list ready when it mounts.
  const handleAdvanceFromValidate = async () => {
    if (!selectedProvider || !apiKey.trim()) return;
    if (validationResult !== 'success') return;
    setConnecting(true);
    setSubmitError(null);
    setSubmitDetail(null);
    try {
      const options: Record<string, unknown> = {};
      if (showAdvanced) {
        if (advancedOptions.baseURL) options.baseURL = advancedOptions.baseURL;
        if (advancedOptions.headers) options.headers = advancedOptions.headers;
        if (advancedOptions.endpoint) options.endpoint = advancedOptions.endpoint;
      }
      await handleConnect(
        selectedProvider,
        apiKey.trim(),
        Object.keys(options).length > 0 ? options : undefined,
        { strict: true }
      );
      await refetchModels();
      setCurrentStep(4);
    } catch (err) {
      // One human sentence; the server's own words stay folded.
      setSubmitError(
        isNetworkError(err) ? t('auth.errors.offline') : t('onboarding.wizard.connectErrorFallback')
      );
      setSubmitDetail(rawDetail(err));
    } finally {
      setConnecting(false);
    }
  };

  // ── Step 4: finalize ─────────────────────────────────────────────────────

  const handleFinish = async () => {
    if (!selectedProvider || !defaultModelId) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      // Connection was already done in `handleAdvanceFromValidate`
      // (step 3 → 4 transition). All that's left is to lock in the
      // default model and close the wizard.
      await onCompleted(selectedProvider, defaultModelId);
      onClose();
    } finally {
      setSubmitting(false);
    }
  };

  const handleCodex = async () => {
    if (!selectedProvider) return;
    try {
      await handleCodexStart();
    } catch {
      // The error is already surfaced via codexNotice in useSettings.
    }
  };

  /** Arrow keys move the choice inside the provider radio group. */
  const onProviderKey = (e: KeyboardEvent<HTMLButtonElement>, idx: number) => {
    const delta =
      e.key === 'ArrowDown' || e.key === 'ArrowRight'
        ? 1
        : e.key === 'ArrowUp' || e.key === 'ArrowLeft'
          ? -1
          : 0;
    if (!delta || popularProviders.length === 0) return;
    e.preventDefault();
    const next = (idx + delta + popularProviders.length) % popularProviders.length;
    setSelectedProvider(popularProviders[next]!.id);
    const group = e.currentTarget.parentElement;
    (group?.children[next] as HTMLElement | undefined)?.focus();
  };

  const stepTitle = (() => {
    switch (currentStep) {
      case 1:
        return t('onboarding.wizard.step1Title');
      case 2:
        return t('onboarding.wizard.step2Title');
      case 3:
        return t('onboarding.wizard.step3Title');
      case 4:
        return t('onboarding.wizard.step4Title');
    }
  })();

  const nextDisabled =
    (currentStep === 1 && !selectedProvider) ||
    (currentStep === 2 && !isOAuthProvider && !apiKey.trim()) ||
    (currentStep === 3 && (validationResult !== 'success' || connecting));

  // ── Render ──────────────────────────────────────────────────────────────

  const providerModels = models.filter((m) => m.provider === selectedProvider);

  return (
    <div
      data-testid="onboarding-wizard"
      role="dialog"
      aria-modal="true"
      aria-labelledby="onboarding-wizard-title"
      className="dialog-scrim"
      onClick={() => {
        // From step 2 on there is a key typed: a stray click outside must
        // not throw it away (the wizard keeps no progress).
        if (!submitting && currentStep === 1) onClose();
      }}
    >
      <div
        ref={panelRef}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        className="dialog dialog--md outline-none"
      >
        {/* Header: progress + title */}
        <div className="dialog__head" style={{ display: 'block' }}>
          <div
            data-testid="onboarding-wizard-stepper"
            className="wizard-steps"
            aria-label={t('onboarding.wizard.stepAria', { current: currentStep })}
          >
            {[1, 2, 3, 4].map((step) => (
              <div
                key={step}
                aria-current={step === currentStep ? 'step' : undefined}
                data-testid={`step-indicator-${step}`}
                data-done={step <= currentStep}
                className="wizard-steps__bar"
              />
            ))}
          </div>
          <p className="wizard-step-label">
            {t('onboarding.wizard.stepLabel', { current: currentStep })}
          </p>
          <h2 id="onboarding-wizard-title" className="dialog__title" style={{ marginTop: 2 }}>
            {stepTitle}
          </h2>
        </div>

        {/* Body */}
        <div
          data-testid={`wizard-step-${currentStep}-body`}
          className="dialog__body flex-1 min-h-0"
        >
          {/* Submit / connect error: at the top of the body so it shows in
              ANY step (a failed connect happens on the step 3 → 4 move). */}
          {submitError && (
            <div className="notice mb-4" data-tone="danger">
              <div>
                <p data-testid="wizard-submit-error" role="alert">
                  {submitError}
                </p>
                {submitDetail && (
                  <details className="res__detail">
                    <summary>{t('onboarding.wizard.step3Detail')}</summary>
                    <p className="meta res__raw">{submitDetail}</p>
                  </details>
                )}
              </div>
            </div>
          )}

          {/* ── STEP 1: Provider picker ──────────────────────────────────── */}
          {currentStep === 1 && (
            <div>
              {/* What an API key is + who pays: the main first-run barrier. */}
              <div data-testid="wizard-api-key-explainer" className="wizard-explainer mb-5">
                <p className="wizard-explainer__title">{t('onboarding.wizard.explainTitle')}</p>
                <p style={{ color: 'var(--text-2)' }}>{t('onboarding.wizard.explainBody')}</p>
                <p className="field__hint">{t('onboarding.wizard.explainBilling')}</p>
              </div>
              <p className="mb-3">{t('onboarding.wizard.step1Body')}</p>
              {providersLoading && (
                <div className="choice-list" role="status" aria-live="polite">
                  <span className="sr-only">{t('onboarding.wizard.step1Loading')}</span>
                  {[0, 1, 2].map((i) => (
                    <div
                      key={i}
                      className="animate-shimmer"
                      style={{ height: 58, borderRadius: 'var(--r-md)' }}
                    />
                  ))}
                </div>
              )}
              {providersError && !providersLoading && (
                <p role="alert" style={{ fontSize: 13, color: 'var(--m-rose)' }}>
                  {providersError}
                </p>
              )}
              {!providersLoading && !providersError && popularProviders.length === 0 && (
                <p style={{ fontSize: 13, color: 'var(--text-3)' }}>
                  {t('onboarding.wizard.step1Empty')}
                </p>
              )}
              {!providersLoading && popularProviders.length > 0 && (
                <div
                  className="choice-list"
                  role="radiogroup"
                  aria-label={t('onboarding.wizard.providersAria')}
                >
                  {popularProviders.map((p, idx) => {
                    const isSel = p.id === selectedProvider;
                    const guide = getProviderGuide(p.id);
                    return (
                      <button
                        key={p.id}
                        type="button"
                        role="radio"
                        aria-checked={isSel}
                        tabIndex={isSel ? 0 : -1}
                        onClick={() => setSelectedProvider(p.id)}
                        onKeyDown={(e) => onProviderKey(e, idx)}
                        data-testid={`provider-card-${p.id}`}
                        className="choice"
                      >
                        <span className="choice__radio" aria-hidden="true" />
                        <span className="min-w-0">
                          <span className="choice__name">{p.name}</span>
                          <span className="choice__tags">
                            {p.id === 'openai' && CODEX_ENABLED && (
                              <span className="badge-blue">
                                {t('onboarding.wizard.step1Badge')}
                              </span>
                            )}
                            {guide?.freeTier && (
                              <span data-testid={`free-tier-badge-${p.id}`} className="badge-green">
                                {t('onboarding.wizard.badgeFreeTier')}
                              </span>
                            )}
                            {guide?.kind === 'cloud' && (
                              <span className="badge-gray">
                                {t('onboarding.wizard.badgeAdvanced')}
                              </span>
                            )}
                          </span>
                          <span className="choice__meta block">
                            {guide?.kind === 'cloud'
                              ? t('onboarding.wizard.cloudHint')
                              : t('onboarding.wizard.step1ModelCount', { count: p.modelCount })}
                          </span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* ── STEP 2: Auth (API key OR OAuth branch) ─────────────────── */}
          {currentStep === 2 && (
            <div>
              {!isOAuthProvider && (
                <>
                  {/* How to get the key, in three steps, with a direct link. */}
                  <ol data-testid="wizard-key-howto" className="howto">
                    <li>
                      <span>
                        {keyHelpUrl ? (
                          <a
                            href={keyHelpUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            data-testid="wizard-get-key-link"
                          >
                            {selectedGuide?.keyUrl
                              ? t('onboarding.wizard.step2GetKey', { name: selectedName })
                              : t('onboarding.wizard.step2Docs', { name: selectedName })}
                            <span className="sr-only"> {t('onboarding.wizard.opensNewTab')}</span>
                            <Icon name="arrow-right" size={14} className="-rotate-45" />
                          </a>
                        ) : (
                          t('onboarding.wizard.step2SignIn', { name: selectedName })
                        )}
                      </span>
                    </li>
                    <li>
                      <span>{t('onboarding.wizard.step2Create')}</span>
                    </li>
                    <li>
                      <span>{t('onboarding.wizard.step2PasteHere')}</span>
                    </li>
                  </ol>
                  <div className="field">
                    <label htmlFor="wizard-api-key" className="field__label">
                      {t('onboarding.wizard.step2KeyLabel', { name: selectedName })}
                    </label>
                    <div className="input-wrap">
                      <input
                        id="wizard-api-key"
                        data-testid="api-key-input"
                        type={showKey ? 'text' : 'password'}
                        value={apiKey}
                        onChange={(e) => setApiKey(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && apiKey.trim()) {
                            e.preventDefault();
                            goNext();
                          }
                        }}
                        aria-describedby="wizard-api-key-help"
                        placeholder={apiKeyPlaceholder(selectedProvider)}
                        autoComplete="off"
                        spellCheck={false}
                        className="input"
                        style={{ fontFamily: 'var(--font-mono)' }}
                      />
                      <button
                        type="button"
                        onClick={() => setShowKey((s) => !s)}
                        aria-label={
                          showKey
                            ? t('onboarding.wizard.step2HideKey')
                            : t('onboarding.wizard.step2ShowKey')
                        }
                        aria-pressed={showKey}
                        data-testid="toggle-show-key"
                        className="icon-btn input-wrap__btn"
                      >
                        {showKey ? <Icon name="eye-off" size={16} /> : <EyeIcon />}
                      </button>
                    </div>
                    <p
                      id="wizard-api-key-help"
                      data-testid="wizard-key-billing"
                      className="field__hint"
                    >
                      {t('onboarding.wizard.step2Billing', { name: selectedName })}
                      {selectedGuide?.freeTier &&
                        ` ${t('onboarding.wizard.step2FreeTier', { name: selectedName })}`}
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={() => setShowAdvanced((v) => !v)}
                    data-testid="toggle-advanced"
                    aria-expanded={showAdvanced}
                    className="link-btn mt-4"
                    data-tone="quiet"
                  >
                    <Icon
                      name="chevron-right"
                      size={14}
                      className={
                        showAdvanced ? 'rotate-90 transition-transform' : 'transition-transform'
                      }
                    />
                    {showAdvanced
                      ? t('onboarding.wizard.step2AdvancedHide')
                      : t('onboarding.wizard.step2AdvancedShow')}
                  </button>

                  {showAdvanced && (
                    <div className="mt-3 grid gap-3">
                      <p className="field__hint">{t('onboarding.wizard.step2AdvancedHint')}</p>
                      <div className="field">
                        <label htmlFor="wizard-advanced-baseurl" className="field__label">
                          {t('onboarding.wizard.step2AdvancedBaseUrl')}
                        </label>
                        <input
                          id="wizard-advanced-baseurl"
                          data-testid="advanced-baseurl"
                          type="url"
                          inputMode="url"
                          placeholder="https://"
                          value={advancedOptions.baseURL ?? ''}
                          onChange={(e) =>
                            setAdvancedOptions((o) => ({ ...o, baseURL: e.target.value }))
                          }
                          autoComplete="off"
                          spellCheck={false}
                          className="input"
                        />
                      </div>
                      <div className="field">
                        <label htmlFor="wizard-advanced-headers" className="field__label">
                          {t('onboarding.wizard.step2AdvancedHeaders')}
                        </label>
                        <input
                          id="wizard-advanced-headers"
                          data-testid="advanced-headers"
                          type="text"
                          placeholder='{"X-Custom": "value"}'
                          value={advancedOptions.headers ?? ''}
                          onChange={(e) =>
                            setAdvancedOptions((o) => ({ ...o, headers: e.target.value }))
                          }
                          autoComplete="off"
                          spellCheck={false}
                          className="input"
                          style={{ fontFamily: 'var(--font-mono)' }}
                        />
                      </div>
                    </div>
                  )}
                </>
              )}

              {isOAuthProvider && (
                <div data-testid="wizard-oauth-branch" className="wizard-explainer">
                  <p style={{ color: 'var(--text-1)' }}>
                    <Trans
                      i18nKey="onboarding.wizard.step2CodexTitle"
                      components={{ accent: <strong /> }}
                    />
                  </p>
                  <p className="field__hint">{t('onboarding.wizard.step2CodexBody')}</p>
                  <button
                    type="button"
                    onClick={handleCodex}
                    disabled={codexConnecting}
                    data-testid="wizard-codex-button"
                    className="btn-primary mt-3"
                  >
                    {codexConnecting
                      ? t('onboarding.wizard.step2CodexButtonLoading')
                      : t('onboarding.wizard.step2CodexButton')}
                  </button>
                </div>
              )}
            </div>
          )}

          {/* ── STEP 3: Validate (runs by itself on entering) ─────────────── */}
          {currentStep === 3 && (
            <div>
              <p className="mb-4">{t('onboarding.wizard.step3Body')}</p>

              {validationResult === 'idle' && (
                <button
                  type="button"
                  onClick={() => void handleValidate()}
                  disabled={!selectedProvider || !apiKey.trim()}
                  data-testid="wizard-validate-button"
                  className="btn-secondary"
                >
                  {t('onboarding.wizard.step3Validate')}
                </button>
              )}

              {validationResult === 'validating' && (
                <p
                  data-testid="wizard-validating"
                  role="status"
                  className="status inline-flex items-center gap-2"
                  data-tone="active"
                >
                  <span className="rt-spinner" aria-hidden="true" />
                  {t('onboarding.wizard.step3Validating')}
                </p>
              )}

              {validationResult === 'success' && (
                <div data-testid="wizard-validation-success" className="notice" data-tone="success">
                  <p className="inline-flex items-center gap-2" role="status">
                    <span style={{ color: 'var(--success)' }}>
                      <Icon name="check" size={16} strokeWidth={2.25} />
                    </span>
                    {t('onboarding.wizard.step3Success')}
                  </p>
                </div>
              )}

              {validationResult === 'error' && (
                <div data-testid="wizard-validation-error" className="notice" data-tone="danger">
                  <div>
                    <p className="inline-flex items-start gap-2" role="alert">
                      <span style={{ color: 'var(--danger)', marginTop: 2 }}>
                        <Icon name="alert" size={16} />
                      </span>
                      <span>
                        {validationError
                          ? t(`onboarding.wizard.step3Error.${validationError}`, {
                              name: selectedName,
                            })
                          : t('onboarding.wizard.step3ErrorFallback')}
                      </span>
                    </p>
                    <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 pl-6">
                      <button
                        type="button"
                        onClick={() => void handleValidate()}
                        data-testid="wizard-retry-validation"
                        className="link-btn"
                      >
                        {t('onboarding.wizard.step3Retry')}
                      </button>
                      <button
                        type="button"
                        onClick={goBack}
                        data-testid="wizard-change-key"
                        className="link-btn"
                        data-tone="quiet"
                      >
                        {t('onboarding.wizard.step3ChangeKey')}
                      </button>
                    </div>
                    {validationDetail && (
                      <details className="res__detail mt-2 pl-6">
                        <summary>{t('onboarding.wizard.step3Detail')}</summary>
                        <p className="meta res__raw">{validationDetail}</p>
                      </details>
                    )}
                  </div>
                </div>
              )}

              {/* Skipping is possible but quiet: never the default path. */}
              {(validationResult === 'validating' || validationResult === 'error') && (
                <p className="field__hint mt-4">
                  {t('onboarding.wizard.step3SkipHint')}{' '}
                  <button
                    type="button"
                    onClick={handleSkipValidation}
                    data-testid="wizard-skip-validation"
                    className="link-btn"
                    data-tone="quiet"
                  >
                    {t('onboarding.wizard.step3Skip')}
                  </button>
                </p>
              )}
            </div>
          )}

          {/* ── STEP 4: Default model ────────────────────────────────────── */}
          {currentStep === 4 && (
            <div>
              <p className="mb-4">{t('onboarding.wizard.step4Body')}</p>

              {modelsLoading && (
                <p role="status" className="field__hint">
                  {t('onboarding.wizard.step4Loading')}
                </p>
              )}

              {!modelsLoading && providerModels.length === 0 && (
                <div data-testid="wizard-no-models" className="notice" data-tone="warning">
                  <p>
                    <Trans
                      i18nKey="onboarding.wizard.step4NoModels"
                      values={{ name: selectedProviderData?.name ?? selectedProvider ?? '' }}
                      components={{
                        link: (
                          <Link
                            to={settingsTabPath('providers')}
                            onClick={onClose}
                            className="underline underline-offset-2 font-medium"
                            style={{ color: 'var(--accent-text)' }}
                          />
                        ),
                      }}
                    />
                  </p>
                </div>
              )}

              {!modelsLoading && providerModels.length > 0 && (
                <div className="field">
                  <label htmlFor="wizard-model" className="field__label">
                    {t('onboarding.wizard.step4Label')}
                  </label>
                  <select
                    id="wizard-model"
                    data-testid="wizard-model-select"
                    value={defaultModelId ?? ''}
                    onChange={(e) => setDefaultModelId(e.target.value)}
                    className="select"
                  >
                    {providerModels.map((m) => (
                      <option key={`${m.provider}:${m.id}`} value={m.id}>
                        {m.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer: Back / Next / Start */}
        <div className="dialog__foot" style={{ justifyContent: 'space-between' }}>
          <button
            type="button"
            onClick={currentStep === 1 ? onClose : goBack}
            data-testid="wizard-back"
            disabled={submitting}
            className="btn-ghost"
          >
            {currentStep === 1 ? t('onboarding.wizard.cancel') : t('onboarding.wizard.back')}
          </button>

          {currentStep < 4 && (
            <button
              type="button"
              onClick={currentStep === 3 ? handleAdvanceFromValidate : goNext}
              data-testid="wizard-next"
              disabled={nextDisabled}
              className="btn-primary"
            >
              {currentStep === 3 && connecting
                ? t('onboarding.wizard.nextConnecting')
                : t('onboarding.wizard.next')}
            </button>
          )}

          {currentStep === 4 && (
            <button
              type="button"
              onClick={handleFinish}
              data-testid="wizard-finish"
              disabled={submitting || !defaultModelId}
              className="btn-primary"
            >
              {submitting ? t('onboarding.wizard.startConnecting') : t('onboarding.wizard.start')}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
