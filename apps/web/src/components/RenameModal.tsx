import { useId, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useDialogA11y } from '../hooks/useDialogA11y';
import { Icon } from './ui/Icon';

interface RenameModalProps {
  renameValue: string;
  renaming: boolean;
  regeneratingTitle: boolean;
  onChange: (value: string) => void;
  onCancel: () => void;
  onConfirm: () => void;
  onRegenerateTitle: () => void;
}

/** Rename modal for a conversation, with optional AI title regeneration. */
export function RenameModal({
  renameValue,
  renaming,
  regeneratingTitle,
  onChange,
  onCancel,
  onConfirm,
  onRegenerateTitle,
}: RenameModalProps) {
  const { t } = useTranslation();
  const ids = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  useDialogA11y({ open: true, dialogRef, onClose: onCancel, canClose: !renaming });
  const busy = renaming || regeneratingTitle;
  return (
    <div
      className="dialog-scrim"
      onClick={() => {
        if (!renaming) onCancel();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={t('modal.rename.aria')}
        tabIndex={-1}
        className="dialog"
        onClick={(e) => e.stopPropagation()}
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!renaming && renameValue.trim()) onConfirm();
          }}
        >
          <div className="dialog__head">
            <h2 id={`${ids}-title`} className="dialog__title">
              {t('modal.rename.title')}
            </h2>
          </div>
          <div className="dialog__body">
            <input
              autoFocus
              aria-labelledby={`${ids}-title`}
              className="input"
              value={renameValue}
              maxLength={200}
              onChange={(e) => onChange(e.target.value)}
            />
            <button
              type="button"
              className="link-btn mt-3"
              onClick={onRegenerateTitle}
              disabled={busy}
              title={t('modal.rename.regenerateTitle')}
            >
              {regeneratingTitle ? (
                <>
                  <span className="rt-spinner" style={{ width: 12, height: 12 }} aria-hidden />
                  {t('modal.rename.regenerating')}
                </>
              ) : (
                <>
                  <Icon name="sparkle" size={14} />
                  {t('modal.rename.regenerateWithAi')}
                </>
              )}
            </button>
          </div>
          <div className="dialog__foot">
            <button type="button" className="btn-secondary" onClick={onCancel} disabled={renaming}>
              {t('modal.rename.cancel')}
            </button>
            <button
              type="submit"
              className="btn-primary"
              disabled={renaming || !renameValue.trim()}
            >
              {renaming ? t('modal.rename.saving') : t('modal.rename.save')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
