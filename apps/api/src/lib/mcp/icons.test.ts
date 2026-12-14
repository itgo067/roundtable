import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clearIconCache, getConnectorIcon, registerIconSource, sniffImage } from './icons';

const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(16),
]);
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');

const answer = (body: Buffer, status = 200) =>
  vi.fn(async () => new Response(new Uint8Array(body), { status }));

describe('connector icons', () => {
  beforeEach(() => clearIconCache());

  it('recognises raster images by their bytes and refuses SVG', () => {
    expect(sniffImage(PNG)).toBe('image/png');
    expect(sniffImage(Buffer.from([0, 0, 1, 0, ...Array(12).fill(0)]))).toBe('image/x-icon');
    expect(sniffImage(SVG)).toBeNull();
  });

  it('serves the icon of a curated entry from its own source', async () => {
    const fetchImpl = answer(PNG);
    const icon = await getConnectorIcon('monday', fetchImpl);
    expect(icon?.contentType).toBe('image/png');
    expect(String((fetchImpl.mock.calls[0] as unknown[])[0])).toMatch(/^https:\/\//);
  });

  it('never fetches for an id outside the directory', async () => {
    const fetchImpl = answer(PNG);
    expect(await getConnectorIcon('https://evil.example', fetchImpl)).toBeNull();
    expect(await getConnectorIcon('linear-not-real', fetchImpl)).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('drops an SVG answer and caches the miss', async () => {
    const fetchImpl = answer(SVG);
    expect(await getConnectorIcon('granola', fetchImpl)).toBeNull();
    expect(await getConnectorIcon('granola', fetchImpl)).toBeNull();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('asks registered sources (registry, aggregator) and ignores non-https URLs', async () => {
    registerIconSource((id) => (id === 'reg:demo' ? 'https://icons.example/demo.png' : null));
    registerIconSource((id) => (id === 'reg:plain' ? 'http://icons.example/x.png' : null));
    const fetchImpl = answer(PNG);
    expect((await getConnectorIcon('reg:demo', fetchImpl))?.contentType).toBe('image/png');
    expect(await getConnectorIcon('reg:plain', fetchImpl)).toBeNull();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});
