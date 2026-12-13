import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Preview capability tokens. A preview is loaded by an <iframe> (and «Abrir
 * en otra pestaña»), which cannot send the app's Bearer token, so the URL
 * itself carries a short-lived signature bound to the owner, the project and
 * the version: `/imagine/p/<projectId>/v/<n>/<exp>.<sig>/<file>`. Relative
 * links inside the app keep the token in the path. The server re-reads the
 * project's owner and verifies against it, so a token minted for one user
 * never opens another user's project.
 */

/** How long a preview URL works. The UI asks for a fresh one when it reloads. */
export const PREVIEW_TTL_MS = 12 * 60 * 60 * 1000;

function key(): string {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 32) throw new Error('JWT_SECRET must be set');
  // Domain-separated from the JWT signatures.
  return createHmac('sha256', secret).update('imagine-preview:v1').digest('hex');
}

function sign(userId: string, projectId: string, n: number, exp: number): string {
  return createHmac('sha256', key())
    .update(`${userId}|${projectId}|${n}|${exp}`)
    .digest('base64url')
    .slice(0, 32);
}

export function mintPreviewToken(
  userId: string,
  projectId: string,
  n: number,
  now = Date.now()
): string {
  const exp = Math.floor((now + PREVIEW_TTL_MS) / 1000);
  return `${exp}.${sign(userId, projectId, n, exp)}`;
}

export function verifyPreviewToken(
  token: string,
  userId: string,
  projectId: string,
  n: number,
  now = Date.now()
): boolean {
  const m = /^(\d{9,11})\.([A-Za-z0-9_-]{32})$/.exec(token);
  if (!m) return false;
  const exp = Number(m[1]);
  if (exp * 1000 < now) return false;
  const want = Buffer.from(sign(userId, projectId, n, exp));
  const got = Buffer.from(m[2]!);
  return want.length === got.length && timingSafeEqual(want, got);
}

/** The API path of a version's preview (the web app prefixes `/api`). */
export function previewPath(userId: string, projectId: string, n: number, now = Date.now()) {
  return `/imagine/p/${projectId}/v/${n}/${mintPreviewToken(userId, projectId, n, now)}/`;
}
