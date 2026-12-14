import { useTranslation } from 'react-i18next';
import { errorKind } from '../../lib/human-error';
import { useTurnActions } from '../../lib/turn-actions';
import { Icon, type IconName } from '../ui/Icon';

/**
 * A tool that did not deliver, said plainly: what failed, WHY (the raw error
 * humanized, ES/EN), how many attempts it took, and «Reintentar» (re-runs the
 * turn) when the turn can be re-run. The raw error stays as technical detail.
 * One card per failure kind: repeated attempts collapse into «Se intentó N
 * veces».
 */
export function FailureCard({
  icon,
  tag,
  title,
  error,
  attempts = 1,
}: {
  icon: IconName;
  tag: string;
  title?: string;
  error: string | null;
  attempts?: number;
}) {
  const { t } = useTranslation();
  const { retry } = useTurnActions();
  const kind = errorKind(error);
  return (
    <article
      className="res res--failed rt-resolve"
      data-state="failed"
      role="group"
      aria-label={`${tag}: ${t('app.error.title')}`}
    >
      <p className="tag">
        <Icon name="alert" size={14} />
        <span>{tag}</span>
        <Icon name={icon} size={14} className="res__kindIcon" />
      </p>
      <p className="res__title">
        {title ? t('app.error.titleNamed', { name: title }) : t('app.error.title')}
      </p>
      <p className="res__body">{t(`app.error.kind.${kind}`)}</p>
      {attempts > 1 && <p className="meta">{t('app.error.attempts', { count: attempts })}</p>}
      <div className="res__actions">
        {retry && (
          <button type="button" className="btn-secondary btn-sm" onClick={retry}>
            <Icon name="refresh" size={14} />
            {t('app.error.retry')}
          </button>
        )}
        {error && kind !== 'stopped' && (
          <details className="res__detail">
            <summary>{t('app.error.detail')}</summary>
            <p className="meta res__raw">{error}</p>
          </details>
        )}
      </div>
    </article>
  );
}

/**
 * A turn that ended in an error: one human sentence, ONE «Reintentar» (the
 * cards inside a failed turn don't repeat it) and the raw message behind a
 * collapsed «Detalles».
 */
export function TurnError({
  error,
  live = true,
  message,
}: {
  error: string;
  /**
   * The error just happened (the latest turn): announced as an alert. An old
   * failed turn in the history is not re-announced on every load.
   */
  live?: boolean;
  /** Overrides the humanized sentence (e.g. a request that got no reply). */
  message?: string;
}) {
  const { t } = useTranslation();
  const { retry } = useTurnActions();
  const kind = errorKind(error);
  return (
    <div className="msg-error turn-error" role={live ? 'alert' : 'note'}>
      <Icon name="alert" size={16} className="mt-0.5 shrink-0" />
      <div className="turn-error__body">
        <p>{message ?? t(`app.error.kind.${kind}`)}</p>
        <div className="res__actions">
          {retry && (
            <button type="button" className="btn-secondary btn-sm" onClick={retry}>
              <Icon name="refresh" size={14} />
              {t('app.error.retry')}
            </button>
          )}
          {kind !== 'stopped' && error && (
            <details className="res__detail">
              <summary>{t('app.error.detail')}</summary>
              <p className="meta res__raw">{error}</p>
            </details>
          )}
        </div>
      </div>
    </div>
  );
}
