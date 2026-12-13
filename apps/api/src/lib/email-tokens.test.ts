import { describe, it, expect, beforeEach } from 'vitest';
import {
  EMAIL_TOKEN_TTL_MS,
  SEND_MAX_PER_HOUR,
  checkSendAllowance,
  consumeEmailToken,
  hashEmailToken,
  issueEmailToken,
  looksLikeEmailToken,
  retireEmailTokens,
} from './email-tokens';

interface Row {
  id: string;
  userId: string;
  purpose: string;
  tokenHash: string;
  email: string;
  expiresAt: Date;
  usedAt: Date | null;
  createdAt: Date;
}

/** In-memory stand-in for prisma.emailToken with the semantics the module relies on. */
function fakeDb(clock: () => Date) {
  const rows: Row[] = [];
  let n = 0;
  const matches = (r: Row, where: Record<string, unknown>) =>
    Object.entries(where).every(([k, v]) => {
      if (k === 'createdAt') return r.createdAt.getTime() > (v as { gt: Date }).gt.getTime();
      return (r as unknown as Record<string, unknown>)[k] === v;
    });
  const emailToken = {
    create: async ({ data }: { data: Omit<Row, 'id' | 'usedAt' | 'createdAt'> }) => {
      const row: Row = { ...data, id: `t${++n}`, usedAt: null, createdAt: clock() };
      rows.push(row);
      return row;
    },
    findUnique: async ({ where }: { where: { tokenHash: string } }) =>
      rows.find((r) => r.tokenHash === where.tokenHash) ?? null,
    findMany: async ({ where, take }: { where: Record<string, unknown>; take: number }) =>
      rows
        .filter((r) => matches(r, where))
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        .slice(0, take),
    updateMany: async ({
      where,
      data,
    }: {
      where: Record<string, unknown>;
      data: { usedAt: Date };
    }) => {
      const hit = rows.filter((r) => matches(r, where));
      hit.forEach((r) => (r.usedAt = data.usedAt));
      return { count: hit.length };
    },
  };
  return { rows, db: { emailToken } as never };
}

