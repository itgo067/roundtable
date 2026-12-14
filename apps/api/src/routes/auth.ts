import { verifyGoogleIdentity } from '../lib/google-identity';
import { Router, type Request, type Response } from 'express';
import bcrypt from 'bcrypt';
import { RegisterSchema, LoginSchema, GoogleAuthSchema } from '@chat/sdk';
import { createHash } from 'node:crypto';
import { prisma } from '../lib/db';
import { signToken, authMiddleware, verifyScopedToken } from '../middleware/auth';
import type { AuthenticatedRequest } from '../middleware/auth';
import { validateBody } from '../middleware/validate';
import {
  REFRESH_COOKIE_NAME,
  generateRefreshToken,
  hashRefreshToken,
  setRefreshCookie,
  clearRefreshCookie,
} from '../lib/refresh-token';
import {
  buildAuthorizeUrl,
  exchangeCodeForToken,
  fetchGitHubUser,
  fetchPrimaryEmail,
  fetchVerifiedEmails,
  generateState,
} from '../lib/github-auth';
import { refreshCookiePath } from '../lib/refresh-token';
import {
  GITHUB_LINK_COOKIE,
  GITHUB_LINK_SCOPE,
  LINK_ERRORS,
  accountView,
  sendTokenEmail,
} from './auth-email';
import {
  accountBlockFresh,
  notifySession,
  notifySignup,
  sendAccountBlock,
} from '../lib/account-hooks';

const router = Router();

// Precomputed bcrypt hash (cost 12) of a fixed throwaway string — NOT a secret.
// `/login` compares against it when no user / passwordHash exists so the request
// takes ~constant time regardless of whether the email is registered, defeating
// timing-based account enumeration.
const DUMMY_PASSWORD_HASH = '$2b$12$DrmMsDwemfryjDInTF4AseE1FOH88jrbVeBarWMIZyFZoCskbdR/2';

/** Persists a new refresh token (hashed), captures session metadata, and sets the cookie. */
async function issueRefreshCookie(res: Response, userId: string, req?: Request): Promise<void> {
  const { raw, hash, expiresAt } = generateRefreshToken();
  const userAgent = req?.headers?.['user-agent']?.slice(0, 500) ?? null;
  const ip = req?.ip ?? null;
  await prisma.refreshToken.create({
    data: { userId, tokenHash: hash, expiresAt, userAgent, ip },
  });
  setRefreshCookie(res, raw);
}

function firstHeaderValue(value: Request['headers'][string]): string | undefined {
  if (Array.isArray(value)) return value[0];
  return value;
}

function lazycatHeader(req: Request, name: string): string | undefined {
  const value = firstHeaderValue(req.headers[name.toLowerCase()]);
  const trimmed = value?.trim();
  return trimmed || undefined;
}

function lazycatUid(req: Request): string | undefined {
  return (
    lazycatHeader(req, 'x-hc-user-id') ??
    lazycatHeader(req, 'safe_uid') ??
    lazycatHeader(req, 'safe-uid')
  );
}

function lazycatRole(req: Request): string | undefined {
  return (
    lazycatHeader(req, 'x-hc-user-role') ??
    lazycatHeader(req, 'safe_user_groups') ??
    lazycatHeader(req, 'safe-user-groups')
  );
}

