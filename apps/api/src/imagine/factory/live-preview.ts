import { createHmac, timingSafeEqual } from 'node:crypto';
import { Router, type NextFunction, type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { authMiddleware, type AuthenticatedRequest } from '../../middleware/auth';
import { validateBody } from '../../middleware/validate';
import { ComputerServiceError } from '../../lib/computer/client';
import { computerClient } from '../../lib/computer/provider';
import { computerResourcesFor } from '../../lib/computer/service';
import { PREVIEW_MAX_BYTES, readCapped } from '../../routes/computer';
import { CDN_HOSTS, FONT_HOSTS, FONT_STYLE_HOSTS } from '../workspace';
import { isImagineFactoryEnabled } from './config';
import { isValidSlug, pathEscapes } from './runtime/paths';

/**
 * Live preview of a factory project (docs/imagine.md, «Fábrica: runtime»):
 * the app the team is building, frontend AND backend, running in the user's
 * computer, shown in the Mesa's <iframe>.
 *
 *   POST /imagine/factory/live { slug, port }   (Bearer) → { path, expiresAt }
 *   ALL  /imagine/live/<token>/<path>           the app's server on that port
 *
 * - An <iframe> cannot send the Bearer token, so the URL carries a capability:
 *   `<exp>.<port>.<slug>.<user>.<sig>`, HMAC (JWT_SECRET, domain-separated),
 *   bound to the user, the project and the port, valid LIVE_TTL_MS. It is
 *   minted only for the caller's own user id, and the proxy only ever calls
 *   `ComputerClient.preview(<that user>, <that port>)`: there is no way to
 *   name another user's computer or another port.
 * - Same sandbox as the Imagine preview: CSP `sandbox` WITHOUT
 *   `allow-same-origin` (opaque origin: no cookies, storage or API calls as
 *   the user), no Set-Cookie or other upstream headers except an allowlist,
 *   no frames, objects or <base> elsewhere. `connect-src 'self'` lets the
 *   frontend call ITS backend through the same proxy (relative URLs), with
 *   `Access-Control-Allow-Origin: *` for the opaque origin (never
 *   credentials).
 * - Methods GET / HEAD / POST / PUT / PATCH / DELETE (+ OPTIONS preflight),
 *   request bodies up to 1 MB, answers up to PREVIEW_MAX_BYTES. WebSockets
 *   (dev-server hot reload) are not relayed.
 * - The app is served under a path prefix: it must use RELATIVE URLs (e.g.
 *   Vite `base: './'`, `fetch('api/items')`). Root-absolute redirects are
 *   rewritten to stay under the prefix.
 */

/** How long a live preview URL works. The UI asks for a fresh one when it reloads. */
export const LIVE_TTL_MS = 60 * 60 * 1000;
/** Largest request body relayed to the app. */
export const LIVE_MAX_BODY = 1024 * 1024;

const METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']);

/** Upstream response headers that pass (anything else could act on the API origin). */
const PASS = new Set([
  'content-type',
  'content-language',
  'etag',
  'last-modified',
  'vary',
  'cache-control',
]);

function key(): string {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 32) throw new Error('JWT_SECRET must be set');
  return createHmac('sha256', secret).update('imagine-live:v1').digest('hex');
}

function sign(userId: string, slug: string, port: number, exp: number): string {
  return createHmac('sha256', key())
    .update(`${userId}|${slug}|${port}|${exp}`)
    .digest('base64url')
    .slice(0, 32);
}

export function mintLiveToken(userId: string, slug: string, port: number, now = Date.now()) {
  const exp = Math.floor((now + LIVE_TTL_MS) / 1000);
  const user = Buffer.from(userId, 'utf8').toString('base64url');
  return { token: `${exp}.${port}.${slug}.${user}.${sign(userId, slug, port, exp)}`, exp };
}

