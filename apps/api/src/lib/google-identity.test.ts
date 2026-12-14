import { describe, it, expect, vi, afterEach } from 'vitest';
import { OAuth2Client } from 'google-auth-library';
import { verifyGoogleIdentity } from './google-identity';

afterEach(() => {
  vi.restoreAllMocks();
});

const okUserinfo = (async () =>
  ({ ok: true, json: async () => ({ sub: 'g1', name: 'Ana' }) }) as Response) as typeof fetch;

describe('verifyGoogleIdentity (own «Continuar con Google» button)', () => {
  it('accepts an access token issued to THIS app with a verified email', async () => {
    vi.spyOn(OAuth2Client.prototype, 'getTokenInfo').mockResolvedValue({
      aud: 'our-client',
      sub: 'g1',
      email: 'ana@example.com',
      email_verified: true,
    } as never);
    const id = await verifyGoogleIdentity({ accessToken: 't' }, 'our-client', okUserinfo);
    expect(id).toEqual({ sub: 'g1', email: 'ana@example.com', email_verified: true, name: 'Ana' });
  });

  it('accepts Google tokeninfo as it really answers: email_verified is the STRING "true"', async () => {
    vi.spyOn(OAuth2Client.prototype, 'getTokenInfo').mockResolvedValue({
      aud: 'our-client',
      sub: 'g1',
      email: 'ana@example.com',
      email_verified: 'true',
    } as never);
    const id = await verifyGoogleIdentity({ accessToken: 't' }, 'our-client', okUserinfo);
    expect(id).toEqual({ sub: 'g1', email: 'ana@example.com', email_verified: true, name: 'Ana' });
  });

  it('refuses a token minted for another app (token substitution)', async () => {
    vi.spyOn(OAuth2Client.prototype, 'getTokenInfo').mockResolvedValue({
      aud: 'someone-else',
      sub: 'g1',
      email: 'ana@example.com',
      email_verified: true,
    } as never);
    expect(await verifyGoogleIdentity({ accessToken: 't' }, 'our-client', okUserinfo)).toBeNull();
  });

  it('refuses an unverified email and an invalid token', async () => {
    const spy = vi.spyOn(OAuth2Client.prototype, 'getTokenInfo');
    spy.mockResolvedValueOnce({
      aud: 'our-client',
      sub: 'g1',
      email: 'ana@example.com',
      email_verified: false,
    } as never);
    expect(await verifyGoogleIdentity({ accessToken: 't' }, 'our-client', okUserinfo)).toBeNull();
    spy.mockResolvedValueOnce({
      aud: 'our-client',
      sub: 'g1',
      email: 'ana@example.com',
      email_verified: 'false',
    } as never);
    expect(await verifyGoogleIdentity({ accessToken: 't' }, 'our-client', okUserinfo)).toBeNull();
    spy.mockRejectedValueOnce(new Error('invalid_token'));
    expect(await verifyGoogleIdentity({ accessToken: 't' }, 'our-client', okUserinfo)).toBeNull();
  });

  it('nothing to verify → null', async () => {
    expect(await verifyGoogleIdentity({}, 'our-client')).toBeNull();
  });
});
