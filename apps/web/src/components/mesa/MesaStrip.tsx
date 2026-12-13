import { useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { MESA_DRAG_TYPE, useOpenMesas } from '../../hooks/useOpenMesas';
import { isMac } from '../../lib/keyboard-helpers';
import type { ComposerMode } from '../../lib/modes';
import { NEW_CHAT_EVENT } from '../../lib/chat-page-helpers';
import { Icon } from '../ui/Icon';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { ModeGlyph } from './ModeGlyph';

/** Horizontal travel (px) that counts as a swipe between mesas on touch. */
const SWIPE = 56;

/**
 * The Mesa's header strip (FranjaDeMesa): the ⋮⋮ handle (drag the mesa to
 * another tab position; ← / → on it, or ⌘⇧← / →, move it), who sits at the
 * mesa (its mode drawn at 20px with the seated voices + «Auto · modelo», the
 * fixed model, «Mezcla · 4 modelos» or «Consejo · Claude, GPT, Gemini»), the
 * skills once, and on the right the Incógnito chip, the state of the LATEST
 * run and three 28px controls: Todas las mesas ▦ (⌘⇧M), Minimizar –,
 * Cerrar × (⌘W). Closing never stops a run. On phones a swipe on the strip
 * moves to the previous / next open mesa.
 */
export function MesaStrip({
  mesaId,
  mode,
  voices,
  label,
  labelShort,
  labelTitle,
  skills,
  incognito,
  status,
}: {
  /** The mesa's id (none yet: a new or incognito mesa). */
  mesaId: string | null;
  mode: ComposerMode;
  voices?: readonly string[];
  label: string | null;
  /** The phone version of the label («Consejo · 3 modelos»). */
  labelShort?: string | null;
  /** Why the router chose the model (tooltip). */
  labelTitle?: string;
  skills?: ReactNode;
  incognito?: ReactNode;
  status?: ReactNode;
}) {
  const { t } = useTranslation();
  const api = useOpenMesas();
  const touch = useRef<{ x: number; y: number } | null>(null);
  const phone = useMediaQuery('(max-width: 599px)');
  const mod = isMac() ? '⌘' : 'Ctrl';
  const at = api && mesaId ? api.tabs.findIndex((x) => x.id === mesaId) : -1;

  const moveBy = (d: -1 | 1) => {
    if (api && mesaId && at !== -1) api.move(mesaId, at + d);
  };
  const closeMesa = () => {
    if (api && mesaId) api.close(mesaId);
    else
      window.dispatchEvent(new CustomEvent(NEW_CHAT_EVENT, { detail: { newChatAt: Date.now() } }));
  };

  return (
    <header
      className="frame__bar turnf__bar mesaf__bar strip"
      onTouchStart={(e) => {
        const p = e.touches[0];
        touch.current = p ? { x: p.clientX, y: p.clientY } : null;
      }}
      onTouchEnd={(e) => {
        const start = touch.current;
        const p = e.changedTouches[0];
        touch.current = null;
        if (!api || !start || !p) return;
        const dx = p.clientX - start.x;
        if (Math.abs(dx) > SWIPE && Math.abs(p.clientY - start.y) < SWIPE / 1.5)
          api.step(dx < 0 ? 1 : -1);
      }}
    >
      {/* The handle only exists when there is somewhere to move the mesa
          (two or more open): a grip that cannot move anything reads as broken. */}
      {api && mesaId && api.tabs.length > 1 && (
        <button
          type="button"
          className="strip__grip"
          draggable
          onDragStart={(e) => {
            e.dataTransfer.setData(MESA_DRAG_TYPE, mesaId);
            e.dataTransfer.effectAllowed = 'move';
            // Drag the whole strip, not a two-dot glyph, so it visibly moves.
            const strip = e.currentTarget.parentElement;
            if (strip) e.dataTransfer.setDragImage(strip, 24, 20);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
              e.preventDefault();
              moveBy(e.key === 'ArrowLeft' ? -1 : 1);
            }
          }}
          aria-label={t('app.strip.move')}
          title={t('app.strip.moveTitle', { mod })}
          aria-keyshortcuts="Meta+Shift+ArrowLeft Meta+Shift+ArrowRight"
        >
          <span aria-hidden="true">⋮⋮</span>
        </button>
      )}
      {label && (
        <span className="chip turnf__who strip__who" title={labelTitle}>
          <ModeGlyph mode={mode} size={20} voices={voices} />
          <span className="strip__who-t">{phone && labelShort ? labelShort : label}</span>
        </span>
      )}
      {skills}
      <span className="strip__r">
        {incognito}
        {status}
        {api && (
          <span className="strip__ctl">
            <button
              type="button"
              onClick={() => api.setOverviewOpen(true)}
              aria-label={t('app.overview.title')}
              title={`${t('app.overview.title')} (${mod}⇧M)`}
              aria-keyshortcuts="Meta+Shift+M Control+Shift+M"
            >
              <Icon name="grid" size={15} />
            </button>
            <button
              type="button"
              onClick={api.minimize}
              aria-label={t('app.strip.minimize')}
              title={t('app.strip.minimize')}
            >
              <Icon name="minus" size={15} />
            </button>
            <button
              type="button"
              onClick={closeMesa}
              aria-label={t('app.strip.close')}
              title={`${t('app.strip.closeShort')} (${mod}W)`}
              aria-keyshortcuts="Meta+W Control+W"
            >
              <Icon name="x" size={14} />
            </button>
          </span>
        )}
      </span>
    </header>
  );
}
