import { createResendProvider } from './resend';
import { EmailDisabledError, type EmailMessage, type EmailProvider } from './types';

export type { EmailMessage, EmailProvider } from './types';
export { EmailDisabledError } from './types';

/** The «no email» provider: the self-host default. Sending is an error the caller handles. */
export const disabledEmailProvider: EmailProvider = {
  name: 'disabled',
  enabled: false,
  async send(): Promise<void> {
    throw new EmailDisabledError();
  },
};

/**
 * Picks the provider from the environment (docs/email.md):
 *
 *   EMAIL_PROVIDER=resend    needs RESEND_API_KEY and EMAIL_FROM
 *   EMAIL_PROVIDER=disabled  no email (default when RESEND_API_KEY is unset)
 *
 * Unset EMAIL_PROVIDER means «resend if RESEND_API_KEY and EMAIL_FROM are set,
 * otherwise disabled», so a self-host instance needs nothing. A half-configured
 * Resend (missing key or sender) falls back to disabled instead of failing
 * every send.
 */
export function emailProviderFromEnv(env: NodeJS.ProcessEnv = process.env): EmailProvider {
  const choice = (env.EMAIL_PROVIDER ?? '').trim().toLowerCase();
  if (choice === 'disabled') return disabledEmailProvider;
  const apiKey = env.RESEND_API_KEY?.trim();
  const from = env.EMAIL_FROM?.trim();
  if (apiKey && from) return createResendProvider({ apiKey, from });
  return disabledEmailProvider;
}

let override: EmailProvider | null = null;

/** The active provider. Read per call so tests and env changes take effect. */
export function getEmailProvider(): EmailProvider {
  return override ?? emailProviderFromEnv();
}

/** Whether this instance can send email at all. */
export function isEmailEnabled(): boolean {
  return getEmailProvider().enabled;
}

/** Test-only: replace the provider (pass null to go back to the environment). */
export function setEmailProviderForTests(provider: EmailProvider | null): void {
  override = provider;
}

/** Sends through the active provider (throws EmailDisabledError when off). */
export async function sendEmail(message: EmailMessage): Promise<void> {
  await getEmailProvider().send(message);
}
