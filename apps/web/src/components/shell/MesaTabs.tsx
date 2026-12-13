import { useLayoutEffect, useRef, useState, type DragEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  CARD_DRAG_TYPE,
  MESA_DRAG_TYPE,
  useOpenMesas,
  type Carry,
  type MesaState,
} from '../../hooks/useOpenMesas';
import type { OpenMesa } from '../../lib/open-mesas';
import { FirmaDeMesa } from '../brand/FirmaDeMesa';
import { Icon } from '../ui/Icon';

/** Width budget per tab when deciding how many fit (px). */
const TAB_BUDGET = 168;

/** The tab's state mark: a breathing cobalt dot while it works, a ring when it needs you. */
export function TabState({ state }: { state: MesaState | null }) {
  const { t } = useTranslation();
  if (state === 'running')
    return (
      <span className="mtab__st" title={t('app.turn.working')}>
        <span className="sr-only">{t('app.turn.working')}</span>
      </span>
    );
  if (state === 'needs')
    return (
      <span className="mtab__st mtab__st--need" title={t('app.turn.needsYou')}>
        <span className="sr-only">{t('app.turn.needsYou')}</span>
      </span>
    );
  if (state === 'failed')
    return (
      <span className="mtab__st mtab__st--failed" title={t('app.turn.failed')}>
        <span className="sr-only">{t('app.turn.failed')}</span>
      </span>
    );
  return null;
}

/** Reads a carried card from a drop (see BoardCell). */
export function readCarry(e: DragEvent): Carry | null {
  try {
    const raw = e.dataTransfer.getData(CARD_DRAG_TYPE);
    return raw ? (JSON.parse(raw) as Carry) : null;
  } catch {
    return null;
  }
}

/**
 * The open mesas as tabs in the top bar (MesasAbiertas): the mesa's
 * signature at 18px, its title, its state (dot «Trabajando», ring «Te
 * necesita») and ×. The active one sits on `paper` with a hairline and
 * `shadow-sm`; on the home and in Ajustes none is active. «+» opens a new
 * mesa. Tabs that do not fit go to «Todas las mesas» (the «+N» button).
 * Drag a tab to reorder it; drop a result card on a tab to take it there.
 * Phones have no tabs: the strip swipes between mesas.
 */
