import { useId, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useDialogA11y } from '../hooks/useDialogA11y';

interface ConfirmActionModalProps {
  title: string;
  message: React.ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  loading?: boolean;
  destructive?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

/** Generic confirmation modal for destructive or irreversible actions. */
export function ConfirmActionModal({
  title,
  message,
  confirmLabel,
  cancelLabel,
  loading = false,
  destructive = false,
  onCancel,
  onConfirm,
}: ConfirmActionModalProps) {
  const { t } = useTranslation();
  const ids = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  useDialogA11y({ open: true, dialogRef, onClose: onCancel, canClose: !loading });
  const resolvedConfirmLabel = confirmLabel ?? t('modal.confirm.confirm');
  const resolvedCancelLabel = cancelLabel ?? t('modal.confirm.cancel');
  return (
    <div
      className="dialog-scrim"
      onClick={() => {
        if (!loading) onCancel();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        aria-describedby={`${ids}-desc`}
        tabIndex={-1}
        className="dialog"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="dialog__head">
          <h2 className="dialog__title">{title}</h2>
        </div>
        <div id={`${ids}-desc`} className="dialog__body">
          {message}
        </div>
        <div className="dialog__foot">
          <button type="button" className="btn-secondary" onClick={onCancel} disabled={loading}>
            {resolvedCancelLabel}
          </button>
          <button
            type="button"
            className={destructive ? 'btn-danger' : 'btn-primary'}
            onClick={onConfirm}
            disabled={loading}
            aria-busy={loading || undefined}
          >
            {loading ? t('modal.confirm.processing') : resolvedConfirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
