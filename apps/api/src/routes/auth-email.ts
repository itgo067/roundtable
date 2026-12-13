import { verifyGoogleIdentity } from '../lib/google-identity';
import { Router, type Request, type Response } from 'express';
import bcrypt from 'bcrypt';
import type { Logger } from 'pino';
import {
  ForgotPasswordSchema,
  GoogleAuthSchema,
  ResendVerificationSchema,
  ResetPasswordSchema,
  VerifyEmailSchema,
} from '@chat/sdk';
import { prisma } from '../lib/db';
import { logger } from '../lib/logger';
import { authMiddleware, signScopedToken, type AuthenticatedRequest } from '../middleware/auth';
import { validateBody } from '../middleware/validate';
import { getEmailProvider, isEmailEnabled } from '../lib/email';
import { emailLocale, resetPasswordTemplate, verifyEmailTemplate } from '../lib/email/templates';
import {
  checkSendAllowance,
  consumeEmailToken,
  issueEmailToken,
  retireEmailTokens,
  type EmailTokenPurpose,
} from '../lib/email-tokens';
import { accountEmailVerified, emailVerificationRequired } from '../lib/email-verification';
import { refreshCookiePath } from '../lib/refresh-token';

/**
 * Email verification, password reset and linking Google/GitHub from Settings
 * (docs/email.md). Mounted under /auth next to routes/auth.ts.
 *
 *   GET  /auth/features                 { email }  (public: may the UI offer mail flows?)
 *   POST /auth/verify-email             { token }  -> confirms the address
 *   POST /auth/verify-email/resend      (signed in) new link, throttled
 *   POST /auth/password/forgot          { email }  -> same 202 whether it exists or not
 *   POST /auth/password/reset           { token, password } -> new password, all sessions out
 *   POST /auth/link/google              (signed in) { credential }
 *   POST /auth/link/github/start        (signed in) arms the GitHub popup to link
 */
const router = Router();

/** Base URL of the web app for links in emails (first entry of WEB_URL). */
export function webBaseUrl(): string {
  const first = (process.env.WEB_URL ?? '').split(',')[0]?.trim();
  return (first || 'http://localhost:3000').replace(/\/+$/, '');
}

/**
 * Links put the token in the URL FRAGMENT: browsers never send it to a server,
 * so it stays out of proxy access logs and Referer headers. The page reads it
 * and POSTs it.
 */
export function emailLink(purpose: EmailTokenPurpose, raw: string): string {
  const path = purpose === 'verify' ? 'verify-email' : 'reset-password';
  return `${webBaseUrl()}/${path}#token=${raw}`;
}

export type SendOutcome = 'sent' | 'disabled' | 'throttled' | 'failed';

/**
 * Issues a token and mails the link. Never throws; logs failures with the user
 * id only (no address, no link).
 */
export async function sendTokenEmail(
  user: { id: string; email: string; language?: string | null },
  purpose: EmailTokenPurpose,
  locale: string | undefined,
  log: Pick<Logger, 'error' | 'warn'> = logger
): Promise<{ outcome: SendOutcome; retryAfterSec?: number }> {
  const provider = getEmailProvider();
  if (!provider.enabled) return { outcome: 'disabled' };
  try {
    const allowance = await checkSendAllowance(prisma, user.id, purpose);
    if (!allowance.ok) return { outcome: 'throttled', retryAfterSec: allowance.retryAfterSec };
    const { raw } = await issueEmailToken(prisma, { userId: user.id, email: user.email, purpose });
    const lang = emailLocale(locale ?? user.language);
    const link = emailLink(purpose, raw);
    const mail =
      purpose === 'verify' ? verifyEmailTemplate(lang, link) : resetPasswordTemplate(lang, link);
    await provider.send({ to: user.email, ...mail, tag: purpose });
    return { outcome: 'sent' };
  } catch (err) {
    log.error(
      { err: err instanceof Error ? err.message : 'unknown', userId: user.id, purpose },
      'email send failed'
    );
    return { outcome: 'failed' };
  }
}

/** What Settings needs to know about the account's email and sign-in methods. */
export function accountView(user: {
  passwordHash?: string | null;
  googleId?: string | null;
  githubId?: string | null;
  emailVerifiedAt?: Date | null;
}) {
  return {
    emailVerified: accountEmailVerified(user),
    hasPassword: Boolean(user.passwordHash),
    googleLinked: Boolean(user.googleId),
    githubLinked: Boolean(user.githubId),
    // Instance facts the notices depend on.
    emailEnabled: isEmailEnabled(),
    verificationRequired: emailVerificationRequired(),
  };
}

