import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type { ModelInfo } from '@chat/sdk';
import type { CouncilConfig } from '../hooks/useCouncilConfig';
import { useDialogA11y } from '../hooks/useDialogA11y';
import { Icon } from './ui/Icon';
import { modelVoiceColor } from './brand/voices';
import { MAX_SEATS, computeTier, seatKey, seatStatus, type SeatStatus } from '../lib/seating';
import { cleanModelName, modelTraitLine, prettyModelId, providerName } from '../lib/model-labels';
import { friendlyError } from '../lib/settings-errors';

/* ── Validation (mirrors the API's validateCouncilConfig) ── */
function validateSelection(
  usableIds: string[],
  t: (key: string) => string
): { valid: boolean; error?: string } {
  if (usableIds.length < 2) {
    return { valid: false, error: t('settings.councilMembers.errors.lessThan2') };
  }
  if (usableIds.length > MAX_SEATS) {
    return { valid: false, error: t('settings.councilMembers.errors.moreThan8') };
  }
  // A model may hold several seats (each its own angle): no providers rule.
  return { valid: true };
}

/** One row of the list: a usable model, or a saved seat that cannot sit now. */
interface Entry {
  key: string;
  provider: string;
  name: string;
  description?: string;
  status: SeatStatus;
}

/* ── Component ── */
interface Props {
  open: boolean;
  onClose: () => void;
  /** The user's usable models (`/providers/connected`). */
  models: ModelInfo[];
  /** Connected providers with their «Activo / Inactivo» switch. */
  providers?: ReadonlyArray<{ id: string; enabled: boolean }>;
  /** The Council's automatic seats as the API computes them. */
  autoIds?: readonly string[];
  currentConfig: CouncilConfig | null;
  onSave: (modelIds: string[], mode: 'manual') => void | Promise<void>;
  onReset: () => void;
}

/**
 * «Miembros del Consejo»: every eligible model of every active provider,
 * grouped by provider, plus the saved seats that cannot sit right now
 * (provider «Inactivo», disconnected, or model no longer active) shown and
 * labelled — never hidden, never counted as participating. A checked model
 * can sit again («Sentar otra vez», ×N): each of its seats argues from its
 * own angle. The count in the header is the number of seats that will
 * deliberate.
 */
