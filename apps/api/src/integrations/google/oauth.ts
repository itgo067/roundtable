import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { requestedScopes, type GoogleIntegrationConfig } from './config';

/**
 * Google OAuth 2.0 (authorization-code, offline) helpers for the Calendar /
 * Gmail integration. Pure functions over an injectable `fetch`, so they are
 * unit-testable without the network.
 */

const AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
const USERINFO_URL = 'https://openidconnect.googleapis.com/v1/userinfo';

/** Current OAuth state format. Bump when the payload shape changes. */
export const OAUTH_STATE_VERSION = 1;
const STATE_PURPOSE = 'google-integration';
const DEFAULT_STATE_MAX_AGE_MS = 10 * 60_000;

export function buildGoogleAuthUrl(input: {
  config: GoogleIntegrationConfig;
  state: string;
  loginHint?: string;
  /** PKCE S256 challenge (see `pkceChallenge`). */
  codeChallenge?: string;
}): string {
  const params = new URLSearchParams({
    client_id: input.config.clientId,
    redirect_uri: input.config.redirectUri,
    response_type: 'code',
    scope: requestedScopes(input.config).join(' '),
    access_type: 'offline',
    // `consent` guarantees a refresh_token even on a re-connect.
    prompt: 'consent',
    include_granted_scopes: 'true',
    state: input.state,
  });
  if (input.codeChallenge) {
    params.set('code_challenge', input.codeChallenge);
    params.set('code_challenge_method', 'S256');
  }
  if (input.loginHint) params.set('login_hint', input.loginHint);
  return `${AUTHORIZE_URL}?${params.toString()}`;
}

/**
 * Domain-separated HMAC key: the state is signed with a key derived from the
 * JWT secret, so a state can never be confused with (or forged from) any other
 * token the API signs.
 */
function stateKey(secret: string): Buffer {
  return createHmac('sha256', secret).update(`r8e:${STATE_PURPOSE}:state`).digest();
}

function sign(payload: string, secret: string): string {
  return createHmac('sha256', stateKey(secret)).update(payload).digest('base64url');
}

/** Random per-flow nonce: inside the signed state AND in the browser cookie. */
export function newOAuthNonce(): string {
  return randomBytes(24).toString('base64url');
}

/**
 * PKCE code verifier, derived server-side from the flow nonce and the secret
 * (HMAC), so it is never sent to the browser or Google until the token
 * exchange, and needs no storage: whoever only sees the state or the cookie
 * (both carry the nonce) cannot compute it.
 */
export function pkceVerifier(nonce: string, secret: string): string {
  return createHmac('sha256', stateKey(secret)).update(`pkce:${nonce}`).digest('base64url');
}

/** PKCE S256 challenge for a verifier. */
export function pkceChallenge(verifier: string): string {
  return createHash('sha256').update(verifier).digest('base64url');
}

/** Constant-time string equality (false on length mismatch). */
export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * Single-use guard for flow nonces. In-memory and per process: a state can be
 * redeemed once per API instance until it expires (10 minutes), and the map is
 * pruned on each call. With several replicas the browser-bound cookie plus the
 * short expiry still apply; Google also single-uses the authorization code.
 */
const usedNonces = new Map<string, number>();
export function consumeOAuthNonce(nonce: string, now = Date.now()): boolean {
  for (const [key, expiresAt] of usedNonces) if (expiresAt <= now) usedNonces.delete(key);
  if (usedNonces.has(nonce)) return false;
  usedNonces.set(nonce, now + DEFAULT_STATE_MAX_AGE_MS + 60_000);
  return true;
}

/**
 * Signed, versioned OAuth `state`: `<base64url(json)>.<hmac>`. It binds the
 * callback to the user who started the flow (the callback is not
 * authenticated: it is a browser redirect from Google) and expires quickly.
 * The callback only ever redirects to the configured web URL, never to a
 * caller-provided one.
 */
export function signOAuthState(
  userId: string,
  secret: string,
  opts?: { now?: number; nonce?: string }
): string {
  const payload = Buffer.from(
    JSON.stringify({
      v: OAUTH_STATE_VERSION,
      p: STATE_PURPOSE,
      uid: userId,
      iat: opts?.now ?? Date.now(),
      n: opts?.nonce ?? newOAuthNonce(),
    })
  ).toString('base64url');
  return `${payload}.${sign(payload, secret)}`;
}

export type VerifyStateResult =
  | { ok: true; userId: string; nonce: string }
  | { ok: false; reason: 'malformed' | 'bad_signature' | 'unsupported_version' | 'expired' };

