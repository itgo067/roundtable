import { Router, type Request, type Response } from 'express';
import { decrypt, encrypt } from '@chat/crypto';
import { prisma } from '../lib/db';
import { logger } from '../lib/logger';
import { authMiddleware, type AuthenticatedRequest } from '../middleware/auth';
import {
  getGoogleIntegrationConfig,
  GOOGLE_OAUTH_COOKIE,
  googleCookiePath,
  grantedCapabilities,
  requestedScopes,
  webBaseUrl,
} from '../integrations/google/config';
import {
  buildGoogleAuthUrl,
  consumeOAuthNonce,
  exchangeGoogleCode,
  fetchGoogleUserEmail,
  newOAuthNonce,
  pkceChallenge,
  pkceVerifier,
  revokeGoogleToken,
  safeEqual,
  signOAuthState,
  verifyOAuthState,
} from '../integrations/google/oauth';

/**
 * Ajustes > Conectores (Settings > Connectors). Currently: Google (Calendar + optional Gmail).
 *
 *   GET    /integrations/google           status for the current user
 *   POST   /integrations/google/connect   → { url } to send the browser to
 *   GET    /integrations/google/callback  OAuth redirect target (unauthenticated;
 *                                          bound to the user by the signed state)
 *   DELETE /integrations/google           revoke + delete the connection
 *
 * Every query is scoped to the authenticated user id (or, in the callback, to
 * the user id inside the HMAC-verified state). Tokens are stored encrypted.
 */
const router = Router();

function stateSecret(): string {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 32) throw new Error('JWT_SECRET must be at least 32 characters');
  return secret;
}

const FLOW_COOKIE_MAX_AGE_MS = 10 * 60_000;

function readCookie(req: Request, name: string): string {
  const header = req.headers.cookie;
  if (!header) return '';
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) {
      try {
        return decodeURIComponent(part.slice(i + 1).trim());
      } catch {
        return '';
      }
    }
  }
  return '';
}

/** The callback only ever redirects to the configured web app, never elsewhere. */
function settingsRedirect(query: Record<string, string>): string {
  const qs = new URLSearchParams({ tab: 'connectors', ...query }).toString();
  return `${webBaseUrl()}/settings?${qs}`;
}

router.get('/google', authMiddleware, async (req: AuthenticatedRequest, res: Response) => {
  const config = getGoogleIntegrationConfig();
  const row = await prisma.googleConnection.findUnique({
    where: { userId: req.userId! },
    select: { googleEmail: true, scopes: true, connectedAt: true },
  });
  const granted = grantedCapabilities(row?.scopes);
  res.json({
    available: config !== null,
    gmailAvailable: config?.gmailEnabled === true,
    connected: Boolean(row),
    email: row?.googleEmail ?? null,
    connectedAt: row?.connectedAt?.toISOString() ?? null,
    calendar: granted.calendar,
    gmail: granted.gmail,
    // Gmail was enabled on the instance after the user connected.
    needsReconnect: Boolean(row) && config?.gmailEnabled === true && !granted.gmail,
  });
});

router.post('/google/connect', authMiddleware, async (req: AuthenticatedRequest, res: Response) => {
  const config = getGoogleIntegrationConfig();
  if (!config) {
    res.status(503).json({ error: 'Google integration is not configured' });
    return;
  }
  const secret = stateSecret();
  // The nonce lives in the signed state AND in a short-lived cookie of THIS
  // browser, so a connect URL sent to someone else cannot complete in their
  // browser (login CSRF). PKCE binds the code to this server-side verifier.
  const nonce = newOAuthNonce();
  const state = signOAuthState(req.userId!, secret, { nonce });
  res.cookie(GOOGLE_OAUTH_COOKIE, nonce, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax', // sent on the top-level GET redirect back from Google
    path: googleCookiePath(),
    maxAge: FLOW_COOKIE_MAX_AGE_MS,
  });
  res.json({
    url: buildGoogleAuthUrl({
      config,
      state,
      loginHint: req.userEmail,
      codeChallenge: pkceChallenge(pkceVerifier(nonce, secret)),
    }),
  });
});

