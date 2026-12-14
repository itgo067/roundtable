import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { apiPost, ApiError } from '../lib/api-client';
import { takeLinkToken } from '../lib/link-token';
import { storage } from '../lib/storage';
import { refreshProfile } from '../hooks/useProfile';
import { AuthFrame } from '../components/auth/AuthFrame';
import { ResendVerificationButton } from '../components/settings/EmailVerificationNotice';

type Status = 'checking' | 'done' | 'expired' | 'used' | 'invalid' | 'error';

/**
 * The page behind the verification link. Works signed in or out: the token
 * alone confirms the address. The POST happens once (a link scanner that only
 * fetches the page never runs it).
 */
export default function VerifyEmailPage() {
  const { t } = useTranslation();
  const [token] = useState(takeLinkToken);
  const [status, setStatus] = useState<Status>(token ? 'checking' : 'invalid');
  const started = useRef(false);
  const signedIn = Boolean(storage.get('token'));

  const verify = useCallback(() => {
    setStatus('checking');
    apiPost('/auth/verify-email', { token })
      .then(() => {
        setStatus('done');
        refreshProfile();
      })
      .catch((err: unknown) => {
        const code =
          err instanceof ApiError ? (err.body as { code?: unknown } | undefined)?.code : undefined;
        setStatus(code === 'expired' || code === 'used' || code === 'invalid' ? code : 'error');
      });
  }, [token]);

  useEffect(() => {
    if (!token || started.current) return;
    started.current = true;
    verify();
  }, [token, verify]);

  const next = signedIn ? '/settings?tab=profile' : '/login';
  return (
    <AuthFrame
      title={t(`auth.verify.${status}Title`)}
      lede={t(`auth.verify.${status}Lede`)}
      error=""
      providers={false}
    >
      {status === 'checking' ? (
        <p role="status" aria-live="polite" className="flex items-center gap-2">
          <span className="rt-spinner" aria-hidden="true" />
          <span className="sr-only">{t('auth.verify.checkingTitle')}</span>
        </p>
      ) : (
        <div className="auth__form auth__actions">
          {status === 'expired' && signedIn && <ResendVerificationButton primary />}
          {status === 'expired' && !signedIn && (
            <p className="field__hint">{t('auth.verify.signInToResend')}</p>
          )}
          {/* «Algo falló de nuestro lado»: the one action is to try again. */}
          {status === 'error' && (
            <button type="button" className="btn-primary auth__submit" onClick={verify}>
              {t('auth.verify.retry')}
            </button>
          )}
          <Link
            to={next}
            className={
              (status === 'expired' && signedIn) || status === 'error'
                ? 'btn-secondary auth__submit'
                : 'btn-primary auth__submit'
            }
          >
            {signedIn ? t('auth.verify.goToSettings') : t('auth.verify.goToLogin')}
          </Link>
        </div>
      )}
    </AuthFrame>
  );
}