export function verifyOAuthState(
  state: string,
  secret: string,
  opts?: { now?: number; maxAgeMs?: number }
): VerifyStateResult {
  const parts = state.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return { ok: false, reason: 'malformed' };
  const [payload, sig] = parts as [string, string];
  const a = Buffer.from(sig);
  const b = Buffer.from(sign(payload, secret));
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return { ok: false, reason: 'bad_signature' };
  }

  let decoded: unknown;
  try {
    decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    return { ok: false, reason: 'malformed' };
  }
  if (!decoded || typeof decoded !== 'object') return { ok: false, reason: 'malformed' };
  const value = decoded as Record<string, unknown>;
  if (value.v !== OAUTH_STATE_VERSION) return { ok: false, reason: 'unsupported_version' };
  const { uid, iat, n } = value;
  if (
    value.p !== STATE_PURPOSE ||
    typeof uid !== 'string' ||
    !uid ||
    typeof n !== 'string' ||
    !n ||
    typeof iat !== 'number' ||
    !Number.isFinite(iat)
  ) {
    return { ok: false, reason: 'malformed' };
  }
  const now = opts?.now ?? Date.now();
  const maxAge = opts?.maxAgeMs ?? DEFAULT_STATE_MAX_AGE_MS;
  if (now - iat > maxAge || iat > now + 60_000) return { ok: false, reason: 'expired' };
  return { ok: true, userId: uid, nonce: n };
}

export interface GoogleTokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
  scope?: string;
  token_type?: string;
  id_token?: string;
}

/** Error from Google's token endpoint. `revoked` = the grant is gone (re-connect). */
export class GoogleTokenError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly revoked: boolean
  ) {
    super(message);
    this.name = 'GoogleTokenError';
  }
}

async function tokenRequest(
  body: URLSearchParams,
  fetchImpl: typeof fetch,
  what: string
): Promise<GoogleTokenResponse> {
  const res = await fetchImpl(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  if (!res.ok) {
    let code = '';
    try {
      code = ((await res.json()) as { error?: string }).error ?? '';
    } catch {
      // non-JSON error body
    }
    // Never include the response body verbatim: it may echo request params.
    throw new GoogleTokenError(
      `Google ${what} failed: ${res.status}${code ? ` ${code}` : ''}`,
      res.status,
      code === 'invalid_grant'
    );
  }
  const data = (await res.json()) as GoogleTokenResponse;
  if (!data.access_token) throw new GoogleTokenError(`Google ${what}: no access_token`, 502, false);
  return data;
}

export function exchangeGoogleCode(input: {
  config: GoogleIntegrationConfig;
  code: string;
  /** PKCE verifier matching the challenge sent at authorize. */
  codeVerifier?: string;
  fetchImpl?: typeof fetch;
}): Promise<GoogleTokenResponse> {
  const body = new URLSearchParams({
    code: input.code,
    client_id: input.config.clientId,
    client_secret: input.config.clientSecret,
    redirect_uri: input.config.redirectUri,
    grant_type: 'authorization_code',
  });
  if (input.codeVerifier) body.set('code_verifier', input.codeVerifier);
  return tokenRequest(body, input.fetchImpl ?? fetch, 'token exchange');
}

export async function refreshGoogleAccessToken(input: {
  config: GoogleIntegrationConfig;
  refreshToken: string;
  fetchImpl?: typeof fetch;
}): Promise<{ accessToken: string; expiresInSeconds: number; refreshToken?: string }> {
  const data = await tokenRequest(
    new URLSearchParams({
      client_id: input.config.clientId,
      client_secret: input.config.clientSecret,
      refresh_token: input.refreshToken,
      grant_type: 'refresh_token',
    }),
    input.fetchImpl ?? fetch,
    'token refresh'
  );
  return {
    accessToken: data.access_token,
    expiresInSeconds: data.expires_in,
    refreshToken: data.refresh_token,
  };
}

/** Best-effort revoke (revoking the refresh token also kills its access tokens). */
export async function revokeGoogleToken(input: {
  token: string;
  fetchImpl?: typeof fetch;
}): Promise<boolean> {
  const fetchFn = input.fetchImpl ?? fetch;
  try {
    const res = await fetchFn(REVOKE_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: input.token }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function fetchGoogleUserEmail(input: {
  accessToken: string;
  fetchImpl?: typeof fetch;
}): Promise<string | null> {
  const fetchFn = input.fetchImpl ?? fetch;
  try {
    const res = await fetchFn(USERINFO_URL, {
      headers: { Authorization: `Bearer ${input.accessToken}` },
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { email?: string };
    return typeof data.email === 'string' ? data.email : null;
  } catch {
    return null;
  }
}
