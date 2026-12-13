import { useEffect, useRef, useState, type DragEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useDialogA11y } from '../../hooks/useDialogA11y';
import type { MultiMode } from '../../hooks/useSeating';
import { providerName } from '../../lib/model-labels';
import {
  MAX_SEATS,
  canHoldCouncil,
  resolveSeats,
  seatCounts,
  seatKey,
  seatNames,
  seatNumber,
  seatable,
  type Seat,
  type SeatSource,
} from '../../lib/seating';
import { voiceOf } from '../../lib/voices';
import { ModeGlyph } from '../mesa/ModeGlyph';
import { Icon } from '../ui/Icon';

const DRAG_TYPE = 'text/x-roundtable-model';
/** The big mesa's box and ring (px). Names sit outside the ring. */
const RING = 248;
const RING_R = 78;

/** Where seat `k` of `n` sits on the big ring, and where its name goes. */
function seatAt(k: number, n: number, out = 0): { left: number; top: number } {
  const a = ((-90 + (360 / Math.max(n, 1)) * k) * Math.PI) / 180;
  const r = RING_R + out;
  return { left: RING / 2 + r * Math.cos(a), top: RING / 2 + r * Math.sin(a) };
}

/**
 * «Sentar modelos en la mesa» (SelectorDeModo, the big mesa): drag a model
 * from «Tus modelos» onto the ring (a free seat waits, dotted in cobalt; a
 * pill says «Suelta para sentar a Gemini»), drag a seat off the ring to
 * remove it. Keyboard: Enter on a model seats it in the next free seat,
 * Suprimir (or ⌫) on a seat or a seated model removes it. A seated model
 * can sit again («Sentar otra vez», its count shows «×2»): in the Council
 * each seat argues from its own angle, in Mezcla each answers on its own.
 * With two or more
 * seated, ONE tap answers «¿Cómo trabajan?» (Mezcla / Consejo) and closes;
 * with one it goes back to Único with that model; with none, Automático.
 * The mode never changes until the user answers.
 */
