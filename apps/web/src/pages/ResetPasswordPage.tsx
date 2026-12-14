import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { apiPost, ApiError } from '../lib/api-client';
import { takeLinkToken } from '../lib/link-token';
import { storage } from '../lib/storage';
import { AuthFrame } from '../components/auth/AuthFrame';
import { PasswordField } from '../components/auth/PasswordField';
import { authErrorMessage } from '../lib/auth-errors';

type Failure = 'invalid' | 'expired' | 'used';

function failureOf(err: unknown): Failure | null {
  if (!(err instanceof ApiError)) return null;
  const code = (err.body as { code?: unknown } | undefined)?.code;
  return code === 'invalid' || code === 'expired' || code === 'used' ? code : null;
}

/**
 * The page behind the reset link: choose a new password. Success signs out
 * every session (the API revokes them), so it sends the user to sign in.
 */
export default function ResetPasswordPage() {
  const { t } = useTranslation();
  const [token] = useState(takeLinkToken);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [fieldError, setFieldError] = useState<{
    field: 'password' | 'confirm';
    text: string;
  } | null>(null);
  const [error, setError] = useState('');
  const [failure, setFailure] = useState<Failure | null>(token ? null : 'invalid');
  const [done, setDone] = useState(false);
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setFieldError(null);
    if (password.length < 8) {
      setFieldError({ field: 'password', text: t('auth.register.errors.tooShort') });
      return;
    }
    if (password !== confirm) {
      setFieldError({ field: 'confirm', text: t('auth.register.errors.mismatch') });
      return;
    }
    setLoading(true);
    try {
      await apiPost('/auth/password/reset', { token, password });
      // Every session ended server-side: drop this tab's access token too.
      storage.remove('token');
      setDone(true);
    } catch (err) {
      const f = failureOf(err);
      if (f) setFailure(f);
      else setError(authErrorMessage(err, t, 'reset'));
    } finally {
      setLoading(false);
    }
  };

  if (done || failure) {
    return (
      <AuthFrame
        title={done ? t('auth.reset.doneTitle') : t(`auth.reset.${failure}Title`)}
        lede={done ? t('auth.reset.doneLede') : t(`auth.reset.${failure}Lede`)}
        error=""
        providers={false}
      >
        <Link to={done ? '/login' : '/forgot-password'} className="btn-primary auth__submit">
          {done ? t('auth.reset.goToLogin') : t('auth.reset.requestNew')}
        </Link>
      </AuthFrame>
    );
  }

  return (
    <AuthFrame
      title={t('auth.reset.title')}
      lede={t('auth.reset.subtitle')}
      error={error}
      providers={false}
      switchLine={<Link to="/login">{t('auth.forgot.backToLogin')}</Link>}
    >
      <form onSubmit={handleSubmit} className="auth__form">
        <PasswordField
          id="reset-password"
          label={t('auth.reset.newPassword')}
          value={password}
          onChange={(v) => {
            setPassword(v);
            if (fieldError?.field === 'password') setFieldError(null);
          }}
          autoComplete="new-password"
          hint={t('auth.register.passwordHint')}
          error={fieldError?.field === 'password' ? fieldError.text : undefined}
        />
        <PasswordField
          id="reset-confirm"
          label={t('auth.register.confirmPassword')}
          value={confirm}
          onChange={(v) => {
            setConfirm(v);
            if (fieldError?.field === 'confirm') setFieldError(null);
          }}
          autoComplete="new-password"
          error={fieldError?.field === 'confirm' ? fieldError.text : undefined}
        />
        <p className="field__hint">{t('auth.reset.sessionsNote')}</p>
        <button
          type="submit"
          disabled={loading}
          aria-busy={loading}
          className="btn-primary auth__submit"
        >
          {loading ? (
              <>
                <span className="rt-spinner auth__spinner" aria-hidden="true" />
                {t('auth.reset.submitting')}
              </>
            ) : (
              t('auth.reset.submit')
            )}
        </button>
      </form>
    </AuthFrame>
  );
}
