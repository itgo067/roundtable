import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { ModelOption } from '../../types/chat';
import type { ComposerMode } from '../../lib/modes';
import { modelTraits, providerName } from '../../lib/model-labels';
import { settingsTabPath } from '../../lib/settings-tabs';
import { seatKey, seatNames, type Seat } from '../../lib/seating';
import { IMAGINE_TEAM_VOICES, voiceOf } from '../../lib/voices';
import { ModeGlyph } from '../mesa/ModeGlyph';
import { Icon } from '../ui/Icon';
import { Popover } from '../ui/Popover';

/** Moves focus between a list's options with the arrow keys (Home / End too). */
export function onListKey(e: React.KeyboardEvent<HTMLElement>) {
  const keys = ['ArrowDown', 'ArrowUp', 'Home', 'End'];
  if (!keys.includes(e.key)) return;
  const items = Array.from(
    e.currentTarget.querySelectorAll<HTMLElement>(
      '[role="menuitemradio"],[role="menuitemcheckbox"],[role="menuitem"],[role="option"]'
    )
  );
  if (items.length === 0) return;
  e.preventDefault();
  const idx = items.findIndex((el) => el === document.activeElement);
  const next =
    e.key === 'Home'
      ? 0
      : e.key === 'End'
        ? items.length - 1
        : e.key === 'ArrowDown'
          ? (idx + 1) % items.length
          : (idx - 1 + items.length) % items.length;
  items[next]?.focus();
}

/**
 * «Avanzado · quedan ~N» / «Avanzado · agotado» for an advanced hosted model
 * (only hosted models carry a tier; your own keys never show it).
 */
export function allowanceLabel(
  t: (key: string, opts?: Record<string, unknown>) => string,
  m: Pick<ModelOption, 'allowance'>
): string {
  const tier = t('app.bar.tier.advanced');
  const a = m.allowance;
  if (!a) return tier;
  if (a.exhausted) return `${tier} · ${t('app.bar.allowance.exhausted')}`;
  if (a.remaining === null) return tier;
  return `${tier} · ${t('app.bar.allowance.left', { count: a.remaining })}`;
}

/** Seated voices as overlapping dots (Mezcla / Consejo / Imagine's team). */
export function VoiceDots({ voices }: { voices: readonly string[] }) {
  return (
    <span className="voice-dots" aria-hidden="true">
      {voices.map((v, i) => (
        <i key={i} style={{ background: v }} />
      ))}
    </span>
  );
}

/**
 * The model chip says who sits at the mesa: «Automático» (no voice: nobody
 * is seated yet), one fixed model with its voice dot, the seated models of
 * Mezcla / Consejo as overlapping voice dots + their names (or «N modelos»
 * when more than three, and always on phones; the names stay in the
 * aria-label), or Imagine's team of five agents. It opens «Modelo» (Único)
 * or the seated models (Mezcla / Consejo).
 */
