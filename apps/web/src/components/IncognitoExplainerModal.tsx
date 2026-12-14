import { useEffect, useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { Icon } from './ui/Icon';

interface IncognitoExplainerModalProps {
  open: boolean;
  onClose: () => void;
  /** Element that triggered the open — focus returns here on close. */
  triggerRef?: React.RefObject<HTMLElement>;
}

/**
 * Native <dialog> explainer for incognito mode. The modal is ADDITIVE
 * to the inline banner in the composer (the banner stays). First use of
 * <dialog> in the codebase; sets the convention.
 *
 * Behaviour:
 * - showModal() / close() lifecycle.
 * - body scroll lock while open, restored on close (captures pre-open value).
 * - focus moves to the close button on open, returns to trigger on close.
 * - Esc and backdrop click close; clicks inside content don't.
 * - Motion comes from the shared .dialog RESOLVE (collapsed under reduced motion).
 */
export function IncognitoExplainerModal({
  open,
  onClose,
  triggerRef,
}: IncognitoExplainerModalProps) {
  const { t } = useTranslation();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);
  const preOpenOverflowRef = useRef<string>('');

  // Body overflow management lives in its OWN effect so it can run even
  // when the component returns null (the dialog is unmounted). Without
  // this, the close path would lose the dialog ref and skip the restore.
  useLayoutEffect(() => {
    if (open) {
      preOpenOverflowRef.current = document.body.style.overflow || '';
      document.body.style.overflow = 'hidden';
    } else {
      document.body.style.overflow = preOpenOverflowRef.current;
      triggerRef?.current?.focus();
    }
  }, [open, triggerRef]);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      if (!dialog.open) {
        // showModal() places the dialog in the top layer and applies a backdrop.
        // jsdom's <dialog> is a no-op for showModal/close, so we set the
        // attribute directly to mirror the live behaviour for tests.
        try {
          dialog.showModal();
        } catch {
          dialog.setAttribute('open', '');
        }
        // Focus the close button (defer a tick so the browser finishes the
        // open animation / layout pass).
        requestAnimationFrame(() => closeBtnRef.current?.focus());
      }
    } else {
      if (dialog.open) {
        try {
          dialog.close();
        } catch {
          dialog.removeAttribute('open');
        }
      }
    }
  }, [open]);

  // Global Esc handler — <dialog> intercepts Esc natively when opened
  // via showModal(), but jsdom doesn't, so we wire one defensively.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  // REQ-MODAL-5: focus trap. Tab on the last focusable element wraps to
  // the first; Shift+Tab on the first wraps to the last. Anything in
  // between is the browser's job — we only preventDefault on the wrap
  // cases. The selector matches buttons, links, and form fields inside
  // the dialog (anything natively focusable, minus tabindex=-1).
  useEffect(() => {
    if (!open) return;
    const dialog = dialogRef.current;
    if (!dialog) return;

    const FOCUSABLE_SELECTOR =
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Tab') return;
      const focusable = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement as HTMLElement | null;

      if (e.shiftKey && active === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);

  // Backdrop click: native <dialog> dispatches a click whose target is
  // the dialog element when the user clicks the backdrop. When they
  // click inside the content, target is the inner element.
  const onDialogClick = (e: React.MouseEvent<HTMLDialogElement>) => {
    if (e.target === e.currentTarget) onClose();
  };

  if (!open) return null;

  // The global reduced-motion rule collapses the RESOLVE; drop it outright
  // here as well so the frame is static from the first paint.
  const reduceMotion =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  return createPortal(
    <dialog ref={dialogRef} aria-modal="true" onClick={onDialogClick} className="native-dialog">
      <div
        className="dialog dialog--md"
        style={reduceMotion ? { animation: 'none' } : undefined}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="dialog__head">
          <h2 className="dialog__title">{t('chat.incognito.explainer.title')}</h2>
          <button
            ref={closeBtnRef}
            type="button"
            aria-label={t('chat.incognito.explainer.dismiss')}
            onClick={onClose}
            className="icon-btn -mr-2 -mt-1"
          >
            <Icon name="x" size={18} />
          </button>
        </div>
        <div className="dialog__body space-y-2.5">
          <p>{t('chat.incognito.explainer.p1')}</p>
          <p>{t('chat.incognito.explainer.p2')}</p>
          <p>{t('chat.incognito.explainer.p3')}</p>
        </div>
        <div className="dialog__foot">
          <button type="button" onClick={onClose} className="btn-primary">
            {t('chat.incognito.explainer.close')}
          </button>
        </div>
      </div>
    </dialog>,
    document.body
  );
}
