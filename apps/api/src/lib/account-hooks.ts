import type { Request, Response } from 'express';

/**
 * Seam between the core and an OPTIONAL operator module (the hosted cloud's
 * private admin). The core never imports that module: it registers these
 * hooks when it loads, and without it every call here is a no-op (self-host,
 * desktop, the public build).
 *
 * - `blockedCached`: a fast in-memory answer on every signed-in request
 *   (e.g. an account suspended for misuse). Fails open on errors.
 * - `blockedFresh`: the authoritative answer before a session is issued
 *   (login, OAuth, refresh).
 * - `onSignup`: an account was just created (`ref` is an optional opaque
 *   attribution reference the sign-up page passed along).
 * - `onSession`: a session was issued (sign-in, OAuth, sign-up or refresh),
 *   for the operator's sign-in history.
 */

export interface AccountBlock {
  /** Stable machine code, e.g. «ACCOUNT_SUSPENDED». */
  code: string;
  /** Human message in the request's language. */
  message: string;
}

export interface AccountHooks {
  blockedCached?(userId: string, req: Request): AccountBlock | null;
  blockedFresh?(userId: string, req: Request): Promise<AccountBlock | null>;
  onSignup?(userId: string, req: Request, ref?: string): void;
  onSession?(userId: string, req: Request, method: SessionMethod): void;
}

export type SessionMethod = 'password' | 'google' | 'github' | 'register' | 'refresh';

let hooks: AccountHooks | null = null;

export function setAccountHooks(next: AccountHooks | null): void {
  hooks = next;
}

export function accountBlockCached(userId: string, req: Request): AccountBlock | null {
  try {
    return hooks?.blockedCached?.(userId, req) ?? null;
  } catch {
    return null;
  }
}

export async function accountBlockFresh(
  userId: string,
  req: Request
): Promise<AccountBlock | null> {
  try {
    return (await hooks?.blockedFresh?.(userId, req)) ?? null;
  } catch {
    return null;
  }
}

export function notifySignup(userId: string, req: Request, ref?: unknown): void {
  try {
    hooks?.onSignup?.(userId, req, typeof ref === 'string' ? ref.slice(0, 200) : undefined);
  } catch {
    /* never fails a sign-up */
  }
}

export function notifySession(userId: string, req: Request, method: SessionMethod): void {
  try {
    hooks?.onSession?.(userId, req, method);
  } catch {
    /* never fails a sign-in */
  }
}

/** 403 with the block's code and message (the web shows it as is). */
export function sendAccountBlock(res: Response, block: AccountBlock): void {
  res.status(403).json({ error: block.message, code: block.code });
}