router.get('/google/callback', async (req: Request, res: Response) => {
  const code = typeof req.query.code === 'string' ? req.query.code : '';
  const state = typeof req.query.state === 'string' ? req.query.state : '';
  const oauthError = typeof req.query.error === 'string' ? req.query.error : '';

  const secret = stateSecret();
  const verified = verifyOAuthState(state, secret);
  if (!verified.ok) {
    res.redirect(settingsRedirect({ google: 'error', reason: 'invalid_state' }));
    return;
  }
  // The flow must finish in the browser that started it, and only once.
  const cookieNonce = readCookie(req, GOOGLE_OAUTH_COOKIE);
  res.clearCookie(GOOGLE_OAUTH_COOKIE, { path: googleCookiePath() });
  if (
    !cookieNonce ||
    !safeEqual(cookieNonce, verified.nonce) ||
    !consumeOAuthNonce(verified.nonce)
  ) {
    res.redirect(settingsRedirect({ google: 'error', reason: 'invalid_state' }));
    return;
  }
  if (oauthError) {
    // e.g. access_denied when the user cancels on Google's consent screen.
    const reason = oauthError === 'access_denied' ? 'access_denied' : 'oauth_error';
    res.redirect(settingsRedirect({ google: 'error', reason }));
    return;
  }
  const config = getGoogleIntegrationConfig();
  if (!config) {
    res.redirect(settingsRedirect({ google: 'error', reason: 'not_configured' }));
    return;
  }
  if (!code) {
    res.redirect(settingsRedirect({ google: 'error', reason: 'missing_code' }));
    return;
  }

  try {
    const tokens = await exchangeGoogleCode({
      config,
      code,
      codeVerifier: pkceVerifier(verified.nonce, secret),
    });
    if (!tokens.refresh_token) {
      res.redirect(settingsRedirect({ google: 'error', reason: 'no_refresh_token' }));
      return;
    }
    const scopes = tokens.scope ?? requestedScopes(config).join(' ');
    if (!grantedCapabilities(scopes).calendar) {
      // The user unticked the Calendar permission: nothing would work.
      await revokeGoogleToken({ token: tokens.refresh_token });
      res.redirect(settingsRedirect({ google: 'error', reason: 'scope_denied' }));
      return;
    }
    const user = await prisma.user.findUnique({
      where: { id: verified.userId },
      select: { id: true },
    });
    if (!user) {
      await revokeGoogleToken({ token: tokens.refresh_token });
      res.redirect(settingsRedirect({ google: 'error', reason: 'invalid_state' }));
      return;
    }
    const email = await fetchGoogleUserEmail({ accessToken: tokens.access_token });
    const data = {
      accessTokenEnc: encrypt(tokens.access_token),
      refreshTokenEnc: encrypt(tokens.refresh_token),
      expiresAt: new Date(Date.now() + tokens.expires_in * 1000),
      scopes,
      googleEmail: email,
    };
    await prisma.googleConnection.upsert({
      where: { userId: verified.userId },
      create: { userId: verified.userId, ...data },
      update: data,
    });
    res.redirect(settingsRedirect({ google: 'connected' }));
  } catch (err) {
    logger.error({ err: String(err) }, 'google integration callback failed');
    res.redirect(settingsRedirect({ google: 'error', reason: 'exchange_failed' }));
  }
});

router.delete('/google', authMiddleware, async (req: AuthenticatedRequest, res: Response) => {
  const row = await prisma.googleConnection.findUnique({
    where: { userId: req.userId! },
    select: { refreshTokenEnc: true },
  });
  if (row) {
    try {
      // Revoking the refresh token also invalidates its access tokens.
      await revokeGoogleToken({ token: decrypt(row.refreshTokenEnc) });
    } catch {
      // Best effort: the local row is deleted either way.
    }
    await prisma.googleConnection.deleteMany({ where: { userId: req.userId! } });
  }
  res.status(204).send();
});

export default router;
