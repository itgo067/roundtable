import { describe, expect, it } from 'vitest';
import { fetchImage, imageSize, IMAGE_MAX_BYTES, sanitizeSvg, sniffImage } from './images';
import type { Resolver } from '../mcp/guarded-fetch';
import { PNG_1PX } from './test-helpers';

function response(
  body: Uint8Array | string,
  init: { status?: number; headers?: Record<string, string> } = {}
) {
  return new Response(typeof body === 'string' ? body : new Uint8Array(body), {
    status: init.status ?? 200,
    headers: init.headers ?? { 'content-type': 'image/png' },
  });
}

describe('fetchImage guards', () => {
  it('requires https and public hosts', async () => {
    const fetchImpl = async () => response(PNG_1PX);
    expect(await fetchImage('http://example.com/a.png', { fetchImpl })).toMatchObject({
      ok: false,
      reason: 'https_required',
    });
    expect(await fetchImage('https://127.0.0.1/a.png', { fetchImpl })).toMatchObject({
      ok: false,
      reason: 'private_network',
    });
    expect(await fetchImage('https://169.254.169.254/latest', { fetchImpl })).toMatchObject({
      ok: false,
      reason: 'private_network',
    });
    expect(await fetchImage('https://localhost/a.png', { fetchImpl })).toMatchObject({
      ok: false,
      reason: 'private_network',
    });
    expect(await fetchImage('https://user:pw@example.com/a.png', { fetchImpl })).toMatchObject({
      ok: false,
      reason: 'credentials_in_url',
    });
    expect(await fetchImage('file:///etc/passwd', { fetchImpl })).toMatchObject({ ok: false });
  });

  it('refuses hostnames that resolve to private addresses (checked at connect time)', async () => {
    const resolver: Resolver = (_host, _opts, cb) => cb(null, [{ address: '10.0.0.5', family: 4 }]);
    const r = await fetchImage('https://images.example.test/a.png', { resolver, timeoutMs: 3000 });
    expect(r).toMatchObject({ ok: false, reason: 'private_network' });
  });

  it('re-checks every redirect hop and caps redirects', async () => {
    const toPrivate = async () =>
      response('', { status: 302, headers: { location: 'https://10.0.0.1/x.png' } });
    expect(await fetchImage('https://example.com/a.png', { fetchImpl: toPrivate })).toMatchObject({
      ok: false,
      reason: 'private_network',
    });
    const loop = async () =>
      response('', { status: 301, headers: { location: 'https://example.com/again.png' } });
    expect(await fetchImage('https://example.com/a.png', { fetchImpl: loop })).toMatchObject({
      ok: false,
      reason: 'too_many_redirects',
    });
  });

  it('enforces the size cap (declared and streamed)', async () => {
    const declared = async () =>
      response(PNG_1PX, {
        headers: { 'content-type': 'image/png', 'content-length': String(IMAGE_MAX_BYTES + 1) },
      });
    expect(await fetchImage('https://example.com/a.png', { fetchImpl: declared })).toMatchObject({
      ok: false,
      reason: 'too_large',
    });
    const big = Buffer.concat([PNG_1PX, Buffer.alloc(2048)]);
    const streamed = async () => response(big);
    expect(
      await fetchImage('https://example.com/a.png', { fetchImpl: streamed, maxBytes: 1024 })
    ).toMatchObject({ ok: false, reason: 'too_large' });
  });

  it('allows only real images (magic bytes) and reports HTTP errors', async () => {
    const html = async () =>
      response('<html></html>', { headers: { 'content-type': 'text/html' } });
    expect(await fetchImage('https://example.com/a', { fetchImpl: html })).toMatchObject({
      ok: false,
      reason: 'not_an_image',
    });
    const lying = async () => response('MZ\x90\x00 not an image');
    expect(await fetchImage('https://example.com/a.png', { fetchImpl: lying })).toMatchObject({
      ok: false,
      reason: 'unsupported_type',
    });
    const notFound = async () => response('', { status: 404, headers: {} });
    expect(await fetchImage('https://example.com/a.png', { fetchImpl: notFound })).toMatchObject({
      ok: false,
      reason: 'http_404',
    });
    const ok = await fetchImage('https://example.com/a.png', {
      fetchImpl: async () => response(PNG_1PX),
    });
    expect(ok).toMatchObject({ ok: true, mime: 'image/png', width: 1, height: 1 });
  });

  it('times out slow servers', async () => {
    const slow = (_u: URL, init: { signal: AbortSignal }) =>
      new Promise<Response>((_res, rej) =>
        init.signal.addEventListener('abort', () =>
          rej(Object.assign(new Error('aborted'), { name: 'TimeoutError' }))
        )
      );
    expect(
      await fetchImage('https://example.com/a.png', { fetchImpl: slow, timeoutMs: 50 })
    ).toMatchObject({ ok: false, reason: 'timeout' });
  });

  it('sanitizes SVG: no scripts, handlers, foreignObject or external references', async () => {
    const evil =
      '<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY x SYSTEM "file:///etc/passwd">]><svg xmlns="http://www.w3.org/2000/svg" width="10" height="10" onload="alert(1)"><script>alert(1)</script><foreignObject><iframe src="https://x"/></foreignObject><image href="https://evil.example/t.png"/><a xlink:href="javascript:alert(1)"><rect width="5" height="5" style="fill:url(https://x/y)"/></a><use href="#ok"/></svg>';
    const clean = sanitizeSvg(evil)!;
    expect(clean).not.toMatch(
      /script|onload|foreignObject|iframe|evil\.example|javascript|ENTITY|https:\/\/x/i
    );
    expect(clean).toContain('href="#ok"');
    const r = await fetchImage('https://example.com/a.svg', {
      fetchImpl: async () => response(evil, { headers: { 'content-type': 'image/svg+xml' } }),
    });
    expect(r).toMatchObject({ ok: true, mime: 'image/svg+xml', width: 10, height: 10 });
  });
});

describe('image sniffing and size', () => {
  it('detects types by magic bytes and reads dimensions', () => {
    expect(sniffImage(PNG_1PX)).toBe('image/png');
    expect(sniffImage(Buffer.from('GIF89a\x02\x00\x03\x00', 'latin1'))).toBe('image/gif');
    expect(imageSize(Buffer.from('GIF89a\x02\x00\x03\x00', 'latin1'), 'image/gif')).toEqual({
      width: 2,
      height: 3,
    });
    const jpeg = Buffer.from([
      0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x20,
      0x00, 0x40, 0x03,
    ]);
    expect(sniffImage(jpeg)).toBe('image/jpeg');
    expect(imageSize(jpeg, 'image/jpeg')).toEqual({ width: 64, height: 32 });
    expect(imageSize(Buffer.from('<svg viewBox="0 0 300 150"></svg>'), 'image/svg+xml')).toEqual({
      width: 300,
      height: 150,
    });
    expect(sniffImage(Buffer.from('%PDF-1.7'))).toBeNull();
  });
});