router.get('/features', (_req, res) => {
  res.json({ email: isEmailEnabled() });
});

router.post('/verify-email', validateBody(VerifyEmailSchema), async (req, res) => {
  try {
    const result = await consumeEmailToken(prisma, req.body.token, 'verify');
    if (!result.ok) {
      res.status(400).json({ error: 'Invalid or expired link', code: result.reason });
      return;
    }
    const user = await prisma.user.findUnique({ where: { id: result.userId } });
    // The link verifies the address it was sent to, nothing else.
    if (!user || user.email.toLowerCase() !== result.email.toLowerCase()) {
      res.status(400).json({ error: 'Invalid or expired link', code: 'invalid' });
      return;
    }
    if (!user.emailVerifiedAt) {
      await prisma.user.update({ where: { id: user.id }, data: { emailVerifiedAt: new Date() } });
    }
    res.json({ verified: true });
  } catch (err) {
    req.log.error({ err }, 'email verification failed');
    res.status(500).json({ error: 'Verification failed' });
  }
});

router.post(
  '/verify-email/resend',
  authMiddleware,
  validateBody(ResendVerificationSchema),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const user = await prisma.user.findUnique({ where: { id: req.userId! } });
      if (!user) {
        res.status(404).json({ error: 'User not found' });
        return;
      }
      if (accountEmailVerified(user)) {
        res.json({ alreadyVerified: true });
        return;
      }
      const { outcome, retryAfterSec } = await sendTokenEmail(
        user,
        'verify',
        req.body.locale,
        req.log
      );
      switch (outcome) {
        case 'sent':
          res.json({ sent: true });
          return;
        case 'disabled':
          res.status(503).json({ error: 'Email is not configured', code: 'email_disabled' });
          return;
        case 'throttled':
          res.setHeader('Retry-After', String(retryAfterSec ?? 60));
          res.status(429).json({ error: 'Try again later', code: 'throttled', retryAfterSec });
          return;
        default:
          res.status(502).json({ error: 'Could not send the email', code: 'send_failed' });
      }
    } catch (err) {
      req.log.error({ err }, 'resend verification failed');
      res.status(500).json({ error: 'Could not send the email' });
    }
  }
);

/**
 * No user enumeration: the response is identical (202, same body) whether the
 * address exists, is OAuth-only, is throttled or email is off, and it goes out
 * BEFORE the lookup and the send, so timing does not tell either.
 */
router.post('/password/forgot', validateBody(ForgotPasswordSchema), (req: Request, res) => {
  const { email, locale } = req.body as { email: string; locale?: string };
  res.status(202).json({ ok: true });
  void requestPasswordReset(email, locale, req.log);
});

/** Background part of /password/forgot. Exported for tests. */
export async function requestPasswordReset(
  email: string,
  locale: string | undefined,
  log: Pick<Logger, 'error' | 'warn'> = logger
): Promise<SendOutcome | 'unknown'> {
  try {
    if (!isEmailEnabled()) return 'disabled';
    const user = await prisma.user.findUnique({ where: { email } });
    if (!user) return 'unknown';
    return (await sendTokenEmail(user, 'reset', locale, log)).outcome;
  } catch (err) {
    log.error(
      { err: err instanceof Error ? err.message : 'unknown' },
      'password reset request failed'
    );
    return 'failed';
  }
}

router.post('/password/reset', validateBody(ResetPasswordSchema), async (req, res) => {
  try {
    const { token, password } = req.body as { token: string; password: string };
    const result = await consumeEmailToken(prisma, token, 'reset');
    if (!result.ok) {
      res.status(400).json({ error: 'Invalid or expired link', code: result.reason });
      return;
    }
    const user = await prisma.user.findUnique({ where: { id: result.userId } });
    if (!user || user.email.toLowerCase() !== result.email.toLowerCase()) {
      res.status(400).json({ error: 'Invalid or expired link', code: 'invalid' });
      return;
    }
    const passwordHash = await bcrypt.hash(password, 12);
    const now = new Date();
    await prisma.$transaction([
      // The mailed link also proves the address.
      prisma.user.update({
        where: { id: user.id },
        data: { passwordHash, emailVerifiedAt: user.emailVerifiedAt ?? now },
      }),
      // Every session ends: whoever had the old password is out.
      prisma.refreshToken.updateMany({
        where: { userId: user.id, revokedAt: null },
        data: { revokedAt: now },
      }),
    ]);
    await retireEmailTokens(prisma, user.id, 'reset', now);
    res.json({ ok: true });
  } catch (err) {
    req.log.error({ err }, 'password reset failed');
    res.status(500).json({ error: 'Password reset failed' });
  }
});

