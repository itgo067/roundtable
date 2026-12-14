import i18n from '../i18n';
import { errorKind } from './human-error';

/**
 * Known API texts (English, written for logs) and what they mean for the
 * person in Ajustes. Anything else reads as the caller's fallback.
 */
const KNOWN: ReadonlyArray<[RegExp, string]> = [
  [/invalid server url|must be https|private (network|address)/i, 'settings.errors.invalidUrl'],
  [/server limit reached|limit reached/i, 'settings.errors.limit'],
  [/token or header value is required|enter the token again/i, 'settings.errors.tokenRequired'],
  [/oauth connector cannot change its url/i, 'settings.errors.oauthUrl'],
  [/too many requests|rate.?limit/i, 'settings.errors.rateLimit'],
];

function isNetworkFailure(err: unknown): boolean {
  if (err instanceof TypeError) return true; // fetch() itself failed
  const status = (err as { status?: unknown } | null)?.status;
  return status === 0;
}

/** Texts written for logs, not for people («HTTP 500», «Internal error», «Failed to …»). */
const LOG_STYLE =
  /^(http \d+|internal|failed to|unknown |unexpected|.*\bnot found$|invalid |cannot |error$)/i;

/** A rough «this sentence is Spanish» check (accents, ¿¡, common words). */
const SPANISH = /[áéíóúñ¿¡]|\b(el|la|los|las|tu|tus|una|que|está|para|con|del|pudo)\b/i;

/**
 * The sentence Ajustes shows for a failed request, always in the person's
 * language. A reason the API wrote for people (the computer's «Tu cuenta no
 * tiene…», an OAuth server that refuses) is kept when it is in the UI's
 * language; log-style texts («Internal error», «Failed to …») and English
 * texts under a Spanish UI read as `fallback`, the already translated
 * «No se pudo …» of the action that failed.
 */
export function friendlyError(err: unknown, fallback: string): string {
  if (isNetworkFailure(err)) return i18n.t('settings.errors.network');
  const raw = (err instanceof Error ? err.message : typeof err === 'string' ? err : '').trim();
  for (const [pattern, key] of KNOWN) if (pattern.test(raw)) return i18n.t(key);
  if (!raw || LOG_STYLE.test(raw)) return fallback;
  const spanishUi = (i18n.resolvedLanguage ?? i18n.language ?? 'es').startsWith('es');
  if (spanishUi && !SPANISH.test(raw)) return fallback;
  return raw;
}

/**
 * «Probar» on a provider key: what the provider answered, in plain words
 * (a wrong key, no balance, unreachable), never its raw error body.
 */
export function keyTestError(raw: string | null | undefined): string {
  switch (errorKind(raw)) {
    case 'auth':
    case 'invalid': // «API key invalid», «invalid x-api-key»
      return i18n.t('settings.errors.keyRejected');
    case 'quota':
    case 'rateLimit':
      return i18n.t('settings.errors.keyNoQuota');
    case 'network':
    case 'timeout':
      return i18n.t('settings.errors.keyUnreachable');
    default:
      return i18n.t('chat.errors.connectionFailed');
  }
}
