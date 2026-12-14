/** Loading / error / empty states for the Usage dashboard. */

import { Link, useInRouterContext } from 'react-router-dom';
import { useTranslation } from 'react-i18next';

export function UsageLoading({ wrap }: { wrap: string }) {
  const { t } = useTranslation();
  return (
    <div className={wrap} role="status" aria-live="polite">
      <span className="sr-only">{t('usage.loading')}</span>
      <div className="space-y-6" aria-hidden="true">
        <div className="animate-shimmer h-24 rounded-[var(--r-xl)]" />
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="animate-shimmer h-72 rounded-[var(--r-xl)]" />
          <div className="animate-shimmer h-72 rounded-[var(--r-xl)]" />
        </div>
      </div>
    </div>
  );
}

export function UsageError({
  wrap,
  error,
  onRetry,
}: {
  wrap: string;
  error: string;
  onRetry: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className={wrap}>
      <div className="notice" data-tone="danger" role="alert">
        <span>{error}</span>
        <button type="button" onClick={onRetry} className="btn-secondary btn-sm">
          {t('usage.retry')}
        </button>
      </div>
    </div>
  );
}

/** First run: nothing to measure yet. Says why and offers the one next step. */
export function UsageEmpty({ wrap }: { wrap: string }) {
  const { t } = useTranslation();
  const inRouter = useInRouterContext();
  return (
    <div className={wrap}>
      <div className="empty">
        <h2 className="empty__title">{t('usage.empty.title')}</h2>
        <p className="empty__body">{t('usage.empty.body')}</p>
        {inRouter && (
          <div className="empty__actions">
            <Link to="/" className="btn-primary">
              {t('usage.empty.action')}
            </Link>
          </div>
        )}
      </div>
    </div>
  );
}
