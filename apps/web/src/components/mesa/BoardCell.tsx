import { useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { CARD_DRAG_TYPE, useOpenMesas } from '../../hooks/useOpenMesas';
import type { CardCarry } from '../../lib/carry';
import { onListKey } from '../composer/ModelMenu';
import { Icon } from '../ui/Icon';
import { Popover } from '../ui/Popover';
import { FirmaDeMesa } from '../brand/FirmaDeMesa';
import { HowItWasMade } from '../conversation/Recibo';
import type { Provenance } from '../../lib/receipt';

/** `inert` for React 18 (not in its DOM types yet). */
const inert = (on: boolean) => (on ? ({ inert: '' } as Record<string, string>) : {});

/**
 * One cell of the results board. A card that can travel (`carry`) can be
 * dragged onto a tab, and has «Mover a…» (the keyboard and touch way of the
 * same drag): the other open mesas and «Nueva mesa». The destination opens
 * with «Trajiste <x> desde «<mesa>»» above its composer (lib/carry.ts says
 * what each card carries). A finished result card with its `provenance`
 * turns over (Recibo: «Cómo se hizo») with a 36px icon button: the tool in
 * words, the model with its voice, its sources, its time, the run's cost and
 * a link to the tool's code; turning back restores the card. It turns on
 * the Y axis (`dur-reveal`); reduced motion swaps the faces at once.
 */
export function BoardCell({
  kind,
  carry,
  provenance = null,
  style,
  children,
}: {
  kind: string;
  carry: CardCarry | null;
  provenance?: Provenance | null;
  style: CSSProperties;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const api = useOpenMesas();
  const [open, setOpen] = useState(false);
  const [flipped, setFlipped] = useState(false);
  // The reverse exists once it was asked for (no hidden duplicate text before).
  const [turned, setTurned] = useState(false);
  const turn = () => {
    if (turned) return setFlipped((v) => !v);
    setTurned(true);
    // Mounted face down first, then turned: the flip animates.
    requestAnimationFrame(() => requestAnimationFrame(() => setFlipped(true)));
  };
  const turnRef = useRef<HTMLButtonElement>(null);
  const [lifted, setLifted] = useState(false);
  const anchorRef = useRef<HTMLButtonElement>(null);
  const movable = Boolean(carry && api);
  const from = api?.tabs.find((x) => x.id === api.activeId)?.title || t('app.tabs.untitled');
  const others = api ? api.tabs.filter((x) => x.id !== api.activeId) : [];

  const send = (to: string | null) => {
    setOpen(false);
    if (api && carry) api.carry(to, { ...carry, from });
  };

  return (
    <div
      className="bcell"
      data-kind={kind}
      data-movable={movable || undefined}
      data-turns={provenance ? true : undefined}
      data-flipped={flipped || undefined}
      data-lifted={lifted || undefined}
      style={style}
      draggable={movable || undefined}
      onDragStart={
        movable
          ? (e) => {
              // Only the card itself, never a drag that began on its content (text selection).
              e.dataTransfer.setData(CARD_DRAG_TYPE, JSON.stringify({ ...carry, from }));
              e.dataTransfer.setData('text/plain', carry!.label);
              e.dataTransfer.effectAllowed = 'move';
              setLifted(true);
            }
          : undefined
      }
      onDragEnd={movable ? () => setLifted(false) : undefined}
    >
      {provenance ? (
        <div className="flip">
          <div className="flip__front" aria-hidden={flipped || undefined} {...inert(flipped)}>
            {children}
          </div>
          {turned && (
            <section
              className="flip__back"
              aria-label={t('app.receipt.howTitle')}
              aria-hidden={!flipped || undefined}
              {...inert(!flipped)}
            >
              <p className="tag">{t('app.receipt.howTitle')}</p>
              <HowItWasMade p={provenance} />
              {provenance.codeUrl && (
                <a
                  className="how__code"
                  href={provenance.codeUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {t('app.receipt.howCode')} →
                </a>
              )}
            </section>
          )}
        </div>
      ) : (
        children
      )}
      {(movable || provenance) && (
        <div className="bcell__tools">
          {movable && (
            <button
              ref={anchorRef}
              type="button"
              className="bcell__move"
              aria-haspopup="menu"
              aria-expanded={open}
              aria-label={t('app.move.toAria', { label: carry!.label })}
              title={t('app.move.to')}
              onClick={() => setOpen((v) => !v)}
            >
              <Icon name="move-to" size={14} />
            </button>
          )}
          {provenance && (
            <button
              ref={turnRef}
              type="button"
              className="bcell__turn"
              aria-pressed={flipped}
              aria-label={flipped ? t('app.receipt.howBack') : t('app.receipt.howOpen')}
              title={flipped ? t('app.receipt.howBack') : t('app.receipt.howOpen')}
              onClick={turn}
            >
              <Icon name="refresh" size={16} />
            </button>
          )}
        </div>
      )}
      {movable && (
        <>
          <Popover
            open={open}
            anchorRef={anchorRef}
            onClose={() => setOpen(false)}
            align="end"
            preferredSide="bottom"
            role="menu"
            ariaLabel={t('app.move.to')}
            className="menu move-menu"
          >
            <div onKeyDown={onListKey}>
              <p className="menu__title">{t('app.move.title', { label: carry!.label })}</p>
              {others.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  role="menuitem"
                  className="move-menu__row"
                  onClick={() => send(m.id)}
                  autoFocus={m === others[0]}
                >
                  <FirmaDeMesa seats={m.seats} seed={m.id} size={16} />
                  <span className="truncate">{m.title || t('app.tabs.untitled')}</span>
                </button>
              ))}
              <button
                type="button"
                role="menuitem"
                className="move-menu__row"
                onClick={() => send(null)}
                autoFocus={others.length === 0}
              >
                <Icon name="plus" size={16} />
                <span>{t('app.tabs.new')}</span>
              </button>
            </div>
          </Popover>
        </>
      )}
    </div>
  );
}
