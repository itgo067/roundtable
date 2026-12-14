import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { homePrefsApi, type HomePrefs } from '../../lib/home-prefs';
import i18n from '../../i18n';
import { refreshProfile, useProfile, type UserProfile } from '../../hooks/useProfile';
import { LoadError } from './LoadError';
import { useTheme, type ThemePref } from '../../lib/theme';
import { getInitials } from '../../lib/initials';
import { Icon, type IconName } from '../ui/Icon';
import { PushRow } from './PushRow';
import { SectionHead } from './SectionHead';
import { EmailVerificationNotice } from './EmailVerificationNotice';
import { SignInMethods } from './SignInMethods';
import { LegalLinks } from '../LegalLinks';

function detectBrowserLocale(): { country: string; timezone: string } {
  let timezone = '';
  try {
    timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  } catch {
    /* swallows */
  }
  let country = '';
  if (timezone) {
    const parts = timezone.split('/');
    if (parts[1]) country = getCountryFromRegion(parts[1]);
  }
  if (!country) {
    try {
      country = Intl.DateTimeFormat().resolvedOptions().locale?.split('-')[1]?.toUpperCase() || '';
    } catch {
      /* swallows */
    }
  }
  // Only a real ISO 3166 alpha-2 code: «es-419» (Latin America) is a region
  // number, not a country, and used to be cut to «41».
  const code = country.toUpperCase();
  return { country: /^[A-Z]{2}$/.test(code) ? code : '', timezone };
}

function getCountryFromRegion(city: string): string {
  const map: Record<string, string> = {
    Buenos_Aires: 'AR',
    Cordoba: 'AR',
    Sao_Paulo: 'BR',
    Santiago: 'CL',
    Lima: 'PE',
    Bogota: 'CO',
    Guayaquil: 'EC',
    Mexico_City: 'MX',
    New_York: 'US',
    Chicago: 'US',
    Los_Angeles: 'US',
    Toronto: 'CA',
    London: 'GB',
    Paris: 'FR',
    Berlin: 'DE',
    Madrid: 'ES',
    Rome: 'IT',
    Tokyo: 'JP',
    Sydney: 'AU',
  };
  return map[city] || '';
}

/**
 * A session's device in words a person recognizes («Safari en iPhone»),
 * never the raw user agent.
 */
export function describeDevice(ua: string | null): { name: string; icon: IconName } {
  if (!ua) return { name: i18n.t('profile.browserUnknown'), icon: 'monitor' };
  const browser = /Edg/.test(ua)
    ? 'Edge'
    : /Firefox|FxiOS/.test(ua)
      ? 'Firefox'
      : /Chrome|CriOS/.test(ua)
        ? 'Chrome'
        : /Safari/.test(ua)
          ? 'Safari'
          : null;
  const os = /iPhone/.test(ua)
    ? 'iPhone'
    : /iPad/.test(ua)
      ? 'iPad'
      : /Android/.test(ua)
        ? 'Android'
        : /Macintosh|Mac OS X/.test(ua)
          ? 'Mac'
          : /Windows/.test(ua)
            ? 'Windows'
            : /Linux/.test(ua)
              ? 'Linux'
              : null;
  const icon: IconName = /iPhone|iPad|Android|Mobile/.test(ua) ? 'smartphone' : 'monitor';
  const name =
    browser && os
      ? i18n.t('settings.sessions.device', { browser, os })
      : (browser ?? os ?? i18n.t('profile.browserUnknown'));
  return { name, icon };
}

function timeAgo(date: string): string {
  const diff = Date.now() - new Date(date).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return i18n.t('profile.justNow');
  if (mins < 60) return i18n.t('profile.minutesAgo', { count: mins });
  const hours = Math.floor(mins / 60);
  if (hours < 24) return i18n.t('profile.hoursAgo', { hours });
  const days = Math.floor(hours / 24);
  return i18n.t('profile.daysAgo', { count: days });
}

/**
 * Keeps the UI language in step with the saved profile and fills country and
 * time zone from the browser the first time. Runs for the whole Settings page,
 * not only while the Profile section is open.
 */
export function useProfileLocaleSync() {
  const { i18n: inst } = useTranslation();
  const { profile, updateProfile } = useProfile();
  const detected = useMemo(detectBrowserLocale, []);

  useEffect(() => {
    if (profile?.language) {
      void inst.changeLanguage(profile.language);
      localStorage.setItem('roundtable:lang', profile.language);
    }
  }, [profile?.language, inst]);

  // Fill country/time zone once per visit: the API may not store what the
  // browser detects, and retrying on every profile change would loop.
  const filledRef = useRef(false);
  useEffect(() => {
    if (
      !filledRef.current &&
      profile &&
      (!profile.country || !profile.timezone) &&
      (detected.country || detected.timezone)
    ) {
      filledRef.current = true;
      void updateProfile({
        country: detected.country || null,
        timezone: detected.timezone || null,
      });
    }
  }, [profile, detected.country, detected.timezone, updateProfile]);
}

