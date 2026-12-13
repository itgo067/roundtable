import { describe, expect, it, vi } from 'vitest';
import { getGoogleIntegrationConfig, grantedCapabilities, requestedScopes } from './config';
import {
  buildGoogleAuthUrl,
  consumeOAuthNonce,
  pkceChallenge,
  pkceVerifier,
  safeEqual,
  exchangeGoogleCode,
  GoogleTokenError,
  refreshGoogleAccessToken,
  signOAuthState,
  verifyOAuthState,
} from './oauth';

const SECRET = 'test-jwt-secret-at-least-32-chars-long';
const config = {
  clientId: 'cid.apps.googleusercontent.com',
  clientSecret: 'shh',
  redirectUri: 'https://r8e.test/api/integrations/google/callback',
  webUrl: 'https://r8e.test',
  gmailEnabled: false,
};

describe('google integration config', () => {
  const base = { GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'secret' };

  it('is disabled unless GOOGLE_INTEGRATION_ENABLED is set', () => {
    expect(getGoogleIntegrationConfig({ ...base })).toBeNull();
    expect(getGoogleIntegrationConfig({ ...base, GOOGLE_INTEGRATION_ENABLED: 'false' })).toBeNull();
  });

  it('requires the client secret (login only needs the id)', () => {
    expect(
      getGoogleIntegrationConfig({ GOOGLE_CLIENT_ID: 'cid', GOOGLE_INTEGRATION_ENABLED: 'true' })
    ).toBeNull();
  });

  it('derives the redirect URI from the first WEB_URL and keeps Gmail off by default', () => {
    const c = getGoogleIntegrationConfig({
      ...base,
      GOOGLE_INTEGRATION_ENABLED: 'true',
      WEB_URL: 'https://cloud.r8e.org/, http://localhost:3000',
    });
    expect(c).toMatchObject({
      redirectUri: 'https://cloud.r8e.org/api/integrations/google/callback',
      webUrl: 'https://cloud.r8e.org',
      gmailEnabled: false,
    });
    expect(
      getGoogleIntegrationConfig({
        ...base,
        GOOGLE_INTEGRATION_ENABLED: 'true',
        GOOGLE_GMAIL_ENABLED: 'true',
        GOOGLE_INTEGRATION_REDIRECT_URI: 'https://x.test/cb',
      })
    ).toMatchObject({ gmailEnabled: true, redirectUri: 'https://x.test/cb' });
  });

  it('requests the Gmail scope only when Gmail is enabled', () => {
    expect(requestedScopes({ gmailEnabled: false }).join(' ')).not.toContain('gmail');
    expect(requestedScopes({ gmailEnabled: true })).toContain(
      'https://www.googleapis.com/auth/gmail.readonly'
    );
  });

  it('maps granted scopes to capabilities', () => {
    expect(
      grantedCapabilities('openid https://www.googleapis.com/auth/calendar.events email')
    ).toEqual({ calendar: true, gmail: false });
    expect(grantedCapabilities(null)).toEqual({ calendar: false, gmail: false });
  });
});

describe('OAuth state', () => {
  it('round-trips the user id', () => {
    const state = signOAuthState('user-1', SECRET);
    expect(verifyOAuthState(state, SECRET)).toEqual({
      ok: true,
      userId: 'user-1',
      nonce: expect.any(String),
    });
  });

  it('rejects a tampered payload, a wrong secret and garbage', () => {
    const state = signOAuthState('user-1', SECRET);
    const [payload, sig] = state.split('.');
    const forged = Buffer.from(
      JSON.stringify({ ...JSON.parse(Buffer.from(payload!, 'base64url').toString()), uid: 'evil' })
    ).toString('base64url');
    expect(verifyOAuthState(`${forged}.${sig}`, SECRET)).toEqual({
      ok: false,
      reason: 'bad_signature',
    });
    expect(verifyOAuthState(state, `${SECRET}-other`)).toMatchObject({ ok: false });
    expect(verifyOAuthState('nope', SECRET)).toEqual({ ok: false, reason: 'malformed' });
  });

  it('expires after 10 minutes', () => {
    const now = Date.now();
    const state = signOAuthState('user-1', SECRET, { now });
    expect(verifyOAuthState(state, SECRET, { now: now + 9 * 60_000 }).ok).toBe(true);
    expect(verifyOAuthState(state, SECRET, { now: now + 11 * 60_000 })).toEqual({
      ok: false,
      reason: 'expired',
    });
  });

  it('is unique per call (nonce)', () => {
    expect(signOAuthState('u', SECRET, { now: 1 })).not.toBe(
      signOAuthState('u', SECRET, { now: 1 })
    );
  });
});

describe('OAuth flow binding', () => {
  it('carries the supplied nonce and derives a stable PKCE pair from it', () => {
    const state = signOAuthState('u', SECRET, { nonce: 'n-1' });
    expect(verifyOAuthState(state, SECRET)).toMatchObject({ nonce: 'n-1' });
    const verifier = pkceVerifier('n-1', SECRET);
    expect(verifier).toBe(pkceVerifier('n-1', SECRET));
    expect(verifier).not.toBe(pkceVerifier('n-2', SECRET));
    expect(verifier.length).toBeGreaterThanOrEqual(43);
    expect(pkceChallenge(verifier)).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it('consumes a nonce once and forgets it after the expiry', () => {
    const now = 1_000_000;
    expect(consumeOAuthNonce('x', now)).toBe(true);
    expect(consumeOAuthNonce('x', now + 1)).toBe(false);
    expect(consumeOAuthNonce('x', now + 12 * 60_000)).toBe(true);
  });

  it('compares in constant time and rejects length mismatches', () => {
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abd')).toBe(false);
    expect(safeEqual('abc', 'abcd')).toBe(false);
  });
});

describe('OAuth endpoints', () => {
  it('builds an offline consent URL with the state', () => {
    const url = new URL(buildGoogleAuthUrl({ config, state: 'abc', loginHint: 'a@b.c' }));
    expect(url.origin).toBe('https://accounts.google.com');
    expect(url.searchParams.get('access_type')).toBe('offline');
    expect(url.searchParams.get('prompt')).toBe('consent');
    expect(url.searchParams.get('state')).toBe('abc');
    expect(url.searchParams.get('login_hint')).toBe('a@b.c');
    expect(url.searchParams.get('scope')).toContain('calendar.events');
  });

  it('exchanges a code', async () => {
    const fetchImpl = vi.fn(async () =>
      Response.json({ access_token: 'at', refresh_token: 'rt', expires_in: 3600 })
    );
    const tokens = await exchangeGoogleCode({ config, code: 'c', fetchImpl: fetchImpl as never });
    expect(tokens.refresh_token).toBe('rt');
    const body = (fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1]
      .body as URLSearchParams;
    expect(body.get('grant_type')).toBe('authorization_code');
  });

  it('flags invalid_grant on refresh as revoked', async () => {
    const fetchImpl = vi.fn(async () => Response.json({ error: 'invalid_grant' }, { status: 400 }));
    const err = await refreshGoogleAccessToken({
      config,
      refreshToken: 'rt',
      fetchImpl: fetchImpl as never,
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GoogleTokenError);
    expect((err as GoogleTokenError).revoked).toBe(true);
    expect((err as Error).message).not.toContain('rt');
  });
});
