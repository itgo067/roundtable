import { decrypt as defaultDecrypt, encrypt as defaultEncrypt } from '@chat/crypto';
import type { PrismaClient } from '@chat/db';
import { getGoogleIntegrationConfig } from './config';
import { GoogleTokenError, refreshGoogleAccessToken } from './oauth';

export interface GoogleTokenRow {
  accessTokenEnc: string;
  refreshTokenEnc: string;
  expiresAt: Date;
  scopes: string;
}

/**
 * - `needs_google`: the user has not connected Google (or the grant was
 *   revoked / lacks the scope): the tool tells the model to send the user to
 *   Ajustes > Conectores (Settings > Connectors).
 * - `error`: transient failure (network, Google 5xx).
 */
export type GoogleAccessTokenResult =
  | { status: 'ok'; accessToken: string }
  | { status: 'needs_google'; reason: 'not_connected' | 'revoked' | 'missing_scope' }
  | { status: 'error'; message: string };

export interface GetGoogleAccessTokenDeps {
  now?: Date;
  /** Refresh this many ms before expiry (default 60 s). */
  refreshSkewMs?: number;
  findConnection: (userId: string) => Promise<GoogleTokenRow | null>;
  decrypt: (enc: string) => string;
  encrypt: (plain: string) => string;
  refreshAccessToken: (refreshToken: string) => Promise<{
    accessToken: string;
    expiresInSeconds: number;
    refreshToken?: string;
  }>;
  saveTokens: (input: {
    userId: string;
    accessTokenEnc: string;
    refreshTokenEnc: string;
    expiresAt: Date;
  }) => Promise<void>;
  /** Called when Google says the grant is gone, to drop the dead connection. */
  removeConnection?: (userId: string) => Promise<void>;
}

/**
 * Returns a usable access token for the user's Google connection, refreshing
 * (and re-encrypting) it when it is about to expire. `requiredScope`, when
 * given, must be among the scopes Google actually granted.
 */
export async function getGoogleAccessToken(
  input: { userId: string; requiredScope?: string },
  deps: GetGoogleAccessTokenDeps
): Promise<GoogleAccessTokenResult> {
  const row = await deps.findConnection(input.userId);
  if (!row) return { status: 'needs_google', reason: 'not_connected' };
  if (input.requiredScope && !row.scopes.split(/\s+/).includes(input.requiredScope)) {
    return { status: 'needs_google', reason: 'missing_scope' };
  }

  const now = deps.now ?? new Date();
  const skew = deps.refreshSkewMs ?? 60_000;
  try {
    if (row.expiresAt.getTime() - skew > now.getTime()) {
      return { status: 'ok', accessToken: deps.decrypt(row.accessTokenEnc) };
    }
    const refreshed = await deps.refreshAccessToken(deps.decrypt(row.refreshTokenEnc));
    await deps.saveTokens({
      userId: input.userId,
      accessTokenEnc: deps.encrypt(refreshed.accessToken),
      // Google may rotate the refresh token; keep the old one otherwise.
      refreshTokenEnc: refreshed.refreshToken
        ? deps.encrypt(refreshed.refreshToken)
        : row.refreshTokenEnc,
      expiresAt: new Date(now.getTime() + refreshed.expiresInSeconds * 1000),
    });
    return { status: 'ok', accessToken: refreshed.accessToken };
  } catch (err) {
    if (err instanceof GoogleTokenError && err.revoked) {
      await deps.removeConnection?.(input.userId).catch(() => undefined);
      return { status: 'needs_google', reason: 'revoked' };
    }
    return { status: 'error', message: err instanceof Error ? err.message : String(err) };
  }
}

/** Production wiring: Prisma (scoped to the user) + @chat/crypto. */
export function resolveGoogleAccessToken(
  prisma: PrismaClient,
  userId: string,
  requiredScope?: string
): Promise<GoogleAccessTokenResult> {
  const config = getGoogleIntegrationConfig();
  return getGoogleAccessToken(
    { userId, requiredScope },
    {
      findConnection: (uid) =>
        prisma.googleConnection.findUnique({
          where: { userId: uid },
          select: { accessTokenEnc: true, refreshTokenEnc: true, expiresAt: true, scopes: true },
        }),
      decrypt: defaultDecrypt,
      encrypt: defaultEncrypt,
      refreshAccessToken: (refreshToken) => {
        if (!config) throw new Error('Google integration is not configured');
        return refreshGoogleAccessToken({ config, refreshToken });
      },
      saveTokens: async ({ userId: uid, ...data }) => {
        await prisma.googleConnection.update({ where: { userId: uid }, data });
      },
      removeConnection: async (uid) => {
        await prisma.googleConnection.deleteMany({ where: { userId: uid } });
      },
    }
  );
}
