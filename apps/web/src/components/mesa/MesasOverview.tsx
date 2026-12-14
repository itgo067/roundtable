import { useEffect, useRef, useState, type DragEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useDialogA11y } from '../../hooks/useDialogA11y';
import { MESA_DRAG_TYPE, useOpenMesas, type MesaState } from '../../hooks/useOpenMesas';
import type { ActivityItem } from '../../lib/conversation-feed';
import { isMac } from '../../lib/keyboard-helpers';
import { FirmaDeMesa } from '../brand/FirmaDeMesa';
import { Icon } from '../ui/Icon';

/** The miniature's footer state: «● Trabajando», «Te necesita», «✓ Listo», «No se completó». */
function MiniState({ state }: { state: MesaState | null }) {
  const { t } = useTranslation();
  if (state === 'running')
    return (
      <span className="mini__st" data-state="running">
        <span className="rt-pulse-dot" aria-hidden />
        {t('app.turn.working')}
      </span>
    );
  if (state === 'needs')
    return (
      <span className="mini__st" data-state="needs">
        {t('app.turn.needsYou')}
      </span>
    );
  if (state === 'failed')
    return (
      <span className="mini__st" data-state="failed">
        {t('app.turn.failed')}
      </span>
    );
  if (state === 'done')
    return (
      <span className="mini__st" data-state="done">
        <Icon name="check" size={13} />
        {t('app.turn.done')}
      </span>
    );
  return null;
}

/**
 * «Todas las mesas» (MesasVistaGeneral, ▦ or ⌘⇧M): the open mesas step back
 * and read as live miniatures, like tables in a room. Each: its signature,
 * title and ×; a sketch of its column and board (as many result cards as it
 * holds, up to four); the mode and the state (only «Trabajando» breathes).
 * The current one has a cobalt line. Drag a miniature to reorder (its gap
 * shows in cobalt-wash, dotted); drop it on the strip below to close it (it
 * stays in Historial; closing never stops a run). Keyboard: arrows move,
 * ⌘⇧←/→ reorder, ⌫ closes, ↵ opens, Escape goes back. On phones it is a
 * full sheet. Different from Historial: this orders what is open now.
 */
