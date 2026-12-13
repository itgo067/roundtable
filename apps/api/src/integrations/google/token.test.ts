import { describe, expect, it, vi } from 'vitest';
import { GoogleTokenError } from './oauth';
import { getGoogleAccessToken, type GetGoogleAccessTokenDeps } from './token';

const CAL = 'https://www.googleapis.com/auth/calendar.events';
const now = new Date('2026-11-08T12:00:00Z');

function deps(overrides: Partial<GetGoogleAccessTokenDeps> = {}): GetGoogleAccessTokenDeps {
  return {
    now,
    findConnection: vi.fn(async () => ({
      accessTokenEnc: 'enc(at)',
      refreshTokenEnc: 'enc(rt)',
      expiresAt: new Date(now.getTime() + 30 * 60_000),
      scopes: `openid ${CAL}`,
    })),
    decrypt: (s) => s.replace(/^enc\((.*)\)$/, '$1'),
    encrypt: (s) => `enc(${s})`,
    refreshAccessToken: vi.fn(async () => ({ accessToken: 'at2', expiresInSeconds: 3600 })),
    saveTokens: vi.fn(async () => undefined),
    removeConnection: vi.fn(async () => undefined),
    ...overrides,
  };
}

describe('getGoogleAccessToken', () => {
  it('returns the stored token while it is valid', async () => {
    const d = deps();
    await expect(getGoogleAccessToken({ userId: 'u1', requiredScope: CAL }, d)).resolves.toEqual({
      status: 'ok',
      accessToken: 'at',
    });
    expect(d.findConnection).toHaveBeenCalledWith('u1');
    expect(d.refreshAccessToken).not.toHaveBeenCalled();
  });

  it('asks to connect when there is no connection', async () => {
    const d = deps({ findConnection: vi.fn(async () => null) });
    await expect(getGoogleAccessToken({ userId: 'u1' }, d)).resolves.toEqual({
      status: 'needs_google',
      reason: 'not_connected',
    });
  });

  it('reports a missing scope', async () => {
    const d = deps();
    const r = await getGoogleAccessToken(
      { userId: 'u1', requiredScope: 'https://www.googleapis.com/auth/gmail.readonly' },
      d
    );
    expect(r).toEqual({ status: 'needs_google', reason: 'missing_scope' });
  });

  it('refreshes near expiry and stores the new token encrypted', async () => {
    const d = deps({
      findConnection: vi.fn(async () => ({
        accessTokenEnc: 'enc(at)',
        refreshTokenEnc: 'enc(rt)',
        expiresAt: new Date(now.getTime() + 30_000),
        scopes: CAL,
      })),
      refreshAccessToken: vi.fn(async () => ({
        accessToken: 'at2',
        expiresInSeconds: 3600,
        refreshToken: 'rt2',
      })),
    });
    await expect(getGoogleAccessToken({ userId: 'u1' }, d)).resolves.toEqual({
      status: 'ok',
      accessToken: 'at2',
    });
    expect(d.refreshAccessToken).toHaveBeenCalledWith('rt');
    expect(d.saveTokens).toHaveBeenCalledWith({
      userId: 'u1',
      accessTokenEnc: 'enc(at2)',
      refreshTokenEnc: 'enc(rt2)',
      expiresAt: new Date(now.getTime() + 3600_000),
    });
  });

  it('drops a revoked grant and asks to reconnect', async () => {
    const d = deps({
      findConnection: vi.fn(async () => ({
        accessTokenEnc: 'enc(at)',
        refreshTokenEnc: 'enc(rt)',
        expiresAt: new Date(now.getTime() - 1),
        scopes: CAL,
      })),
      refreshAccessToken: vi.fn(async () => {
        throw new GoogleTokenError('Google token refresh failed: 400 invalid_grant', 400, true);
      }),
    });
    await expect(getGoogleAccessToken({ userId: 'u1' }, d)).resolves.toEqual({
      status: 'needs_google',
      reason: 'revoked',
    });
    expect(d.removeConnection).toHaveBeenCalledWith('u1');
  });

  it('reports transient refresh failures as errors without dropping the connection', async () => {
    const d = deps({
      findConnection: vi.fn(async () => ({
        accessTokenEnc: 'enc(at)',
        refreshTokenEnc: 'enc(rt)',
        expiresAt: new Date(now.getTime() - 1),
        scopes: CAL,
      })),
      refreshAccessToken: vi.fn(async () => {
        throw new GoogleTokenError('Google token refresh failed: 503', 503, false);
      }),
    });
    const r = await getGoogleAccessToken({ userId: 'u1' }, d);
    expect(r.status).toBe('error');
    expect(d.removeConnection).not.toHaveBeenCalled();
  });
});
