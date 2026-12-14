import type { Ref } from 'react';
import { useTranslation } from 'react-i18next';
import { Icon } from './ui/Icon';

/**
 * Incognito's ONE signal: a quiet, removable chip in the composer's control
 * row («Incógnito ×», neutral ink on surface). The tooltip says what it means;
 * × turns it off. Without `onOff` (the Mesa header, a running turn) it is a
 * plain label.
 */
export function IncognitoChip({
  onOff,
  chipRef,
}: {
  onOff?: () => void;
  chipRef?: Ref<HTMLSpanElement>;
}) {
  const { t } = useTranslation();
  return (
    <span
      ref={chipRef}
      className="incog-chip"
      title={t('app.bar.incognitoHint')}
      data-testid="incognito-chip"
      tabIndex={-1}
    >
      <Icon name="eye-off" size={14} />
      <span>{t('app.bar.incognito')}</span>
      <span className="sr-only">: {t('app.bar.incognitoHint')}</span>
      {onOff && (
        <button
          type="button"
          className="incog-chip__x"
          onClick={onOff}
          aria-label={t('app.bar.incognitoOff')}
          title={t('app.bar.incognitoOff')}
        >
          <Icon name="x" size={12} />
        </button>
      )}
    </span>
  );
}
