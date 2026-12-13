import { useState, type ReactNode } from 'react';
import { storage } from '../lib/storage';
import { useTranslation } from 'react-i18next';
import { GoogleOAuthProvider, useGoogleLogin } from '@react-oauth/google';
import { GoogleMark } from './GoogleMark';
import { useNavigate } from 'react-router-dom';
import { apiPost } from '../lib/api-client';
import { signupRef } from '../lib/signup-ref';
import { IS_NEW_KEY } from '../lib/onboarding-helpers';
import { authErrorMessage } from '../lib/auth-errors';

/**
 * The GIS provider with the app's language: the button text follows a
 * language change (GoogleLogin re-renders when the provider locale changes).
 */
export function GoogleProvider({ children }: { children: ReactNode }) {
  const { i18n } = useTranslation();
  return (
    <GoogleOAuthProvider
      clientId={import.meta.env.VITE_GOOGLE_CLIENT_ID ?? ''}
      locale={i18n.resolvedLanguage ?? i18n.language}
    >
      {children}
    </GoogleOAuthProvider>
  );
}

/**
 * The app's own «Continuar con Google» button (same look as GitHub's): opens
 * Google's account chooser in a popup (OAuth implicit flow), sends the access
 * token to /api/auth/google (verified there against our client id), stores the
 * app JWT and goes home. No GIS iframe: no white box, follows the theme, and
 * works where browsers block third-party sign-in widgets. Renders nothing when
 * VITE_GOOGLE_CLIENT_ID is unset.
 */
export default function GoogleSignInButton({ onError }: { onError?: (message: string) => void }) {
  if (!import.meta.env.VITE_GOOGLE_CLIENT_ID) return null;
  return <GoogleButtonInner onError={onError} />;
}

function GoogleButtonInner({ onError }: { onError?: (message: string) => void }) {
  const navigate = useNavigate();
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);

  const login = useGoogleLogin({
    flow: 'implicit',
    scope: 'openid email profile',
    onSuccess: async (res) => {
      try {
        const data = await apiPost<{ token?: string; created?: boolean }>('/auth/google', {
          accessToken: res.access_token,
          ...(signupRef() ? { ref: signupRef() } : {}),
        });
        if (data.token) {
          storage.set('token', data.token);
          if (data.created) storage.set(IS_NEW_KEY, '1');
          navigate('/');
        } else {
          onError?.(t('auth.login.errors.noToken'));
        }
      } catch (err) {
        onError?.(authErrorMessage(err, t, 'google'));
      } finally {
        setBusy(false);
      }
    },
    onError: () => {
      setBusy(false);
      onError?.(t('auth.login.errors.googleFailed'));
    },
    onNonOAuthError: () => setBusy(false),
  });

  return (
    <button
      type="button"
      className="oauth-btn"
      data-testid="google-signin"
      disabled={busy}
      aria-busy={busy || undefined}
      onClick={() => {
        setBusy(true);
        login();
      }}
    >
      <GoogleMark />
      <span>{t('auth.continueWithGoogle')}</span>
    </button>
  );
}