export function ProfileSection({ email, headingId }: { email: string; headingId: string }) {
  const { t } = useTranslation();
  const { profile, error } = useProfile();
  return (
    <section aria-labelledby={headingId}>
      <SectionHead id={headingId} title={t('settings.tabs.profile')} />
      {!profile && error ? (
        <LoadError message={t('settings.profile.loadError')} onRetry={refreshProfile} />
      ) : profile ? (
        <div className="settings-stack">
          <EmailVerificationNotice />
          <ProfileForm profile={profile} email={email} />
          <SignInMethods />
          <p className="meta settings-legal">
            <LegalLinks />
          </p>
        </div>
      ) : (
        <div className="panel animate-shimmer" style={{ height: 220 }} aria-hidden />
      )}
    </section>
  );
}

function ProfileForm({ profile, email }: { profile: UserProfile; email: string }) {
  const { t } = useTranslation();
  const { updateProfile } = useProfile();
  const ids = useId();
  const [displayName, setDisplayName] = useState(profile.displayName ?? '');
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const detected = useMemo(detectBrowserLocale, []);

  useEffect(() => setDisplayName(profile.displayName ?? ''), [profile.displayName]);

  const dirty = displayName !== (profile.displayName ?? '');
  const shownName = profile.displayName || profile.name || email.split('@')[0] || '';
  // Country and time zone are never shown: they come from the browser and only
  // drive reminder times. A stored value that is not a 2-letter code is ignored.
  const country =
    (/^[A-Z]{2}$/.test(profile.country ?? '') ? profile.country : '') || detected.country;
  const timezone = profile.timezone || detected.timezone;

  const handleSave = async () => {
    setSaved(false);
    setSaveError(false);
    setSaving(true);
    try {
      await updateProfile({
        displayName: displayName.trim() || null,
        country: country || null,
        timezone: timezone || null,
      });
      setSaved(true);
      window.setTimeout(() => setSaved(false), 2000);
    } catch {
      setSaveError(true);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="panel">
      <div className="settings-identity">
        <span aria-hidden className="settings-identity__avatar">
          {shownName ? getInitials(shownName) : 'U'}
        </span>
        <div className="min-w-0">
          <p className="row__title truncate">{shownName || t('shell.userFallback')}</p>
          <p className="row__meta truncate">{email || profile.email}</p>
        </div>
      </div>
      <form
        className="panel__body"
        onSubmit={(e) => {
          e.preventDefault();
          if (dirty && !saving) void handleSave();
        }}
      >
        <div className="field" style={{ maxWidth: 360 }}>
          <label htmlFor={`${ids}-name`} className="field__label">
            {t('profile.displayName')}
          </label>
          <input
            id={`${ids}-name`}
            type="text"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            placeholder={t('profile.displayNamePlaceholder')}
            aria-describedby={`${ids}-name-hint`}
            className="input"
          />
          <p id={`${ids}-name-hint`} className="field__hint">
            {t('settings.profile.nameHint')}
          </p>
        </div>
        <div className="flex items-center gap-3">
          <button type="submit" className="btn-primary" disabled={saving || !dirty}>
            {saving ? t('profile.saving') : t('profile.save')}
          </button>
          <span role="status" aria-live="polite">
            {saved && (
              <span className="status" data-tone="ok">
                {t('profile.saved')}
              </span>
            )}
          </span>
          {saveError && (
            <span className="field__error" role="alert">
              {t('settings.profile.saveError')}
            </span>
          )}
        </div>
      </form>
    </div>
  );
}

const THEMES: Array<{ value: ThemePref; icon: IconName }> = [
  { value: 'system', icon: 'monitor' },
  { value: 'light', icon: 'sun' },
  { value: 'dark', icon: 'moon' },
];

export function AppearanceSection({ headingId }: { headingId: string }) {
  const { t, i18n: inst } = useTranslation();
  const { pref, setPref } = useTheme();
  const { profile, updateProfile } = useProfile();
  const themeLabel = useId();
  const langLabel = useId();
  // The detector can report a regional tag ("es-ES"); match on the base language.
  const lang = (inst.resolvedLanguage ?? inst.language ?? '').split('-')[0];

  const changeLanguage = async (next: string) => {
    void inst.changeLanguage(next);
    localStorage.setItem('roundtable:lang', next);
    if (profile) await updateProfile({ language: next });
  };

  return (
    <section aria-labelledby={headingId}>
      <SectionHead
        id={headingId}
        title={t('settings.tabs.appearance')}
        description={t('settings.appearance.desc')}
      />
      <div className="panel rows">
        <div className="row">
          <div className="row__main">
            <p className="row__title" id={themeLabel}>
              {t('app.theme.label')}
            </p>
            <p className="row__meta">{t('settings.appearance.themeHint')}</p>
          </div>
          <div role="radiogroup" aria-labelledby={themeLabel} className="segmented">
            {THEMES.map(({ value, icon }) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={pref === value}
                onClick={() => setPref(value)}
                className="segmented__option"
              >
                <Icon name={icon} size={14} />
                {t(`app.theme.${value}`)}
              </button>
            ))}
          </div>
        </div>
        <div className="row">
          <div className="row__main">
            <p className="row__title" id={langLabel}>
              {t('profile.language')}
            </p>
            <p className="row__meta">{t('profile.languageHelp')}</p>
          </div>
          <div role="radiogroup" aria-labelledby={langLabel} className="segmented">
            {(
              [
                { key: 'zh', label: t('profile.langZH') },
                { key: 'es', label: t('profile.langES') },
                { key: 'en', label: t('profile.langEN') },
              ] as const
            ).map(({ key, label }) => (
              <button
                key={key}
                type="button"
                role="radio"
                aria-checked={lang === key}
                onClick={() => void changeLanguage(key)}
                className="segmented__option"
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        <HomeSuggestionsRow />
        <PushRow />
      </div>
    </section>
  );
}

/** «Sugerencias en el inicio»: on / off and bring back what was dismissed. */
function HomeSuggestionsRow() {
  const { t } = useTranslation();
  const [prefs, setPrefs] = useState<HomePrefs | null>(null);
  const labelId = useId();
  const load = () =>
    homePrefsApi
      .get()
      .then(setPrefs)
      .catch(() => setPrefs(null));
  useEffect(() => {
    void load();
  }, []);
  if (!prefs) return null;
  const hidden = prefs.dismissedCount + prefs.mutedKinds.length;
  return (
    <div className="row">
      <div className="row__main">
        <p className="row__title" id={labelId}>
          {t('settings.appearance.suggestions')}
        </p>
        <p className="row__meta">
          {hidden > 0
            ? t('settings.appearance.suggestionsHidden', {
                dismissed: prefs.dismissedCount,
                muted: prefs.mutedKinds.length,
              })
            : t('settings.appearance.suggestionsHint')}
          {hidden > 0 && (
            <>
              {' '}
              <button
                type="button"
                className="link-btn"
                onClick={() => void homePrefsApi.reset().then(load)}
              >
                {t('settings.appearance.suggestionsReset')}
              </button>
            </>
          )}
        </p>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={prefs.enabled}
        aria-labelledby={labelId}
        className="switch"
        onClick={() => void homePrefsApi.setEnabled(!prefs.enabled).then(load)}
      />
    </div>
  );
}

export function SessionsSection({ headingId }: { headingId: string }) {
  const { t } = useTranslation();
  const { sessions, revokeSession, loading, error } = useProfile();
  const [revoking, setRevoking] = useState<string | null>(null);
  const [revokeError, setRevokeError] = useState<string | null>(null);
  return (
    <section aria-labelledby={headingId}>
      <SectionHead
        id={headingId}
        title={t('settings.tabs.sessions')}
        description={t('profile.sessionsHelp')}
      />
      {revokeError && <LoadError className="settings-block" message={revokeError} />}
      {loading ? (
        <div className="panel animate-shimmer" style={{ height: 144 }} aria-hidden />
      ) : error ? (
        <LoadError message={t('settings.sessions.loadError')} onRetry={refreshProfile} />
      ) : sessions.length === 0 ? (
        <div className="empty">
          <p className="empty__body">{t('profile.noSessions')}</p>
        </div>
      ) : (
        <ul className="panel rows" aria-label={t('settings.tabs.sessions')}>
          {sessions.map((s) => {
            const device = describeDevice(s.userAgent);
            return (
              <li key={s.id} className="row">
                <Icon name={device.icon} size={18} className="settings-row-icon" />
                <div className="row__main">
                  <p className="row__title">{device.name}</p>
                  <p className="row__meta tnum">
                    {t('settings.sessions.lastSeen', { when: timeAgo(s.lastSeenAt) })}
                    {s.ip ? ` · ${s.ip}` : ''}
                  </p>
                </div>
                <button
                  type="button"
                  className="btn-secondary btn-sm"
                  disabled={revoking === s.id}
                  aria-busy={revoking === s.id || undefined}
                  aria-label={t('settings.sessions.revokeAria', { name: device.name })}
                  onClick={() => {
                    setRevoking(s.id);
                    setRevokeError(null);
                    void Promise.resolve(revokeSession(s.id))
                      .catch(() =>
                        setRevokeError(t('settings.sessions.revokeError', { name: device.name }))
                      )
                      .finally(() => setRevoking(null));
                  }}
                >
                  {t('settings.sessions.revoke')}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
