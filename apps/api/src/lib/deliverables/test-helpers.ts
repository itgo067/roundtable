import { extractText, getDocumentProxy } from 'unpdf';
import type { FetchImageOptions, ImageResult } from './images';

/** Shared fixtures for the deliverables tests (not used at runtime). */

/** A valid 1×1 PNG. */
export const PNG_1PX = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64'
);

/** Fake image fetcher: URLs containing "fail" fail, everything else is a PNG. */
export function fakeFetchImage(
  calls: string[] = []
): (url: string, opts: FetchImageOptions) => Promise<ImageResult> {
  return async (url) => {
    calls.push(url);
    if (url.includes('fail')) return { ok: false, url, reason: 'http_404' };
    return { ok: true, url, mime: 'image/png', data: PNG_1PX, width: 400, height: 300 };
  };
}

export async function pdfText(buf: Buffer): Promise<string> {
  const pdf = await getDocumentProxy(new Uint8Array(buf));
  const { text } = await extractText(pdf, { mergePages: true });
  return Array.isArray(text) ? text.join('\n') : text;
}
