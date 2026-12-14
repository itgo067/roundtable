import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Icon } from '../ui/Icon';

/**
 * One quiet line while the browser has no network («Estás sin conexión»),
 * on every screen (sign in included). It says why things will fail before
 * they do, and goes away by itself when the network is back. Never a modal,
 * never a second notice per screen.
 */
export function OfflineNotice() {
  const { t } = useTranslation();
  const [offline, setOffline] = useState(
    () => typeof navigator !== 'undefined' && navigator.onLine === false
  );
  useEffect(() => {
    const on = () => setOffline(false);
    const off = () => setOffline(true);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, []);
  if (!offline) return null;
  return (
    <div className="offline-note" role="status" data-testid="offline-notice">
      <Icon name="alert" size={14} />
      <span>{t('shell.offline')}</span>
    </div>
  );
}
