import { OAuth2Client } from 'google-auth-library';

/** What a verified Google sign-in proves about the person. */
export interface GoogleIdentity {
  sub: string;
  email: string;
  email_verified: true;
  name?: string;
}

const client = new OAuth2Client();

/**
 * Verifies a Google sign-in for THIS app, from either:
 * - `credential`: a GIS ID token (audience = our client id), or
 * - `accessToken`: from the app's own «Continuar con Google» button (OAuth
 *   implicit popup). Its tokeninfo must name our client id as audience, so a
 *   token minted for another app can never sign in here (token substitution).
 * Returns null unless the Google account's email is verified.
 */
export async function verifyGoogleIdentity(
  input: { credential?: string; accessToken?: string },
  clientId: string,
  fetchImpl: typeof fetch = fetch
): Promise<GoogleIdentity | null> {
  try {
    if (input.credential) {
      const ticket = await client.verifyIdToken({ idToken: input.credential, audience: clientId });
      const p = ticket.getPayload();
      if (!p?.sub || !p.email || p.email_verified !== true) return null;
      return { sub: p.sub, email: p.email, email_verified: true, name: p.name ?? undefined };
    }
    if (input.accessToken) {
      const info = await client.getTokenInfo(input.accessToken);
      const aud = (info as { aud?: string; azp?: string }).aud;
      if (aud !== clientId) return null;
      // Google's tokeninfo endpoint answers email_verified as the STRING "true"
      // (the ID token carries a boolean); accept both, nothing else.
      const verified = (info as { email_verified?: unknown }).email_verified;
      if (!info.sub || !info.email || (verified !== true && verified !== 'true')) return null;
      let name: string | undefined;
      try {
        const res = await fetchImpl('https://openidconnect.googleapis.com/v1/userinfo', {
          headers: { Authorization: `Bearer ${input.accessToken}` },
          signal: AbortSignal.timeout(5000),
        });
        if (res.ok) {
          const u = (await res.json()) as { sub?: string; name?: string };
          if (u.sub === info.sub && typeof u.name === 'string') name = u.name;
        }
      } catch {
        // The name is optional.
      }
      return { sub: info.sub, email: info.email, email_verified: true, name };
    }
  } catch {
    return null;
  }
  return null;
}
