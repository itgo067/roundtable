import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { IS_NEW_KEY } from '../lib/onboarding-helpers';
import { PROVIDERS_CHANGED_EVENT } from '../lib/provider-events';
import { useSettings } from './useSettings';

// ─── In-memory storage stub ───────────────────────────────────────────────────

const { storeRef, storageStub } = vi.hoisted(() => {
  let currentStore: Map<string, string> = new Map();

  const ref = {
    reset: () => {
      currentStore = new Map();
    },
    get: (k: string): string | null => currentStore.get(k) ?? null,
    set: (k: string, v: string) => {
      currentStore.set(k, v);
    },
    remove: (k: string) => {
      currentStore.delete(k);
    },
  };

  const stub = {
    get: (k: string) => ref.get(k),
    set: (k: string, v: string) => ref.set(k, v),
    remove: (k: string) => ref.remove(k),
  };

  return { storeRef: ref, storageStub: stub };
});

vi.mock('../lib/storage', async (importOriginal) => {
  const original = await importOriginal<typeof import('../lib/storage')>();
  return { ...original, storage: storageStub };
});

// ─── Mock apiGet, apiPost, apiDelete ──────────────────────────────────────────

const mockApiGet = vi.hoisted(() => vi.fn());
const mockApiPost = vi.hoisted(() => vi.fn());
const mockApiDelete = vi.hoisted(() => vi.fn());

vi.mock('../lib/api-client', () => ({
  apiGet: mockApiGet,
  apiPost: mockApiPost,
  apiDelete: mockApiDelete,
}));

// ─── Tests ───────────────────────────────────────────────────────────────────

