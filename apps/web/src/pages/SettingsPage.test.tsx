import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { BrowserRouter } from 'react-router-dom';
import SettingsPage from './SettingsPage';

const mockUseProviders = vi.hoisted(() =>
  vi.fn(() => ({
    providers: [
      {
        id: 'openai',
        name: 'OpenAI',
        npm: '@ai-sdk/openai',
        doc: '',
        env: [],
        modelCount: 5,
        popular: true,
      },
      {
        id: 'deepseek',
        name: 'DeepSeek',
        npm: 'x',
        doc: '',
        env: [],
        modelCount: 2,
        popular: false,
      },
      {
        id: 'anthropic',
        name: 'Anthropic',
        npm: 'x',
        doc: '',
        env: [],
        modelCount: 3,
        popular: true,
      },
    ],
    popularProviders: [
      {
        id: 'openai',
        name: 'OpenAI',
        npm: '@ai-sdk/openai',
        doc: '',
        env: [],
        modelCount: 5,
        popular: true,
      },
      {
        id: 'anthropic',
        name: 'Anthropic',
        npm: 'x',
        doc: '',
        env: [],
        modelCount: 3,
        popular: true,
      },
    ],
    otherProviders: [
      {
        id: 'deepseek',
        name: 'DeepSeek',
        npm: 'x',
        doc: '',
        env: [],
        modelCount: 2,
        popular: false,
      },
    ],
    loading: false,
    error: null,
  }))
);

const mockUseSettings = vi.hoisted(() =>
  vi.fn(() => ({
    userProviders: [
      { providerId: 'openai', maskedKey: 'sk-****', isActive: true },
      { providerId: 'deepseek', maskedKey: 'sk-****', isActive: true },
    ],
    userProvidersLoading: false,
    userProviderMap: new Map([
      ['openai', { providerId: 'openai', maskedKey: 'sk-****', isActive: true }],
      ['deepseek', { providerId: 'deepseek', maskedKey: 'sk-****', isActive: true }],
    ]),
    saveMessages: {},
    saving: {},
    testing: {},
    codexConnecting: false,
    codexNotice: null,
    testConnection: vi.fn(),
    handleConnect: vi.fn(),
    pendingDisconnect: null,
    requestDisconnect: vi.fn(),
    handleDisconnectConfirmed: vi.fn(),
    setPendingDisconnect: vi.fn(),
    handleCodexStart: vi.fn(),
    setSaveMessages: vi.fn(),
    setCodexNotice: vi.fn(),
  }))
);

const mockUseModels = vi.hoisted(() =>
  vi.fn(() => ({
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
        id: 'deepseek-chat',
        name: 'DeepSeek Chat',
        provider: 'deepseek',
        description: '',
        contextWindow: 64000,
        capabilities: ['text'],
      },
    ],
    providerSummaries: [
      { id: 'openai', enabled: true, total: 1, active: 1, allActive: true },
      { id: 'deepseek', enabled: true, total: 1, active: 1, allActive: true },
    ],
    autoSeats: {
      council: ['deepseek:deepseek-chat', 'openai:gpt-4o'],
      mixin: [],
      mixinEligible: 2,
    },
    loading: false,
    error: null,
  }))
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

vi.mock('../hooks/useProviders', () => ({
  useProviders: mockUseProviders,
}));

vi.mock('../hooks/useSettings', () => ({
  useSettings: mockUseSettings,
}));

vi.mock('../hooks/useModels', () => ({
  useModels: mockUseModels,
}));

vi.mock('../hooks/useCouncilConfig', () => ({
  useCouncilConfig: mockUseCouncilConfig,
}));

const mockUseGoogleIntegration = vi.hoisted(() =>
  vi.fn(() => ({
    status: null as null | Record<string, unknown>,
    loading: false,
    busy: false,
    error: false,
    connect: vi.fn(),
    disconnect: vi.fn(),
    refetch: vi.fn(),
  }))
);

vi.mock('../hooks/useGoogleIntegration', () => ({
  useGoogleIntegration: mockUseGoogleIntegration,
}));

function renderSettingsPage() {
  return render(
    <BrowserRouter>
      <SettingsPage />
    </BrowserRouter>
  );
}

/** The council config now lives under the "Consejo" tab of the Settings hub. */
function openCouncilTab() {
  fireEvent.click(screen.getByRole('tab', { name: 'Council' }));
}

