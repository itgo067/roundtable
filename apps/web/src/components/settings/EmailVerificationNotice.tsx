import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiPost, ApiError } from '../../lib/api-client';
import { mailLocale } from '../../lib/email-features';
import { useProfile } from '../../hooks/useProfile';

type ResendState = 'idle' | 'sending' | 'sent' | 'throttled' | 'error' | 'verified';

/** «Reenviar correo»: asks the API for a new verification link (throttled there). */
export function ResendVerificationButton({ primary = false }: { primary?: boolean }) {
  const { t, i18n } = useTranslation();
  const { profile } = useProfile();
  const [state, setState] = useState<ResendState>('idle');

  const resend = async () => {
    setState('sending');
    try {
      const r = await apiPost<{ sent?: boolean; alreadyVerified?: boolean }>(
        '/auth/verify-email/resend',
        { locale: mailLocale(i18n.resolvedLanguage ?? i18n.language) }
      );
      setState(r.alreadyVerified ? 'verified' : 'sent');
    } catch (err) {
      setState(err instanceof ApiError && err.status === 429 ? 'throttled' : 'error');
    }
  };

  return (
    <span className="email-verify__resend">
      <button
        type="button"
        className={primary ? 'btn-primary' : 'btn-secondary btn-sm'}
        disabled={state === 'sending' || state === 'sent'}
        aria-busy={state === 'sending' || undefined}
        onClick={() => void resend()}
      >
        {state === 'sending' ? t('emailVerify.sending') : t('emailVerify.resend')}
      </button>
      <span role="status" aria-live="polite" className="meta">
        {state === 'sent' && t('emailVerify.sent', { email: profile?.email ?? '' })}
        {state === 'throttled' && t('emailVerify.throttled')}
        {state === 'error' && t('emailVerify.error')}
        {state === 'verified' && t('emailVerify.alreadyVerified')}
      </span>
    </span>
  );
}

/**
 * Quiet notice for an account whose email is not confirmed yet (Ajustes and
 * Plan y uso). Says what verification unlocks on this edition: the cloud
 * computer and purchases in the cloud, account recovery elsewhere. Renders
 * nothing for verified accounts or older API builds that do not report it.
 */
export function EmailVerificationNotice() {
  const { t } = useTranslation();
  const { profile } = useProfile();
  if (!profile || profile.emailVerified !== false) return null;
  const canLink = profile.hasPassword && (!profile.googleLinked || !profile.githubLinked);
  return (
    <div role="note" className="notice email-verify" data-tone="warning">
      <div>
        <p>{profile.verificationRequired ? t('emailVerify.cloudBody') : t('emailVerify.body')}</p>
        {profile.emailEnabled ? (
          <>
            <p className="meta">{t('emailVerify.checkInbox', { email: profile.email })}</p>
            <ResendVerificationButton />
          </>
        ) : null}
        {canLink && <p className="meta">{t('emailVerify.orLink')}</p>}
      </div>
    </div>
  );
}