describe('useSettings.handleConnect — onboarding flag clearing', () => {
  beforeEach(() => {
    storeRef.reset();
    mockApiGet.mockReset();
    mockApiPost.mockReset();
    mockApiDelete.mockReset();

    // Simulate an authenticated session
    storeRef.set('token', 'test-token');

    // GET /providers returns empty list initially
    mockApiGet.mockResolvedValue([]);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('clears IS_NEW_KEY after handleConnect succeeds (POST /providers returns 201)', async () => {
    // Arrange: flag is set (user is new)
    storeRef.set(IS_NEW_KEY, '1');

    // POST /providers succeeds (resolves with undefined — the hook only awaits it)
    mockApiPost.mockResolvedValueOnce(undefined);

    const { result } = renderHook(() => useSettings());

    // Wait for initial fetch to settle
    await act(async () => {});

    expect(storeRef.get(IS_NEW_KEY)).toBe('1');

    // Act: connect a provider
    await act(async () => {
      await result.current.handleConnect('openai', 'sk-abc123');
    });

    // Assert: flag was cleared
    expect(storeRef.get(IS_NEW_KEY)).toBeNull();
  });

  it('does NOT clear IS_NEW_KEY when handleConnect fails', async () => {
    // Arrange: flag is set
    storeRef.set(IS_NEW_KEY, '1');

    // POST /providers fails
    mockApiPost.mockRejectedValueOnce(new Error('Network error'));

    const { result } = renderHook(() => useSettings());

    // Wait for initial fetch to settle
    await act(async () => {});

    expect(storeRef.get(IS_NEW_KEY)).toBe('1');

    // Act: attempt connection that fails
    await expect(
      act(async () => {
        await result.current.handleConnect('openai', 'sk-bad');
      })
    ).rejects.toThrow('Network error');

    // Assert: flag is still present
    expect(storeRef.get(IS_NEW_KEY)).toBe('1');
  });
});

describe('useSettings — providers-changed event emission', () => {
  let dispatchSpy: Mock<[Event], boolean>;
  let originalDispatchEvent: typeof window.dispatchEvent;

  beforeEach(() => {
    storeRef.reset();
    mockApiGet.mockReset();
    mockApiPost.mockReset();
    mockApiDelete.mockReset();

    storeRef.set('token', 'test-token');
    mockApiGet.mockResolvedValue([]);

    // Spy on window.dispatchEvent by wrapping the original. The
    // `vi.spyOn(window, "dispatchEvent")` form has a complex generic that
    // fights the project's tsconfig, so the manual wrap is simpler and
    // equivalent for asserting calls.
    originalDispatchEvent = window.dispatchEvent.bind(window);
    dispatchSpy = vi.fn((event: Event) => originalDispatchEvent(event));
    window.dispatchEvent = dispatchSpy as unknown as typeof window.dispatchEvent;
  });

  afterEach(() => {
    window.dispatchEvent = originalDispatchEvent;
  });

  /** Helper: filter the spy calls to just providers-changed events. */
  function providersChangedCalls(): CustomEvent[] {
    return dispatchSpy.mock.calls
      .map((args) => (args as [Event])[0])
      .filter(
        (e): e is CustomEvent => e instanceof CustomEvent && e.type === PROVIDERS_CHANGED_EVENT
      );
  }

  it('handleConnect success emits PROVIDERS_CHANGED_EVENT', async () => {
    mockApiPost.mockResolvedValueOnce(undefined);

    const { result } = renderHook(() => useSettings());
    await act(async () => {});

    expect(providersChangedCalls()).toHaveLength(0);

    await act(async () => {
      await result.current.handleConnect('openai', 'sk-abc123');
    });

    expect(providersChangedCalls()).toHaveLength(1);
  });

  it('handleConnect failure does NOT emit PROVIDERS_CHANGED_EVENT', async () => {
    mockApiPost.mockRejectedValueOnce(new Error('Network error'));

    const { result } = renderHook(() => useSettings());
    await act(async () => {});

    await expect(
      act(async () => {
        await result.current.handleConnect('openai', 'sk-bad');
      })
    ).rejects.toThrow('Network error');

    expect(providersChangedCalls()).toHaveLength(0);
  });

  it('handleDisconnectConfirmed success emits PROVIDERS_CHANGED_EVENT', async () => {
    // Set up a connected provider so requestDisconnect can resolve it.
    mockApiGet.mockResolvedValueOnce([
      {
        id: 'up-1',
        providerId: 'openai',
        apiKey: 'encrypted-blob',
        maskedKey: 'sk-***1234',
        options: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    ]);

    const { result } = renderHook(() => useSettings());
    await act(async () => {});

    // Stage a pending disconnect
    act(() => {
      result.current.requestDisconnect('openai');
    });

    mockApiDelete.mockResolvedValueOnce(undefined);

    await act(async () => {
      await result.current.handleDisconnectConfirmed();
    });

    expect(providersChangedCalls()).toHaveLength(1);
  });
});

describe('useSettings — first-run contract (strict checks, fresh list, failed list)', () => {
  beforeEach(() => {
    storeRef.reset();
    mockApiGet.mockReset();
    mockApiPost.mockReset();
    storeRef.set('token', 'test-token');
    mockApiGet.mockResolvedValue([]);
  });

  it('testConnection { strict } rejects when the provider refuses the key (502)', async () => {
    mockApiPost.mockRejectedValueOnce(new Error('401 Incorrect API key provided'));
    const { result } = renderHook(() => useSettings());
    await act(async () => {});
    await expect(
      result.current.testConnection('openai', 'sk-bad', { strict: true })
    ).rejects.toThrow('Incorrect API key');
  });

  it('testConnection { strict } rejects on a 200 { success: false } answer too', async () => {
    mockApiPost.mockResolvedValueOnce({ success: false, error: 'quota exceeded' });
    const { result } = renderHook(() => useSettings());
    await act(async () => {});
    await expect(
      result.current.testConnection('openai', 'sk-x', { strict: true })
    ).rejects.toThrow('quota exceeded');
  });

  it('without strict, testConnection keeps recording the result and resolving (Ajustes)', async () => {
    mockApiPost.mockRejectedValueOnce(new Error('bad key'));
    const { result } = renderHook(() => useSettings());
    await act(async () => {});
    await act(async () => {
      await expect(result.current.testConnection('openai', 'sk-bad')).resolves.toBeUndefined();
    });
    expect(result.current.saveMessages.openai).toEqual({ text: 'bad key', type: 'error' });
  });

  it('handleConnect { strict } rejects when saving the provider fails', async () => {
    mockApiPost.mockRejectedValueOnce(new Error('Failed to save provider'));
    const { result } = renderHook(() => useSettings());
    await act(async () => {});
    await expect(
      result.current.handleConnect('openai', 'sk-x', undefined, { strict: true })
    ).rejects.toThrow('Failed to save provider');
  });

  it('a provider connected elsewhere refreshes this list (the home panel goes away)', async () => {
    const { result } = renderHook(() => useSettings());
    await act(async () => {});
    expect(result.current.userProviders).toEqual([]);
    mockApiGet.mockResolvedValueOnce([{ id: 'p1', providerId: 'google' }]);
    await act(async () => {
      window.dispatchEvent(new CustomEvent(PROVIDERS_CHANGED_EVENT));
    });
    expect(result.current.userProviders).toHaveLength(1);
  });

  it('a failed list is flagged, so it is never read as «no provider connected»', async () => {
    mockApiGet.mockReset();
    mockApiGet.mockRejectedValueOnce(new Error('HTTP 503'));
    const { result } = renderHook(() => useSettings());
    await act(async () => {});
    expect(result.current.userProvidersError).toBe(true);
    mockApiGet.mockResolvedValueOnce([]);
    await act(async () => {
      result.current.fetchUserProviders();
    });
    expect(result.current.userProvidersError).toBe(false);
  });
});
