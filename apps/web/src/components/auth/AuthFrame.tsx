import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { BrandLockup, BrandMark } from '../ui/BrandMark';
import { Icon } from '../ui/Icon';
import GoogleSignInButton from '../GoogleSignInButton';
import GitHubSignInButton from '../GitHubSignInButton';
import { LegalLinks } from '../LegalLinks';

/**
 * Shared frame for /login and /register: brand on top (language follows the
 * browser, theme the system; both live in Ajustes after signing in), one quiet
 * column (title, lede, OAuth, hairline "or", the form, the switch link) and,
 * on wide screens, a still frame of the real product (the landing's hero frame).
 */
export function AuthFrame({
  title,
  lede,
  error,
  onOAuthError,
  children,
  switchLine,
  providers = true,
}: {
  title: string;
  lede: string;
  error: string;
  onOAuthError?: (message: string) => void;
  children: ReactNode;
  switchLine?: ReactNode;
  /** Google / GitHub buttons and the «or» divider (off on the email-link pages). */
  providers?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <div data-testid="auth-bg" className="auth">
      <main className="auth__main">
        <div className="auth__top">
          <BrandLockup />
        </div>
        <div className="auth__center">
          <div data-testid="auth-card" className="auth__column">
            <header data-testid="auth-header">
              <h1 className="auth__title">{title}</h1>
              <p className="auth__lede">{lede}</p>
            </header>

            {error && (
              <div className="notice auth__error" data-tone="danger" role="alert">
                <p>{error}</p>
              </div>
            )}

            {providers && (
              <>
                <div className="auth__providers">
                  <GoogleSignInButton onError={onOAuthError} />
                  <GitHubSignInButton onError={onOAuthError} />
                </div>
                <div className="auth__divider" aria-hidden="true">
                  {t('common.or')}
                </div>
              </>
            )}

            {children}

            {switchLine && <p className="auth__switch">{switchLine}</p>}
          </div>
        </div>
        <p className="auth__foot">
          {t('auth.foot')}
          <LegalLinks className="auth__legal" />
        </p>
      </main>
      <AuthProductFrame />
    </div>
  );
}

/**
 * Decorative still of the real product, the landing's hero frame in small:
 * the «Tú» request, the plan with its steps done and the result card. The
 * caption carries the meaning.
 */
function AuthProductFrame() {
  const { t } = useTranslation();
  return (
    <aside className="auth__aside" aria-labelledby="auth-brand-line">
      <h2 id="auth-brand-line" className="auth__brand-line">
        {t('auth.brandLine')}
      </h2>
      <div className="auth-preview" aria-hidden="true">
        <div className="auth-preview__bar">
          <BrandMark size={16} />
          <span className="auth-preview__name">Roundtable</span>
          <span className="auth-preview__ready">
            <Icon name="check" size={13} />
            {t('auth.preview.ready')}
          </span>
        </div>
        <div className="auth-preview__body">
          <div className="you">
            <span className="you__who">{t('app.turn.you')}</span>
            <p className="you__text">{t('auth.preview.goal')}</p>
          </div>
          <ol className="plan__steps">
            {(['s1', 's2'] as const).map((k) => (
              <li key={k} className="step" data-s="done">
                <span className="step__mark">
                  <span className="step__done">
                    <Icon name="check" size={11} strokeWidth={3} />
                  </span>
                </span>
                <span>{t(`auth.preview.${k}`)}</span>
              </li>
            ))}
          </ol>
          <div className="res res--rem">
            <p className="tag">
              <Icon name="bell" size={14} />
              <span>{t('app.card.reminder')}</span>
            </p>
            <p className="res__title">{t('auth.preview.remTitle')}</p>
            <p className="res__when tnum">{t('auth.preview.remWhen')}</p>
          </div>
        </div>
      </div>
      <p className="auth__caption">{t('auth.preview.caption')}</p>
    </aside>
  );
}