export function ModelMenu({
  mode,
  selectedModel,
  setSelectedModel,
  models,
  modelsLoading,
  seats,
  chosen,
  onSeatMany,
  onUnseat,
  disabled,
}: {
  mode: ComposerMode;
  selectedModel: string | null;
  setSelectedModel: (v: string | null) => void;
  models: ModelOption[];
  modelsLoading: boolean;
  /** Who sits in Mezcla / Consejo (empty in Único). */
  seats: readonly Seat[];
  /** The user seated them (false: the mode's automatic pick). */
  chosen: boolean;
  /** Opens the big mesa to seat models by dragging (SeatingDialog). */
  onSeatMany: () => void;
  /** Removes a seated model (one left: back to Único with it). */
  onUnseat: (key: string) => Promise<void> | void;
  disabled: boolean;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [error, setError] = useState<string | null>(null);
  const anchorRef = useRef<HTMLButtonElement>(null);
  const multi = mode === 'mixin' || mode === 'council';
  const team = mode === 'imagine';
  const selected = selectedModel ? models.find((m) => seatKey(m) === selectedModel) : null;
  const names = seatNames(seats);

  const label = team
    ? t('app.seat.teamAria', { count: IMAGINE_TEAM_VOICES.length })
    : multi
      ? seats.length > 0
        ? seats.map((s) => s.name).join(', ')
        : t('app.seat.choose')
      : selected
        ? selected.name
        : t('app.bar.automatic');

  const close = () => {
    setOpen(false);
    setSearch('');
    setError(null);
  };
  const choose = (key: string | null) => {
    setSelectedModel(key);
    close();
  };

  const q = search.trim().toLowerCase();
  const visible = q
    ? models.filter(
        (m) =>
          m.name.toLowerCase().includes(q) ||
          m.provider.toLowerCase().includes(q) ||
          providerName(m.provider).toLowerCase().includes(q) ||
          m.description.toLowerCase().includes(q)
      )
    : models;

  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        className="composer__chip composer__chip--model"
        onClick={() => (team ? undefined : setOpen((v) => !v))}
        disabled={disabled}
        aria-haspopup={team ? undefined : 'dialog'}
        aria-expanded={team ? undefined : open}
        aria-label={`${t('app.bar.modelLabel')}: ${label}`}
        data-testid="model-menu"
        data-kind={team ? 'team' : multi ? 'seated' : selected ? 'fixed' : 'auto'}
      >
        {team ? (
          <>
            <VoiceDots voices={IMAGINE_TEAM_VOICES} />
            <span className="truncate">{t('app.seat.team')}</span>
          </>
        ) : multi && seats.length === 0 ? (
          // Nobody seated yet (and the mode has no automatic pick): say what to do.
          <span className="truncate">{t('app.seat.choose')}</span>
        ) : multi ? (
          <>
            <VoiceDots voices={seats.map((s) => s.voice)} />
            {seats.length <= 3 && (
              <span className="truncate model-chip__names">{names.join(' · ')}</span>
            )}
            <span
              className="truncate model-chip__count"
              data-always={seats.length > 3 || undefined}
            >
              {t('app.frame.models', { count: seats.length })}
            </span>
          </>
        ) : selected ? (
          <>
            <span aria-hidden className="dot" style={{ background: voiceOf(selected) }} />
            <span className="truncate">{selected.name}</span>
          </>
        ) : (
          <span className="truncate">{t('app.bar.automatic')}</span>
        )}
        {!team && <Icon name="chevron-down" size={14} />}
      </button>
      <Popover
        open={open}
        anchorRef={anchorRef}
        onClose={close}
        align="end"
        preferredSide="top"
        minWidth={288}
        role="dialog"
        className={`menu model-picker${multi ? ' seated' : ''}`}
        ariaLabel={multi ? t('app.seat.menu') : t('app.bar.modelMenu')}
      >
        {multi ? (
          <>
            <div className="seated__head">
              <ModeGlyph mode={mode} size={40} voices={seats.map((s) => s.voice)} />
              <span>
                <b>
                  {t(`app.mode.${mode}`)} · {t('app.frame.models', { count: seats.length })}
                </b>
                <span className="meta">
                  {chosen ? t(`app.mode.line.${mode}`) : t('app.seat.autoPick')}
                </span>
              </span>
            </div>
            <ul className="seated__list" aria-label={t('app.seat.seated')}>
              {seats.map((s) => (
                <li key={s.key}>
                  <span aria-hidden className="dot" style={{ background: s.voice }} />
                  <span className="seated__name truncate">{s.name}</span>
                  <span className="meta">{providerName(s.provider)}</span>
                  <button
                    type="button"
                    className="icon-btn icon-btn--sm"
                    aria-label={t('app.seat.remove', { name: s.name })}
                    title={t('app.seat.removeShort')}
                    onClick={async () => {
                      setError(null);
                      try {
                        await onUnseat(s.key);
                        if (seats.length <= 2) close();
                      } catch (err) {
                        setError(err instanceof Error ? err.message : String(err));
                      }
                    }}
                  >
                    <Icon name="x" size={14} />
                  </button>
                </li>
              ))}
            </ul>
            {error && (
              <p className="menu__note" role="alert" data-tone="danger">
                {error}
              </p>
            )}
            <div className="seat-link">
              <button
                type="button"
                className="btn-secondary btn-sm"
                onClick={() => {
                  close();
                  onSeatMany();
                }}
              >
                {t('app.seat.open')}
              </button>
              <span className="meta">{t('app.mode.costShort')}</span>
            </div>
          </>
        ) : (
          <>
            <div className="model-picker__search">
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                autoFocus
                aria-label={t('chat.input.modelSearchPlaceholder')}
                placeholder={t('chat.input.modelSearchPlaceholder')}
                className="input"
                onKeyDown={(e) => {
                  if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    e.currentTarget
                      .closest('.model-picker')
                      ?.querySelector<HTMLElement>('[role="option"]')
                      ?.focus();
                  }
                }}
              />
            </div>
            <div
              id="model-selector-listbox"
              role="listbox"
              aria-label={t('app.bar.modelMenu')}
              className="model-picker__list"
              onKeyDown={onListKey}
            >
              <button
                type="button"
                role="option"
                aria-selected={selectedModel === null}
                onClick={() => choose(null)}
                className="model-option"
                data-selected={selectedModel === null ? 'true' : 'false'}
              >
                <span className="model-option__auto" aria-hidden>
                  <ModeGlyph mode="single" size={16} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="model-option__name">{t('app.bar.automatic')}</span>
                  <span className="model-option__meta">{t('app.bar.automaticHint')}</span>
                </span>
                {selectedModel === null && <Icon name="check" size={16} />}
              </button>
              {modelsLoading && (
                <p className="model-picker__empty">{t('chat.input.modelLoading')}</p>
              )}
              {!modelsLoading && models.length === 0 && (
                <p className="model-picker__empty">
                  <Link to={settingsTabPath('providers')} className="link" onClick={close}>
                    {t('chat.input.modelEmpty')}
                  </Link>
                </p>
              )}
              {visible.map((m) => {
                const key = seatKey(m);
                const isSel = selectedModel === key;
                const { traits, rest } = modelTraits(m.description, m.capabilities);
                return (
                  <button
                    key={key}
                    type="button"
                    role="option"
                    aria-selected={isSel}
                    onClick={() => choose(isSel ? null : key)}
                    className="model-option"
                    data-selected={isSel ? 'true' : 'false'}
                  >
                    <span
                      aria-hidden
                      className="dot model-option__voice"
                      style={{ background: voiceOf(m) }}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-baseline gap-2 min-w-0">
                        <span className="model-option__name truncate">{m.name}</span>
                        <span className="model-option__provider">{providerName(m.provider)}</span>
                      </span>
                      {m.tier === 'advanced' && (
                        <span className="model-option__traits">
                          <span className="model-trait" data-tier="advanced">
                            {allowanceLabel(t, m)}
                          </span>
                        </span>
                      )}
                      {(traits.length > 0 || rest) && (
                        <span className="model-option__traits">
                          {traits.map((k) => (
                            <span key={k} className="model-trait">
                              {t(`app.bar.trait.${k}`)}
                            </span>
                          ))}
                          {rest && <span className="model-option__meta truncate">{rest}</span>}
                        </span>
                      )}
                    </span>
                    {isSel && <Icon name="check" size={16} />}
                  </button>
                );
              })}
            </div>
            {models.length > 1 && (
              <div className="seat-link">
                <button
                  type="button"
                  className="link-btn"
                  onClick={() => {
                    close();
                    onSeatMany();
                  }}
                >
                  {t('app.seat.openMany')}
                </button>
              </div>
            )}
          </>
        )}
      </Popover>
    </>
  );
}