export function MesaTabs() {
  const { t } = useTranslation();
  const api = useOpenMesas();
  const navRef = useRef<HTMLElement>(null);
  const [fit, setFit] = useState(8);
  const [dropOn, setDropOn] = useState<{ id: string; card: boolean } | null>(null);
  const dragId = useRef<string | null>(null);

  useLayoutEffect(() => {
    const el = navRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const read = () => setFit(Math.max(1, Math.floor((el.clientWidth - 40) / TAB_BUDGET)));
    const ro = new ResizeObserver(read);
    ro.observe(el);
    read();
    return () => ro.disconnect();
  }, []);

  if (!api) return null;
  const { tabs, activeId } = api;

  // The active tab always shows; the rest fill in order until the budget ends.
  let shown: OpenMesa[] = tabs;
  if (tabs.length > fit) {
    const room = Math.max(1, fit - 1);
    shown = tabs.slice(0, room);
    const active = tabs.find((x) => x.id === activeId);
    if (active && !shown.includes(active)) shown = [...shown.slice(0, room - 1), active];
  }
  const hidden = tabs.length - shown.length;

  const onDragOver = (e: DragEvent, id: string) => {
    const card = e.dataTransfer.types.includes(CARD_DRAG_TYPE);
    if (!card && !e.dataTransfer.types.includes(MESA_DRAG_TYPE)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (dropOn?.id !== id || dropOn.card !== card) setDropOn({ id, card });
  };
  const onDrop = (e: DragEvent, tab: OpenMesa) => {
    e.preventDefault();
    setDropOn(null);
    const carried = readCarry(e);
    if (carried) {
      api.carry(tab.id, carried);
      return;
    }
    const id = e.dataTransfer.getData(MESA_DRAG_TYPE) || dragId.current;
    if (id && id !== tab.id)
      api.move(
        id,
        tabs.findIndex((x) => x.id === tab.id)
      );
  };

  const at = tabs.findIndex((x) => x.id === activeId);
  const current = at === -1 ? null : tabs[at]!;

  return (
    <>
      {/* Phones: no tabs. «‹ Plan de viaje · 3 de 4 ›» moves between the open
        mesas (as does a swipe on the strip); the title opens «Todas las
        mesas» as a full sheet. */}
      {current && (
        <div className="mphone" role="group" aria-label={t('app.tabs.label')}>
          <button
            type="button"
            className="mphone__step"
            onClick={() => api.step(-1)}
            disabled={tabs.length < 2}
            aria-label={t('app.tabs.prev')}
          >
            ‹
          </button>
          <button
            type="button"
            className="mphone__title"
            onClick={() => api.setOverviewOpen(true)}
            aria-label={`${current.title || t('app.tabs.untitled')} · ${t('app.tabs.position', { n: at + 1, total: tabs.length })}. ${t('app.overview.title')}`}
          >
            <b>{current.title || t('app.tabs.untitled')}</b>
            <span className="tnum">
              {' '}
              · {t('app.tabs.position', { n: at + 1, total: tabs.length })}
            </span>
          </button>
          <button
            type="button"
            className="mphone__step"
            onClick={() => api.step(1)}
            disabled={tabs.length < 2}
            aria-label={t('app.tabs.next')}
          >
            ›
          </button>
        </div>
      )}
      <nav ref={navRef} className="mtabs" aria-label={t('app.tabs.label')}>
        <div role="tablist" aria-label={t('app.tabs.label')} className="mtabs__list">
          {shown.map((tab, i) => {
            const on = tab.id === activeId;
            const st = api.stateOf(tab.id);
            const title = tab.title || t('app.tabs.untitled');
            const drop = dropOn?.id === tab.id;
            return (
              <div
                key={tab.id}
                className="mtab"
                data-active={on || undefined}
                data-drop={drop || undefined}
                draggable
                onDragStart={(e) => {
                  dragId.current = tab.id;
                  e.dataTransfer.setData(MESA_DRAG_TYPE, tab.id);
                  e.dataTransfer.effectAllowed = 'move';
                }}
                onDragEnd={() => {
                  dragId.current = null;
                  setDropOn(null);
                }}
                onDragOver={(e) => onDragOver(e, tab.id)}
                onDragLeave={() => setDropOn(null)}
                onDrop={(e) => onDrop(e, tab)}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={on}
                  tabIndex={on || (!activeId && i === 0) ? 0 : -1}
                  className="mtab__go"
                  onClick={() => api.go(tab.id)}
                  onKeyDown={(e) => {
                    const list = e.currentTarget.closest('[role="tablist"]');
                    const all = Array.from(
                      list?.querySelectorAll<HTMLElement>('[role="tab"]') ?? []
                    );
                    const at = all.indexOf(e.currentTarget);
                    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
                      e.preventDefault();
                      const d = e.key === 'ArrowRight' ? 1 : -1;
                      all[(at + d + all.length) % all.length]?.focus();
                    } else if (e.key === 'Delete' || e.key === 'Backspace') {
                      e.preventDefault();
                      api.close(tab.id);
                    }
                  }}
                  title={title}
                  aria-keyshortcuts={i < 8 ? `Meta+${i + 1} Control+${i + 1}` : undefined}
                >
                  <FirmaDeMesa seats={tab.seats} seed={tab.id} size={18} />
                  <span className="mtab__t">{title}</span>
                  <TabState state={st} />
                </button>
                <button
                  type="button"
                  className="mtab__x"
                  aria-label={t('app.tabs.close', { title })}
                  title={t('app.tabs.closeShort')}
                  onClick={() => api.close(tab.id)}
                >
                  <Icon name="x" size={12} />
                </button>
                {drop && dropOn?.card && (
                  <span className="mtab__pill" aria-hidden="true">
                    {t('app.tabs.dropHere', { title })}
                  </span>
                )}
              </div>
            );
          })}
        </div>
        {hidden > 0 && (
          <button
            type="button"
            className="mtabs__more tnum"
            onClick={() => api.setOverviewOpen(true)}
            aria-label={t('app.tabs.more', { count: hidden })}
            title={t('app.overview.title')}
          >
            +{hidden}
          </button>
        )}
        {/* «Nueva mesa» only from inside a mesa: the home already is a new one. */}
        {activeId && (
          <button
            type="button"
            className="mtabs__new"
            onClick={api.newMesa}
            aria-label={t('app.tabs.new')}
            title={t('app.tabs.new')}
          >
            <Icon name="plus" size={16} />
          </button>
        )}
      </nav>
    </>
  );
}
