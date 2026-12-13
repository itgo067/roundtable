import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { apiPost } from '../lib/api-client';
import { mailLocale } from '../lib/email-features';
import { AuthFrame } from '../components/auth/AuthFrame';
import { authErrorMessage } from '../lib/auth-errors';

/**
 * «¿Olvidaste tu contraseña?». The API answers the same whether the address
 * has an account or not (no enumeration), so this page always says «if an
 * account exists, we sent a link».
 */
export default function ForgotPasswordPage() {
  const { t, i18n } = useTranslation();
  const [email, setEmail] = useState('');
  const [loading, setLoading] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      await apiPost('/auth/password/forgot', {
        email,
        locale: mailLocale(i18n.resolvedLanguage ?? i18n.language),
      });
      setDone(true);
    } catch (err) {
      setError(authErrorMessage(err, t, 'forgot'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthFrame
      title={t('auth.forgot.title')}
      lede={done ? t('auth.forgot.sentLede') : t('auth.forgot.subtitle')}
      error={error}
      providers={false}
      switchLine={<Link to="/login">{t('auth.forgot.backToLogin')}</Link>}
    >
      {done ? (
        <div className="notice" data-tone="success" role="status">
          <p>{t('auth.forgot.sent', { email })}</p>
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="auth__form">
          <div className="field">
            <label htmlFor="forgot-email" className="field__label">
              {t('common.email')}
            </label>
            <input
              id="forgot-email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
              autoComplete="email"
              placeholder={t('common.emailPlaceholder')}
              className="input"
            />
          </div>
          <button
            type="submit"
            disabled={loading}
            aria-busy={loading}
            className="btn-primary auth__submit"
          >
            {loading ? (
              <>
                <span className="rt-spinner auth__spinner" aria-hidden="true" />
                {t('auth.forgot.submitting')}
              </>
            ) : (
              t('auth.forgot.submit')
            )}
          </button>
        </form>
      )}
    </AuthFrame>
  );
}
