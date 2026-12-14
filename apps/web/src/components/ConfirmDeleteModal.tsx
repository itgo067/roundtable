import { useId, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useDialogA11y } from '../hooks/useDialogA11y';

interface ConfirmDeleteModalProps {
  title: string;
  deleting: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

/** Soft-delete confirmation modal for a conversation. */
export function ConfirmDeleteModal({
  title,
  deleting,
  onCancel,
  onConfirm,
}: ConfirmDeleteModalProps) {
  const { t } = useTranslation();
  const ids = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  useDialogA11y({ open: true, dialogRef, onClose: onCancel, canClose: !deleting });
  return (
    <div
      className="dialog-scrim"
      onClick={() => {
        if (!deleting) onCancel();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={t('modal.delete.aria')}
        aria-describedby={`${ids}-desc`}
        tabIndex={-1}
        className="dialog"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="dialog__head">
          <h2 className="dialog__title">{t('modal.delete.title')}</h2>
        </div>
        <p id={`${ids}-desc`} className="dialog__body">
          {t('modal.delete.body', { title })}
        </p>
        <div className="dialog__foot">
          <button type="button" className="btn-secondary" onClick={onCancel} disabled={deleting}>
            {t('modal.delete.cancel')}
          </button>
          <button type="button" className="btn-danger" onClick={onConfirm} disabled={deleting}>
            {deleting ? t('modal.delete.deleting') : t('modal.delete.confirm')}
          </button>
        </div>
      </div>
    </div>
  );
}
