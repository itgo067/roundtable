import { useTranslation } from 'react-i18next';

/**
 * A section (or part of one) that could not load: one plain sentence and
 * «Reintentar». Never the server's raw text (it is English and technical).
 */
export function LoadError({
  message,
  onRetry,
  className = '',
}: {
  message: string;
  onRetry?: () => void;
  className?: string;
}) {
  const { t } = useTranslation();
  return (
    <div
      className={`notice settings-load-error ${className}`.trim()}
      data-tone="danger"
      role="alert"
    >
      <span>{message}</span>
      {onRetry && (
        <button type="button" className="btn-secondary btn-sm" onClick={onRetry}>
          {t('settings.retry')}
        </button>
      )}
    </div>
  );
}