describe('email tokens', () => {
  let now: Date;
  let store: ReturnType<typeof fakeDb>;

  beforeEach(() => {
    now = new Date('2026-11-11T12:00:00Z');
    store = fakeDb(() => now);
  });

  it('stores only the sha256 of the token, never the raw value', async () => {
    const { raw } = await issueEmailToken(store.db, {
      userId: 'u1',
      email: 'a@b.co',
      purpose: 'verify',
      now,
    });
    expect(looksLikeEmailToken(raw)).toBe(true);
    expect(store.rows[0]!.tokenHash).toBe(hashEmailToken(raw));
    expect(store.rows[0]!.tokenHash).not.toContain(raw);
    expect(JSON.stringify(store.rows)).not.toContain(raw);
  });

  it('verify lasts 24 h and reset 1 h', async () => {
    const v = await issueEmailToken(store.db, {
      userId: 'u1',
      email: 'a@b.co',
      purpose: 'verify',
      now,
    });
    const r = await issueEmailToken(store.db, {
      userId: 'u1',
      email: 'a@b.co',
      purpose: 'reset',
      now,
    });
    expect(v.expiresAt.getTime() - now.getTime()).toBe(24 * 60 * 60 * 1000);
    expect(r.expiresAt.getTime() - now.getTime()).toBe(60 * 60 * 1000);
  });

  it('works once: the second use is «used»', async () => {
    const { raw } = await issueEmailToken(store.db, {
      userId: 'u1',
      email: 'a@b.co',
      purpose: 'reset',
      now,
    });
    expect(await consumeEmailToken(store.db, raw, 'reset', now)).toEqual({
      ok: true,
      userId: 'u1',
      email: 'a@b.co',
    });
    expect(await consumeEmailToken(store.db, raw, 'reset', now)).toEqual({
      ok: false,
      reason: 'used',
    });
  });

  it('expires at its TTL', async () => {
    const { raw } = await issueEmailToken(store.db, {
      userId: 'u1',
      email: 'a@b.co',
      purpose: 'reset',
      now,
    });
    const later = new Date(now.getTime() + EMAIL_TOKEN_TTL_MS.reset);
    expect(await consumeEmailToken(store.db, raw, 'reset', later)).toEqual({
      ok: false,
      reason: 'expired',
    });
    // Still usable a moment before the deadline.
    const before = new Date(now.getTime() + EMAIL_TOKEN_TTL_MS.reset - 1000);
    expect((await consumeEmailToken(store.db, raw, 'reset', before)).ok).toBe(true);
  });

  it('a token of one purpose never works for the other', async () => {
    const { raw } = await issueEmailToken(store.db, {
      userId: 'u1',
      email: 'a@b.co',
      purpose: 'verify',
      now,
    });
    expect(await consumeEmailToken(store.db, raw, 'reset', now)).toEqual({
      ok: false,
      reason: 'invalid',
    });
  });

  it('rejects unknown and malformed tokens without a lookup hit', async () => {
    expect(await consumeEmailToken(store.db, 'x'.repeat(43), 'verify', now)).toEqual({
      ok: false,
      reason: 'invalid',
    });
    expect(await consumeEmailToken(store.db, 'short', 'verify', now)).toEqual({
      ok: false,
      reason: 'invalid',
    });
    expect(await consumeEmailToken(store.db, undefined, 'verify', now)).toEqual({
      ok: false,
      reason: 'invalid',
    });
  });

  it('loses the race when another request claimed it first (conditional update)', async () => {
    const { raw } = await issueEmailToken(store.db, {
      userId: 'u1',
      email: 'a@b.co',
      purpose: 'reset',
      now,
    });
    const db = store.db as unknown as {
      emailToken: { updateMany: () => Promise<{ count: number }> };
    };
    db.emailToken.updateMany = async () => ({ count: 0 });
    expect(await consumeEmailToken(store.db, raw, 'reset', now)).toEqual({
      ok: false,
      reason: 'used',
    });
  });

  it('retireEmailTokens closes every open token of that purpose', async () => {
    const a = await issueEmailToken(store.db, {
      userId: 'u1',
      email: 'a@b.co',
      purpose: 'reset',
      now,
    });
    const b = await issueEmailToken(store.db, {
      userId: 'u1',
      email: 'a@b.co',
      purpose: 'reset',
      now,
    });
    await retireEmailTokens(store.db, 'u1', 'reset', now);
    expect((await consumeEmailToken(store.db, a.raw, 'reset', now)).ok).toBe(false);
    expect((await consumeEmailToken(store.db, b.raw, 'reset', now)).ok).toBe(false);
  });

  describe('send throttle', () => {
    it('allows the first mail, then waits 60 s', async () => {
      expect(await checkSendAllowance(store.db, 'u1', 'verify', now)).toEqual({ ok: true });
      await issueEmailToken(store.db, { userId: 'u1', email: 'a@b.co', purpose: 'verify', now });
      const soon = new Date(now.getTime() + 20_000);
      expect(await checkSendAllowance(store.db, 'u1', 'verify', soon)).toEqual({
        ok: false,
        retryAfterSec: 40,
      });
      const later = new Date(now.getTime() + 61_000);
      expect(await checkSendAllowance(store.db, 'u1', 'verify', later)).toEqual({ ok: true });
      // Other purposes and other accounts are independent.
      expect(await checkSendAllowance(store.db, 'u1', 'reset', soon)).toEqual({ ok: true });
      expect(await checkSendAllowance(store.db, 'u2', 'verify', soon)).toEqual({ ok: true });
    });

    it('caps at 5 mails per hour', async () => {
      const start = now.getTime();
      for (let i = 0; i < SEND_MAX_PER_HOUR; i++) {
        now = new Date(start + i * 2 * 60_000);
        await issueEmailToken(store.db, { userId: 'u1', email: 'a@b.co', purpose: 'reset', now });
      }
      const check = new Date(start + 20 * 60_000);
      const res = await checkSendAllowance(store.db, 'u1', 'reset', check);
      expect(res.ok).toBe(false);
      // Frees up when the oldest of the five leaves the hour window.
      expect(res.ok === false && res.retryAfterSec).toBe(40 * 60);
      expect(
        await checkSendAllowance(store.db, 'u1', 'reset', new Date(start + 61 * 60_000))
      ).toEqual({ ok: true });
    });
  });
});
