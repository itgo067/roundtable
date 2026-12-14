import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { useDialogA11y } from '../../hooks/useDialogA11y';
import { MesasBrowser, type MesasFeed } from '../mesas/MesasBrowser';
import { Icon } from '../ui/Icon';

/**
 * «Tus mesas» as a large centered dialog in the landing's frame chrome
 * (warm-neutral bar: title, «Nueva mesa», close) holding the search, the
 * filter chips and the grid of mesa cards. A full-screen sheet on phones.
 * Opened by «Historial» and ⌘K; focus is trapped, Escape closes and focus
 * returns to where it was.
 */
export function MesasDialog({
  open,
  onClose,
  feed,
  activeId,
  onNewChat,
}: {
  open: boolean;
  onClose: () => void;
  feed: MesasFeed;
  activeId: string | null;
  onNewChat: () => void;
}) {
  const { t } = useTranslation();
  const panelRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  useDialogA11y({ open, dialogRef: panelRef, onClose });

  useEffect(() => {
    if (!open) return;
    requestAnimationFrame(() => searchRef.current?.focus());
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, [open]);

  if (!open || typeof document === 'undefined') return null;
  return createPortal(
    <div className="mesas-dialog-root">
      <div className="drawer-scrim" aria-hidden onClick={onClose} />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="mesas-title"
        className="frame mesas-dialog"
        tabIndex={-1}
      >
        <header className="frame__bar mesas-dialog__bar">
          <h2 id="mesas-title" className="mesas-dialog__title">
            {t('app.history.title')}
          </h2>
          <button
            type="button"
            className="btn-primary btn-sm"
            onClick={() => {
              onClose();
              onNewChat();
            }}
          >
            <Icon name="square-pen" size={15} />
            {t('app.history.new')}
          </button>
          <button
            type="button"
            className="icon-btn"
            aria-label={t('app.history.close')}
            onClick={onClose}
          >
            <Icon name="x" size={18} />
          </button>
        </header>
        <MesasBrowser feed={feed} activeId={activeId} onOpen={onClose} searchRef={searchRef} />
      </div>
    </div>,
    document.body
  );
}
