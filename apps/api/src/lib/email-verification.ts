import { prisma } from './db';

/**
 * Whether an account has PROVEN it owns its email (docs/email.md):
 *
 *  - `emailVerifiedAt` is set: the user clicked a verification link, reset
 *    the password through a mailed link, or signed in / linked Google or
 *    GitHub with that same, provider-verified email; or
 *  - the account is linked to Google or GitHub. Those identities verified the
 *    email at sign-in (Google `email_verified`, GitHub primary verified email)
 *    and, since audit H1, only link to an account that was already proven or
 *    signed in. This keeps every account linked before `emailVerifiedAt`
 *    existed verified without rewriting rows.
 *
 * Password-only accounts created before this flow are unverified but keep
 * full access to everything that does not require verification.
 */
export function accountEmailVerified(user: {
  emailVerifiedAt?: Date | null;
  googleId?: string | null;
  githubId?: string | null;
}): boolean {
  return Boolean(user.emailVerifiedAt || user.googleId || user.githubId);
}

/**
 * Database lookup of {@link accountEmailVerified}. Fails closed: a missing
 * user or a database error is «not verified».
 */
export async function isEmailVerified(userId: string): Promise<boolean> {
  try {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { emailVerifiedAt: true, googleId: true, githubId: true },
    });
    return Boolean(user && accountEmailVerified(user));
  } catch {
    return false;
  }
}

/**
 * REQUIRE_EMAIL_VERIFICATION=true (a public instance): accounts must verify
 * their email before they get a computer, so throwaway sign-ups do not get
 * one. Off by default: on a private instance the admin decides who has an
 * account.
 */
export function emailVerificationRequired(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env.REQUIRE_EMAIL_VERIFICATION ?? '').trim().toLowerCase() === 'true';
}

/** True when this user must still verify their email (see emailVerificationRequired). */
export async function requiresEmailVerification(userId: string): Promise<boolean> {
  return emailVerificationRequired() && !(await isEmailVerified(userId));
}