export function SeatingDialog({
  open,
  onClose,
  models,
  initial,
  current,
  onApply,
}: {
  open: boolean;
  onClose: () => void;
  models: readonly SeatSource[];
  /** The seats the mesa has now. */
  initial: readonly string[];
  /** The multi-model mode the mesa is in (preselected), if any. */
  current: MultiMode | null;
  onApply: (keys: string[], chosen: MultiMode | null) => Promise<void>;
}) {
  const { t } = useTranslation();
  const dialogRef = useRef<HTMLDivElement>(null);
  const [keys, setKeys] = useState<string[]>([...initial]);
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [announce, setAnnounce] = useState('');
  useDialogA11y({ open, dialogRef, onClose, canClose: !busy });

  useEffect(() => {
    if (open) {
      setKeys([...initial]);
      setError(null);
    }
    // Only when it opens: later seat changes are the user's draft.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  if (!open) return null;

  const pool = seatable(models);
  const seats: Seat[] = resolveSeats(keys, pool);
  const names = seatNames(seats);
  const full = seats.length >= MAX_SEATS;
  const counts = seatCounts(seats.map((s) => s.key));
  const nameOf = (key: string) => seats.find((s) => s.key === key)?.name ?? '';
  // A model seated twice reads «Claude Haiku 2» (its second seat).
  const numbered = (s: Seat, name: string) =>
    seatNumber(s.seatId) > 1 ? `${name} ${seatNumber(s.seatId)}` : name;
  const ringName = (s: Seat, k: number) => numbered(s, names[k] ?? s.name);

  const sit = (key: string) => {
    if (full) return;
    const m = pool.find((x) => seatKey(x) === key);
    const again = keys.includes(key);
    setKeys((k) => [...k, key]);
    if (m) setAnnounce(t(again ? 'app.seat.seatedAgain' : 'app.seat.seatedOne', { name: m.name }));
  };
  /** Removes one seat: the given one (by position) or the model's last. */
  const unsit = (key: string, at?: number) => {
    const name = nameOf(key);
    setKeys((k) => {
      const i = at ?? k.lastIndexOf(key);
      return i < 0 ? k : [...k.slice(0, i), ...k.slice(i + 1)];
    });
    if (name) setAnnounce(t('app.seat.removedOne', { name }));
  };

  const apply = async (chosen: MultiMode | null) => {
    setBusy(true);
    setError(null);
    try {
      await onApply(keys, chosen);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const draggedName = dragging ? (pool.find((m) => seatKey(m) === dragging)?.name ?? '') : '';
  const onRingDrop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    const key = e.dataTransfer.getData(DRAG_TYPE);
    if (key && e.dataTransfer.getData('text/x-roundtable-seat') !== '1') sit(key);
    setDragging(null);
  };
  const free = full ? null : seatAt(seats.length, seats.length + 1);
  const council = canHoldCouncil(seats);

  return (
    <div className="dialog-scrim" onClick={() => !busy && onClose()}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="seat-title"
        tabIndex={-1}
        className="dialog bigmesa"
        onClick={(e) => e.stopPropagation()}
        onDragOver={(e) => {
          // A seat dragged off the ring is dropped anywhere else in the dialog.
          if (e.dataTransfer.types.includes(DRAG_TYPE)) e.preventDefault();
        }}
        onDrop={(e) => {
          const key = e.dataTransfer.getData(DRAG_TYPE);
          const fromSeat = e.dataTransfer.getData('text/x-roundtable-seat') === '1';
          const at = Number(e.dataTransfer.getData('text/x-roundtable-seat-index'));
          if (key && fromSeat) {
            e.preventDefault();
            unsit(key, Number.isInteger(at) && keys[at] === key ? at : undefined);
          }
          setDragging(null);
          setOver(false);
        }}
      >
        <div className="dialog__head">
          <div>
            <h2 id="seat-title" className="dialog__title">
              {t('app.seat.title')}
            </h2>
            <p className="dialog__desc">{t('app.seat.desc')}</p>
          </div>
          <button
            type="button"
            className="icon-btn"
            aria-label={t('common.close')}
            onClick={onClose}
            disabled={busy}
          >
            <Icon name="x" size={16} />
          </button>
        </div>
        <div className="dialog__body bigmesa__body">
          <div
            className="bigmesa__ring"
            data-over={over || undefined}
            style={{ width: RING, height: RING }}
            onDragOver={(e) => {
              if (!e.dataTransfer.types.includes(DRAG_TYPE)) return;
              e.preventDefault();
              e.stopPropagation();
              e.dataTransfer.dropEffect = 'move';
              setOver(true);
            }}
            onDragLeave={() => setOver(false)}
            onDrop={(e) => {
              e.stopPropagation();
              onRingDrop(e);
            }}
            aria-label={t('app.seat.ring', { count: seats.length })}
            role="group"
          >
            <svg width={RING} height={RING} aria-hidden="true" className="bigmesa__svg">
              <circle
                cx={RING / 2}
                cy={RING / 2}
                r={RING_R}
                fill="none"
                stroke="var(--control-line)"
                strokeWidth={14}
              />
            </svg>
            <span className="bigmesa__center">
              <span className="meta">{t('app.seat.atTable', { count: seats.length })}</span>
              <b>
                {seats.length >= 2
                  ? t('app.seat.mixOrCouncil')
                  : seats.length === 1
                    ? t('app.mode.single')
                    : t('app.bar.automatic')}
              </b>
            </span>
            {seats.map((s, k) => {
              const n = seats.length + (free ? 1 : 0);
              const p = seatAt(k, n);
              const label = seatAt(k, n, 34);
              return (
                <button
                  key={s.uid}
                  type="button"
                  className="bigmesa__seat"
                  style={{ left: p.left, top: p.top, background: s.voice }}
                  draggable
                  onDragStart={(e) => {
                    e.dataTransfer.setData(DRAG_TYPE, s.key);
                    e.dataTransfer.setData('text/x-roundtable-seat', '1');
                    e.dataTransfer.setData('text/x-roundtable-seat-index', String(k));
                    e.dataTransfer.effectAllowed = 'move';
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Delete' || e.key === 'Backspace') {
                      e.preventDefault();
                      unsit(s.key, k);
                    }
                  }}
                  aria-label={t('app.seat.seatAria', { name: numbered(s, s.name) })}
                  title={t('app.seat.seatTitle', { name: numbered(s, s.name) })}
                >
                  <span
                    className="bigmesa__name"
                    style={{ left: label.left - p.left + 15, top: label.top - p.top + 15 }}
                  >
                    {ringName(s, k)}
                  </span>
                </button>
              );
            })}
            {free && (
              <span
                className="bigmesa__free"
                style={{ left: free.left, top: free.top }}
                aria-hidden="true"
              />
            )}
            {dragging && (
              <span className="bigmesa__pill" aria-hidden="true">
                {t('app.seat.dropToSeat', { name: draggedName })}
              </span>
            )}
          </div>

          <div className="bigmesa__side">
            <h3 className="bigmesa__h">{t('app.seat.yours')}</h3>
            <ul className="bigmesa__models" aria-label={t('app.seat.yours')}>
              {pool.map((m) => {
                const key = seatKey(m);
                const count = counts.get(key) ?? 0;
                const on = count > 0;
                return (
                  <li key={key} className="bigmesa__item">
                    <button
                      type="button"
                      className="bigmesa__model"
                      aria-pressed={on}
                      disabled={!on && full}
                      draggable={!full}
                      onDragStart={(e) => {
                        e.dataTransfer.setData(DRAG_TYPE, key);
                        e.dataTransfer.effectAllowed = 'move';
                        setDragging(key);
                      }}
                      onDragEnd={() => setDragging(null)}
                      onClick={() => (on ? unsit(key) : sit(key))}
                      onKeyDown={(e) => {
                        if ((e.key === 'Delete' || e.key === 'Backspace') && on) {
                          e.preventDefault();
                          unsit(key);
                        }
                      }}
                      title={providerName(m.provider)}
                    >
                      <span aria-hidden className="dot" style={{ background: voiceOf(m) }} />
                      {m.name}
                      {count > 1 && (
                        <span
                          className="bigmesa__count tnum"
                          aria-label={t('app.seat.count', { count })}
                        >
                          ×{count}
                        </span>
                      )}
                    </button>
                    {on && !full && (
                      <button
                        type="button"
                        className="bigmesa__again"
                        onClick={() => sit(key)}
                        aria-label={t('app.seat.seatAgainAria', { name: m.name })}
                        title={t('app.seat.seatAgainHint')}
                      >
                        <Icon name="plus" size={13} />
                        <span>{t('app.seat.seatAgain')}</span>
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>

            <div className="bigmesa__ask" aria-live="polite">
              {seats.length >= 2 ? (
                <>
                  <p className="bigmesa__q">{t('app.seat.how', { count: seats.length })}</p>
                  <div className="bigmesa__how">
                    {(['mixin', 'council'] as const).map((m) => {
                      const blocked = m === 'council' && !council;
                      return (
                        <button
                          key={m}
                          type="button"
                          className="bigmesa__opt"
                          data-current={current === m || undefined}
                          disabled={busy || blocked}
                          onClick={() => void apply(m)}
                          title={blocked ? t('app.seat.councilNeeds') : undefined}
                        >
                          <ModeGlyph mode={m} size={28} voices={seats.map((s) => s.voice)} />
                          <span>
                            <b>{t(`app.mode.${m}`)}</b>
                            <span className="meta">{t(`app.seat.howLine.${m}`)}</span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                  <p className="meta">
                    {council ? t('app.seat.costNote') : t('app.seat.councilNeeds')}
                  </p>
                </>
              ) : (
                <div className="bigmesa__one">
                  <p className="meta">
                    {seats.length === 1
                      ? t('app.seat.oneHint', { name: seats[0]!.name })
                      : t('app.seat.noneHint')}
                  </p>
                  <button
                    type="button"
                    className="btn-primary btn-sm"
                    disabled={busy}
                    onClick={() => void apply(null)}
                  >
                    {seats.length === 1
                      ? t('app.seat.useOne', { name: seats[0]!.name })
                      : t('app.seat.useAuto')}
                  </button>
                </div>
              )}
              {error && (
                <p className="field__error" role="alert">
                  {error}
                </p>
              )}
            </div>
          </div>
        </div>
        <div className="dialog__foot">
          <button type="button" className="btn-ghost" onClick={onClose} disabled={busy}>
            {t('common.cancel')}
          </button>
        </div>
        <p className="sr-only" role="status">
          {announce}
        </p>
      </div>
    </div>
  );
}
