import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useActiveModels } from '../hooks/useActiveModels';
import { useDialogA11y } from '../hooks/useDialogA11y';
import { cleanModelName, modelTraitLine, prettyModelId } from '../lib/model-labels';
import { friendlyError } from '../lib/settings-errors';
import { Icon } from './ui/Icon';

export interface ActiveModelsModalProps {
  /** Provider whose models we're editing. `null` keeps the modal closed. */
  providerId: string | null;
  providerName: string;
  onClose: () => void;
  /** Called after a successful save (e.g. to refresh the model selector). */
  onSaved?: () => void;
}

/** Lists longer than this get a search box. */
const SEARCH_FROM = 8;

/**
 * "Modelos activos" — lets the user pick, per connected provider, which models
 * are shown across the app (mejora #1). It lists EVERY chat model of the
 * provider (OpenRouter: hundreds, hence the search), the active ones first.
 * All selected = config-free default ("show all", which also takes in the
 * models the provider publishes later); a subset = an allow-list. Saving
 * with none selected is not allowed: to take a provider out of everything,
 * switch it «Inactivo» in Proveedores.
 */
export function ActiveModelsModal({
  providerId,
  providerName,
  onClose,
  onSaved,
}: ActiveModelsModalProps) {
  const { t } = useTranslation();
  const { models, enabled, activeIds, loading, error, save } = useActiveModels(providerId);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  useDialogA11y({ open: Boolean(providerId), dialogRef, onClose, canClose: !saving });

  // Empty activeIds means "all shown", so start with every model checked.
  useEffect(() => {
    setSelected(
      activeIds.length > 0
        ? new Set(activeIds)
        : new Set(models.filter((m) => !m.missing).map((m) => m.id))
    );
    setQuery('');
  }, [models, activeIds]);

  // The active ones first, fixed when the list loads (toggling never makes
  // a row jump under the pointer).
  const ordered = useMemo(() => {
    const active = new Set(activeIds);
    if (active.size === 0) return models;
    return [...models].sort((a, b) => Number(active.has(b.id)) - Number(active.has(a.id)));
  }, [models, activeIds]);

  const catalogue = useMemo(() => models.filter((m) => !m.missing), [models]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return ordered;
    return ordered.filter(
      (m) => m.name.toLowerCase().includes(q) || m.id.toLowerCase().includes(q)
    );
  }, [ordered, query]);

  if (!providerId) return null;

  const activeCount = catalogue.filter((m) => selected.has(m.id)).length;
  const allSelected = catalogue.length > 0 && activeCount === catalogue.length;
  const noneSelected = selected.size === 0;
  const searching = query.trim().length > 0;

  const toggle = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  // «Todos / Ninguno» act on what is listed (the search results when searching).
  const setVisible = (on: boolean) => {
    setSelected((prev) => {
      const next = new Set(prev);
      for (const m of visible) {
        if (on && !m.missing) next.add(m.id);
        else if (!on) next.delete(m.id);
      }
      return next;
    });
  };

  const handleSave = async () => {
    if (noneSelected) return;
    setSaving(true);
    setSaveError(null);
    try {
      // All selected → send [] (reset to "show all"); otherwise the subset.
      await save(allSelected ? [] : [...selected]);
      onSaved?.();
      onClose();
    } catch (err) {
      setSaveError(friendlyError(err, t('settings.activeModels.saveErrorFallback')));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="dialog-scrim" onClick={onClose}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={t('settings.activeModels.aria', { provider: providerName })}
        tabIndex={-1}
        className="dialog dialog--md"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="dialog__head">
          <div className="min-w-0">
            <h2 className="dialog__title">
              {t('settings.activeModels.title', { provider: providerName })}
            </h2>
            <p className="dialog__desc">{t('settings.activeModels.body')}</p>
          </div>
        </div>

        <div className="dialog__body models-list">
          {!enabled && !loading && (
            <div className="notice settings-block" data-tone="info" role="status">
              <span>{t('settings.activeModels.inactiveNotice')}</span>
            </div>
          )}
          {loading && (
            <div className="space-y-2" aria-busy="true" role="status">
              <span className="sr-only">{t('settings.activeModels.loading')}</span>
              {[70, 55, 62].map((w) => (
                <div key={w} className="h-3.5 rounded animate-shimmer" style={{ width: `${w}%` }} />
              ))}
            </div>
          )}
          {error && !loading && (
            <div className="notice" data-tone="danger" role="alert">
              <span>{error}</span>
            </div>
          )}
          {!loading && !error && models.length === 0 && (
            <p className="field__hint">{t('settings.activeModels.empty')}</p>
          )}
          {!loading && models.length > 0 && (
            <>
              {models.length > SEARCH_FROM && (
                <div className="models-list__search">
                  <Icon name="search" size={15} />
                  <input
                    type="search"
                    className="input"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder={t('settings.activeModels.search')}
                    aria-label={t('settings.activeModels.search')}
                  />
                </div>
              )}
              <div className="models-list__bar">
                <span className="tnum" aria-live="polite">
                  {t('settings.activeModels.count', {
                    count: activeCount,
                    total: catalogue.length,
                  })}
                  {allSelected && ` · ${t('settings.activeModels.allIncludesNew')}`}
                </span>
                <span className="flex gap-3">
                  <button type="button" className="link-btn" onClick={() => setVisible(true)}>
                    {searching
                      ? t('settings.activeModels.allVisible')
                      : t('settings.activeModels.all')}
                  </button>
                  <button
                    type="button"
                    className="link-btn"
                    data-tone="quiet"
                    onClick={() => setVisible(false)}
                  >
                    {searching
                      ? t('settings.activeModels.noneVisible')
                      : t('settings.activeModels.none')}
                  </button>
                </span>
              </div>
              {visible.length === 0 ? (
                <p className="field__hint">{t('settings.activeModels.noMatch')}</p>
              ) : (
                <ul className="rows models-list__rows">
                  {visible.map((m) => (
                    <li key={m.id}>
                      <label className="models-list__row" data-missing={m.missing || undefined}>
                        <span className="min-w-0 flex-1">
                          <span className="row__title block truncate">
                            {m.missing ? prettyModelId(m.id) : cleanModelName(m.name)}
                          </span>
                          <span className="row__meta block truncate">
                            {m.missing
                              ? t('settings.activeModels.missing')
                              : modelTraitLine(t, m.description, m.capabilities)}
                          </span>
                        </span>
                        <input
                          type="checkbox"
                          className="check-switch"
                          aria-label={m.missing ? prettyModelId(m.id) : cleanModelName(m.name)}
                          checked={selected.has(m.id)}
                          onChange={() => toggle(m.id)}
                        />
                      </label>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </div>

        <div className="dialog__foot">
          {(saveError || (noneSelected && !loading && models.length > 0)) && (
            <span
              role={saveError ? 'alert' : 'status'}
              className="field__error mr-auto self-center"
            >
              {saveError ?? t('settings.activeModels.noneHint')}
            </span>
          )}
          <button type="button" onClick={onClose} className="btn-secondary">
            {t('settings.activeModels.cancel')}
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={saving || loading || noneSelected}
            className="btn-primary"
          >
            {saving ? t('settings.activeModels.saving') : t('settings.activeModels.save')}
          </button>
        </div>
      </div>
    </div>
  );
}
