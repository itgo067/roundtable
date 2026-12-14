import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { storage } from '../lib/storage';
import { buildPrefs, resolveRequestConversationId, useChatActions } from './useChatActions';

afterEach(() => {
  storage.remove('memoryEnabled');
  localStorage.removeItem('roundtable:lang');
  vi.restoreAllMocks();
});

describe('useChatActions incognito request contract', () => {
  it('includes a strict boolean incognito flag in preferences', () => {
    vi.spyOn(Intl, 'DateTimeFormat').mockReturnValue({
      resolvedOptions: () => ({ timeZone: 'America/Guayaquil' }),
    } as Intl.DateTimeFormat);

    expect(
      buildPrefs({
        selectedModel: null,
        multiMode: false,
        effortSpec: null,
        selectedEffort: 'default',
        incognito: true,
      })
    ).toMatchObject({
      multiMode: false,
      incognito: true,
      timezone: 'America/Guayaquil',
    });
  });

  it('forwards the UI locale so server tools and prompt know the language', () => {
    const base = {
      selectedModel: null,
      multiMode: false,
      effortSpec: null,
      selectedEffort: 'default',
      incognito: false,
    };
    expect(buildPrefs({ ...base, locale: 'en' }).locale).toBe('en');
    expect(buildPrefs(base).locale).toBeUndefined();
  });

  it('drops a persisted conversation id only for incognito requests', () => {
    expect(resolveRequestConversationId('conversation-1', true)).toBeUndefined();
    expect(resolveRequestConversationId('conversation-1', false)).toBe('conversation-1');
  });
});

describe('useChatActions memory request contract', () => {
  const baseArgs = {
    selectedModel: null,
    multiMode: false,
    incognito: false,
    effortSpec: null,
    selectedEffort: 'default',
  };

  it('sends memoryEnabled=true when the user has not disabled memory', () => {
    expect(buildPrefs(baseArgs).memoryEnabled).toBe(true);
  });

  it('sends memoryEnabled=false after the Settings toggle is disabled', () => {
    storage.set('memoryEnabled', 'false');

    expect(buildPrefs(baseArgs).memoryEnabled).toBe(false);
  });

  it('includes the current interface language for backend language fallback', () => {
    localStorage.setItem('roundtable:lang', 'en');

    expect(buildPrefs(baseArgs).interfaceLanguage).toBe('en');
  });
});

describe('useChatActions Mixin request contract', () => {
  it('marks Mixin requests and omits the manually selected model', () => {
    const preferences = buildPrefs({
      selectedModel: 'openai:gpt-4o',
      multiMode: false,
      mixinMode: true,
      incognito: false,
      effortSpec: null,
      selectedEffort: 'default',
    });

    expect(preferences).toMatchObject({ multiMode: false, mixinMode: true });
    expect(preferences.forceModel).toBeUndefined();
    expect(preferences.forceProvider).toBeUndefined();
  });

  it("sends the mesa's own Council seats only in Council mode", () => {
    const base = {
      selectedModel: null,
      mixinMode: false,
      incognito: false,
      effortSpec: null,
      selectedEffort: 'default',
      councilModelIds: ['openai:gpt-5', 'anthropic:claude-sonnet-4-5'],
    };
    expect(buildPrefs({ ...base, multiMode: true }).councilModelIds).toEqual([
      'openai:gpt-5',
      'anthropic:claude-sonnet-4-5',
    ]);
    expect(buildPrefs({ ...base, multiMode: false }).councilModelIds).toBeUndefined();
  });
});

// ─── Onboarding UX gate (2026-06-14): defensive gate in handleSend ─────────

describe('useChatActions — send gate (no providers)', () => {
  it('handleSend returns error message when userProviders.length === 0 (single)', () => {
    const setError = vi.fn();
    const mockStartStream = vi.fn();

    const { result } = renderHook(() =>
      useChatActions({
        messages: [],
        setMessages: vi.fn(),
        setError,
        setMultiInfo: vi.fn(),
        setCouncilInfo: vi.fn(),
        setFiles: vi.fn(),
        setInputText: vi.fn(),
        selectedModel: null,
        multiMode: false,
        incognito: false,
        userProviders: [],
        effortSpec: null,
        selectedEffort: 'default',
        conversationId: null,
        files: [],
        startStream: mockStartStream,
        stopStream: vi.fn(),
      })
    );

    act(() => {
      result.current.handleSend('asd');
    });

    expect(setError).toHaveBeenCalledWith(
      expect.stringMatching(/connect a provider in settings/i)
    );
    expect(mockStartStream).not.toHaveBeenCalled();
  });

  it('handleSend runs the Consejo with one provider (a model may sit twice; the API explains a Council it cannot seat)', () => {
    const setError = vi.fn();
    const mockStartStream = vi.fn();

    const { result } = renderHook(() =>
      useChatActions({
        messages: [],
        setMessages: vi.fn(),
        setError,
        setMultiInfo: vi.fn(),
        setCouncilInfo: vi.fn(),
        setFiles: vi.fn(),
        setInputText: vi.fn(),
        selectedModel: null,
        multiMode: true,
        incognito: false,
        userProviders: [
          {
            id: 'up-1',
            providerId: 'openai',
            apiKey: 'x',
            maskedKey: 'x',
            options: null,
            createdAt: '',
            updatedAt: '',
          } as any,
        ],
        effortSpec: null,
        selectedEffort: 'default',
        conversationId: null,
        files: [],
        startStream: mockStartStream,
        stopStream: vi.fn(),
      })
    );

    act(() => {
      result.current.handleSend('asd');
    });

    expect(setError).not.toHaveBeenCalledWith(expect.stringMatching(/council needs/i));
  });
});
