import type { Request, Response, NextFunction } from 'express';
import { createHmac } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { ACCESS_TTL } from '../lib/refresh-token';
import { accountBlockCached, sendAccountBlock } from '../lib/account-hooks';

/**
 * Resolves the JWT signing secret at call time. There is NO insecure default:
 * a missing or short secret aborts instead of silently signing tokens with a
 * public, repo-known fallback. Read lazily (not at module load) so tests and
 * tooling can set the env var before the first sign/verify.
 */
function getJwtSecret(): string {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error('JWT_SECRET must be set and at least 32 characters');
  }
  return secret;
}

export interface AuthenticatedRequest extends Request {
  userId?: string;
  userEmail?: string;
}

export function authMiddleware(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Missing or invalid token' });
    return;
  }

  const token = header.slice(7);
  try {
    const payload = jwt.verify(token, getJwtSecret()) as {
      userId: string;
      email?: string;
    };
    req.userId = payload.userId;
    req.userEmail = payload.email;
  } catch {
    res.status(401).json({ error: 'Invalid token' });
    return;
  }
  // An account the operator suspended (hosted cloud only; no-op elsewhere).
  const block = accountBlockCached(req.userId!, req);
  if (block) {
    sendAccountBlock(res, block);
    return;
  }
  next();
}

export function signToken(userId: string, email?: string): string {
  // Short-lived access token; the refresh-token cookie flow renews it.
  return jwt.sign({ userId, ...(email ? { email } : {}) }, getJwtSecret(), {
    expiresIn: ACCESS_TTL,
  });
}

/**
 * Short-lived token for ONE purpose (e.g. «github-link»), signed with a key
 * derived from JWT_SECRET and the scope, so it can never pass as an access
 * token in authMiddleware (different key) nor be reused for another scope.
 */
function scopedKey(scope: string): Buffer {
  return createHmac('sha256', getJwtSecret()).update(`scope:${scope}`).digest();
}

export function signScopedToken(userId: string, scope: string, expiresInSec: number): string {
  return jwt.sign({ userId, scope }, scopedKey(scope), { expiresIn: expiresInSec });
}

/** The userId inside a valid, unexpired token of this scope, or null. */
export function verifyScopedToken(token: unknown, scope: string): string | null {
  if (typeof token !== 'string' || token.length === 0) return null;
  try {
    const payload = jwt.verify(token, scopedKey(scope)) as { userId?: unknown; scope?: unknown };
    return payload.scope === scope && typeof payload.userId === 'string' ? payload.userId : null;
  } catch {
    return null;
  }
}
