import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, apiGet, apiStream, cacheScopeOf, searchConversations } from './api-client';
import { storage } from './storage';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function streamResponse(status = 200): Response {
  // Minimal SSE-shaped response body. We only care that apiStream returns it
  // without throwing; the caller is responsible for reading the body.
  return new Response(new ReadableStream({ start: () => {} }), {
    status,
    headers: { 'Content-Type': 'text/event-stream' },
  });
}

describe('api-client — 401 refresh interceptor', () => {
  beforeEach(() => {
    storage.set('token', 'old-token');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    storage.remove('token');
  });

  it('on 401, refreshes the access token and replays the request once with the new token', async () => {
    const fetchMock = vi
      .fn()
      // 1) original request → access token expired
      .mockResolvedValueOnce(jsonResponse({ error: 'expired' }, 401))
      // 2) POST /auth/refresh → new access token (refresh cookie rode along)
      .mockResolvedValueOnce(jsonResponse({ token: 'new-token' }, 200))
      // 3) replayed original request → success
      .mockResolvedValueOnce(jsonResponse({ ok: true }, 200));
    vi.stubGlobal('fetch', fetchMock);

    const data = await apiGet<{ ok: boolean }>('/conversations');

    expect(data).toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledTimes(3);

    // Refresh persisted the new token…
    expect(storage.get('token')).toBe('new-token');
    // …and the refresh call carried credentials (httpOnly cookie).
    const refreshInit = fetchMock.mock.calls[1][1] as RequestInit;
    expect(refreshInit.method).toBe('POST');
    expect(refreshInit.credentials).toBe('include');
    // …and the replay used the refreshed token.
    const replayInit = fetchMock.mock.calls[2][1] as RequestInit;
    expect((replayInit.headers as Record<string, string>).Authorization).toBe('Bearer new-token');
  });

  it('does not attempt a refresh for /auth/* paths (no loop)', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse({ error: 'bad' }, 401));
    vi.stubGlobal('fetch', fetchMock);

    await expect(apiGet('/auth/refresh')).rejects.toBeTruthy();
    // Only the original call — never a second /auth/refresh attempt.
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  describe('apiStream (SSE) — same 401 refresh behavior', () => {
    // Regression: before the fix, apiStream would throw on a 401 instead of
    // refreshing the token. Long-running streams (e.g. a chat that spans the
    // 15-min access token TTL) would surface "Error: Invalid token" as the
    // assistant's reply instead of transparently resuming.
    it('refreshes the access token and replays the stream when the SSE endpoint returns 401', async () => {
      const fetchMock = vi
        .fn()
        // 1) original stream request → 401
        .mockResolvedValueOnce(jsonResponse({ error: 'expired' }, 401))
        // 2) refresh → new token
        .mockResolvedValueOnce(jsonResponse({ token: 'new-token' }, 200))
        // 3) replayed stream request → 200 + stream body
        .mockResolvedValueOnce(streamResponse(200));
      vi.stubGlobal('fetch', fetchMock);

      const res = await apiStream('/chat/stream');

      expect(res.status).toBe(200);
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(storage.get('token')).toBe('new-token');
      // The replayed request used the refreshed token.
      const replayInit = fetchMock.mock.calls[2][1] as RequestInit;
      expect((replayInit.headers as Record<string, string>).Authorization).toBe('Bearer new-token');
    });

    it('does not loop on /auth/* 401s even in apiStream', async () => {
      const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse({ error: 'bad' }, 401));
      vi.stubGlobal('fetch', fetchMock);

      await expect(apiStream('/auth/refresh')).rejects.toBeTruthy();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
  });
});

describe('api-client — conversation search', () => {
  beforeEach(() => {
    storage.set('token', 'search-token');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    storage.remove('token');
  });

  it('builds the conversations search URL, passes AbortSignal, and returns parsed results', async () => {
    const controller = new AbortController();
    const payload = {
      results: [
        {
          id: 'conv-1',
          title: 'Roadmap',
          updatedAt: '2026-06-18T10:00:00.000Z',
          matchedIn: 'title',
          snippet: null,
        },
      ],
    };
    const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse(payload));
    vi.stubGlobal('fetch', fetchMock);

    const result = await searchConversations('road map', 10, controller.signal);

    expect(result).toEqual(payload);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe('/api/conversations/search?q=road+map&limit=10');
    const init = fetchMock.mock.calls[0][1] as RequestInit;
    expect(init.method).toBe('GET');
    expect(init.signal).toBe(controller.signal);
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer search-token');
  });

  it('omits the limit query param when no limit is passed', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse({ results: [] }));
    vi.stubGlobal('fetch', fetchMock);

    await searchConversations('mitochondria');

    expect(fetchMock.mock.calls[0][0]).toBe('/api/conversations/search?q=mitochondria');
  });
});

describe('api-client — a mutation invalidates its whole resource', () => {
  it('PATCH /providers/x and PUT /providers/active-models/x make /providers/connected stale', () => {
    expect(cacheScopeOf('/providers/deepseek')).toBe('/providers');
    expect(cacheScopeOf('/providers/active-models/anthropic')).toBe('/providers');
    expect('/providers/connected'.startsWith(cacheScopeOf('/providers/deepseek'))).toBe(true);
  });

  it('keeps unrelated resources cached', () => {
    expect(cacheScopeOf('/council/config')).toBe('/council');
    expect('/providers/connected'.startsWith(cacheScopeOf('/council/config'))).toBe(false);
    expect(cacheScopeOf('/memory?x=1')).toBe('/memory');
  });
});

describe('api-client — suspended account', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    storage.remove('token');
  });

  it('keeps the error code and body, signs out and goes to /login?suspended=1', async () => {
    storage.set('token', 'tok');
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(
          jsonResponse({ error: 'Tu cuenta está suspendida.', code: 'ACCOUNT_SUSPENDED' }, 403)
        )
    );
    const go = vi.fn();
    const original = window.location;
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: {
        pathname: '/',
        set href(v: string) {
          go(v);
        },
      },
    });
    try {
      const err = (await apiGet('/conversations').catch((e: unknown) => e)) as ApiError;
      expect(err).toBeInstanceOf(ApiError);
      expect(err.status).toBe(403);
      expect(err.code).toBe('ACCOUNT_SUSPENDED');
      expect(err.message).toBe('Tu cuenta está suspendida.');
      expect(err.body).toMatchObject({ code: 'ACCOUNT_SUSPENDED' });
      expect(storage.get('token')).toBeNull();
      expect(go).toHaveBeenCalledWith('/login?suspended=1');
    } finally {
      Object.defineProperty(window, 'location', { configurable: true, value: original });
    }
  });

  it('a plain 403 keeps the session', async () => {
    storage.set('token', 'tok');
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValueOnce(jsonResponse({ error: 'Forbidden' }, 403))
    );
    const err = (await apiGet('/admin/x').catch((e: unknown) => e)) as ApiError;
    expect(err.status).toBe(403);
    expect(err.code).toBeUndefined();
    expect(storage.get('token')).toBe('tok');
  });
});