function lazycatSyntheticEmail(uid: string): string {
  const slug = uid
    .toLowerCase()
    .replace(/[^a-z0-9._%+-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  const digest = createHash('sha256').update(uid).digest('hex').slice(0, 16);
  return `lazycat-${slug || 'user'}-${digest}@lazycat.local`;
}

// ─── GitHub OAuth state cookie ──────────────────────────────────────────────
// Short-lived, httpOnly, SameSite=Lax. Holds the CSRF `state` value the
// authorize step set; the callback compares it with `req.query.state` to
// prevent forged callbacks. 10 minutes is the GitHub-recommended window.
const GITHUB_STATE_COOKIE = 'github_oauth_state';
const GITHUB_STATE_MAX_AGE_MS = 10 * 60 * 1000;
const LAZYCAT_OIDC_STATE_COOKIE = 'lazycat_oidc_state';
const LAZYCAT_OIDC_CALLBACK_PATH = '/api/auth/lazycat/oidc/callback';
const LAZYCAT_OIDC_SCOPES = 'openid email profile groups';
const OAUTH_STATE_MAX_AGE_MS = 10 * 60 * 1000;

function setGitHubStateCookie(res: Response, state: string): void {
  res.cookie(GITHUB_STATE_COOKIE, state, {
    httpOnly: true,
    sameSite: 'lax', // "strict" would block the GitHub → our callback redirect
    secure: process.env.NODE_ENV === 'production',
    path: refreshCookiePath(),
    maxAge: GITHUB_STATE_MAX_AGE_MS,
  });
}

function clearGitHubStateCookie(res: Response): void {
  res.clearCookie(GITHUB_STATE_COOKIE, { path: refreshCookiePath() });
}

interface LazycatOidcConfig {
  clientId: string;
  clientSecret: string;
  authUri: string;
  tokenUri: string;
  userinfoUri: string;
}

interface LazycatOidcUserInfo {
  sub?: unknown;
  email?: unknown;
  email_verified?: unknown;
  name?: unknown;
  preferred_username?: unknown;
  groups?: unknown;
  locale?: unknown;
}

function lazycatOidcConfig(): LazycatOidcConfig | null {
  const clientId = process.env.LAZYCAT_AUTH_OIDC_CLIENT_ID;
  const clientSecret = process.env.LAZYCAT_AUTH_OIDC_CLIENT_SECRET;
  const authUri = process.env.LAZYCAT_AUTH_OIDC_AUTH_URI;
  const tokenUri = process.env.LAZYCAT_AUTH_OIDC_TOKEN_URI;
  const userinfoUri = process.env.LAZYCAT_AUTH_OIDC_USERINFO_URI;
  if (!clientId || !clientSecret || !authUri || !tokenUri || !userinfoUri) return null;
  return { clientId, clientSecret, authUri, tokenUri, userinfoUri };
}

function lazycatOidcEnabled(): boolean {
  return process.env.LAZYCAT_AUTH_ENABLED === 'true' && lazycatOidcConfig() !== null;
}

function forwardedHost(req: Request): string {
  return lazycatHeader(req, 'x-forwarded-host') ?? req.get('host') ?? 'localhost';
}

function forwardedProto(req: Request): string {
  return lazycatHeader(req, 'x-forwarded-proto') ?? req.protocol ?? 'http';
}

function buildLazycatOidcRedirectUri(req: Request): string {
  const publicWebUrl = process.env.FRONTEND_URL ?? process.env.WEB_URL;
  if (publicWebUrl) return `${publicWebUrl.replace(/\/$/, '')}${LAZYCAT_OIDC_CALLBACK_PATH}`;
  return `${forwardedProto(req)}://${forwardedHost(req)}${LAZYCAT_OIDC_CALLBACK_PATH}`;
}

function setLazycatOidcStateCookie(res: Response, state: string): void {
  res.cookie(LAZYCAT_OIDC_STATE_COOKIE, state, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: refreshCookiePath(),
    maxAge: OAUTH_STATE_MAX_AGE_MS,
  });
}

function clearLazycatOidcStateCookie(res: Response): void {
  res.clearCookie(LAZYCAT_OIDC_STATE_COOKIE, { path: refreshCookiePath() });
}

function stringClaim(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function lazycatOidcEmail(userInfo: LazycatOidcUserInfo, sub: string): string {
  const email = stringClaim(userInfo.email)?.toLowerCase();
  if (email) return email;
  return lazycatSyntheticEmail(`oidc:${sub}`);
}

function lazycatOidcDisplayName(userInfo: LazycatOidcUserInfo, sub: string): string {
  return stringClaim(userInfo.name) ?? stringClaim(userInfo.preferred_username) ?? sub;
}

function lazycatOidcRole(userInfo: LazycatOidcUserInfo): string | undefined {
  if (typeof userInfo.groups === 'string') return userInfo.groups;
  if (Array.isArray(userInfo.groups)) {
    return userInfo.groups.map((group) => String(group)).join(',');
  }
  return undefined;
}

async function exchangeLazycatOidcCode(
  code: string,
  redirectUri: string,
  config: LazycatOidcConfig
): Promise<string> {
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri,
  });

  const basic = Buffer.from(`${config.clientId}:${config.clientSecret}`).toString('base64');
  const res = await fetch(config.tokenUri, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${basic}`,
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body,
  });

  if (!res.ok) throw new Error(`Lazycat OIDC token exchange failed: HTTP ${res.status}`);
  const data = (await res.json()) as { access_token?: unknown };
  const accessToken = stringClaim(data.access_token);
  if (!accessToken) throw new Error('Lazycat OIDC token response did not include access_token');
  return accessToken;
}

async function fetchLazycatOidcUserInfo(
  accessToken: string,
  config: LazycatOidcConfig
): Promise<LazycatOidcUserInfo> {
  const res = await fetch(config.userinfoUri, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: 'application/json',
    },
  });
  if (!res.ok) throw new Error(`Lazycat OIDC userinfo failed: HTTP ${res.status}`);
  return (await res.json()) as LazycatOidcUserInfo;
}

function lazycatOidcCallbackRedirect(token?: string, error?: string): string {
  const hash = new URLSearchParams();
  if (token) hash.set('token', token);
  if (error) hash.set('error', error);
  return `/lazycat-callback#${hash.toString()}`;
}

/**
 * HTML page returned by the GitHub callback. Posts the JWT (or error) to the
 * popup opener via `window.opener.postMessage` and closes itself. The
 * frontend (`oauth-popup.ts`) listens for the message and reacts.
 */
function oauthCallbackHtml(payload: {
  type: 'oauth-success' | 'oauth-error';
  token?: string;
  error?: string;
  created?: boolean;
  linked?: boolean;
}): string {
  const json = JSON.stringify(payload).replace(/</g, '\\u003c');
  return `<!doctype html><html><head><meta charset="utf-8"><title>Sign-in</title></head><body><script>
    (function() {
      var msg = ${json};
      if (window.opener) {
        window.opener.postMessage(msg, window.location.origin);
      }
      window.close();
    })();
  </script></body></html>`;
}

/**
 * Whether an OAuth sign-in may attach itself to the existing account with the
 * same email. A password account whose email was never proven may have been
 * created by someone else in advance («account pre-hijacking»): linking it
 * would hand the real owner's sign-in to whoever knows that password. Such
 * accounts sign in with their password (and can link Google/GitHub from
 * Settings while signed in); accounts already proven (verification link,
 * Google, GitHub) or with no password at all link as before.
 */
export function mayLinkByEmail(user: {
  passwordHash?: string | null;
  googleId?: string | null;
  githubId?: string | null;
  emailVerifiedAt?: Date | null;
}): boolean {
  return (
    !user.passwordHash ||
    Boolean(user.googleId) ||
    Boolean(user.githubId) ||
    Boolean(user.emailVerifiedAt)
  );
}

/** Same address, ignoring case (OAuth providers may change the case). */
function sameEmail(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

/** Shown when an OAuth sign-in finds an unproven password account (mayLinkByEmail). */
export const LINK_REFUSED_ERROR =
  'Ya existe una cuenta con este correo. Inicia sesión con tu correo y contraseña.';

router.post('/register', validateBody(RegisterSchema), async (req, res) => {
  try {
    const { email, password, locale, ref } = req.body as {
      email: string;
      password: string;
      locale?: string;
      ref?: string;
    };

    const existing = await prisma.user.findUnique({ where: { email } });
    if (existing) {
      res.status(409).json({ error: 'User already exists' });
      return;
    }

    const passwordHash = await bcrypt.hash(password, 12);
    const user = await prisma.user.create({
      data: { email, passwordHash },
    });

    const token = signToken(user.id, user.email);
    await issueRefreshCookie(res, user.id, req);
    // Verification link (docs/email.md). Off without an email provider; never
    // blocks or fails the sign-up.
    void sendTokenEmail(user, 'verify', locale, req.log);
    notifySignup(user.id, req, ref);
    notifySession(user.id, req, 'register');
    res.status(201).json({ token, user: { id: user.id, email: user.email }, created: true });
  } catch (err) {
    req.log.error({ err }, 'registration failed');
    res.status(500).json({ error: 'Registration failed' });
  }
});

router.post('/login', validateBody(LoginSchema), async (req, res) => {
  try {
    const { email, password } = req.body;

    const user = await prisma.user.findUnique({ where: { email } });
    // Always run a bcrypt comparison — against a dummy hash when the account does
    // not exist or is OAuth-only (no passwordHash) — so the response takes
    // ~constant time and can't be used to enumerate which emails are registered.
    const valid = await bcrypt.compare(password, user?.passwordHash ?? DUMMY_PASSWORD_HASH);
    if (!user || !user.passwordHash || !valid) {
      res.status(401).json({ error: 'Invalid credentials' });
      return;
    }
    const block = await accountBlockFresh(user.id, req);
    if (block) {
      sendAccountBlock(res, block);
      return;
    }

    const token = signToken(user.id, user.email);
    await issueRefreshCookie(res, user.id, req);
    notifySession(user.id, req, 'password');
    res.json({ token, user: { id: user.id, email: user.email }, created: false });
  } catch (err) {
    req.log.error({ err }, 'login failed');
    res.status(500).json({ error: 'Login failed' });
  }
});

// Lazycat MicroServer passwordless sign-in. The Lazycat gateway authenticates
// the browser first and forwards the user's identity as headers; this endpoint
// exchanges that trusted gateway identity for the app's normal JWT/session pair.
router.post('/lazycat', async (req, res) => {
  try {
    if (process.env.LAZYCAT_AUTH_ENABLED !== 'true') {
      res.status(404).json({ error: 'Lazycat sign-in is not enabled' });
      return;
    }

    const uid = lazycatUid(req);
    if (!uid) {
      res.status(401).json({ error: 'Missing Lazycat user header' });
      return;
    }

    const email = lazycatSyntheticEmail(uid);
    const role = lazycatRole(req);
    const displayName = uid;
    let created = false;
    let user = await prisma.user.findUnique({ where: { email } });
    if (!user) {
      user = await prisma.user.create({
        data: {
          email,
          name: displayName,
          displayName,
        },
      });
      created = true;
    } else if (!user.name || !user.displayName) {
      user = await prisma.user.update({
        where: { id: user.id },
        data: {
          ...(user.name ? {} : { name: displayName }),
          ...(user.displayName ? {} : { displayName }),
        },
      });
    }

    const token = signToken(user.id, user.email);
    await issueRefreshCookie(res, user.id, req);
    res.json({
      token,
      user: { id: user.id, email: user.email, name: user.name, displayName: user.displayName },
      created,
      lazycat: { uid, role },
    });
  } catch (err) {
    req.log.error({ err }, 'lazycat authentication failed');
    res.status(500).json({ error: 'Lazycat authentication failed' });
  }
});

router.get('/lazycat/oidc/config', (_req, res) => {
  res.json({ enabled: lazycatOidcEnabled() });
});

router.get('/lazycat/oidc/start', (req: Request, res: Response) => {
  const config = lazycatOidcConfig();
  if (process.env.LAZYCAT_AUTH_ENABLED !== 'true') {
    res.status(404).json({ error: 'Lazycat sign-in is not enabled' });
    return;
  }
  if (!config) {
    res.status(503).json({ error: 'Lazycat OIDC sign-in is not configured' });
    return;
  }

  const state = generateState();
  const redirectUri = buildLazycatOidcRedirectUri(req);
  const url = new URL(config.authUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', config.clientId);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('scope', LAZYCAT_OIDC_SCOPES);
  url.searchParams.set('state', state);

  setLazycatOidcStateCookie(res, state);
  res.redirect(url.toString());
});

router.get('/lazycat/oidc/callback', async (req: Request, res: Response) => {
  try {
    const config = lazycatOidcConfig();
    if (process.env.LAZYCAT_AUTH_ENABLED !== 'true' || !config) {
      clearLazycatOidcStateCookie(res);
      res.redirect(
        303,
        lazycatOidcCallbackRedirect(undefined, 'Lazycat OIDC sign-in is not configured')
      );
      return;
    }

    const error = typeof req.query.error === 'string' ? req.query.error : '';
    if (error) {
      clearLazycatOidcStateCookie(res);
      res.redirect(303, lazycatOidcCallbackRedirect(undefined, `Lazycat OIDC error: ${error}`));
      return;
    }

    const code = typeof req.query.code === 'string' ? req.query.code : '';
    const stateParam = typeof req.query.state === 'string' ? req.query.state : '';
    if (!code) {
      clearLazycatOidcStateCookie(res);
      res.redirect(303, lazycatOidcCallbackRedirect(undefined, 'Missing authorization code'));
      return;
    }

    const stateCookie = req.cookies?.[LAZYCAT_OIDC_STATE_COOKIE];
    if (!stateCookie || stateCookie !== stateParam) {
      clearLazycatOidcStateCookie(res);
      res.redirect(303, lazycatOidcCallbackRedirect(undefined, 'Invalid OIDC state'));
      return;
    }
    clearLazycatOidcStateCookie(res);

    const redirectUri = buildLazycatOidcRedirectUri(req);
    const accessToken = await exchangeLazycatOidcCode(code, redirectUri, config);
    const userInfo = await fetchLazycatOidcUserInfo(accessToken, config);
    const sub = stringClaim(userInfo.sub);
    if (!sub) {
      res.redirect(
        303,
        lazycatOidcCallbackRedirect(undefined, 'Lazycat account is missing sub claim')
      );
      return;
    }

    const email = lazycatOidcEmail(userInfo, sub);
    const displayName = lazycatOidcDisplayName(userInfo, sub);
    const role = lazycatOidcRole(userInfo);
    let user = await prisma.user.findUnique({ where: { email } });
    if (!user) {
      user = await prisma.user.create({
        data: {
          email,
          name: displayName,
          displayName,
          language: 'zh',
        },
      });
    } else if (!user.name || !user.displayName || !user.language) {
      user = await prisma.user.update({
        where: { id: user.id },
        data: {
          ...(user.name ? {} : { name: displayName }),
          ...(user.displayName ? {} : { displayName }),
          ...(user.language ? {} : { language: 'zh' }),
        },
      });
    }

    const token = signToken(user.id, user.email);
    await issueRefreshCookie(res, user.id, req);
    res.redirect(303, lazycatOidcCallbackRedirect(token));
    req.log.info({ lazycatUid: sub, lazycatRole: role }, 'lazycat oidc authentication succeeded');
  } catch (err) {
    req.log.error({ err }, 'lazycat oidc authentication failed');
    res.redirect(303, lazycatOidcCallbackRedirect(undefined, 'Lazycat OIDC authentication failed'));
  }
});

// Sign in / sign up with Google. The frontend sends the ID token (credential)
// from Google Identity Services; we verify it server-side, then find-or-create
// the user and issue OUR JWT (same token the rest of the app already uses).
router.post('/google', validateBody(GoogleAuthSchema), async (req, res) => {
  try {
    const clientId = process.env.GOOGLE_CLIENT_ID;
    if (!clientId) {
      res.status(503).json({ error: 'Google sign-in is not configured' });
      return;
    }

    const payload = await verifyGoogleIdentity(req.body, clientId);
    if (!payload) {
      res.status(401).json({ error: 'Google account email not verified' });
      return;
    }

    const { sub: googleId, email, name } = payload;

    // Prefer matching by googleId; otherwise link to an existing email account.
    let created = false;
    let user = await prisma.user.findUnique({ where: { googleId } });
    if (user && !user.emailVerifiedAt && sameEmail(user.email, email)) {
      // Google verified this same address: the account's email is proven.
      await prisma.user.update({
        where: { id: user.id },
        data: { emailVerifiedAt: new Date() },
      });
    }
    if (!user) {
      const byEmail = await prisma.user.findUnique({ where: { email } });
      if (byEmail && !mayLinkByEmail(byEmail)) {
        res.status(409).json({ error: LINK_REFUSED_ERROR, code: 'link_requires_password' });
        return;
      }
      if (byEmail) {
        user = await prisma.user.update({
          where: { id: byEmail.id },
          data: {
            googleId,
            name: byEmail.name ?? name,
            emailVerifiedAt: byEmail.emailVerifiedAt ?? new Date(),
          },
        });
      } else {
        user = await prisma.user.create({
          data: { email, googleId, name, emailVerifiedAt: new Date() },
        });
        created = true;
      }
    }

    const block = await accountBlockFresh(user.id, req);
    if (block) {
      sendAccountBlock(res, block);
      return;
    }
    if (created) notifySignup(user.id, req, (req.body as { ref?: unknown }).ref);
    const token = signToken(user.id, user.email);
    await issueRefreshCookie(res, user.id, req);
    notifySession(user.id, req, 'google');
    res.json({ token, user: { id: user.id, email: user.email, name: user.name }, created });
  } catch (err) {
    req.log.error({ err }, 'google authentication failed');
    res.status(401).json({ error: 'Google authentication failed' });
  }
});

// Exchange a valid refresh cookie for a new access token. Rotates the refresh
// token (revoke the used one, issue a fresh cookie) to limit replay windows.
router.post('/refresh', async (req, res) => {
  try {
    const raw = req.cookies?.[REFRESH_COOKIE_NAME];
    if (!raw || typeof raw !== 'string') {
      res.status(401).json({ error: 'Missing refresh token' });
      return;
    }

    const stored = await prisma.refreshToken.findUnique({
      where: { tokenHash: hashRefreshToken(raw) },
    });
    if (!stored || stored.revokedAt || stored.expiresAt <= new Date()) {
      clearRefreshCookie(res);
      res.status(401).json({ error: 'Invalid refresh token' });
      return;
    }

    const user = await prisma.user.findUnique({ where: { id: stored.userId } });
    if (!user) {
      clearRefreshCookie(res);
      res.status(401).json({ error: 'Invalid refresh token' });
      return;
    }
    const block = await accountBlockFresh(user.id, req);
    if (block) {
      clearRefreshCookie(res);
      sendAccountBlock(res, block);
      return;
    }

    // Rotation: revoke the consumed token, then mint a new pair.
    // Also update lastSeenAt on the old session so it reflects activity.
    await prisma.refreshToken.update({
      where: { id: stored.id },
      data: { revokedAt: new Date(), lastSeenAt: new Date() },
    });
    await issueRefreshCookie(res, user.id, req);
    notifySession(user.id, req, 'refresh');

    const token = signToken(user.id, user.email);
    res.json({ token, user: { id: user.id, email: user.email, name: user.name } });
  } catch (err) {
    req.log.error({ err }, 'token refresh failed');
    res.status(500).json({ error: 'Token refresh failed' });
  }
});

// Revoke the current refresh token and clear the cookie. Idempotent: a missing
// or already-revoked token still returns 204.
router.post('/logout', async (req, res) => {
  try {
    const raw = req.cookies?.[REFRESH_COOKIE_NAME];
    if (raw && typeof raw === 'string') {
      await prisma.refreshToken.updateMany({
        where: { tokenHash: hashRefreshToken(raw), revokedAt: null },
        data: { revokedAt: new Date() },
      });
    }
    clearRefreshCookie(res);
    res.status(204).send();
  } catch (err) {
    req.log.error({ err }, 'logout failed');
    res.status(500).json({ error: 'Logout failed' });
  }
});

// ─── GitHub OAuth (Authorization Code flow) ─────────────────────────────────
//
// Why not ID-token like Google? GitHub's OAuth2 implementation only supports
// the standard code flow (https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps).
// The frontend opens a popup to /auth/github, the user authorizes on github.com,
// GitHub redirects the popup back to /auth/github/callback?code=X&state=Y, and
// we exchange the code server-side using the CLIENT_SECRET. The popup then
// receives the JWT via postMessage and closes.

/**
 * Step 1: redirect the popup to GitHub's authorize URL. Generates a random
 * `state` and stores it in an httpOnly cookie for CSRF protection on the
 * callback. Returns 503 if the operator hasn't configured GitHub.
 */
router.get('/github', (req: Request, res: Response) => {
  const clientId = process.env.GITHUB_CLIENT_ID;
  if (!clientId) {
    res.status(503).json({ error: 'GitHub sign-in is not configured' });
    return;
  }

  // Build the callback URL from the configured WEB_URL. The path must match
  // the one registered in the GitHub OAuth App.
  const webUrl = process.env.WEB_URL ?? 'http://localhost:3000';
  const callbackUrl = `${webUrl.replace(/\/$/, '')}/api/auth/github/callback`;

  const state = generateState();
  setGitHubStateCookie(res, state);
  // `?link=1` comes from Settings («Vincular GitHub», after POST
  // /auth/link/github/start set the link cookie). A plain sign-in drops any
  // stale link cookie so it can never turn a sign-in into a link.
  if (req.query.link !== '1') res.clearCookie(GITHUB_LINK_COOKIE, { path: refreshCookiePath() });
  res.redirect(buildAuthorizeUrl(state, callbackUrl, clientId));
});

/**
 * Step 2: exchange the code, fetch the user, find-or-create, return the
 * JWT via postMessage to the popup opener. The popup window is closed
 * server-side via the inline script.
 */
router.get('/github/callback', async (req: Request, res: Response) => {
  try {
    const clientId = process.env.GITHUB_CLIENT_ID;
    const clientSecret = process.env.GITHUB_CLIENT_SECRET;
    if (!clientId || !clientSecret) {
      clearGitHubStateCookie(res);
      res
        .status(503)
        .type('html')
        .send(
          oauthCallbackHtml({ type: 'oauth-error', error: 'GitHub sign-in is not configured' })
        );
      return;
    }

    const code = typeof req.query.code === 'string' ? req.query.code : '';
    const stateParam = typeof req.query.state === 'string' ? req.query.state : '';
    if (!code) {
      clearGitHubStateCookie(res);
      res
        .status(400)
        .type('html')
        .send(oauthCallbackHtml({ type: 'oauth-error', error: 'Missing authorization code' }));
      return;
    }

    const stateCookie = req.cookies?.[GITHUB_STATE_COOKIE];
    // Constant-time comparison via string equality on equal-length hex strings
    // (both 64 chars). This is sufficient for CSRF state — not a secret.
    if (!stateCookie || stateCookie !== stateParam) {
      clearGitHubStateCookie(res);
      res
        .status(401)
        .type('html')
        .send(oauthCallbackHtml({ type: 'oauth-error', error: 'Invalid OAuth state' }));
      return;
    }
    clearGitHubStateCookie(res);

    const webUrl = process.env.WEB_URL ?? 'http://localhost:3000';
    const callbackUrl = `${webUrl.replace(/\/$/, '')}/api/auth/github/callback`;

    const accessToken = await exchangeCodeForToken(code, callbackUrl, clientId, clientSecret);
    const ghUser = await fetchGitHubUser(accessToken);
    const githubId = String(ghUser.id);

    // Link mode: a signed-in user is adding GitHub from Settings.
    const linkCookie = req.cookies?.[GITHUB_LINK_COOKIE];
    if (linkCookie) {
      res.clearCookie(GITHUB_LINK_COOKIE, { path: refreshCookiePath() });
      const linkUserId = verifyScopedToken(linkCookie, GITHUB_LINK_SCOPE);
      if (linkUserId) {
        const result = await linkGitHub(linkUserId, githubId, accessToken);
        res
          .status(result.ok ? 200 : 409)
          .type('html')
          .send(
            result.ok
              ? oauthCallbackHtml({ type: 'oauth-success', token: result.token, linked: true })
              : oauthCallbackHtml({ type: 'oauth-error', error: result.code })
          );
        return;
      }
    }

    // GitHub may return `email: null` for users who keep their email private.
    // Fall back to the /user/emails endpoint and pick the primary verified one.
    let email = ghUser.email;
    if (!email) {
      email = await fetchPrimaryEmail(accessToken);
    }
    if (!email) {
      res
        .status(401)
        .type('html')
        .send(
          oauthCallbackHtml({ type: 'oauth-error', error: 'GitHub account email not verified' })
        );
      return;
    }

    // Find-or-create, mirror of the Google flow: by githubId first, then by
    // email (link to existing password account), else create.
    let ghCreated = false;
    let user = await prisma.user.findUnique({ where: { githubId } });
    if (user && !user.emailVerifiedAt && sameEmail(user.email, email)) {
      await prisma.user.update({
        where: { id: user.id },
        data: { emailVerifiedAt: new Date() },
      });
    }
    if (!user) {
      const byEmail = await prisma.user.findUnique({ where: { email } });
      if (byEmail && !mayLinkByEmail(byEmail)) {
        res
          .status(409)
          .type('html')
          .send(oauthCallbackHtml({ type: 'oauth-error', error: LINK_REFUSED_ERROR }));
        return;
      }
      if (byEmail) {
        user = await prisma.user.update({
          where: { id: byEmail.id },
          data: {
            githubId,
            name: byEmail.name ?? ghUser.name ?? ghUser.login,
            emailVerifiedAt: byEmail.emailVerifiedAt ?? new Date(),
          },
        });
      } else {
        user = await prisma.user.create({
          data: { email, githubId, name: ghUser.name ?? ghUser.login, emailVerifiedAt: new Date() },
        });
        ghCreated = true;
      }
    }

    const block = await accountBlockFresh(user.id, req);
    if (block) {
      res
        .status(403)
        .type('html')
        .send(oauthCallbackHtml({ type: 'oauth-error', error: block.message }));
      return;
    }
    if (ghCreated) notifySignup(user.id, req);
    const token = signToken(user.id, user.email);
    await issueRefreshCookie(res, user.id, req);
    notifySession(user.id, req, 'github');
    res
      .status(200)
      .type('html')
      .send(
        oauthCallbackHtml({
          type: 'oauth-success',
          token,
          created: ghCreated,
        })
      );
  } catch (err) {
    req.log.error({ err }, 'github oauth callback failed');
    res
      .status(502)
      .type('html')
      .send(oauthCallbackHtml({ type: 'oauth-error', error: 'GitHub authentication failed' }));
  }
});

/**
 * Links GitHub to an already signed-in user (audit H1 stays safe: the user
 * proved who they are by being signed in). GitHub must have verified the
 * account's own email; the link then also proves it. Returns a fresh access
 * token for the same user (no new session) so the popup flow stays the same.
 */
async function linkGitHub(
  userId: string,
  githubId: string,
  accessToken: string
): Promise<{ ok: true; token: string } | { ok: false; code: string }> {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) return { ok: false, code: LINK_ERRORS.failed };
  if (user.githubId && user.githubId !== githubId) {
    return { ok: false, code: LINK_ERRORS.alreadyLinked };
  }
  const owner = await prisma.user.findUnique({ where: { githubId } });
  if (owner && owner.id !== user.id) return { ok: false, code: LINK_ERRORS.identityInUse };
  const verified = await fetchVerifiedEmails(accessToken);
  if (!verified.includes(user.email.toLowerCase())) {
    return { ok: false, code: LINK_ERRORS.emailMismatch };
  }
  if (user.githubId !== githubId || !user.emailVerifiedAt) {
    await prisma.user.update({
      where: { id: user.id },
      data: { githubId, emailVerifiedAt: user.emailVerifiedAt ?? new Date() },
    });
  }
  return { ok: true, token: signToken(user.id, user.email) };
}

router.get('/sessions', authMiddleware, async (req: AuthenticatedRequest, res) => {
  try {
    const sessions = await prisma.refreshToken.findMany({
      where: {
        userId: req.userId!,
        revokedAt: null,
        expiresAt: { gt: new Date() },
      },
      select: {
        id: true,
        userAgent: true,
        ip: true,
        lastSeenAt: true,
        createdAt: true,
        expiresAt: true,
      },
      orderBy: { lastSeenAt: 'desc' },
    });

    res.json({ sessions });
  } catch (err) {
    req.log.error({ err }, 'sessions fetch failed');
    res.status(500).json({ error: 'Failed to fetch sessions' });
  }
});

router.delete('/sessions/:id', authMiddleware, async (req: AuthenticatedRequest, res) => {
  try {
    const session = await prisma.refreshToken.findUnique({
      where: { id: req.params.id },
    });
    if (!session || session.userId !== req.userId!) {
      res.status(404).json({ error: 'Session not found' });
      return;
    }

    await prisma.refreshToken.update({
      where: { id: session.id },
      data: { revokedAt: new Date() },
    });

    res.status(204).send();
  } catch (err) {
    req.log.error({ err }, 'session revoke failed');
    res.status(500).json({ error: 'Failed to revoke session' });
  }
});

router.patch('/profile', authMiddleware, async (req: AuthenticatedRequest, res) => {
  try {
    const userId = req.userId!;
    const { displayName, country, timezone, language } = req.body as {
      displayName?: string | null;
      country?: string | null;
      timezone?: string | null;
      language?: string | null;
    };

    const data: Record<string, string | null> = {};
    if (displayName !== undefined) data.displayName = displayName || null;
    if (country !== undefined) data.country = country || null;
    if (timezone !== undefined) data.timezone = timezone || null;
    if (language !== undefined) data.language = language || null;

    if (Object.keys(data).length === 0) {
      res.status(400).json({ error: 'No fields to update' });
      return;
    }

    const user = await prisma.user.update({ where: { id: userId }, data });

    res.json({
      id: user.id,
      email: user.email,
      name: user.name,
      displayName: user.displayName,
      country: user.country,
      timezone: user.timezone,
      language: user.language,
      ...accountView(user),
    });
  } catch (err) {
    req.log.error({ err }, 'profile update failed');
    res.status(500).json({ error: 'Failed to update profile' });
  }
});

router.get('/profile', authMiddleware, async (req: AuthenticatedRequest, res) => {
  try {
    const user = await prisma.user.findUnique({
      where: { id: req.userId! },
      select: {
        id: true,
        email: true,
        name: true,
        displayName: true,
        country: true,
        timezone: true,
        language: true,
        passwordHash: true,
        googleId: true,
        githubId: true,
        emailVerifiedAt: true,
      },
    });
    if (!user) {
      res.status(404).json({ error: 'User not found' });
      return;
    }
    const { passwordHash, googleId, githubId, emailVerifiedAt, ...profile } = user;
    res.json({
      ...profile,
      ...accountView({ passwordHash, googleId, githubId, emailVerifiedAt }),
    });
  } catch (err) {
    req.log.error({ err }, 'profile fetch failed');
    res.status(500).json({ error: 'Failed to fetch profile' });
  }
});

export default router;
