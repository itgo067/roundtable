import { Router, type NextFunction, type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import { prisma } from '../lib/db';
import { isImagineEnabled, publishDomain, publishedStorageAllowed, RESERVED_SLUGS } from './config';
import { verifyPreviewToken } from './preview-token';
import { injectProbe } from './probe';
import {
  CDN_HOSTS,
  FILE_TYPES,
  FONT_HOSTS,
  FONT_STYLE_HOSTS,
  extensionOf,
  readStoredFiles,
  type ProjectFile,
} from './workspace';

/**
 * Serving generated apps (docs/imagine.md, «Seguridad»). Mounted BEFORE the
 * app's helmet / CORS middleware because these responses need their own
 * headers:
 *
 * - `Content-Security-Policy: sandbox …` WITHOUT `allow-same-origin`: the
 *   document runs in an opaque origin even when opened as a top-level tab,
 *   so it can never read the app's cookies, localStorage or call the API as
 *   the user. In an <iframe> the web app adds the same `sandbox` attribute.
 * - Scripts, styles and fonts only from the page itself and the allowed
 *   CDNs; no frames, plugins, `<base>` or form posts; `connect-src` limited to
 *   the CDNs (no server is reachable from a generated app).
 * - `Access-Control-Allow-Origin: *` + `Cross-Origin-Resource-Policy:
 *   cross-origin` so the opaque-origin document can load its own module
 *   scripts and images. No credentials are ever involved, and no cookie is
 *   ever set.
 *
 * Production must ALSO put published apps on their own registrable-domain
 * subdomain (`<slug>.r8e.org`), never under the app's origin.
 */

export const SANDBOX =
  'sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads';

/**
 * A published app on its OWN subdomain (`<slug>.<IMAGINE_PUBLISH_DOMAIN>`) is
 * a separate origin; when the publish domain is also a different SITE than
 * the instance (publishedStorageAllowed), the sandbox adds `allow-same-origin`
 * and localStorage / IndexedDB work per app (user decision 2026-11-11). On the
 * same site, and in the preview and path-based `/s/<slug>`, it stays opaque.
 */
export const SANDBOX_OWN_ORIGIN = `${SANDBOX} allow-same-origin`;

export function sandboxCsp(ownOrigin = false): string {
  const cdn = CDN_HOSTS.join(' ');
  return [
    ownOrigin ? SANDBOX_OWN_ORIGIN : SANDBOX,
    "default-src 'none'",
    `script-src 'self' 'unsafe-inline' ${cdn}`,
    `style-src 'self' 'unsafe-inline' ${cdn} ${FONT_STYLE_HOSTS.join(' ')}`,
    `font-src 'self' data: ${cdn} ${FONT_HOSTS.join(' ')}`,
    "img-src 'self' data: blob: https:",
    "media-src 'self' data: blob:",
    `connect-src ${cdn}`,
    // Dedicated workers from blob: only. Blocks service workers (they need a
    // same-origin script URL): on an own-origin published app a service
    // worker would outlive the app and keep serving its content on that
    // origin after the project is deleted and the slug is taken by someone else.
    'worker-src blob:',
    "manifest-src 'self'",
    "frame-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'self'",
  ].join('; ');
}

function setSandboxHeaders(res: Response, kind: 'preview' | 'published', ownOrigin = false): void {
  res.setHeader('Content-Security-Policy', sandboxCsp(kind === 'published' && ownOrigin));
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  res.setHeader(
    'Permissions-Policy',
    'camera=(), microphone=(), geolocation=(), payment=(), usb=(), clipboard-read=()'
  );
  res.setHeader(
    'Cache-Control',
    kind === 'preview' ? 'private, no-store' : 'public, max-age=60, must-revalidate'
  );
  if (kind === 'preview') res.setHeader('X-Robots-Tag', 'noindex, nofollow');
}

function notFound(res: Response): void {
  res.status(404);
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store');
  res.end('No encontrado.');
}

/** The file for a request path: «» or «dir/» → index.html; «about» → about.html. */
export function pickFile(files: readonly ProjectFile[], rawPath: string): ProjectFile | null {
  let p: string;
  try {
    p = decodeURIComponent(rawPath).replace(/^\/+/, '');
  } catch {
    return null;
  }
  if (p.split('/').some((seg) => seg === '..')) return null;
  const by = new Map(files.map((f) => [f.path, f]));
  if (p === '' || p.endsWith('/')) return by.get(`${p}index.html`) ?? null;
  return by.get(p) ?? (extensionOf(p) ? null : (by.get(`${p}.html`) ?? null));
}

/**
 * Sends one file. PREVIEW pages get the runtime probe (probe.ts) as the first
 * thing in <head>; published apps are served exactly as stored. The probe is
 * an inline script: the CSP already allows inline scripts ('unsafe-inline',
 * which generated apps need). A hash source is deliberately NOT added: under
 * CSP2+ a hash next to 'unsafe-inline' makes browsers ignore 'unsafe-inline',
 * which would break every inline script of the app itself.
 */
function sendFile(
  res: Response,
  file: ProjectFile,
  kind: 'preview' | 'published',
  ownOrigin = false
): void {
  setSandboxHeaders(res, kind, ownOrigin);
  const ext = extensionOf(file.path);
  res.setHeader('Content-Type', FILE_TYPES[ext] ?? 'text/plain; charset=utf-8');
  const body =
    kind === 'preview' && (ext === 'html' || ext === 'htm')
      ? injectProbe(file.content)
      : file.content;
  res.status(200).end(body);
}

/** A small cache of version files (published sites are read often). */
const cache = new Map<string, { files: ProjectFile[]; at: number }>();
const CACHE_MS = 30_000;
const CACHE_MAX = 64;

async function versionFiles(projectId: string, n: number): Promise<ProjectFile[] | null> {
  const k = `${projectId}:${n}`;
  const hit = cache.get(k);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.files;
  const version = await prisma.imagineVersion.findUnique({
    where: { projectId_n: { projectId, n } },
    select: { files: true },
  });
  if (!version) return null;
  const files = readStoredFiles(version.files);
  cache.set(k, { files, at: Date.now() });
  if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value!);
  return files;
}

