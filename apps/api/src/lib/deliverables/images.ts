import { checkOutboundUrl } from '@chat/sdk';
import { Agent, fetch as undiciFetch } from 'undici';
import { createGuardedLookup, type Resolver } from '../mcp/guarded-fetch';

/**
 * Image fetching for documents (`create_file`): the model references images by
 * URL and the server downloads and embeds them.
 *
 * Guards (all re-applied on every redirect hop):
 * - https only, no credentials in the URL, no internal hostnames or
 *   non-public IP literals (`checkOutboundUrl`);
 * - every address the hostname resolves to must be public, checked at connect
 *   time on the dialled address (defeats DNS rebinding);
 * - at most 3 redirects, each re-validated;
 * - size cap per image (streamed, aborts past the cap), timeout per image;
 * - type allowlist decided by magic bytes (the declared Content-Type must
 *   agree): PNG, JPEG, GIF, WebP and SVG; SVG is sanitized (no scripts,
 *   event handlers, foreignObject or external references).
 *
 * A failure never throws to the caller: it is returned as `{ ok: false,
 * reason }` so the document omits the figure and the tool result reports it.
 */

export type ImageMime = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp' | 'image/svg+xml';

export interface FetchedImage {
  ok: true;
  url: string;
  mime: ImageMime;
  data: Buffer;
  width: number;
  height: number;
}
export interface FailedImage {
  ok: false;
  url: string;
  reason: string;
}
export type ImageResult = FetchedImage | FailedImage;

export const IMAGE_MAX_BYTES = 5 * 1024 * 1024;
export const IMAGE_MAX_PER_DOCUMENT = 12;
const IMAGE_TIMEOUT_MS = 15_000;
const MAX_REDIRECTS = 3;

let agent: Agent | undefined;
function guardedAgent(resolver?: Resolver): Agent {
  if (resolver) {
    return new Agent({
      connect: { timeout: 10_000, lookup: createGuardedLookup(resolver) as never },
    });
  }
  agent ??= new Agent({ connect: { timeout: 10_000, lookup: createGuardedLookup() as never } });
  return agent;
}

/** Image type from the first bytes; null when not an allowed image. */
export function sniffImage(buf: Buffer): ImageMime | null {
  if (
    buf.length >= 8 &&
    buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  )
    return 'image/png';
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 6 && /^GIF8[79]a$/.test(buf.subarray(0, 6).toString('latin1')))
    return 'image/gif';
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('latin1') === 'RIFF' &&
    buf.subarray(8, 12).toString('latin1') === 'WEBP'
  )
    return 'image/webp';
  const head = buf
    .subarray(0, 4096)
    .toString('utf8')
    .replace(/^\uFEFF/, '')
    .trimStart();
  if (
    /^(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*(<!DOCTYPE[^[>]*(\[[\s\S]*?\])?\s*>\s*)?<svg[\s>]/i.test(
      head
    )
  )
    return 'image/svg+xml';
  return null;
}

/** Pixel size of a PNG / JPEG / GIF / WebP / SVG; null when unreadable. */
export function imageSize(buf: Buffer, mime: ImageMime): { width: number; height: number } | null {
  try {
    switch (mime) {
      case 'image/png':
        return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
      case 'image/gif':
        return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
      case 'image/webp': {
        const chunk = buf.subarray(12, 16).toString('latin1');
        if (chunk === 'VP8 ')
          return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
        if (chunk === 'VP8L') {
          const b = buf.readUInt32LE(21);
          return { width: (b & 0x3fff) + 1, height: ((b >> 14) & 0x3fff) + 1 };
        }
        if (chunk === 'VP8X')
          return { width: buf.readUIntLE(24, 3) + 1, height: buf.readUIntLE(27, 3) + 1 };
        return null;
      }
      case 'image/jpeg': {
        let i = 2;
        while (i + 9 < buf.length) {
          if (buf[i] !== 0xff) {
            i++;
            continue;
          }
          const marker = buf[i + 1]!;
          if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
            i += 2;
            continue;
          }
          const len = buf.readUInt16BE(i + 2);
          // SOF0-SOF15 except DHT (C4), JPG (C8), DAC (CC).
          if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
            return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
          }
          i += 2 + len;
        }
        return null;
      }
      case 'image/svg+xml': {
        const text = buf.toString('utf8');
        const svgTag = /<svg[^>]*>/i.exec(text)?.[0] ?? '';
        const num = (attr: string) => {
          const m = new RegExp(`\\s${attr}\\s*=\\s*["']\\s*([\\d.]+)(px)?\\s*["']`, 'i').exec(
            svgTag
          );
          return m ? Number(m[1]) : NaN;
        };
        let width = num('width');
        let height = num('height');
        const vb = /viewBox\s*=\s*["']\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(
          svgTag
        );
        if ((!width || !height) && vb) {
          width = Number(vb[1]);
          height = Number(vb[2]);
        }
        return width > 0 && height > 0 ? { width, height } : { width: 800, height: 600 };
      }
    }
  } catch {
    return null;
  }
}

