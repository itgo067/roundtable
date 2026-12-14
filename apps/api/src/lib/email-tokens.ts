import { createHash, randomBytes } from 'node:crypto';
import type { PrismaClient } from '@chat/db';

/**
 * Single-use tokens sent by email (docs/email.md).
 *
 *  - The token is 32 random bytes (base64url). Only its sha256 is stored, so
 *    a database leak cannot be replayed as links.
 *  - «verify» lasts 24 h, «reset» 1 h. Using a token marks it used with a
 *    conditional update (`usedAt IS NULL`), so two concurrent clicks cannot
 *    both succeed.
 *  - The row keeps the address the token was issued for; the caller checks it
 *    still matches the account, so a token cannot verify a different email.
 *  - Sending is throttled per account: one mail per purpose every 60 s and at
 *    most 5 per hour (on top of the per-IP limiter in index.ts).
 */
export type EmailTokenPurpose = 'verify' | 'reset';

export const EMAIL_TOKEN_TTL_MS: Record<EmailTokenPurpose, number> = {
  verify: 24 * 60 * 60 * 1000,
  reset: 60 * 60 * 1000,
};

export const SEND_COOLDOWN_MS = 60 * 1000;
export const SEND_MAX_PER_HOUR = 5;
const HOUR_MS = 60 * 60 * 1000;

type Db = Pick<PrismaClient, 'emailToken'>;

/** sha256 hex of a raw token: the only form persisted. */
export function hashEmailToken(raw: string): string {
  return createHash('sha256').update(raw).digest('hex');
}

/** A fresh random token and its hash. */
export function generateEmailToken(): { raw: string; hash: string } {
  const raw = randomBytes(32).toString('base64url');
  return { raw, hash: hashEmailToken(raw) };
}

/** Shape check before touching the database (base64url, 43 chars for 32 bytes). */
export function looksLikeEmailToken(raw: unknown): raw is string {
  return typeof raw === 'string' && /^[A-Za-z0-9_-]{43}$/.test(raw);
}

export type SendAllowance = { ok: true } | { ok: false; retryAfterSec: number };

/** Whether another «purpose» mail may go to this account now. */
export async function checkSendAllowance(
  db: Db,
  userId: string,
  purpose: EmailTokenPurpose,
  now: Date = new Date()
): Promise<SendAllowance> {
  const recent = await db.emailToken.findMany({
    where: { userId, purpose, createdAt: { gt: new Date(now.getTime() - HOUR_MS) } },
    select: { createdAt: true },
    orderBy: { createdAt: 'desc' },
    take: SEND_MAX_PER_HOUR,
  });
  const last = recent[0]?.createdAt;
  if (last && now.getTime() - last.getTime() < SEND_COOLDOWN_MS) {
    return {
      ok: false,
      retryAfterSec: Math.ceil((SEND_COOLDOWN_MS - (now.getTime() - last.getTime())) / 1000),
    };
  }
  if (recent.length >= SEND_MAX_PER_HOUR) {
    const oldest = recent[recent.length - 1]!.createdAt;
    return {
      ok: false,
      retryAfterSec: Math.max(1, Math.ceil((oldest.getTime() + HOUR_MS - now.getTime()) / 1000)),
    };
  }
  return { ok: true };
}

/** Creates a token row and returns the RAW token (for the link only). */
export async function issueEmailToken(
  db: Db,
  params: { userId: string; email: string; purpose: EmailTokenPurpose; now?: Date }
): Promise<{ raw: string; expiresAt: Date }> {
  const now = params.now ?? new Date();
  const { raw, hash } = generateEmailToken();
  const expiresAt = new Date(now.getTime() + EMAIL_TOKEN_TTL_MS[params.purpose]);
  await db.emailToken.create({
    data: {
      userId: params.userId,
      purpose: params.purpose,
      tokenHash: hash,
      email: params.email,
      expiresAt,
    },
  });
  return { raw, expiresAt };
}

export type ConsumeResult =
  | { ok: true; userId: string; email: string }
  | { ok: false; reason: 'invalid' | 'expired' | 'used' };

/**
 * Uses a token once. `invalid` covers unknown tokens and tokens of another
 * purpose (a reset link never verifies, and the reverse).
 */
export async function consumeEmailToken(
  db: Db,
  raw: unknown,
  purpose: EmailTokenPurpose,
  now: Date = new Date()
): Promise<ConsumeResult> {
  if (!looksLikeEmailToken(raw)) return { ok: false, reason: 'invalid' };
  const row = await db.emailToken.findUnique({ where: { tokenHash: hashEmailToken(raw) } });
  if (!row || row.purpose !== purpose) return { ok: false, reason: 'invalid' };
  if (row.usedAt) return { ok: false, reason: 'used' };
  if (row.expiresAt.getTime() <= now.getTime()) return { ok: false, reason: 'expired' };
  const claimed = await db.emailToken.updateMany({
    where: { id: row.id, usedAt: null },
    data: { usedAt: now },
  });
  if (claimed.count !== 1) return { ok: false, reason: 'used' };
  return { ok: true, userId: row.userId, email: row.email };
}

/** Marks every still-open token of this purpose as used (e.g. after a reset). */
export async function retireEmailTokens(
  db: Db,
  userId: string,
  purpose: EmailTokenPurpose,
  now: Date = new Date()
): Promise<void> {
  await db.emailToken.updateMany({
    where: { userId, purpose, usedAt: null },
    data: { usedAt: now },
  });
}
