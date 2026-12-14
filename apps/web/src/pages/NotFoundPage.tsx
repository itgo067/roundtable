import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Icon } from '../components/ui/Icon';

/**
 * Signed-in 404: says what happened in words and offers the way back. The
 * address itself is never printed (it is a path with ids, not something a
 * person can act on; the browser's bar already shows it).
 */
export default function NotFoundPage() {
  const { t } = useTranslation();
  return (
    <div className="page page--narrow not-found">
      <div className="not-found__body">
        <p className="not-found__code tnum" aria-hidden>
          404
        </p>
        <h1 className="page__title">{t('notFound.title')}</h1>
        <p className="page__lede">{t('notFound.body')}</p>
        <div className="not-found__actions">
          <Link to="/" className="btn-primary">
            <Icon name="home" size={16} />
            {t('notFound.home')}
          </Link>
          <Link to="/tasks" className="btn-secondary">
            {t('notFound.tasks')}
          </Link>
        </div>
      </div>
    </div>
  );
}
