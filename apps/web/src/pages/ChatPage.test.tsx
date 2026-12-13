import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { BrowserRouter, MemoryRouter, Routes, Route } from 'react-router-dom';
import ChatPage from './ChatPage';
import type { OnboardingState } from '../lib/onboarding-helpers';
import type { UseModelsReturn } from '../hooks/useModels';
import type { UseSettingsReturn } from '../hooks/useSettings';

const mockStartStream = vi.hoisted(() => vi.fn());
const mockStopStream = vi.hoisted(() => vi.fn());
const mockResumeStream = vi.hoisted(() => vi.fn());
// A mesa whose first load fails (the server or the network), then works.
const brokenLoads = vi.hoisted(() => ({ left: 0 }));
const mockUseSSE = vi.hoisted(() =>
  vi.fn(() => ({
    streaming: false,
    startStream: mockStartStream,
    resumeStream: mockResumeStream,
    stopStream: mockStopStream,
  }))
);

const mockUseModels = vi.hoisted(() =>
  vi.fn(
    (): Partial<UseModelsReturn> => ({
      models: [
        {
          id: 'gpt-4o',
          name: 'GPT-4o',
          provider: 'openai',
          description: '',
          contextWindow: 128000,
          capabilities: ['text'],
        },
        {
          id: 'gpt-4o-mini',
          name: 'GPT-4o Mini',
          provider: 'openai',
          description: '',
          contextWindow: 128000,
          capabilities: ['text'],
        },
        {
          id: 'deepseek-chat',
          name: 'DeepSeek Chat',
          provider: 'deepseek',
          description: '',
          contextWindow: 64000,
          capabilities: ['text'],
        },
        {
          id: 'deepseek-coder',
          name: 'DeepSeek Coder',
          provider: 'deepseek',
          description: '',
          contextWindow: 64000,
          capabilities: ['text'],
        },
      ],
      loading: false,
      error: null,
      searchModels: vi.fn(() => []),
      refetch: vi.fn(),
    })
  )
);

const mockUseSettings = vi.hoisted(() =>
  vi.fn(
    (): Partial<UseSettingsReturn> => ({
      userProviders: [
        { id: 'up-openai', providerId: 'openai', maskedKey: 'sk-****', isActive: true },
        { id: 'up-deepseek', providerId: 'deepseek', maskedKey: 'sk-****', isActive: true },
      ],
      userProvidersLoading: false,
      userProviderMap: new Map(),
      saveMessages: {},
      saving: {},
      testing: {},
      codexConnecting: false,
      codexNotice: null,
      pendingDisconnect: null,
      fetchUserProviders: vi.fn(),
      testConnection: vi.fn(),
      handleConnect: vi.fn(),
      requestDisconnect: vi.fn(),
      handleDisconnectConfirmed: vi.fn(),
      setPendingDisconnect: vi.fn(),
      handleCodexStart: vi.fn(),
      setSaveMessages: vi.fn(),
      setCodexNotice: vi.fn(),
    })
  )
);

const mockUseCouncilConfig = vi.hoisted(() =>
  vi.fn(() => ({
    config: null,
    loading: false,
    error: null,
    updateConfig: vi.fn(),
    deleteConfig: vi.fn(),
  }))
);

// mockUseOnboarding — controllable per test via .mockReturnValue()
const mockUseOnboarding = vi.hoisted(() =>
  vi.fn((): { onboarding: OnboardingState; clearIsNew: () => void } => ({
    onboarding: { kind: 'hidden' },
    clearIsNew: vi.fn(),
  }))
);

vi.mock('../hooks/useSSE', async (orig) => ({
  ...(await orig<typeof import('../hooks/useSSE')>()),
  useSSE: mockUseSSE,
}));

vi.mock('../hooks/useModels', () => ({
  useModels: mockUseModels,
}));

vi.mock('../hooks/useSettings', () => ({
  useSettings: mockUseSettings,
}));

vi.mock('../hooks/useCouncilConfig', () => ({
  useCouncilConfig: mockUseCouncilConfig,
}));

vi.mock('../hooks/useOnboarding', () => ({
  useOnboarding: mockUseOnboarding,
}));