export function verifyLiveToken(
  token: string,
  now = Date.now()
): { userId: string; slug: string; port: number } | null {
  const m =
    /^(\d{9,11})\.(\d{4,5})\.([a-z0-9][a-z0-9-]{0,62})\.([A-Za-z0-9_-]{1,200})\.([A-Za-z0-9_-]{32})$/.exec(
      token
    );
  if (!m) return null;
  const exp = Number(m[1]);
  const port = Number(m[2]);
  if (exp * 1000 < now || port < 1024 || port > 65535) return null;
  const userId = Buffer.from(m[4]!, 'base64url').toString('utf8');
  const want = Buffer.from(sign(userId, m[3]!, port, exp));
  const got = Buffer.from(m[5]!);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  return { userId, slug: m[3]!, port };
}

/** The API path of a live preview (the web app prefixes `/api`). */
export function livePath(token: string): string {
  return `/imagine/live/${token}/`;
}

export function liveCsp(): string {
  const cdn = CDN_HOSTS.join(' ');
  return [
    'sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads',
    "default-src 'self'",
    `script-src 'self' 'unsafe-inline' 'unsafe-eval' ${cdn}`,
    `style-src 'self' 'unsafe-inline' ${cdn} ${FONT_STYLE_HOSTS.join(' ')}`,
    `font-src 'self' data: ${cdn} ${FONT_HOSTS.join(' ')}`,
    "img-src 'self' data: blob: https:",
    "media-src 'self' data: blob:",
    `connect-src 'self' ${cdn}`,
    'worker-src blob:',
    "manifest-src 'self'",
    "frame-src 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'self'",
  ].join('; ');
}

function setLiveHeaders(res: Response): void {
  res.setHeader('Content-Security-Policy', liveCsp());
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  res.setHeader(
    'Permissions-Policy',
    'camera=(), microphone=(), geolocation=(), payment=(), usb=(), clipboard-read=()'
  );
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
}

function plain(res: Response, status: number, text: string): void {
  res.status(status);
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store');
  res.end(text);
}

/**
 * A redirect of the app, kept under the live prefix: «/login» seen from
 * «/a/b» becomes «../login»; «http://localhost:5173/x» is treated as «/x».
 * Other absolute URLs (an external site) pass as they are.
 */
export function rewriteLocation(rest: string, location: string): string {
  let target = location;
  const local = /^https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0)(?::\d+)?(\/.*)?$/i.exec(target);
  if (local) target = local[1] ?? '/';
  if (!target.startsWith('/') || target.startsWith('//')) return location;
  const depth = Math.max(0, rest.split('/').length - 2);
  return `${depth ? '../'.repeat(depth) : './'}${target.slice(1)}`;
}

function readBody(req: Request, max: number): Promise<Buffer | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let over = false;
    req.on('data', (c: Buffer) => {
      if (over) return;
      total += c.length;
      if (total > max) {
        over = true;
        resolve(null);
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!over) resolve(Buffer.concat(chunks));
    });
    req.on('error', reject);
  });
}

