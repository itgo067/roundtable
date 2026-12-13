import { useTranslation } from 'react-i18next';
import type { ActivityItem } from '../../lib/conversation-feed';
import { getShortcutLabel } from '../../lib/keyboard-helpers';
import { BrandMark } from '../ui/BrandMark';
import { Icon } from '../ui/Icon';
import { BellPanel } from './BellPanel';
import { MesaTabs } from './MesaTabs';
import { UserMenu } from './UserMenu';

/**
 * The app's only chrome (BarraSuperior), 52px on warm-neutral: the
 * Roundtable mark and name on the left (a new Mesa); in the centre the open
 * mesas as tabs (MesasAbiertas; none active on the home or in Ajustes; no
 * tabs on phones); on the right «Historial» (⌘K), one bell and the avatar.
 */
export function TopBar({
  onHome,
  onOpenHistory,
  historyOpen,
  feedItems,
  userName,
  displayName,
  onLogout,
}: {
  onHome: () => void;
  onOpenHistory: () => void;
  historyOpen: boolean;
  feedItems: readonly ActivityItem[];
  userName: string;
  displayName: string | null;
  onLogout: () => void;
}) {
  const { t } = useTranslation();
  return (
    <header className="topbar">
      <button
        type="button"
        className="topbar__brand"
        onClick={onHome}
        aria-label={t('app.top.home')}
        title={t('app.top.home')}
      >
        <BrandMark size={20} />
        <span className="topbar__name">Roundtable</span>
      </button>
      <MesaTabs />
      <div className="topbar__actions">
        <button
          type="button"
          className="topbar__btn"
          onClick={onOpenHistory}
          aria-haspopup="dialog"
          aria-expanded={historyOpen}
          aria-keyshortcuts="Meta+K Control+K"
        >
          <Icon name="mesas" size={17} />
          <span className="topbar__label">{t('app.history.button')}</span>
          <kbd className="kbd topbar__kbd" aria-hidden data-testid="search-kbd-hint">
            {getShortcutLabel('search')}
          </kbd>
        </button>
        <BellPanel feedItems={feedItems} />
        <UserMenu userName={userName} displayName={displayName} onLogout={onLogout} />
      </div>
    </header>
  );
}