// Home suggestions: a new account gets the three starter actions.
vi.mock('../lib/api-client', async (orig) => {
  const real = await orig<typeof import('../lib/api-client')>();
  return {
    ...real,
    apiGet: vi.fn((path: string) =>
      /^\/conversations\/c-broken(\?|$)/.test(path)
        ? brokenLoads.left-- > 0
          ? Promise.reject(Object.assign(new Error('HTTP 500 Internal Server Error'), { status: 500 }))
          : Promise.resolve({
              title: 'Informe',
              messages: [
                { id: 'u1', role: 'user', content: 'Resume el informe' },
                { id: 'a1', role: 'assistant', content: 'Aquí va el resumen.' },
              ],
            })
        : path.startsWith('/home/suggestions')
        ? Promise.resolve({
            items: [
              { id: 'starter:reminder', kind: 'starter', starter: 'reminder' },
              { id: 'starter:research', kind: 'starter', starter: 'research' },
              { id: 'starter:document', kind: 'starter', starter: 'document' },
            ],
          })
        : real.apiGet(path)
    ),
  };
});

// Mock the wizard (we only assert it opens).
const mockOnboardingWizard = vi.hoisted(() => vi.fn());
vi.mock('../components/OnboardingWizard', () => ({
  OnboardingWizard: (props: { open: boolean }) => {
    mockOnboardingWizard(props);
    return props.open ? <div data-testid="onboarding-wizard-stub">wizard-open</div> : null;
  },
}));

function renderChatPage() {
  return render(
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<ChatPage />} />
      </Routes>
    </BrowserRouter>
  );
}

/** Incognito lives inside the composer's «+» menu. */
function toggleIncognito() {
  fireEvent.click(screen.getByTestId('plus-menu'));
  fireEvent.click(screen.getByRole('menuitemcheckbox', { name: /incognito/i }));
}

function setup() {
  localStorage.setItem('token', 'test-token');
  Element.prototype.scrollIntoView = vi.fn();
  vi.clearAllMocks();
  mockUseSSE.mockReturnValue({
    streaming: false,
    startStream: mockStartStream,
    resumeStream: mockResumeStream,
    stopStream: mockStopStream,
  });
}
function teardown() {
  localStorage.clear();
}

describe('ChatPage — the canvas (home and conversation)', () => {
  beforeEach(setup);
  afterEach(teardown);

  it('a fresh canvas: one greeting line and personalized next steps as cards', async () => {
    renderChatPage();
    expect(
      await screen.findByRole('heading', { name: /what are we doing today/i })
    ).toBeInTheDocument();
    const next = await screen.findByRole('list', { name: /next up/i });
    expect(next.querySelectorAll('button')).toHaveLength(3);
    // No explanatory subtitle, no activity line, no «Needs you» block.
    expect(screen.queryByText(/open a table for each topic/i)).toBeNull();
    expect(screen.queryByRole('region', { name: /needs you/i })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /remind me tomorrow/i }));
    expect(screen.getByRole('textbox', { name: /request/i })).toHaveValue(
      'Remind me tomorrow at 9 to send the proposal'
    );
  });

  it('a request opens in place as a «You» block and the greeting goes away', async () => {
    renderChatPage();
    fireEvent.change(screen.getByRole('textbox', { name: /request/i }), {
      target: { value: 'Research CRMs' },
    });
    fireEvent.click(screen.getByRole('button', { name: /send message/i }));
    await waitFor(() => expect(mockStartStream).toHaveBeenCalledTimes(1));
    // The conversation renders lazily: the «You» block holds the request.
    const you = (await screen.findByText('You', {}, { timeout: 3000 })).closest('.you');
    expect(you).toHaveTextContent('Research CRMs');
    expect(screen.queryByRole('heading', { name: /what are we doing today/i })).toBeNull();
  });

  it('while the agent runs the composer offers Stop instead of Send', () => {
    mockUseSSE.mockReturnValue({
      streaming: true,
      startStream: mockStartStream,
      resumeStream: mockResumeStream,
      stopStream: mockStopStream,
    });
    renderChatPage();
    expect(screen.queryByRole('button', { name: /send message/i })).toBeNull();
    expect(screen.getByRole('button', { name: /stop/i })).toBeInTheDocument();
  });

  it('sends Council requests with the council flags (Mode dropdown)', async () => {
    renderChatPage();
    fireEvent.click(screen.getByTestId('mode-menu'));
    fireEvent.click(screen.getByRole('menuitemradio', { name: /council/i }));
    expect(screen.getByTestId('mode-menu')).toHaveAccessibleName(/mode: council/i);
    fireEvent.change(screen.getByRole('textbox', { name: /request/i }), {
      target: { value: 'Should we hire?' },
    });
    fireEvent.click(screen.getByRole('button', { name: /send message/i }));
    await waitFor(() => expect(mockStartStream).toHaveBeenCalledTimes(1));
    expect(mockStartStream.mock.calls[0]![2]).toEqual(
      expect.objectContaining({ multiMode: true, mixinMode: false })
    );
  });
});