/** Forget cached files of a project (after publish / unpublish). */
export function forgetProject(projectId: string): void {
  for (const k of cache.keys()) if (k.startsWith(`${projectId}:`)) cache.delete(k);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function servePreview(req: Request, res: Response): Promise<void> {
  const { projectId, n, token } = req.params as Record<string, string>;
  const version = Number(n);
  if (!UUID.test(projectId ?? '') || !Number.isInteger(version) || version < 1)
    return notFound(res);
  const project = await prisma.imagineProject.findUnique({
    where: { id: projectId },
    select: { userId: true },
  });
  // Unknown project, another user's project or an expired link: the same 404.
  if (!project || !verifyPreviewToken(token ?? '', project.userId, projectId!, version))
    return notFound(res);
  const files = await versionFiles(projectId!, version);
  const file = files && pickFile(files, (req.params as Record<string, string>)[0] ?? '');
  if (!file) return notFound(res);
  sendFile(res, file, 'preview');
}

async function servePublished(
  slug: string,
  path: string,
  res: Response,
  ownOrigin = false
): Promise<void> {
  if (!/^[a-z0-9-]{3,40}$/.test(slug) || RESERVED_SLUGS.has(slug)) return notFound(res);
  const project = await prisma.imagineProject.findUnique({
    where: { slug },
    select: { id: true, publishedVersion: true },
  });
  if (!project || project.publishedVersion === null) return notFound(res);
  const files = await versionFiles(project.id, project.publishedVersion);
  const file = files && pickFile(files, path);
  if (!file) return notFound(res);
  sendFile(res, file, 'published', ownOrigin);
}

const publicLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 600,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  skip: () => process.env.NODE_ENV === 'test',
  message: 'Demasiadas solicitudes.',
});

function enabled(_req: Request, res: Response, next: NextFunction): void {
  if (!isImagineEnabled()) return notFound(res);
  next();
}

const wrap =
  (fn: (req: Request, res: Response) => Promise<void>) =>
  (req: Request, res: Response, next: NextFunction) =>
    fn(req, res).catch(next);

/** Preview + published routes (path based). */
export function imaginePublicRouter(): Router {
  const router = Router();
  router.use(['/imagine/p', '/s'], enabled, publicLimiter);
  router.get('/imagine/p/:projectId/v/:n/:token/*', wrap(servePreview));
  router.get('/imagine/p/:projectId/v/:n/:token', (req, res) =>
    res.redirect(302, `${req.params.token}/`)
  );
  router.get(
    '/s/:slug/*',
    wrap((req, res) =>
      servePublished(String(req.params.slug), (req.params as Record<string, string>)[0] ?? '', res)
    )
  );
  // Relative links need the trailing slash (works under /api too).
  router.get('/s/:slug', (req, res) => res.redirect(301, `${req.params.slug}/`));
  return router;
}

/** Lower-case host name of a Host header, without the port. */
export function hostOf(raw: string | undefined): string {
  const h = (raw ?? '').trim().toLowerCase();
  if (h.startsWith('[')) return h; // IPv6 literal: never a publish subdomain
  const colon = h.indexOf(':');
  return colon === -1 ? h : h.slice(0, colon);
}

/**
 * `<slug>.<IMAGINE_PUBLISH_DOMAIN>` → the published app, for the production
 * vhost (wildcard DNS + proxy to the API keeping the Host header). Any other
 * host (the app's own, reserved names) passes through untouched.
 */
export function imagineHostMiddleware() {
  return (req: Request, res: Response, next: NextFunction): void => {
    const domain = publishDomain();
    if (!domain || !isImagineEnabled()) return next();
    // The Host header itself, never X-Forwarded-Host (which `req.hostname`
    // trusts behind `trust proxy`): a client must not be able to make the
    // app's own origin serve a published app by adding that header.
    const host = hostOf(req.headers.host);
    if (!host.endsWith(`.${domain}`)) return next();
    const slug = host.slice(0, -(domain.length + 1));
    if (slug.includes('.') || RESERVED_SLUGS.has(slug) || !/^[a-z0-9-]{3,40}$/.test(slug))
      return next();
    if (req.method !== 'GET' && req.method !== 'HEAD') return notFound(res);
    publicLimiter(req, res, () => {
      // Its own subdomain keeps its storage only when the publish domain is a
      // different site than the instance (see publishedStorageAllowed).
      servePublished(slug, req.path, res, publishedStorageAllowed()).catch(next);
    });
  };
}
