import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { availableModes, type ComposerMode } from '../../lib/modes';
import { ModeGlyph } from '../mesa/ModeGlyph';
import { Icon } from '../ui/Icon';
import { Popover } from '../ui/Popover';

/** Moves focus across the grid's tiles with the four arrows (Home / End too). */
export function onGridKey(e: React.KeyboardEvent<HTMLElement>, columns: () => number) {
  const keys = ['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp', 'Home', 'End'];
  if (!keys.includes(e.key)) return;
  const tiles = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[role="menuitemradio"]'));
  if (tiles.length === 0) return;
  e.preventDefault();
  const at = Math.max(
    0,
    tiles.findIndex((el) => el === document.activeElement)
  );
  const cols = Math.max(1, columns());
  const step: Record<string, number> = {
    ArrowRight: 1,
    ArrowLeft: -1,
    ArrowDown: cols,
    ArrowUp: -cols,
  };
  const next =
    e.key === 'Home'
      ? 0
      : e.key === 'End'
        ? tiles.length - 1
        : (at + step[e.key]! + tiles.length) % tiles.length;
  tiles[next]?.focus();
}

/**
 * «Modo» (SelectorDeModo): the chip draws the current mode's mesa at 20px
 * with the seated voices; the menu is a grid of the four modes (Imagine only
 * behind its flag), each its drawn mesa at 72px, name, one line and the
 * honest cost. Arrows move, Enter picks, Escape closes. The mode only changes
 * when the user picks one.
 */
export function ModeMenu({
  mode,
  onChange,
  disabled,
  voicesFor,
  countFor,
  incognito = false,
}: {
  mode: ComposerMode;
  onChange: (mode: ComposerMode) => void;
  disabled: boolean;
  /** The seated voices each mode would draw (single: the fixed model's, or none). */
  voicesFor: (mode: ComposerMode) => readonly string[] | undefined;
  /** How many models each multi-model mode seats (for its cost line). */
  countFor: (mode: 'mixin' | 'council') => number;
  /** Incognito: Imagine shows disabled with its reason (it publishes something that lasts). */
  incognito?: boolean;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const modes = availableModes();

  useEffect(() => {
    if (!open) return;
    requestAnimationFrame(() =>
      gridRef.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus()
    );
  }, [open]);

  const cost = (m: ComposerMode) =>
    m === 'single'
      ? t('app.mode.cost.single')
      : m === 'imagine'
        ? t('app.mode.cost.imagine')
        : t(`app.mode.cost.${m}`, { count: countFor(m) });

  const columns = () => {
    const el = gridRef.current;
    if (!el) return modes.length;
    return getComputedStyle(el).gridTemplateColumns.split(' ').filter(Boolean).length;
  };

  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        className="composer__chip composer__chip--mode"
        data-mode={mode}
        onClick={() => setOpen((v) => !v)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            setOpen(true);
          }
        }}
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`${t('app.mode.group')}: ${t(`app.mode.${mode}`)}`}
        data-testid="mode-menu"
      >
        <ModeGlyph mode={mode} size={20} voices={voicesFor(mode)} />
        <span>{t(`app.mode.${mode}`)}</span>
        <Icon name="chevron-down" size={14} />
      </button>
      <Popover
        open={open}
        anchorRef={anchorRef}
        onClose={() => setOpen(false)}
        preferredSide="top"
        align="start"
        role="menu"
        ariaLabel={t('app.mode.group')}
        className="menu mode-grid"
      >
        <p className="menu__title">{t('app.mode.menuTitle')}</p>
        <div
          ref={gridRef}
          className="mode-grid__tiles"
          data-count={modes.length}
          onKeyDown={(e) => onGridKey(e, columns)}
        >
          {modes.map((m) => {
            const off = incognito && m === 'imagine';
            return (
              <button
                key={m}
                type="button"
                role="menuitemradio"
                aria-checked={m === mode}
                aria-disabled={off || undefined}
                className="mode-tile"
                data-mode={m}
                data-off={off || undefined}
                title={off ? t('app.imagine.incognitoOff') : undefined}
                onClick={() => {
                  if (off) return;
                  onChange(m);
                  setOpen(false);
                }}
              >
                <ModeGlyph mode={m} size={72} voices={voicesFor(m)} />
                <b className="mode-tile__name">{t(`app.mode.${m}`)}</b>
                <span className="mode-tile__line">
                  {off ? t('app.imagine.incognitoOff') : t(`app.mode.line.${m}`)}
                </span>
                <em className="mode-tile__cost tnum">{cost(m)}</em>
              </button>
            );
          })}
        </div>
      </Popover>
    </>
  );
}