describe('ChatPage — incognito', () => {
  beforeEach(setup);
  afterEach(teardown);

  it('propagates incognito preferences and never sends a persisted conversation id', async () => {
    renderChatPage();
    toggleIncognito();
    fireEvent.change(screen.getByRole('textbox', { name: /request/i }), {
      target: { value: 'Private message' },
    });
    fireEvent.click(screen.getByRole('button', { name: /send message/i }));
    await waitFor(() => expect(mockStartStream).toHaveBeenCalledTimes(1));
    expect(mockStartStream).toHaveBeenCalledWith(
      'test-token',
      [{ role: 'user', content: 'Private message' }],
      expect.objectContaining({ incognito: true }),
      undefined,
      undefined
    );
    // Incognito opens in place and is never saved to the history.
    expect(await screen.findByText('Private message')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /incognito table/i })).toBeInTheDocument();
  });

  it('incognito is one chip: no banner; its × leaves incognito', async () => {
    renderChatPage();
    expect(screen.queryByTestId('incognito-chip')).not.toBeInTheDocument();
    toggleIncognito();
    fireEvent.change(screen.getByRole('textbox', { name: /request/i }), {
      target: { value: 'Do not persist' },
    });
    fireEvent.click(screen.getByRole('button', { name: /send message/i }));
    expect(await screen.findAllByTestId('incognito-chip')).not.toHaveLength(0);
    expect(screen.queryByTestId('incognito-top-bar')).not.toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /turn off incognito/i })).toBeEnabled()
    );
    fireEvent.click(screen.getByRole('button', { name: /turn off incognito/i }));
    await waitFor(() => {
      expect(screen.queryByTestId('incognito-chip')).not.toBeInTheDocument();
      expect(screen.queryByText('Do not persist')).not.toBeInTheDocument();
    });
  });

  it('toggle incognito → INCOGNITO_CHANGED_EVENT fires with active=true', async () => {
    renderChatPage();
    const onChange = vi.fn();
    window.addEventListener('roundtable:incognito-changed', onChange);
    toggleIncognito();
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    const last = onChange.mock.calls.at(-1)?.[0] as CustomEvent<{ active: boolean }>;
    expect(last.detail.active).toBe(true);
    window.removeEventListener('roundtable:incognito-changed', onChange);
  });
});

describe('ChatPage — onboarding (no provider connected)', () => {
  beforeEach(() => {
    setup();
    mockUseSettings.mockReturnValue({ userProviders: [], userProvidersLoading: false });
    mockUseModels.mockReturnValue({ models: [], loading: false, error: null });
  });
  afterEach(teardown);

  it('kind=new: shows the connect panel, which opens the wizard', () => {
    mockUseOnboarding.mockReturnValue({
      onboarding: {
        kind: 'new' as const,
        titleKey: 'onboarding.copy.new.title' as const,
        bodyKey: 'onboarding.copy.new.body' as const,
        ctaKey: 'onboarding.copy.new.cta' as const,
      },
      clearIsNew: vi.fn(),
    });
    renderChatPage();
    expect(screen.getByTestId('onboarding-cta')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /see all providers/i })).toHaveAttribute(
      'href',
      '/settings?tab=providers'
    );
    expect(screen.queryByTestId('onboarding-wizard-stub')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /connect now/i }));
    expect(screen.getByTestId('onboarding-wizard-stub')).toBeInTheDocument();
  });

  it('kind=hidden: no connect panel', () => {
    mockUseOnboarding.mockReturnValue({
      onboarding: { kind: 'hidden' as const },
      clearIsNew: vi.fn(),
    });
    renderChatPage();
    expect(screen.queryByTestId('onboarding-cta')).toBeNull();
  });

  it('a failed provider list is an error with «Try again», never «connect a provider»', () => {
    const fetchUserProviders = vi.fn();
    mockUseSettings.mockReturnValue({
      userProviders: [],
      userProvidersLoading: false,
      userProvidersError: true,
      fetchUserProviders,
    });
    mockUseOnboarding.mockReturnValue({
      onboarding: {
        kind: 'returning' as const,
        titleKey: 'onboarding.copy.returning.title' as const,
        bodyKey: 'onboarding.copy.returning.body' as const,
        ctaKey: 'onboarding.copy.returning.cta' as const,
      },
      clearIsNew: vi.fn(),
    });
    renderChatPage();
    expect(screen.queryByTestId('onboarding-cta')).toBeNull();
    expect(screen.getByRole('alert')).toHaveTextContent(/couldn't load your account/i);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(fetchUserProviders).toHaveBeenCalledTimes(1);
  });
});