export function CouncilMembersModal({
  open,
  onClose,
  models,
  providers = [],
  autoIds = [],
  currentConfig,
  onSave,
  onReset,
}: Props) {
  const { t } = useTranslation();
  // The seats, in order: a key that repeats is the same model seated again.
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [isAuto, setIsAuto] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const modalRef = useRef<HTMLDivElement>(null);

  const textModels = useMemo(
    () => models.filter((m) => !m.capabilities || m.capabilities.includes('text')),
    [models]
  );
  const autoSelected = useMemo(() => new Set(autoIds), [autoIds]);

  // Initialize from current config when opening (not on every refetch).
  useEffect(() => {
    if (!open) return;
    setQuery('');
    setSaveError(null);
    if (currentConfig?.mode === 'manual' && currentConfig.modelIds.length > 0) {
      setSelectedIds([...currentConfig.modelIds]);
      setIsAuto(false);
    } else {
      setSelectedIds([...autoIds]);
      setIsAuto(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, currentConfig]);

  // Focus moves to the first control (Close), Escape closes, Tab is trapped.
  useDialogA11y({ open, dialogRef: modalRef, onClose, canClose: !isSubmitting });

  // Prevent body scroll when modal is open
  useEffect(() => {
    if (open) {
      document.body.style.overflow = 'hidden';
    } else {
      document.body.style.overflow = '';
    }
    return () => {
      document.body.style.overflow = '';
    };
  }, [open]);

  const activeKeys: readonly string[] = isAuto ? autoIds : selectedIds;
  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const activeSelection = isAuto ? autoSelected : selectedSet;
  const countOf = (key: string) => activeKeys.filter((k) => k === key).length;

  // Usable models + the saved seats that cannot sit (so they stay visible).
  const entries = useMemo(() => {
    const out: Entry[] = textModels.map((m) => ({
      key: seatKey(m),
      provider: m.provider,
      name: cleanModelName(m.name),
      description: modelTraitLine(t, m.description, m.capabilities),
      status: 'ok' as const,
    }));
    const listed = new Set(out.map((e) => e.key));
    for (const key of activeSelection) {
      if (listed.has(key)) continue;
      const at = key.indexOf(':');
      out.push({
        key,
        provider: at > 0 ? key.slice(0, at) : key,
        name: prettyModelId(at > 0 ? key.slice(at + 1) : key),
        status: seatStatus(key, textModels, providers),
      });
    }
    return out;
  }, [textModels, activeSelection, providers, t]);

  const usableSelected = useMemo(
    () => activeKeys.filter((k) => entries.some((e) => e.key === k && e.status === 'ok')),
    [activeKeys, entries]
  );
  const blockedSelected = activeKeys.length - usableSelected.length;
  const validation = useMemo(() => validateSelection(usableSelected, t), [usableSelected, t]);

  const grouped = useMemo(() => {
    const q = query.trim().toLowerCase();
    const map = new Map<string, Entry[]>();
    for (const entry of entries) {
      if (
        q &&
        !entry.name.toLowerCase().includes(q) &&
        !entry.key.toLowerCase().includes(q) &&
        !providerName(entry.provider).toLowerCase().includes(q)
      )
        continue;
      const list = map.get(entry.provider) ?? [];
      list.push(entry);
      map.set(entry.provider, list);
    }
    // Checked first inside each provider, so the seats are always in view.
    for (const [provider, list] of map) {
      map.set(
        provider,
        [...list].sort(
          (a, b) => Number(activeSelection.has(b.key)) - Number(activeSelection.has(a.key))
        )
      );
    }
    return new Map(
      [...map.entries()].sort((a, b) => providerName(a[0]).localeCompare(providerName(b[0])))
    );
    // activeSelection is read for ordering only when the dialog (re)opens or
    // the query changes, so checking a box never makes the row jump.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entries, query, isAuto]);

  const toggleModel = useCallback(
    (rawId: string) => {
      if (isAuto) return;
      setSelectedIds((prev) =>
        prev.includes(rawId) ? prev.filter((k) => k !== rawId) : [...prev, rawId]
      );
    },
    [isAuto]
  );
  /** One more seat for a checked model («Sentar otra vez»), up to 8 seats. */
  const seatAgain = useCallback(
    (rawId: string) => {
      if (isAuto) return;
      setSelectedIds((prev) => (prev.length >= MAX_SEATS ? prev : [...prev, rawId]));
    },
    [isAuto]
  );
  /** One seat less (never below one: unchecking removes the model). */
  const seatLess = useCallback(
    (rawId: string) => {
      if (isAuto) return;
      setSelectedIds((prev) => {
        const i = prev.lastIndexOf(rawId);
        if (i < 0 || prev.filter((k) => k === rawId).length < 2) return prev;
        return [...prev.slice(0, i), ...prev.slice(i + 1)];
      });
    },
    [isAuto]
  );

  const handleSave = useCallback(async () => {
    if (isAuto) {
      setIsSubmitting(true);
      try {
        await onReset();
      } finally {
        setIsSubmitting(false);
      }
      onClose();
      return;
    }

    if (!validation.valid) return;
    setSaveError(null);
    setIsSubmitting(true);
    try {
      // Seats of an inactive provider are kept: switching it back on
      // restores them. Await so a backend rejection keeps the modal open.
      await onSave([...selectedIds], 'manual');
      onClose();
    } catch (err) {
      setSaveError(friendlyError(err, t('settings.councilMembers.saveErrorFallback')));
    } finally {
      setIsSubmitting(false);
    }
  }, [isAuto, onReset, onSave, selectedIds, validation.valid, onClose, t]);

  const handleToggleAuto = useCallback(() => {
    setIsAuto((prev) => {
      // Leaving auto starts from the automatic seats, so the list never
      // jumps to an empty selection.
      if (prev && selectedIds.length === 0) setSelectedIds([...autoIds]);
      return !prev;
    });
  }, [autoIds, selectedIds.length]);

  if (!open) return null;

  const selectedCount = usableSelected.length;

  return (
    <div className="dialog-scrim" onClick={onClose}>
      <div
        ref={modalRef}
        role="dialog"
        aria-modal="true"
        aria-label={t('settings.councilMembers.aria')}
        tabIndex={-1}
        className="dialog dialog--lg council-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="dialog__head">
          <div className="min-w-0">
            <h2 className="dialog__title">{t('settings.councilMembers.title')}</h2>
            <p className="dialog__desc tnum" aria-live="polite">
              {t(`settings.councilMembers.selectedCount_${selectedCount === 1 ? 'one' : 'other'}`, {
                count: selectedCount,
              })}
              {blockedSelected > 0 &&
                ` · ${t(
                  `settings.councilMembers.blockedCount_${blockedSelected === 1 ? 'one' : 'other'}`,
                  { count: blockedSelected }
                )}`}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="icon-btn -mr-2 -mt-1"
            aria-label={t('settings.councilMembers.closeAria')}
          >
            <Icon name="x" size={18} />
          </button>
        </div>

        <div className="council-modal__auto">
          <div className="min-w-0">
            <span id="council-auto-label" className="field__label">
              {t('settings.councilMembers.autoLabel')}
            </span>
            {isAuto && <p className="field__hint">{t('settings.councilMembers.autoBody')}</p>}
          </div>
          <button
            type="button"
            role="switch"
            className="switch"
            aria-checked={isAuto}
            aria-labelledby="council-auto-label"
            onClick={handleToggleAuto}
          />
        </div>

        {entries.length > 8 && (
          <div className="council-modal__search">
            <Icon name="search" size={15} />
            <input
              type="search"
              className="input"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('settings.councilMembers.search')}
              aria-label={t('settings.councilMembers.search')}
            />
          </div>
        )}

        <div className="dialog__body council-modal__list">
          {!isAuto && (validation.error || saveError) && (
            <div className="notice council-modal__error" data-tone="danger" role="alert">
              <span>{validation.error ?? saveError}</span>
            </div>
          )}

          {textModels.length === 0 && (
            <p className="field__hint py-6 text-center">{t('settings.councilMembers.empty')}</p>
          )}
          {textModels.length > 0 && grouped.size === 0 && (
            <p className="field__hint py-6 text-center">{t('settings.councilMembers.noMatch')}</p>
          )}

          {Array.from(grouped.entries()).map(([provider, providerEntries]) => (
            <section
              key={provider}
              className="council-modal__group"
              aria-label={providerName(provider)}
            >
              <h3 className="council-modal__provider">
                {/* The family's fixed voice, never the list order. */}
                <span
                  aria-hidden
                  className="council-modal__dot"
                  style={{ backgroundColor: modelVoiceColor(null, provider) }}
                />
                {providerName(provider)}
              </h3>

              <ul className="panel rows">
                {providerEntries.map((entry) => {
                  const isChecked = activeSelection.has(entry.key);
                  const tier = computeTier(entry.key.slice(entry.key.indexOf(':') + 1));
                  // A seat that cannot sit can still be removed (unchecked).
                  const isDisabled = isAuto || (entry.status !== 'ok' && !isChecked);
                  const seats = isChecked ? countOf(entry.key) : 0;

                  return (
                    <li key={entry.key}>
                      <label
                        className="seat"
                        data-checked={isChecked}
                        data-disabled={isDisabled}
                        data-status={entry.status}
                      >
                        <input
                          type="checkbox"
                          className="seat__check"
                          checked={isChecked}
                          onChange={() => toggleModel(entry.key)}
                          disabled={isDisabled}
                        />
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-2">
                            <span className="row__title truncate">{entry.name}</span>
                            {entry.status === 'ok' ? (
                              <span className="seat__tier" data-tier={tier}>
                                {tier === 'strong'
                                  ? t('settings.councilMembers.tier.strong')
                                  : t('settings.councilMembers.tier.light')}
                              </span>
                            ) : (
                              <span
                                className="status"
                                data-tone={entry.status === 'unavailable' ? 'warn' : undefined}
                              >
                                {t(`settings.councilMembers.status.${entry.status}`)}
                              </span>
                            )}
                          </span>
                          {entry.status === 'ok' && entry.description ? (
                            <span className="row__meta block truncate">{entry.description}</span>
                          ) : entry.status !== 'ok' ? (
                            <span className="row__meta block truncate">
                              {t(`settings.councilMembers.statusHint.${entry.status}`)}
                            </span>
                          ) : null}
                        </span>
                      </label>
                      {isChecked && !isAuto && entry.status === 'ok' && (
                        <span className="seat__count" role="group" aria-label={entry.name}>
                          {seats > 1 && (
                            <button
                              type="button"
                              className="icon-btn"
                              onClick={() => seatLess(entry.key)}
                              aria-label={t('settings.councilMembers.seatLess', {
                                name: entry.name,
                              })}
                            >
                              <Icon name="minus" size={14} />
                            </button>
                          )}
                          {seats > 1 && <span className="tnum">×{seats}</span>}
                          <button
                            type="button"
                            className="btn-ghost btn-sm"
                            onClick={() => seatAgain(entry.key)}
                            disabled={selectedIds.length >= MAX_SEATS}
                            title={t('app.seat.seatAgainHint')}
                          >
                            {t('app.seat.seatAgain')}
                          </button>
                        </span>
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>

        <div className="dialog__foot">
          <button type="button" onClick={onClose} className="btn-secondary">
            {t('settings.councilMembers.cancel')}
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={(!isAuto && !validation.valid) || isSubmitting}
            className="btn-primary"
          >
            {isSubmitting ? t('settings.councilMembers.saving') : t('settings.councilMembers.save')}
          </button>
        </div>
      </div>
    </div>
  );
}
