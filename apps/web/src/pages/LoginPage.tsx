import { storage } from '../lib/storage';
import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { apiPost } from '../lib/api-client';
import { AuthFrame } from '../components/auth/AuthFrame';
import { PasswordField } from '../components/auth/PasswordField';
import { useEmailEnabled } from '../lib/email-features';
import { captureSignupRef } from '../lib/signup-ref';
import { authErrorMessage } from '../lib/auth-errors';

export default function LoginPage() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const navigate = useNavigate();
  const { t } = useTranslation();
  const lazycatEnabled = import.meta.env.VITE_LAZYCAT_AUTH_ENABLED === 'true';
  // The API sent a suspended account here (api-client): say so up front. A
  // sign-in refused for that reason shows the API's own message instead.
  const [params] = useSearchParams();
  const [error, setError] = useState(() =>
    params.get('suspended') === '1' ? t('auth.login.suspended') : ''
  );
  // A sign-up with Google from this page keeps the landing attribution too.
  useEffect(() => captureSignupRef(), []);
  // «¿Olvidaste tu contraseña?» only where the instance can send the link.
  const emailEnabled = useEmailEnabled();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);

    try {
      const data = await apiPost<{ token?: string }>('/auth/login', { email, password });

      if (data.token) {
        storage.set('token', data.token);
        navigate('/');
      } else {
        setError(t('auth.login.errors.noToken'));
      }
    } catch (err) {
      setError(authErrorMessage(err, t, 'login'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthFrame
      title={t('auth.login.title')}
      lede={t('auth.login.subtitle')}
      error={error}
      onOAuthError={setError}
      switchLine={
        <>
          {t('auth.login.noAccount')} <Link to="/register">{t('auth.login.createAccount')}</Link>
        </>
      }
    >
      <form onSubmit={handleSubmit} className="auth__form">
        <div className="field">
          <label htmlFor="login-email" className="field__label">
            {t('common.email')}
          </label>
          <input
            id="login-email"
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
          id="login-password"
          label={t('common.password')}
          value={password}
          onChange={setPassword}
          autoComplete="current-password"
          placeholder={t('auth.login.passwordPlaceholder')}
        />
        {emailEnabled && (
          <p className="auth__forgot">
            <Link to="/forgot-password">{t('auth.login.forgot')}</Link>
          </p>
        )}

        {lazycatEnabled && (
          <button
            type="button"
            onClick={() => navigate('/lazycat-signin')}
            className="mb-5 w-full flex items-center justify-center rounded-full border border-gray-700/60 bg-[var(--bg-elevated)] hover:bg-[var(--hover)] text-gray-200 hover:text-white text-sm font-medium py-2.5 transition-all hover:scale-[1.02] active:scale-[0.98]"
          >
            {t('auth.continueWithLazycat')}
          </button>
        )}

        <button
          type="submit"
          disabled={loading}
          aria-busy={loading}
          className="btn-primary auth__submit"
        >
          {loading ? (
            <>
              <span className="rt-spinner auth__spinner" aria-hidden="true" />
              {t('auth.login.submitting')}
            </>
          ) : (
            t('auth.login.submit')
          )}
        </button>
      </form>
    </AuthFrame>
  );
}
