import { useState, type ComponentProps } from 'react';
import { useTranslation } from 'react-i18next';
import { useGoogleLogin } from '@react-oauth/google';
import { GoogleMark } from '../GoogleMark';
import { apiPost, ApiError } from '../../lib/api-client';
import { openOAuthPopup } from '../../lib/oauth-popup';
import { storage } from '../../lib/storage';
import { refreshProfile, useProfile } from '../../hooks/useProfile';

const LINK_CODES = [
  'identity_in_use',
  'already_linked',
  'email_mismatch',
  'not_configured',
  'link_failed',
] as const;

/**
 * «Métodos de inicio de sesión» (Ajustes → Perfil): a signed-in user links
 * Google or GitHub to this account. Linking only happens while signed in
 * (audit H1) and only with the account's own, provider-verified email, so it
 * also confirms the email. Hidden on API builds that do not report it.
 */
export function SignInMethods() {
  const { t } = useTranslation();
  const { profile } = useProfile();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<'google' | 'github' | null>(null);
  const [linked, setLinked] = useState<'google' | 'github' | null>(null);

  if (!profile || profile.googleLinked === undefined) return null;
  const googleOn = Boolean(import.meta.env.VITE_GOOGLE_CLIENT_ID);
  const githubOn = import.meta.env.VITE_GITHUB_ENABLED !== 'false';
  if (!googleOn && !githubOn) return null;

  const message = (code: unknown) =>
    typeof code === 'string' && (LINK_CODES as readonly string[]).includes(code)
      ? t(`settings.link.errors.${code}`)
      : t('settings.link.errors.link_failed');

  const done = (which: 'google' | 'github') => {
    setLinked(which);
    setBusy(null);
    refreshProfile();
  };

  const linkGoogle = async (accessToken?: string) => {
    setError('');
    if (!accessToken) {
      setBusy(null);
      setError(message('link_failed'));
      return;
    }
    setBusy('google');
    try {
      await apiPost('/auth/link/google', { accessToken });
      done('google');
    } catch (err) {
      setBusy(null);
      setError(message(err instanceof ApiError ? (err.body as { code?: unknown })?.code : null));
    }
  };

  const linkGitHub = async () => {
    setError('');
    setBusy('github');
    // Reserve the popup inside the click (popup blockers), then point it at
    // GitHub once the API armed the link.
    window.open('', 'github-link', 'width=600,height=700,scrollbars=yes,resizable=yes');
    try {
      await apiPost('/auth/link/github/start', {});
    } catch (err) {
      window.open('', 'github-link')?.close();
      setBusy(null);
      setError(message(err instanceof ApiError ? (err.body as { code?: unknown })?.code : null));
      return;
    }
    openOAuthPopup({
      url: '/api/auth/github?link=1',
      popupName: 'github-link',
      onSuccess: (token) => {
        // Same account, fresh access token (no new session).
        storage.set('token', token);
        done('github');
      },
      onError: (code) => {
        setBusy(null);
        setError(message(code));
      },
    });
  };

  const linkProps = (which: 'google' | 'github', name: string) => ({
    type: 'button' as const,
    className: 'btn-secondary btn-sm',
    disabled: busy !== null,
    'aria-busy': busy === which || undefined,
    'aria-label': t('settings.link.linkAria', { provider: name }),
    children: busy === which ? t('settings.link.linking') : t('settings.link.link'),
  });

  const row = (name: string, mark: React.ReactNode, isLinked: boolean, action: React.ReactNode) => (
    <div className="row linkrow">
      <div className="linkrow__who">
        <span className="linkrow__mark" aria-hidden="true">
          {mark}
        </span>
        <span className="row__title">{name}</span>
        <span className="pill linkrow__state" data-on={isLinked || undefined}>
          {isLinked ? t('settings.link.linked') : t('settings.link.notLinked')}
        </span>
      </div>
      {!isLinked && action}
    </div>
  );

  return (
    <div className="panel rows" aria-label={t('settings.link.title')}>
      <div className="row">
        <div className="row__main">
          <p className="row__title">{t('settings.link.title')}</p>
          <p className="row__meta">{t('settings.link.desc')}</p>
        </div>
      </div>
      {googleOn &&
        row(
          'Google',
          <GoogleMark />,
          Boolean(profile.googleLinked),
          <GoogleLinkButton
            {...linkProps('google', 'Google')}
            onStart={() => {
              setError('');
              setBusy('google');
            }}
            onToken={(token) => void linkGoogle(token)}
            onFail={(failed) => {
              setBusy(null);
              if (failed) setError(t('settings.link.errors.link_failed'));
            }}
          />
        )}
      {githubOn &&
        row(
          'GitHub',
          <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" focusable="false">
            <path d="M12 .5C5.65.5.5 5.65.5 12c0 5.08 3.29 9.39 7.86 10.91.58.1.79-.25.79-.56v-2.16c-3.2.7-3.87-1.37-3.87-1.37-.52-1.33-1.28-1.69-1.28-1.69-1.05-.72.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.7 1.26 3.36.97.1-.75.4-1.26.73-1.55-2.55-.29-5.24-1.28-5.24-5.7 0-1.26.45-2.29 1.19-3.1-.12-.29-.52-1.47.11-3.06 0 0 .97-.31 3.18 1.18a11.06 11.06 0 0 1 5.79 0c2.21-1.49 3.18-1.18 3.18-1.18.63 1.59.23 2.77.11 3.06.74.81 1.19 1.84 1.19 3.1 0 4.43-2.7 5.41-5.27 5.69.41.36.78 1.07.78 2.16v3.21c0 .31.21.67.8.56C20.21 21.38 23.5 17.08 23.5 12 23.5 5.65 18.35.5 12 .5Z" />
          </svg>,
          Boolean(profile.githubLinked),
          <button {...linkProps('github', 'GitHub')} onClick={() => void linkGitHub()} />
        )}
      <div role="status" aria-live="polite">
        {linked && (
          <div className="notice" data-tone="success">
            <p>
              {t('settings.link.done', { provider: linked === 'google' ? 'Google' : 'GitHub' })}
            </p>
          </div>
        )}
        {error && (
          <div className="notice" data-tone="danger" role="alert">
            <p>{error}</p>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * The Google «Vincular» button. It owns the Google sign-in hook so the hook
 * only runs on instances with a Google client id: Google's script throws
 * without one, and that used to blank the whole Perfil section on instances
 * without Google sign-in (the self-host default).
 */
function GoogleLinkButton({
  onStart,
  onToken,
  onFail,
  ...button
}: Omit<ComponentProps<'button'>, 'onClick'> & {
  onStart: () => void;
  onToken: (accessToken?: string) => void;
  /** `true` when Google reported an error; `false` when the popup was closed. */
  onFail: (failed: boolean) => void;
}) {
  const startGoogle = useGoogleLogin({
    flow: 'implicit',
    scope: 'openid email profile',
    onSuccess: (res) => onToken(res.access_token),
    onError: () => onFail(true),
    onNonOAuthError: () => onFail(false),
  });
  return (
    <button
      {...button}
      onClick={() => {
        onStart();
        startGoogle();
      }}
    />
  );
}
