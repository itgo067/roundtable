import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAdmin } from '../../lib/optional-admin';
import { useTheme, type ThemePref } from '../../lib/theme';
import { Icon, type IconName } from '../ui/Icon';
import { Popover } from '../ui/Popover';

const THEMES: Array<{ value: ThemePref; icon: IconName }> = [
  { value: 'system', icon: 'monitor' },
  { value: 'light', icon: 'sun' },
  { value: 'dark', icon: 'moon' },
];

/** Three-way theme control (Sistema / Claro / Oscuro), persisted per user. */
export function ThemeControl() {
  const { t } = useTranslation();
  const { pref, setPref } = useTheme();
  return (
    <div role="radiogroup" aria-label={t('app.theme.label')} className="theme-control">
      {THEMES.map(({ value, icon }) => {
        const on = pref === value;
        return (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => setPref(value)}
            className="theme-control__opt"
          >
            <Icon name={icon} size={14} />
            {t(`app.theme.${value}`)}
          </button>
        );
      })}
    </div>
  );
}

function MenuLink({
  to,
  icon,
  label,
  onSelect,
}: {
  to: string;
  icon: IconName;
  label: string;
  onSelect: () => void;
}) {
  return (
    <Link to={to} role="menuitem" onClick={onSelect} className="menu-row" aria-label={label}>
      <Icon name={icon} size={16} />
      <span>{label}</span>
    </Link>
  );
}

/**
 * The avatar at the right of the top bar: a non-modal menu with the account,
 * Ajustes and Admin (only when the
 * optional admin module exists and the user is an admin) and Cerrar sesión.
 */
export function UserMenu({
  userName,
  displayName,
  onLogout,
}: {
  userName: string;
  displayName: string | null;
  onLogout: () => void;
}) {
  const { t } = useTranslation();
  const { isAdmin, href: adminHref } = useAdmin();
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const name = displayName || userName || t('shell.userFallback');
  const initial = name ? name[0]!.toUpperCase() : 'U';

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      const menu = menuRef.current;
      if (!menu) return;
      const items = Array.from(menu.querySelectorAll<HTMLElement>('[role="menuitem"]'));
      if (items.length === 0) return;
      const idx = items.findIndex((el) => el === document.activeElement);
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        items[(idx + 1) % items.length]?.focus();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        items[(idx - 1 + items.length) % items.length]?.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);

  const close = () => setOpen(false);

  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        data-testid="user-menu-avatar"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={t('shell.userMenu.open')}
        onClick={() => setOpen((v) => !v)}
        className="topbar__avatar"
      >
        <span aria-hidden className="avatar">
          {initial}
        </span>
      </button>
      <Popover
        open={open}
        anchorRef={anchorRef}
        onClose={close}
        preferredSide="bottom"
        align="end"
        role="menu"
        ariaLabel={t('shell.userMenu.open')}
        className="user-menu"
      >
        <div ref={menuRef}>
          <div className="user-menu__who">
            <span aria-hidden className="avatar">
              {initial}
            </span>
            <div className="min-w-0">
              <p className="user-menu__name">{name}</p>
              {displayName && userName && <p className="user-menu__email">{userName}</p>}
            </div>
          </div>
          <MenuLink
            to="/settings"
            icon="settings"
            label={t('shell.userMenu.settings')}
            onSelect={close}
          />
          {isAdmin && (
            <MenuLink
              to={adminHref ?? '/admin'}
              icon="shield"
              label={t('shell.userMenu.admin')}
              onSelect={close}
            />
          )}
          <div className="user-menu__sep" />
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              onLogout();
            }}
            className="menu-row"
          >
            <Icon name="logout" size={16} />
            <span>{t('shell.userMenu.logout')}</span>
          </button>
        </div>
      </Popover>
    </>
  );
}