/**
 * Strict SVG sanitizer: drops <script>, <foreignObject>, <iframe>, <style>
 * imports, event-handler attributes, `javascript:` URLs and any href that is
 * not a local fragment or an embedded raster data URI. Returns null when the
 * result is no longer an SVG.
 */
export function sanitizeSvg(svg: string): string | null {
  let out = svg.replace(/<!DOCTYPE[^>[]*(\[[\s\S]*?\])?>/gi, '').replace(/<\?xml[^>]*\?>/gi, '');
  out = out.replace(/<!ENTITY[\s\S]*?>/gi, '');
  for (const tag of ['script', 'foreignObject', 'iframe', 'embed', 'object', 'audio', 'video']) {
    out = out.replace(new RegExp(`<${tag}[\\s\\S]*?<\\/${tag}\\s*>`, 'gi'), '');
    out = out.replace(new RegExp(`<${tag}\\b[^>]*\\/?>`, 'gi'), '');
  }
  out = out.replace(/\s+on[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '');
  out = out.replace(
    /\s+(xlink:href|href)\s*=\s*("([^"]*)"|'([^']*)')/gi,
    (full, _attr: string, _q: string, d?: string, s?: string) => {
      const value = (d ?? s ?? '').trim();
      return value.startsWith('#') || /^data:image\/(png|jpeg|gif|webp);base64,/i.test(value)
        ? full
        : '';
    }
  );
  out = out.replace(/@import[^;]*;?/gi, '').replace(/url\(\s*['"]?(?!#)[^)]*\)/gi, 'none');
  out = out.replace(/javascript:/gi, '');
  return /<svg[\s>]/i.test(out) ? out.trim() : null;
}

async function readCapped(body: ReadableStream<Uint8Array>, max: number): Promise<Buffer | null> {
  const reader = body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

export interface FetchImageOptions {
  maxBytes?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Test seam: DNS resolver (each call gets its own pool). */
  resolver?: Resolver;
  /** Test seam: replaces the network call (after URL validation). */
  fetchImpl?: (url: URL, init: { signal: AbortSignal }) => Promise<Response>;
}

/** Downloads one image under every guard above. Never throws. */
export async function fetchImage(
  rawUrl: string,
  opts: FetchImageOptions = {}
): Promise<ImageResult> {
  const maxBytes = opts.maxBytes ?? IMAGE_MAX_BYTES;
  const timeout = AbortSignal.timeout(opts.timeoutMs ?? IMAGE_TIMEOUT_MS);
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
  const fail = (reason: string): FailedImage => ({ ok: false, url: rawUrl, reason });
  let current = rawUrl;
  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const check = checkOutboundUrl(current);
      if (!check.ok)
        return fail(check.reason === 'https_required' ? 'https_required' : check.reason);
      if (check.url.protocol !== 'https:') return fail('https_required');
      const response = opts.fetchImpl
        ? await opts.fetchImpl(check.url, { signal })
        : ((await undiciFetch(check.url, {
            redirect: 'manual',
            signal,
            dispatcher: guardedAgent(opts.resolver),
            headers: {
              'user-agent':
                'RoundtableBot/1.0 (document images; +https://github.com/Synesis-Corp/roundtable)',
              // No WebP in Accept: CDNs that negotiate (Wikimedia) then serve the original
              // PNG/JPEG, which every renderer can embed.
              accept: 'image/png,image/jpeg,image/gif,image/svg+xml;q=0.9,*/*;q=0.5',
            },
          } as never)) as unknown as Response);
      if (response.status >= 300 && response.status < 400) {
        await response.body?.cancel().catch(() => undefined);
        const location = response.headers.get('location');
        if (!location) return fail(`http_${response.status}`);
        current = new URL(location, check.url).href;
        continue;
      }
      if (!response.ok || !response.body) {
        await response.body?.cancel().catch(() => undefined);
        return fail(`http_${response.status}`);
      }
      const declared = Number(response.headers.get('content-length'));
      if (Number.isFinite(declared) && declared > maxBytes) {
        await response.body.cancel().catch(() => undefined);
        return fail('too_large');
      }
      const contentType = (response.headers.get('content-type') ?? '')
        .split(';')[0]!
        .trim()
        .toLowerCase();
      if (
        contentType &&
        !contentType.startsWith('image/') &&
        contentType !== 'application/octet-stream'
      ) {
        await response.body.cancel().catch(() => undefined);
        return fail('not_an_image');
      }
      const data = await readCapped(response.body as ReadableStream<Uint8Array>, maxBytes);
      if (!data) return fail('too_large');
      const mime = sniffImage(data);
      if (!mime) return fail('unsupported_type');
      if (mime === 'image/svg+xml') {
        const clean = sanitizeSvg(data.toString('utf8'));
        if (!clean) return fail('unsupported_type');
        const buf = Buffer.from(clean, 'utf8');
        const size = imageSize(buf, mime)!;
        return { ok: true, url: rawUrl, mime, data: buf, ...size };
      }
      const size = imageSize(data, mime);
      if (!size || size.width <= 0 || size.height <= 0) return fail('unreadable_image');
      return { ok: true, url: rawUrl, mime, data, ...size };
    }
    return fail('too_many_redirects');
  } catch (err) {
    const e = err as { name?: string; code?: string; cause?: { code?: string } };
    if (e.name === 'TimeoutError' || e.name === 'AbortError') return fail('timeout');
    const code = e.code ?? e.cause?.code;
    if (code === 'private_network') return fail('private_network');
    return fail(code ? `network_error:${code}` : 'network_error');
  }
}

/** Short Spanish / English text for a failure reason (tool result + logs). */
export function describeImageFailure(reason: string): string {
  const map: Record<string, string> = {
    https_required: 'only https URLs are allowed',
    private_network: 'the URL points to a private or internal address',
    credentials_in_url: 'URLs with credentials are not allowed',
    invalid_url: 'invalid URL',
    unsupported_protocol: 'only https URLs are allowed',
    too_large: `larger than ${IMAGE_MAX_BYTES / 1024 / 1024} MB`,
    not_an_image: 'the URL is not an image',
    unsupported_type: 'unsupported image type (allowed: png, jpeg, gif, webp, svg)',
    unreadable_image: 'the image file is damaged or unreadable',
    timeout: 'download timed out',
    too_many_redirects: 'too many redirects',
    limit: `more than ${IMAGE_MAX_PER_DOCUMENT} images in one document`,
  };
  if (map[reason]) return map[reason];
  if (reason.startsWith('http_')) return `the server answered HTTP ${reason.slice(5)}`;
  return reason;
}