describe('SettingsPage — Council tab', () => {
  beforeEach(() => {
    localStorage.setItem('token', 'test-token');
    vi.clearAllMocks();
    // Tabs now sync to `?tab=`; start every test from a clean URL.
    window.history.replaceState({}, '', '/settings');
  });

  afterEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it('renders the Settings tabs', () => {
    renderSettingsPage();
    expect(screen.getByRole('tab', { name: 'Providers' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Usage' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Council' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Memory' })).toBeInTheDocument();
  });

  it('shows the "Council members" button in the Consejo tab when ≥2 providers are connected', () => {
    renderSettingsPage();
    openCouncilTab();
    expect(screen.getByRole('button', { name: 'Council members' })).toBeInTheDocument();
  });

  it('shows the "Council members" button with one connected provider (seats may repeat a model)', () => {
    mockUseSettings.mockReturnValue({
      userProviders: [{ providerId: 'openai', maskedKey: 'sk-****', isActive: true }],
      userProvidersLoading: false,
      userProviderMap: new Map([
        ['openai', { providerId: 'openai', maskedKey: 'sk-****', isActive: true }],
      ]),
      saveMessages: {},
      saving: {},
      testing: {},
      codexConnecting: false,
      codexNotice: null,
      testConnection: vi.fn(),
      handleConnect: vi.fn(),
      pendingDisconnect: null,
      requestDisconnect: vi.fn(),
      handleDisconnectConfirmed: vi.fn(),
      setPendingDisconnect: vi.fn(),
      handleCodexStart: vi.fn(),
      setSaveMessages: vi.fn(),
      setCodexNotice: vi.fn(),
    } as any);

    renderSettingsPage();
    openCouncilTab();
    expect(screen.getByRole('button', { name: 'Council members' })).toBeInTheDocument();
  });

  it('opens the council members modal when clicked', async () => {
    renderSettingsPage();
    openCouncilTab();
    fireEvent.click(screen.getByRole('button', { name: 'Council members' }));

    await waitFor(() => {
      expect(screen.getByRole('dialog')).toBeInTheDocument();
    });
  });

  it('closes the modal when cancel is clicked', async () => {
    renderSettingsPage();
    openCouncilTab();
    fireEvent.click(screen.getByRole('button', { name: 'Council members' }));

    await waitFor(() => {
      expect(screen.getByRole('dialog')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('Cancel'));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });

  it('shows the configured members as chips when the council config is manual', () => {
    mockUseCouncilConfig.mockReturnValue({
      config: { mode: 'manual', modelIds: ['openai:gpt-4o', 'deepseek:deepseek-chat'] },
      loading: false,
      error: null,
      updateConfig: vi.fn(),
      deleteConfig: vi.fn(),
    } as any);

    renderSettingsPage();
    openCouncilTab();

    expect(screen.getByText('Participating now')).toBeInTheDocument();
    expect(screen.getByText('GPT-4o')).toBeInTheDocument();
    expect(screen.getByText('DeepSeek Chat')).toBeInTheDocument();
    expect(screen.getByText('Manual · 2 models')).toBeInTheDocument();
  });

  it('labels a seat of an inactive provider and never counts it as participating', () => {
    mockUseCouncilConfig.mockReturnValue({
      config: {
        mode: 'manual',
        modelIds: ['openai:gpt-4o', 'deepseek:deepseek-chat', 'anthropic:claude-haiku-5-5'],
      },
      loading: false,
      error: null,
      updateConfig: vi.fn(),
      deleteConfig: vi.fn(),
    } as any);
    const base = mockUseModels();
    mockUseModels.mockReturnValue({
      ...base,
      providerSummaries: [
        { id: 'openai', enabled: true, total: 1, active: 1, allActive: true },
        { id: 'deepseek', enabled: true, total: 1, active: 1, allActive: true },
        { id: 'anthropic', enabled: false, total: 18, active: 1, allActive: false },
      ],
    } as any);

    renderSettingsPage();
    openCouncilTab();

    expect(screen.getByText(/Manual · 2 models · 1 not taking part/)).toBeInTheDocument();
    expect(screen.getByText('Inactive')).toBeInTheDocument();
    mockUseModels.mockReturnValue(base);
  });

  it('opens a confirmation modal when disconnect is clicked', () => {
    const requestDisconnect = vi.fn();
    mockUseSettings.mockReturnValue({
      userProviders: [{ providerId: 'openai', maskedKey: 'sk-****', isActive: true }],
      userProvidersLoading: false,
      userProviderMap: new Map([
        ['openai', { providerId: 'openai', maskedKey: 'sk-****', isActive: true }],
      ]),
      saveMessages: {},
      saving: {},
      testing: {},
      codexConnecting: false,
      codexNotice: null,
      testConnection: vi.fn(),
      handleConnect: vi.fn(),
      pendingDisconnect: { providerId: 'openai', name: 'openai' },
      requestDisconnect,
      handleDisconnectConfirmed: vi.fn(),
      setPendingDisconnect: vi.fn(),
      handleCodexStart: vi.fn(),
      setSaveMessages: vi.fn(),
      setCodexNotice: vi.fn(),
    } as any);

    renderSettingsPage();
    fireEvent.click(screen.getByRole('tab', { name: 'Providers' }));
    const disconnectButtons = screen.getAllByText('Disconnect');
    fireEvent.click(disconnectButtons[0]);

    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByText('Disconnect provider')).toBeInTheDocument();
    expect(requestDisconnect).toHaveBeenCalledWith('openai');
  });
});

describe('SettingsPage — Connectors (Integrations + MCP unified)', () => {
  beforeEach(() => {
    localStorage.setItem('token', 'test-token');
  });

  afterEach(() => {
    localStorage.clear();
    window.history.replaceState(null, '', '/');
    mockUseGoogleIntegration.mockClear();
    // Back to "integration not offered" so the next describe sees the default.
    mockUseGoogleIntegration.mockReturnValue({
      status: null,
      loading: false,
      busy: false,
      error: false,
      connect: vi.fn(),
      disconnect: vi.fn(),
      refetch: vi.fn(),
    });
  });

  it('has one Connectors section and no separate Integrations or MCP tabs', () => {
    renderSettingsPage();
    expect(screen.getByRole('tab', { name: 'Connectors' })).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'Integrations' })).not.toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'MCP' })).not.toBeInTheDocument();
  });

  it.each(['integrations', 'mcp', 'connectors'])('opens Connectors from ?tab=%s', (tab) => {
    window.history.replaceState(null, '', `/settings?tab=${tab}`);
    renderSettingsPage();
    expect(screen.getByRole('tab', { name: 'Connectors' })).toHaveAttribute(
      'aria-selected',
      'true'
    );
    expect(screen.getByRole('tabpanel')).toHaveAttribute('id', 'settings-panel-connectors');
    expect(window.location.search).toBe('?tab=connectors');
  });

  it('lands the Google OAuth callback on Connectors with the result', () => {
    mockUseGoogleIntegration.mockReturnValue({
      status: {
        available: true,
        gmailAvailable: false,
        connected: true,
        email: 'a@gmail.com',
        connectedAt: null,
        calendar: true,
        gmail: false,
        needsReconnect: false,
      },
      loading: false,
      busy: false,
      error: false,
      connect: vi.fn(),
      disconnect: vi.fn(),
      refetch: vi.fn(),
    });
    window.history.replaceState(null, '', '/settings?tab=integrations&google=connected');
    renderSettingsPage();
    expect(screen.getByRole('tab', { name: 'Connectors' })).toHaveAttribute(
      'aria-selected',
      'true'
    );
    expect(screen.getByText('Google connected.').closest('[role="status"]')).not.toBeNull();
    expect(screen.getByText('Connected as a@gmail.com')).toBeInTheDocument();
    // The one-shot result params are dropped from the URL.
    expect(window.location.search).toBe('?tab=connectors');
  });
});