export function MesasOverview({ feed }: { feed: readonly ActivityItem[] }) {
  const { t } = useTranslation();
  const api = useOpenMesas();
  const dialogRef = useRef<HTMLDivElement>(null);
  const gridRef = useRef<HTMLUListElement>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [overClose, setOverClose] = useState(false);
  const [gap, setGap] = useState<number | null>(null);
  const open = Boolean(api?.overviewOpen);
  useDialogA11y({ open, dialogRef, onClose: () => api?.setOverviewOpen(false) });

  // Opens on the current mesa.
  useEffect(() => {
    if (!open) return;
    requestAnimationFrame(() => {
      const grid = gridRef.current;
      (
        grid?.querySelector<HTMLElement>('[data-current] .mini__open') ??
        grid?.querySelector<HTMLElement>('.mini__open')
      )?.focus();
    });
  }, [open]);

  if (!api || !open) return null;
  const { tabs, activeId } = api;
  const byId = new Map(feed.map((i) => [i.id, i]));
  const close = () => api.setOverviewOpen(false);
  const mod = isMac() ? '⌘' : 'Ctrl';

  const focusAt = (i: number) =>
    requestAnimationFrame(() =>
      gridRef.current?.querySelectorAll<HTMLElement>('.mini__open')[i]?.focus()
    );
  const cols = () => {
    const g = gridRef.current;
    return g ? getComputedStyle(g).gridTemplateColumns.split(' ').filter(Boolean).length : 1;
  };

  const onKey = (e: React.KeyboardEvent, i: number, id: string) => {
    const mods = isMac() ? e.metaKey : e.ctrlKey;
    if ((mods || e.altKey) && e.shiftKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      e.preventDefault();
      e.stopPropagation();
      const to = i + (e.key === 'ArrowLeft' ? -1 : 1);
      api.move(id, to);
      focusAt(Math.max(0, Math.min(tabs.length - 1, to)));
      return;
    }
    const step: Record<string, number> = {
      ArrowRight: 1,
      ArrowLeft: -1,
      ArrowDown: cols(),
      ArrowUp: -cols(),
    };
    if (e.key in step) {
      e.preventDefault();
      focusAt(Math.max(0, Math.min(tabs.length - 1, i + step[e.key]!)));
    } else if (e.key === 'Backspace' || e.key === 'Delete') {
      e.preventDefault();
      api.close(id);
      focusAt(Math.max(0, i - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      close();
      api.go(id);
    }
  };

  const onDropAt = (e: DragEvent, to: number) => {
    e.preventDefault();
    const id = e.dataTransfer.getData(MESA_DRAG_TYPE) || dragging;
    if (id) api.move(id, to);
    setDragging(null);
    setGap(null);
  };

  return (
    <div className="overview-scrim" onClick={close}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="overview-title"
        tabIndex={-1}
        className="overview"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="overview__head">
          <h2 id="overview-title" className="overview__title">
            {t('app.overview.title')}
          </h2>
          <span className="overview__sub">{t('app.overview.sub', { count: tabs.length })}</span>
          <span className="overview__keys" aria-hidden="true">
            <span>
              <kbd className="kbd">←</kbd>
              <kbd className="kbd">→</kbd> {t('app.overview.keys.move')}
            </span>
            <span>
              <kbd className="kbd">{mod}</kbd>
              <kbd className="kbd">⇧</kbd>
              <kbd className="kbd">←</kbd> {t('app.overview.keys.reorder')}
            </span>
            <span>
              <kbd className="kbd">⌫</kbd> {t('app.overview.keys.close')}
            </span>
            <span>
              <kbd className="kbd">↵</kbd> {t('app.overview.keys.open')}
            </span>
          </span>
          <button
            type="button"
            className="icon-btn overview__x"
            onClick={close}
            aria-label={t('app.overview.back')}
          >
            <Icon name="x" size={16} />
          </button>
        </header>

        {tabs.length === 0 ? (
          <p className="overview__empty">{t('app.overview.empty')}</p>
        ) : (
          <ul ref={gridRef} className="overview__grid" aria-label={t('app.tabs.label')}>
            {tabs.map((tab, i) => {
              const item = byId.get(tab.id);
              const st = api.stateOf(tab.id);
              const title = tab.title || t('app.tabs.untitled');
              const cards = Math.min(4, item?.results.length ?? 0);
              const mode = item?.mode ?? tab.mode;
              return (
                <li
                  key={tab.id}
                  className="mini"
                  data-current={tab.id === activeId || undefined}
                  data-lifted={dragging === tab.id || undefined}
                  data-gap={gap === i && dragging !== tab.id ? true : undefined}
                  draggable
                  onDragStart={(e) => {
                    setDragging(tab.id);
                    e.dataTransfer.setData(MESA_DRAG_TYPE, tab.id);
                    e.dataTransfer.effectAllowed = 'move';
                  }}
                  onDragEnd={() => {
                    setDragging(null);
                    setGap(null);
                    setOverClose(false);
                  }}
                  onDragOver={(e) => {
                    if (!e.dataTransfer.types.includes(MESA_DRAG_TYPE)) return;
                    e.preventDefault();
                    if (gap !== i) setGap(i);
                  }}
                  onDrop={(e) => onDropAt(e, i)}
                >
                  <div className="mini__bar">
                    <FirmaDeMesa seats={tab.seats} seed={tab.id} size={16} />
                    <span className="mini__t">{title}</span>
                    <button
                      type="button"
                      className="mini__x"
                      aria-label={t('app.tabs.close', { title })}
                      onClick={() => api.close(tab.id)}
                    >
                      <Icon name="x" size={12} />
                    </button>
                  </div>
                  <button
                    type="button"
                    className="mini__open"
                    onClick={() => {
                      close();
                      api.go(tab.id);
                    }}
                    onKeyDown={(e) => onKey(e, i, tab.id)}
                    aria-label={`${title} · ${t(`app.mode.${mode}`)}`}
                    aria-current={tab.id === activeId ? 'true' : undefined}
                  >
                    <span className="mini__sketch" aria-hidden="true">
                      <i className="mini__bubble" />
                      <i className="mini__line" />
                      <i className="mini__line mini__line--short" />
                      {cards > 0 && (
                        <span className="mini__cards" data-n={cards}>
                          {Array.from({ length: cards }, (_, k) => (
                            <i key={k} />
                          ))}
                        </span>
                      )}
                    </span>
                  </button>
                  <div className="mini__foot">
                    <span>{t(`app.mode.${mode}`)}</span>
                    <MiniState state={st} />
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        <div
          className="overview__drop"
          data-over={overClose || undefined}
          data-armed={dragging ? true : undefined}
          onDragOver={(e) => {
            if (!e.dataTransfer.types.includes(MESA_DRAG_TYPE)) return;
            e.preventDefault();
            setOverClose(true);
          }}
          onDragLeave={() => setOverClose(false)}
          onDrop={(e) => {
            e.preventDefault();
            const id = e.dataTransfer.getData(MESA_DRAG_TYPE) || dragging;
            if (id) api.close(id);
            setDragging(null);
            setOverClose(false);
          }}
        >
          {t('app.overview.dropToClose')}
        </div>
      </div>
    </div>
  );
}
