import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useConnectorDirectory } from './useConnectorDirectory';

const apiGetMock = vi.fn();
const apiPostMock = vi.fn();
vi.mock('../lib/api-client', () => ({
  apiGet: (...args: unknown[]) => apiGetMock(...args),
  apiPost: (...args: unknown[]) => apiPostMock(...args),
}));
vi.mock('../lib/storage', () => ({ storage: { get: () => 'token' } }));

function fakePopup() {
  return { closed: false, close: vi.fn(), location: { href: 'about:blank' } };
}

describe('useConnectorDirectory', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiGetMock.mockResolvedValue({ entries: [{ id: 'linear', name: 'Linear' }] });
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('opens the popup on the click, then points it at the authorization URL', async () => {
    const popup = fakePopup();
    const open = vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window);
    apiPostMock.mockResolvedValue({ authorizationUrl: 'https://auth.example/authorize?x=1' });
    const onConnected = vi.fn();
    const { result } = renderHook(() => useConnectorDirectory(onConnected));
    await waitFor(() => expect(result.current.entries).toHaveLength(1));

    await act(async () => {
      await result.current.connect({ catalogId: 'linear' }, 'linear');
    });
    expect(open).toHaveBeenCalledWith('about:blank', 'r8e-connector', expect.any(String));
    expect(apiPostMock).toHaveBeenCalledWith('/mcp/oauth/start', { catalogId: 'linear' });
    expect(popup.location.href).toBe('https://auth.example/authorize?x=1');
    expect(result.current.pending).toBe('linear');

    // A message from another origin is ignored; ours settles the flow.
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: 'https://evil.example',
          data: { type: 'mcp-oauth', ok: true, serverId: 's', name: 'Linear' },
        })
      );
    });
    expect(result.current.pending).toBe('linear');
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: window.location.origin,
          data: { type: 'mcp-oauth', ok: true, serverId: 's', name: 'Linear' },
        })
      );
    });
    expect(result.current.pending).toBeNull();
    expect(result.current.notice).toEqual({ tone: 'ok', text: 'Linear is connected.' });
    expect(popup.close).toHaveBeenCalled();
    expect(onConnected).toHaveBeenCalled();
  });

  it('says so when the browser blocks the popup', async () => {
    vi.spyOn(window, 'open').mockReturnValue(null);
    const { result } = renderHook(() => useConnectorDirectory());
    await act(async () => {
      await result.current.connect({ catalogId: 'linear' }, 'linear');
    });
    expect(apiPostMock).not.toHaveBeenCalled();
    expect(result.current.notice?.tone).toBe('danger');
  });

  it('closes the popup and shows the API error when the start fails', async () => {
    const popup = fakePopup();
    vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window);
    apiPostMock.mockRejectedValue(
      new Error('This server does not allow automatic client registration')
    );
    const { result } = renderHook(() => useConnectorDirectory());
    await act(async () => {
      await result.current.connect({ url: 'https://x.dev/mcp', name: 'X' }, 'url');
    });
    expect(popup.close).toHaveBeenCalled();
    expect(result.current.notice).toEqual({
      tone: 'danger',
      text: 'This server does not allow automatic client registration',
    });
  });

  it('searches (debounced), filters and pages on the API', async () => {
    apiGetMock.mockResolvedValue({
      entries: [{ id: 'linear', name: 'Linear' }],
      total: 3,
      categories: { projects: 1, other: 2 },
    });
    const { result } = renderHook(() => useConnectorDirectory());
    await waitFor(() => expect(result.current.total).toBe(3));
    expect(apiGetMock).toHaveBeenLastCalledWith('/mcp/directory?limit=48');
    expect(result.current.categories).toEqual({ projects: 1, other: 2 });

    vi.useFakeTimers();
    try {
      act(() => {
        result.current.setQuery('no');
        result.current.setQuery('notes');
      });
      expect(apiGetMock).toHaveBeenCalledTimes(1);
      await act(async () => {
        vi.advanceTimersByTime(300);
      });
    } finally {
      vi.useRealTimers();
    }
    expect(apiGetMock).toHaveBeenCalledTimes(2);
    expect(apiGetMock).toHaveBeenLastCalledWith('/mcp/directory?q=notes&limit=48');

    apiGetMock.mockResolvedValueOnce({
      entries: [{ id: 'reg:a', name: 'A' }],
      total: 2,
      categories: { projects: 1, other: 2 },
    });
    await act(async () => {
      result.current.setCategory('other');
    });
    await waitFor(() => expect(result.current.entries).toHaveLength(1));
    expect(apiGetMock).toHaveBeenLastCalledWith('/mcp/directory?q=notes&category=other&limit=48');

    apiGetMock.mockResolvedValueOnce({ entries: [{ id: 'reg:b', name: 'B' }], total: 2 });
    await act(async () => {
      await result.current.loadMore();
    });
    expect(apiGetMock).toHaveBeenLastCalledWith(
      '/mcp/directory?q=notes&category=other&offset=1&limit=48'
    );
    expect(result.current.entries.map((e) => e.id)).toEqual(['reg:a', 'reg:b']);
  });

  it('a server without sign-in connects without pointing the popup anywhere', async () => {
    const popup = fakePopup();
    vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window);
    apiPostMock.mockResolvedValue({ connected: true, serverId: 's', name: 'Open One' });
    const { result } = renderHook(() => useConnectorDirectory());
    await act(async () => {
      await result.current.connect({ catalogId: 'reg:open' }, 'reg:open');
    });
    expect(popup.location.href).toBe('about:blank');
    expect(popup.close).toHaveBeenCalled();
    expect(result.current.pending).toBeNull();
    expect(result.current.notice).toEqual({ tone: 'ok', text: 'Open One is connected.' });
  });
});
