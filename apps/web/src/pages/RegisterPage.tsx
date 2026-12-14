import { storage } from '../lib/storage';
import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { apiPost } from '../lib/api-client';
import { IS_NEW_KEY } from '../lib/onboarding-helpers';
import { AuthFrame } from '../components/auth/AuthFrame';
import { PasswordField } from '../components/auth/PasswordField';
import { mailLocale } from '../lib/email-features';
import { legalLinks } from '../lib/legal';
import { captureSignupRef, signupRef } from '../lib/signup-ref';
import { authErrorMessage } from '../lib/auth-errors';

export default function RegisterPage() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState('');
  const [fieldError, setFieldError] = useState<{
    field: 'password' | 'confirm';
    text: string;
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const navigate = useNavigate();
  const { t, i18n } = useTranslation();
  const legal = legalLinks(i18n.resolvedLanguage ?? i18n.language);
  // Landing attribution (`?lv=`): kept for this tab, sent once as `ref`.
  useEffect(() => captureSignupRef(), []);
  const lazycatEnabled = import.meta.env.VITE_LAZYCAT_AUTH_ENABLED === 'true';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setFieldError(null);

    if (password.length < 8) {
      setFieldError({ field: 'password', text: t('auth.register.errors.tooShort') });
      return;
    }

    if (password !== confirmPassword) {
      setFieldError({ field: 'confirm', text: t('auth.register.errors.mismatch') });
      return;
    }

    setLoading(true);

    try {
      const data = await apiPost<{ token?: string; created?: boolean }>('/auth/register', {
        email,
        password,
        locale: mailLocale(i18n.resolvedLanguage ?? i18n.language),
        ...(signupRef() ? { ref: signupRef() } : {}),
      });

      // Auto-login: backend already returns a token on successful registration.
      if (data.token) {
        storage.set('token', data.token);
        if (data.created) storage.set(IS_NEW_KEY, '1');
        navigate('/');
      } else {
        navigate('/login');
      }
    } catch (err) {
      setError(authErrorMessage(err, t, 'register'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthFrame
      title={t('auth.register.title')}
      lede={t('auth.register.subtitle')}
      error={error}
      onOAuthError={setError}
      switchLine={
        <>
          {t('auth.register.haveAccount')} <Link to="/login">{t('auth.register.signIn')}</Link>
        </>
      }
    >
      <form onSubmit={handleSubmit} className="auth__form">
        <div className="field">
          <label htmlFor="register-email" className="field__label">
            {t('common.email')}
          </label>
          <input
            id="register-email"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
            autoComplete="email"
            placeholder={t('common.emailPlaceholder')}
            className="input"
          />
        </div>

        <PasswordField
          id="register-password"
          label={t('common.password')}
          value={password}
          onChange={(v) => {
            setPassword(v);
            if (fieldError?.field === 'password') setFieldError(null);
          }}
          autoComplete="new-password"
          placeholder={t('auth.register.passwordPlaceholder')}
          hint={t('auth.register.passwordHint')}
          error={fieldError?.field === 'password' ? fieldError.text : undefined}
        />

        <PasswordField
          id="register-confirm"
          label={t('auth.register.confirmPassword')}
          value={confirmPassword}
          onChange={(v) => {
            setConfirmPassword(v);
            if (fieldError?.field === 'confirm') setFieldError(null);
          }}
          autoComplete="new-password"
          placeholder={t('auth.register.confirmPlaceholder')}
          error={fieldError?.field === 'confirm' ? fieldError.text : undefined}
        />

        <button
          type="submit"
          disabled={loading}
          aria-busy={loading}
          className="btn-primary auth__submit"
        >
          {loading ? (
            <>
              <span className="rt-spinner auth__spinner" aria-hidden="true" />
              {t('auth.register.submitting')}
            </>
          ) : (
            t('auth.register.submit')
          )}
        </button>

        {lazycatEnabled && (
          <button
            type="button"
            onClick={() => navigate('/lazycat-signin')}
            className="mt-5 w-full flex items-center justify-center rounded-full border border-gray-700/60 bg-[var(--bg-elevated)] hover:bg-[var(--hover)] text-gray-200 hover:text-white text-sm font-medium py-2.5 transition-all hover:scale-[1.02] active:scale-[0.98]"
          >
            {t('auth.continueWithLazycat')}
          </button>
        )}

        {legal && (
          <p className="auth__consent" data-testid="register-consent">
            {t('auth.register.consentPrefix')}{' '}
            <a href={legal.terms} target="_blank" rel="noopener noreferrer">
              {t('legal.termsLong')}
            </a>{' '}
            {t('auth.register.consentAnd')}{' '}
            <a href={legal.privacy} target="_blank" rel="noopener noreferrer">
              {t('legal.privacyLong')}
            </a>
            .
          </p>
        )}
      </form>
    </AuthFrame>
  );
}