async function serveLive(req: Request, res: Response): Promise<void> {
  const params = req.params as unknown as Record<string, string | undefined>;
  const grant = verifyLiveToken(params[0] ?? '');
  // Unknown, forged or expired: the same 404.
  if (!grant) return plain(res, 404, 'No encontrado.');
  const rest = params[1] ?? '/';
  if (pathEscapes(rest)) return plain(res, 400, 'Ruta no válida.');
  if (req.method === 'OPTIONS') {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', [...METHODS].join(', '));
    res.setHeader('Access-Control-Allow-Headers', 'content-type, accept');
    res.setHeader('Access-Control-Max-Age', '600');
    res.status(204).end();
    return;
  }
  if (!METHODS.has(req.method)) return plain(res, 405, 'Método no permitido.');
  const client = computerClient();
  if (!client) return plain(res, 501, 'La computadora no está disponible.');

  let body: Buffer | null | undefined;
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    body = await readBody(req, LIVE_MAX_BODY);
    if (body === null) return plain(res, 413, 'La solicitud es demasiado grande.');
  }
  const query = req.originalUrl.includes('?')
    ? req.originalUrl.slice(req.originalUrl.indexOf('?'))
    : '';
  try {
    const upstream = await client.preview(grant.userId, grant.port, `${rest}${query}`, {
      method: req.method,
      headers: {
        accept: String(req.headers.accept ?? '*/*'),
        ...(body
          ? { 'content-type': String(req.headers['content-type'] ?? 'application/octet-stream') }
          : {}),
      },
      ...(body ? { body } : {}),
    });
    if (upstream.status === 502) {
      const data = (await upstream
        .clone()
        .json()
        .catch(() => null)) as { error?: string } | null;
      if (data?.error === 'preview_unreachable') {
        return plain(
          res,
          502,
          'La app no responde en ese puerto todavía. Espera a que el equipo la inicie.'
        );
      }
    }
    const payload =
      req.method === 'HEAD' ? Buffer.alloc(0) : await readCapped(upstream, PREVIEW_MAX_BYTES);
    if (!payload) return plain(res, 502, 'La respuesta de la app es demasiado grande.');
    setLiveHeaders(res);
    res.status(upstream.status);
    upstream.headers.forEach((value, k) => {
      if (PASS.has(k.toLowerCase())) res.setHeader(k, value);
    });
    const location = upstream.headers.get('location');
    if (location) res.setHeader('Location', rewriteLocation(rest, location));
    if (!upstream.headers.get('cache-control')) res.setHeader('Cache-Control', 'no-store');
    res.end(payload);
  } catch (err) {
    if (err instanceof ComputerServiceError && err.code === 'asleep') {
      return plain(res, 503, 'Tu computadora está dormida. Despiértala para ver la app.');
    }
    req.log?.warn?.(
      { err: err instanceof Error ? err.message : String(err) },
      'imagine live: preview failed'
    );
    plain(res, 502, 'No se pudo contactar a tu computadora.');
  }
}

const liveLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 1200,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  skip: () => process.env.NODE_ENV === 'test',
  message: 'Demasiadas solicitudes.',
});

function enabled(_req: Request, res: Response, next: NextFunction): void {
  if (!isImagineFactoryEnabled()) return plain(res, 404, 'No encontrado.');
  next();
}

const wrap =
  (fn: (req: Request, res: Response) => Promise<void>) =>
  (req: Request, res: Response, next: NextFunction) =>
    fn(req, res).catch(next);

/**
 * The public live route. Mounted BEFORE helmet / CORS / the JSON parser (its
 * own headers, raw bodies), like the Imagine preview.
 */
export function imagineLivePublicRouter(): Router {
  const router = Router();
  router.use('/imagine/live', enabled, liveLimiter);
  // Relative URLs need the trailing slash after the token.
  router.get(/^\/imagine\/live\/([^/]+)$/, (req, res) => {
    const token = (req.params as unknown as Record<string, string>)[0] ?? '';
    res.redirect(302, `${token}/`);
  });
  router.all(/^\/imagine\/live\/([^/]+)(\/.*)$/, wrap(serveLive));
  return router;
}

const LiveSchema = z
  .object({
    slug: z.string().refine(isValidSlug, 'slug'),
    port: z.number().int().min(1024).max(65535),
  })
  .strict();

/** Authenticated routes of the factory (mounted at /imagine/factory). */
export function imagineFactoryRouter(): Router {
  const router = Router();
  router.use(enabled);
  router.post(
    '/live',
    authMiddleware,
    validateBody(LiveSchema),
    async (req: AuthenticatedRequest, res: Response) => {
      const { slug, port } = req.body as z.infer<typeof LiveSchema>;
      if (!computerClient() || !(await computerResourcesFor(req.userId!))) {
        res
          .status(501)
          .json({ error: 'La computadora en la nube no está disponible.', code: 'PENDING_INFRA' });
        return;
      }
      const { token, exp } = mintLiveToken(req.userId!, slug, port);
      res.json({ path: livePath(token), expiresAt: new Date(exp * 1000).toISOString() });
    }
  );
  return router;
}