describe('ChatPage — stale selectedModel cleanup (regression 2026-06-14)', () => {
  beforeEach(() => {
    localStorage.setItem('token', 'test-token');
    Element.prototype.scrollIntoView = vi.fn();
    vi.clearAllMocks();
  });

  afterEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it('clears a stored selectedModel that is NOT in the current models list', async () => {
    // Simulate a previous session leaving "openai:gpt-5.4" in localStorage.
    localStorage.setItem('selectedModel', 'openai:gpt-5.4');

    // The new user only has deepseek models.
    mockUseModels.mockReturnValue({
      models: [
        {
          id: 'deepseek-v4-flash',
          name: 'DeepSeek V4 Flash',
          provider: 'deepseek',
          description: '',
          contextWindow: 1000000,
          capabilities: ['text'],
        },
        {
          id: 'deepseek-v4-pro',
          name: 'DeepSeek V4 Pro',
          provider: 'deepseek',
          description: '',
          contextWindow: 1000000,
          capabilities: ['text'],
        },
      ],
      loading: false,
      error: null,
    });
    mockUseSettings.mockReturnValue({
      userProviders: [
        { id: 'up-deepseek', providerId: 'deepseek', maskedKey: 'sk-****', isActive: true },
      ],
      userProvidersLoading: false,
    });

    renderChatPage();

    // The defensive useEffect should detect the stale value and remove it.
    await waitFor(() => {
      expect(localStorage.getItem('selectedModel')).toBeNull();
    });
  });

  it('KEEPS a stored selectedModel that IS in the current models list', async () => {
    // Same user, same model: this should be preserved.
    localStorage.setItem('selectedModel', 'deepseek:deepseek-v4-flash');

    mockUseModels.mockReturnValue({
      models: [
        {
          id: 'deepseek-v4-flash',
          name: 'DeepSeek V4 Flash',
          provider: 'deepseek',
          description: '',
          contextWindow: 1000000,
          capabilities: ['text'],
        },
      ],
      loading: false,
      error: null,
    });
    mockUseSettings.mockReturnValue({
      userProviders: [
        { id: 'up-deepseek', providerId: 'deepseek', maskedKey: 'sk-****', isActive: true },
      ],
      userProvidersLoading: false,
    });

    renderChatPage();

    // Give the effect a tick to run; value should remain.
    await new Promise((r) => setTimeout(r, 50));
    expect(localStorage.getItem('selectedModel')).toBe('deepseek:deepseek-v4-flash');
  });
});

describe('ChatPage — request-bar errors', () => {
  beforeEach(() => {
    localStorage.setItem('token', 'test-token');
    Element.prototype.scrollIntoView = vi.fn();
    vi.clearAllMocks();
  });

  afterEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it('shows (and lets you dismiss) a rejected-attachment error before the first message', async () => {
    const { container } = renderChatPage();
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    const doc = new File(['x'], 'clip.mp4', { type: 'video/mp4' });
    fireEvent.change(input, { target: { files: [doc] } });
    const banner = await screen.findByTestId('chat-error-banner');
    expect(banner).toHaveAttribute('role', 'alert');
    expect(banner).toHaveTextContent('clip.mp4');
    fireEvent.click(screen.getByRole('button', { name: /dismiss error/i }));
    expect(screen.queryByTestId('chat-error-banner')).toBeNull();
  });
});

describe('ChatPage — a mesa that could not be loaded', () => {
  beforeEach(setup);
  afterEach(teardown);

  it('says it in words (never the raw error) and «Retry» loads it again', async () => {
    brokenLoads.left = 1;
    render(
      <MemoryRouter initialEntries={['/c/c-broken']}>
        <Routes>
          <Route path="/c/:conversationId" element={<ChatPage />} />
        </Routes>
      </MemoryRouter>
    );
    const banner = await screen.findByTestId('chat-error-banner');
    expect(banner).toHaveTextContent('This table could not be opened');
    expect(banner).not.toHaveTextContent(/HTTP 500/);
    expect(screen.getByRole('link', { name: 'Go home' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Aquí va el resumen.', {}, { timeout: 3000 })).toBeInTheDocument();
    expect(screen.queryByTestId('chat-error-banner')).toBeNull();
  });
});
