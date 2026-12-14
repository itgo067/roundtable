import { IMAGINE_LIMITS, RESERVED_SLUGS } from './config';

/**
 * The project workspace: a flat list of text files of a STATIC web app
 * (HTML, CSS, JS, JSON, SVG, Markdown…). Nothing here is ever executed on
 * the server: files are only validated, stored and served back to a
 * sandboxed browser origin (docs/imagine.md).
 */

/** An error whose message is written for the user (shown in the failure card). */
export class HumanError extends Error {}

export interface ProjectFile {
  path: string;
  content: string;
}

/** Content type per extension. Anything else is refused. */
export const FILE_TYPES: Readonly<Record<string, string>> = {
  html: 'text/html; charset=utf-8',
  htm: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8',
  json: 'application/json; charset=utf-8',
  webmanifest: 'application/manifest+json; charset=utf-8',
  svg: 'image/svg+xml',
  txt: 'text/plain; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
  csv: 'text/csv; charset=utf-8',
};

/**
 * Hosts a generated app may load scripts, styles and fonts from (ESM CDNs
 * and Google Fonts). The preview / published CSP allows exactly these.
 */
export const CDN_HOSTS = [
  'https://esm.sh',
  'https://cdn.jsdelivr.net',
  'https://unpkg.com',
  'https://cdnjs.cloudflare.com',
] as const;
export const FONT_STYLE_HOSTS = ['https://fonts.googleapis.com'] as const;
export const FONT_HOSTS = ['https://fonts.gstatic.com'] as const;

export function extensionOf(path: string): string {
  const dot = path.lastIndexOf('.');
  return dot === -1 ? '' : path.slice(dot + 1).toLowerCase();
}

/**
 * A safe relative path, normalized («./a/b.js» → «a/b.js»), or null: no
 * absolute paths, no «..», no hidden segments, no backslashes, short, an
 * allowed extension.
 */
export function normalizePath(raw: string): string | null {
  const p = raw.trim().replace(/^\.\//, '');
  if (!p || p.length > 120) return null;
  if (p.startsWith('/') || p.includes('\\') || p.includes('\0')) return null;
  const parts = p.split('/');
  if (parts.length > 4) return null;
  for (const part of parts) {
    if (!part || part === '.' || part === '..' || part.startsWith('.')) return null;
    if (!/^[A-Za-z0-9._-]+$/.test(part)) return null;
  }
  if (!FILE_TYPES[extensionOf(p)]) return null;
  return p;
}

export function byteLength(text: string): number {
  return Buffer.byteLength(text, 'utf8');
}

export function totalBytes(files: readonly ProjectFile[]): number {
  return files.reduce((n, f) => n + byteLength(f.content), 0);
}

/** What the builder wrote: files to write, paths to delete, the change line. */
export interface BuilderOutput {
  writes: ProjectFile[];
  deletes: string[];
  change: string | null;
  /** Paths the builder wrote that were refused (bad path, type or size). */
  refused: string[];
}

const FILE_RE = /<file\s+path="([^"]+)"\s*>\r?\n?([\s\S]*?)\r?\n?<\/file>/g;
const DELETE_RE = /<delete\s+path="([^"]+)"\s*\/?>/g;
const CHANGE_RE = /<change>([\s\S]*?)<\/change>/;

/** Strips one wrapping markdown fence a model may add around a file body. */
function unfence(body: string): string {
  const m = body.match(/^\s*```[a-zA-Z0-9]*\n([\s\S]*?)\n```\s*$/);
  return m ? m[1]! : body;
}

/** Parses Construye's answer (`<file path="…">…</file>`, `<delete …/>`, `<change>`). */
export function parseBuilderOutput(text: string): BuilderOutput {
  const writes: ProjectFile[] = [];
  const refused: string[] = [];
  for (const m of text.matchAll(FILE_RE)) {
    const path = normalizePath(m[1]!);
    const content = unfence(m[2]!);
    if (!path || byteLength(content) > IMAGINE_LIMITS.maxFileBytes) {
      refused.push(m[1]!);
      continue;
    }
    const at = writes.findIndex((f) => f.path === path);
    if (at === -1) writes.push({ path, content });
    else writes[at] = { path, content };
  }
  const deletes = [...text.matchAll(DELETE_RE)]
    .map((m) => normalizePath(m[1]!))
    .filter((p): p is string => p !== null);
  const change = text.match(CHANGE_RE)?.[1]?.trim().replace(/\s+/g, ' ').slice(0, 140) || null;
  return { writes, deletes, change, refused };
}

/**
 * Applies a builder pass to the current files. Throws an Error with a human
 * message when the result breaks a project limit (the run fails, the last
 * good version stays).
 */
export function applyBuilderOutput(
  current: readonly ProjectFile[],
  out: BuilderOutput
): ProjectFile[] {
  const map = new Map(current.map((f) => [f.path, f.content]));
  for (const p of out.deletes) map.delete(p);
  for (const f of out.writes) map.set(f.path, f.content);
  const files = [...map.entries()]
    .map(([path, content]) => ({ path, content }))
    .sort((a, b) => (a.path === 'index.html' ? -1 : b.path === 'index.html' ? 1 : 0));
  if (files.length > IMAGINE_LIMITS.maxFiles)
    throw new HumanError(`El proyecto supera ${IMAGINE_LIMITS.maxFiles} archivos.`);
  if (totalBytes(files) > IMAGINE_LIMITS.maxProjectBytes)
    throw new HumanError(
      `El proyecto supera ${Math.round(IMAGINE_LIMITS.maxProjectBytes / 1024)} KB.`
    );
  return files;
}

/** Stored JSON → files, dropping anything that is not a valid file. */
export function readStoredFiles(raw: unknown): ProjectFile[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((f) => {
    if (!f || typeof f !== 'object') return [];
    const { path, content } = f as Record<string, unknown>;
    if (typeof path !== 'string' || typeof content !== 'string') return [];
    const p = normalizePath(path);
    return p ? [{ path: p, content }] : [];
  });
}

/** A slug from free text: lowercase ASCII words joined by hyphens (3–40 chars). */
export function slugify(text: string): string {
  const s = text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '');
  return s.length >= 3 ? s : `app-${s || 'nueva'}`.slice(0, 40);
}

/** True when a slug can be used (shape and not reserved). */
export function isValidSlug(slug: string): boolean {
  return /^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/.test(slug) && !RESERVED_SLUGS.has(slug);
}
