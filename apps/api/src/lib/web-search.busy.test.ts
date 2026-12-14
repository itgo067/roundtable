import { describe, it, expect, vi, afterEach } from 'vitest';
import { webSearch } from './web-search';

describe('webSearch when engines refuse', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  it('reports an outage instead of «no results»', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({ results: [], unresponsive_engines: [['duckduckgo', 'CAPTCHA']] }),
        json: async () => ({ results: [], unresponsive_engines: [['duckduckgo', 'CAPTCHA']] }),
      }))
    );
    const r = await webSearch('memes', { retryDelayMs: 0 });
    expect(r.results).toEqual([]);
    expect(r.error).toMatch(/busy/);
  });

  it('retries once and returns results when engines recover', async () => {
    let n = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        n++;
        const body =
          n === 1
            ? { results: [], unresponsive_engines: [['duckduckgo', 'CAPTCHA']] }
            : { results: [{ title: 'Roko', url: 'https://x.org', content: 'c' }] };
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify(body),
          json: async () => body,
        };
      })
    );
    const r = await webSearch('roko', { retryDelayMs: 0 });
    expect(n).toBe(2);
    expect(r.error).toBeUndefined();
    expect(r.results).toHaveLength(1);
  });
});