// ─── Linking Google / GitHub from Settings ──────────────────────────────────
//
// Only for a user who is ALREADY signed in (audit H1: an OAuth sign-in never
// attaches itself to an unproven password account). The identity must carry
// the account's own email, verified by the provider: linking then proves the
// email (emailVerifiedAt) and adds a sign-in method.

/** Stable codes the web maps to messages (settings.link.errors.*). */
export const LINK_ERRORS = {
  identityInUse: 'identity_in_use',
  alreadyLinked: 'already_linked',
  emailMismatch: 'email_mismatch',
  notConfigured: 'not_configured',
  failed: 'link_failed',
} as const;

router.post(
  '/link/google',
  authMiddleware,
  validateBody(GoogleAuthSchema),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const clientId = process.env.GOOGLE_CLIENT_ID;
      if (!clientId) {
        res
          .status(503)
          .json({ error: 'Google is not configured', code: LINK_ERRORS.notConfigured });
        return;
      }
      const payload = await verifyGoogleIdentity(req.body, clientId);
      if (!payload) {
        res.status(401).json({ error: 'Google authentication failed', code: LINK_ERRORS.failed });
        return;
      }
      const user = await prisma.user.findUnique({ where: { id: req.userId! } });
      if (!user) {
        res.status(404).json({ error: 'User not found' });
        return;
      }
      if (user.googleId === payload.sub) {
        res.json({ linked: true, ...accountView(user) });
        return;
      }
      if (user.googleId) {
        res
          .status(409)
          .json({ error: 'Another Google account is linked', code: LINK_ERRORS.alreadyLinked });
        return;
      }
      if (payload.email.toLowerCase() !== user.email.toLowerCase()) {
        res
          .status(409)
          .json({ error: 'The Google email does not match', code: LINK_ERRORS.emailMismatch });
        return;
      }
      const owner = await prisma.user.findUnique({ where: { googleId: payload.sub } });
      if (owner && owner.id !== user.id) {
        res.status(409).json({
          error: 'This Google account is linked elsewhere',
          code: LINK_ERRORS.identityInUse,
        });
        return;
      }
      const updated = await prisma.user.update({
        where: { id: user.id },
        data: {
          googleId: payload.sub,
          emailVerifiedAt: user.emailVerifiedAt ?? new Date(),
          name: user.name ?? payload.name ?? null,
        },
      });
      res.json({ linked: true, ...accountView(updated) });
    } catch (err) {
      req.log.error({ err }, 'google link failed');
      res.status(500).json({ error: 'Could not link Google', code: LINK_ERRORS.failed });
    }
  }
);

/** Cookie that turns the next GitHub callback into «link to this signed-in user». */
export const GITHUB_LINK_COOKIE = 'github_oauth_link';
export const GITHUB_LINK_SCOPE = 'github-link';
const GITHUB_LINK_TTL_SEC = 10 * 60;

router.post('/link/github/start', authMiddleware, (req: AuthenticatedRequest, res: Response) => {
  if (!process.env.GITHUB_CLIENT_ID || !process.env.GITHUB_CLIENT_SECRET) {
    res.status(503).json({ error: 'GitHub is not configured', code: LINK_ERRORS.notConfigured });
    return;
  }
  res.cookie(
    GITHUB_LINK_COOKIE,
    signScopedToken(req.userId!, GITHUB_LINK_SCOPE, GITHUB_LINK_TTL_SEC),
    {
      httpOnly: true,
      sameSite: 'lax', // the GitHub → callback redirect is a top-level navigation
      secure: process.env.NODE_ENV === 'production',
      path: refreshCookiePath(),
      maxAge: GITHUB_LINK_TTL_SEC * 1000,
    }
  );
  res.status(204).send();
});

export default router;