describe('SettingsPage — deep-linkable tabs', () => {
  beforeEach(() => {
    localStorage.setItem('token', 'test-token');
  });

  afterEach(() => {
    localStorage.clear();
    window.history.replaceState({}, '', '/settings');
  });

  it('opens «Computer» from ?tab=computer, right after Connectors, in any edition', async () => {
    window.history.replaceState({}, '', '/settings?tab=computer');
    renderSettingsPage();
    const tab = screen.getByRole('tab', { name: 'Computer' });
    expect(tab).toHaveAttribute('aria-selected', 'true');
    const tabs = screen.getAllByRole('tab').map((t) => t.textContent);
    expect(tabs.indexOf('Computer')).toBe(tabs.indexOf('Connectors') + 1);
    expect(screen.getByRole('tabpanel')).toHaveAttribute('id', 'settings-panel-computer');
    // Self-host until the API answers otherwise: names the computer, no controls.
    expect(
      await screen.findByRole('heading', { level: 3, name: 'Your computer' })
    ).toBeInTheDocument();
  });

  it('opens the tab named in ?tab=', () => {
    window.history.replaceState({}, '', '/settings?tab=providers');
    renderSettingsPage();
    expect(screen.getByRole('tab', { name: 'Providers' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tabpanel')).toHaveAttribute('id', 'settings-panel-providers');
  });

  it('falls back to Profile for an unknown ?tab=', () => {
    window.history.replaceState({}, '', '/settings?tab=nope');
    renderSettingsPage();
    expect(screen.getByRole('tab', { name: 'Profile' })).toHaveAttribute('aria-selected', 'true');
  });

  it('writes the selected tab to the URL', () => {
    renderSettingsPage();
    fireEvent.click(screen.getByRole('tab', { name: 'Memory' }));
    expect(window.location.search).toBe('?tab=memory');
  });

  it('moves between tabs with the arrow keys (roving tabindex)', () => {
    renderSettingsPage();
    const profile = screen.getByRole('tab', { name: 'Profile' });
    expect(profile).toHaveAttribute('tabindex', '0');
    fireEvent.keyDown(profile, { key: 'ArrowDown' });
    const appearance = screen.getByRole('tab', { name: 'Preferences' });
    expect(appearance).toHaveAttribute('aria-selected', 'true');
    expect(document.activeElement).toBe(appearance);
    fireEvent.keyDown(appearance, { key: 'ArrowRight' });
    expect(screen.getByRole('tab', { name: 'Sessions' })).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Sessions' }), { key: 'End' });
    expect(screen.getByRole('tab', { name: 'Usage' })).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Usage' }), { key: 'ArrowDown' });
    expect(screen.getByRole('tab', { name: 'Profile' })).toHaveAttribute('aria-selected', 'true');
  });
});
