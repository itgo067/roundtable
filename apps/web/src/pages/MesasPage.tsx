import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useConversationFeed } from '../hooks/useConversationFeed';
import { MesasBrowser } from '../components/mesas/MesasBrowser';
import { Icon } from '../components/ui/Icon';

/** «Tus mesas» in-page: the same browser the dialog shows (search, filters, grid). */
export default function MesasPage() {
  const { t } = useTranslation();
  const feed = useConversationFeed();
  return (
    <div className="page page--wide mesas">
      <header className="mesas__head">
        <h1 className="mesas__title">{t('app.history.title')}</h1>
        <Link to="/" className="btn-primary" state={{ newChatAt: Date.now() }}>
          <Icon name="square-pen" size={15} />
          {t('app.history.new')}
        </Link>
      </header>
      <MesasBrowser
        feed={{
          ...feed,
          loadMore: () => void feed.loadMore(),
          refresh: () => void feed.refresh(),
        }}
      />
    </div>
  );
}
