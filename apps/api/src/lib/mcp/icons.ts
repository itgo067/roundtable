import { createGuardedFetch, type FetchLike } from './guarded-fetch';
import { findDirectoryEntry } from './directory';

/**
 * Connector logos served by the API (GET /mcp/directory/:id/icon) for entries
 * whose mark the web does not ship: curated brands missing from Simple Icons,
 * registry servers and aggregator apps. Only directory ids resolve to a source
 * URL (never a URL from the request), the fetch is SSRF-guarded, and only
 * raster images recognised by their magic bytes are served (no SVG: it can
 * carry script). Results are cached in memory, misses too.
 */

export type IconSource = (id: string) => Promise<string | null> | string | null;

const sources: IconSource[] = [(id) => findDirectoryEntry(id)?.icon ?? null];

/** Registry and aggregator modules add their lookups here. */
export function registerIconSource(source: IconSource): void {
  sources.push(source);
}

export interface Icon {
  body: Buffer;
  contentType: string;
}

const MAX_BYTES = 256 * 1024;
const TTL_MS = 24 * 60 * 60 * 1000;
const MISS_TTL_MS = 60 * 60 * 1000;
const MAX_ENTRIES = 1000;
const cache = new Map<string, { icon: Icon | null; expires: number }>();

/** Content type from the first bytes; null for anything that is not a raster image. */
export function sniffImage(buf: Buffer): string | null {
  if (buf.length < 12) return null;
  if (buf[0] === 0x89 && buf.toString('ascii', 1, 4) === 'PNG') return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP')
    return 'image/webp';
  if (buf.toString('ascii', 0, 4) === 'GIF8') return 'image/gif';
  if (buf[0] === 0 && buf[1] === 0 && buf[2] === 1 && buf[3] === 0) return 'image/x-icon';
  return null;
}

async function resolveSource(id: string): Promise<string | null> {
  for (const source of sources) {
    const url = await source(id);
    if (url && url.startsWith('https://')) return url;
  }
  return null;
}

async function download(url: string, fetchImpl: FetchLike): Promise<Icon | null> {
  const res = await fetchImpl(url, {
    headers: { Accept: 'image/*', 'User-Agent': 'Roundtable-Connectors/1.0' },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) return null;
  const body = Buffer.from(await res.arrayBuffer());
  const contentType = sniffImage(body);
  return contentType ? { body, contentType } : null;
}

export async function getConnectorIcon(
  id: string,
  fetchImpl: FetchLike = createGuardedFetch({ allowPrivate: false, maxResponseBytes: MAX_BYTES })
): Promise<Icon | null> {
  const hit = cache.get(id);
  if (hit && hit.expires > Date.now()) return hit.icon;
  let icon: Icon | null = null;
  try {
    const url = await resolveSource(id);
    if (url) icon = await download(url, fetchImpl);
  } catch {
    icon = null;
  }
  if (cache.size >= MAX_ENTRIES) cache.delete(cache.keys().next().value as string);
  cache.set(id, { icon, expires: Date.now() + (icon ? TTL_MS : MISS_TTL_MS) });
  return icon;
}

/** Test seam. */
export function clearIconCache(): void {
  cache.clear();
}
