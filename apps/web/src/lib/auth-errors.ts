import type { TFunction } from 'i18next';
import { ApiError } from './api-client';

/**
 * Sign in, sign up and the email-link pages turn a failed request into ONE
 * human sentence in the UI language. The API answers in English for machines
 * («Invalid credentials», «User already exists», «HTTP 502») and a dropped
 * connection surfaces as the browser's «Failed to fetch»; none of that may
 * reach a person. Only an account block (403 with a code) carries a message
 * the API already wrote for people, in their language.
 */
export type AuthContext = 'login' | 'register' | 'google' | 'forgot' | 'reset';

/** A request that never reached the server (offline, DNS, CORS, aborted). */
export function isNetworkError(err: unknown): boolean {
  if (err instanceof ApiError) return false;
  if (err instanceof TypeError) return true;
  const msg = err instanceof Error ? err.message : '';
  return /failed to fetch|networkerror|load failed|network request failed/i.test(msg);
}

const FALLBACK: Record<AuthContext, string> = {
  login: 'auth.login.errors.failed',
  register: 'auth.register.errors.failed',
  google: 'auth.login.errors.googleFailed',
  forgot: 'auth.forgot.failed',
  reset: 'auth.reset.failed',
};

export function authErrorMessage(err: unknown, t: TFunction, context: AuthContext): string {
  if (isNetworkError(err)) return t('auth.errors.offline');
  if (!(err instanceof ApiError)) return t(FALLBACK[context]);
  const { status, code } = err;
  if (code === 'link_requires_password') return t('auth.errors.linkRequiresPassword');
  // An account block: the API wrote this sentence for people, in their language.
  if (status === 403 && code) return err.message;
  if (status === 429) return t('auth.errors.throttled');
  if (status === 502 || status === 503 || status === 504) {
    return context === 'google' && status === 503
      ? t('auth.errors.providerUnavailable')
      : t('auth.errors.serverDown');
  }
  if (status >= 500) return t('auth.errors.server');
  if (context === 'login' && status === 401) return t('auth.login.errors.invalid');
  if (context === 'register' && status === 409) return t('auth.register.errors.exists');
  if (status === 400) return t('auth.errors.invalidInput');
  return t(FALLBACK[context]);
}

/**
 * The OAuth popup posts the API's error text back (apps/api/src/routes/auth.ts
 * `oauthCallbackHtml`): English for machines, a snake_case code, or an
 * account block written for people. Only the last one is shown as is.
 */
const POPUP_ERRORS: Array<[RegExp, string]> = [
  [/not configured/i, 'auth.errors.providerUnavailable'],
  [/email not verified/i, 'auth.errors.emailNotVerified'],
  [/^ya existe una cuenta con este correo/i, 'auth.errors.linkRequiresPassword'],
  [/missing authorization code|invalid oauth state|authentication failed/i, 'auth.errors.oauthFailed'],
];

export function oauthPopupMessage(raw: string | undefined | null, t: TFunction): string {
  const text = (raw ?? '').trim();
  if (!text) return t('auth.errors.oauthFailed');
  for (const [re, key] of POPUP_ERRORS) if (re.test(text)) return t(key);
  // A bare code («github_already_linked», «link_requires_password»).
  if (/^[a-z0-9_.-]+$/i.test(text)) {
    return text === 'link_requires_password'
      ? t('auth.errors.linkRequiresPassword')
      : t('auth.errors.oauthFailed');
  }
  return text;
}
