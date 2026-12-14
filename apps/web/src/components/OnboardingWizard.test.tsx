import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { OnboardingWizard } from './OnboardingWizard';

// ─── Mocks ───────────────────────────────────────────────────────────────────

const POPULAR_PROVIDERS = [
  {
    id: 'openai',
    name: 'OpenAI',
    npm: '@ai-sdk/openai',
    doc: '',
    env: [],
    modelCount: 12,
    popular: true,
    models: [],
  },
  {
    id: 'anthropic',
    name: 'Anthropic',
    npm: '@ai-sdk/anthropic',
    doc: '',
    env: [],
    modelCount: 5,
    popular: true,
    models: [],
  },
  {
    id: 'google',
    name: 'Google',
    npm: '@ai-sdk/google',
    doc: '',
    env: [],
    modelCount: 4,
    popular: true,
    models: [],
  },
  {
    id: 'deepseek',
    name: 'DeepSeek',
    npm: '@ai-sdk/openai-compatible',
    doc: '',
    env: [],
    modelCount: 2,
    popular: true,
    models: [],
  },
];

const SAMPLE_MODELS = [
  {
    id: 'deepseek-chat',
    name: 'DeepSeek Chat',
    provider: 'deepseek',
    description: 'text',
    contextWindow: 64000,
    capabilities: ['text'],
  },
  {
    id: 'deepseek-reasoner',
    name: 'DeepSeek Reasoner',
    provider: 'deepseek',
    description: 'reasoning',
    contextWindow: 64000,
    capabilities: ['text', 'reasoning'],
  },
];

const mockUseProviders = vi.hoisted(() =>
  vi.fn(() => ({
    providers: POPULAR_PROVIDERS,
    popularProviders: POPULAR_PROVIDERS,
    otherProviders: [],
    loading: false,
    error: null,
    refetch: vi.fn(),
  }))
);

const mockHandleConnect = vi.hoisted(() => vi.fn());
const mockHandleCodexStart = vi.hoisted(() => vi.fn());
const mockTestConnection = vi.hoisted(() => vi.fn());
const mockUseSettings = vi.hoisted(() =>
  vi.fn(() => ({
    userProviders: [],
    userProvidersLoading: false,
    userProviderMap: new Map(),
    saveMessages: {},
    saving: {},
    testing: {},
    codexConnecting: false,
    codexNotice: null,
    pendingDisconnect: null,
    fetchUserProviders: vi.fn(),
    testConnection: mockTestConnection,
    handleConnect: mockHandleConnect,
    requestDisconnect: vi.fn(),
    handleDisconnectConfirmed: vi.fn(),
    setPendingDisconnect: vi.fn(),
    handleCodexStart: mockHandleCodexStart,
    setSaveMessages: vi.fn(),
    setCodexNotice: vi.fn(),
  }))
);

const mockUseModels = vi.hoisted(() =>
  vi.fn(() => ({
    models: SAMPLE_MODELS,
    loading: false,
    error: null,
    refetch: vi.fn(),
    searchModels: vi.fn(),
  }))
);

vi.mock('../hooks/useProviders', () => ({ useProviders: mockUseProviders }));
vi.mock('../hooks/useSettings', () => ({ useSettings: mockUseSettings }));
vi.mock('../hooks/useModels', () => ({ useModels: mockUseModels }));

// ─── Helpers ─────────────────────────────────────────────────────────────────

/** Walks to step 3 with DeepSeek and the given key (step 3 checks it by itself). */
async function goToStep3(key: string) {
  fireEvent.click(screen.getByTestId('provider-card-deepseek'));
  fireEvent.click(screen.getByTestId('wizard-next'));
  const input = (await screen.findByTestId('api-key-input')) as HTMLInputElement;
  fireEvent.change(input, { target: { value: key } });
  await waitFor(() => expect(input.value).toBe(key));
  fireEvent.click(screen.getByTestId('wizard-next'));
  await waitFor(() => screen.getByTestId('wizard-step-3-body'));
}

/** Step 3 with a working key, then Siguiente: lands on the model step. */
async function goToStep4(key: string) {
  await goToStep3(key);
  await waitFor(() => screen.getByTestId('wizard-validation-success'));
  fireEvent.click(screen.getByTestId('wizard-next'));
  await waitFor(() => screen.getByTestId('wizard-model-select'));
}

function renderWizard(opts: { open?: boolean; onCompleted?: ReturnType<typeof vi.fn> } = {}) {
  const onClose = vi.fn();
  const onCompleted =
    (opts.onCompleted as unknown as (providerId: string, modelId: string) => void) ?? vi.fn();
  const result = render(
    <MemoryRouter>
      <OnboardingWizard open={opts.open ?? true} onClose={onClose} onCompleted={onCompleted} />
    </MemoryRouter>
  );
  return { ...result, onClose, onCompleted };
}

// ─── Tests ───────────────────────────────────────────────────────────────────

describe('OnboardingWizard', () => {
  beforeEach(() => {
    mockUseProviders.mockClear();
    mockUseSettings.mockClear();
    mockUseModels.mockClear();
    mockHandleConnect.mockReset();
    mockHandleCodexStart.mockReset();
    mockTestConnection.mockReset();
    mockHandleConnect.mockResolvedValue(undefined);
    mockHandleCodexStart.mockResolvedValue(undefined);
    mockTestConnection.mockResolvedValue({ success: true });
    localStorage.setItem('token', 'test-token');
    Element.prototype.scrollIntoView = vi.fn();
  });

  afterEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  // ── Render gating ───────────────────────────────────────────────────────

  it('renders nothing when open=false', () => {
    renderWizard({ open: false });
    expect(screen.queryByTestId('onboarding-wizard')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('renders the stepper with 4 step indicators when open=true', () => {
    renderWizard();
    expect(screen.getByTestId('onboarding-wizard')).toBeInTheDocument();
    expect(screen.getByTestId('step-indicator-1')).toBeInTheDocument();
    expect(screen.getByTestId('step-indicator-2')).toBeInTheDocument();
    expect(screen.getByTestId('step-indicator-3')).toBeInTheDocument();
    expect(screen.getByTestId('step-indicator-4')).toBeInTheDocument();
    expect(screen.getByText(/step 1 of 4/i)).toBeInTheDocument();
  });

  it('starts on step 1 by default (Choose your first provider)', () => {
    renderWizard();
    expect(screen.getByText(/choose your first provider/i)).toBeInTheDocument();
  });

  it('backdrop click calls onClose (without completing)', () => {
    const { onClose } = renderWizard();
    fireEvent.click(screen.getByTestId('onboarding-wizard'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  // ── STEP 1: Provider picker ─────────────────────────────────────────────

  it('step 1 lists the popular providers as cards', () => {
    renderWizard();
    expect(screen.getByTestId('provider-card-openai')).toBeInTheDocument();
    expect(screen.getByTestId('provider-card-anthropic')).toBeInTheDocument();
    expect(screen.getByTestId('provider-card-google')).toBeInTheDocument();
    expect(screen.getByTestId('provider-card-deepseek')).toBeInTheDocument();
  });

  it('step 1 says in words that openai signs in with ChatGPT Plus (no «OAuth» jargon)', () => {
    renderWizard();
    const openaiCard = screen.getByTestId('provider-card-openai');
    expect(openaiCard.textContent).toMatch(/chatgpt plus/i);
    expect(openaiCard.textContent).not.toMatch(/oauth/i);
  });

  it('step 1 is a radio group: one checked choice, arrow keys move it', () => {
    renderWizard();
    const group = screen.getByRole('radiogroup');
    const radios = screen.getAllByRole('radio');
    expect(group).toContainElement(radios[0]!);
    expect(radios.filter((r) => r.getAttribute('aria-checked') === 'true')).toHaveLength(1);
    // Roving tabindex: only the checked one is in the tab order.
    expect(radios.filter((r) => r.tabIndex === 0)).toHaveLength(1);
    fireEvent.keyDown(radios[0]!, { key: 'ArrowDown' });
    expect(radios[1]!.getAttribute('aria-checked')).toBe('true');
    expect(document.activeElement).toBe(radios[1]);
  });

  it('step 1 auto-selects the first recommended provider (free tier first)', () => {
    renderWizard();
    const google = screen.getByTestId('provider-card-google');
    expect(google.getAttribute('aria-checked')).toBe('true');
  });

  it('step 1 orders providers by recommendation, not alphabetically', () => {
    renderWizard();
    const ids = screen
      .getAllByTestId(/^provider-card-/)
      .map((el) => el.getAttribute('data-testid')?.replace('provider-card-', ''));
    expect(ids).toEqual(['google', 'openai', 'anthropic', 'deepseek']);
  });

  it('step 1 explains what an API key is and that the provider bills usage', () => {
    renderWizard();
    const explainer = screen.getByTestId('wizard-api-key-explainer');
    expect(explainer.textContent).toMatch(/api key/i);
    expect(explainer.textContent).toMatch(/free and open source/i);
    expect(explainer.textContent).toMatch(/billed by the provider/i);
  });

  it('step 1 marks free-tier providers with a badge', () => {
    renderWizard();
    expect(screen.getByTestId('free-tier-badge-google')).toBeInTheDocument();
    expect(screen.queryByTestId('free-tier-badge-openai')).toBeNull();
  });

  it('step 2 links to the provider key page and labels the input', async () => {
    renderWizard();
    fireEvent.click(screen.getByTestId('provider-card-anthropic'));
    fireEvent.click(screen.getByTestId('wizard-next'));
    await waitFor(() => screen.getByTestId('wizard-step-2-body'));
    const link = screen.getByTestId('wizard-get-key-link');
    expect(link.getAttribute('href')).toBe('https://console.anthropic.com/settings/keys');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toContain('noopener');
    const input = screen.getByLabelText(/anthropic api key/i);
    expect(input.getAttribute('placeholder')).toBe('sk-ant-…');
    expect(screen.getByTestId('wizard-key-billing').textContent).toMatch(/never charges you/i);
  });

  it('Escape closes the wizard', () => {
    const { onClose } = renderWizard();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('Siguiente looks disabled on step 2 until a key is pasted', async () => {
    renderWizard();
    fireEvent.click(screen.getByTestId('provider-card-deepseek'));
    fireEvent.click(screen.getByTestId('wizard-next'));
    await waitFor(() => screen.getByTestId('wizard-step-2-body'));
    const next = screen.getByTestId('wizard-next') as HTMLButtonElement;
    expect(next.disabled).toBe(true);
    // The system primary button carries the disabled look (.btn-primary:disabled).
    expect(next).toHaveClass('btn-primary');
    fireEvent.change(screen.getByTestId('api-key-input'), { target: { value: 'sk-x' } });
    expect(next.disabled).toBe(false);
  });

  it('clicking a card selects it (aria-checked=true)', () => {
    renderWizard();
    const deepseek = screen.getByTestId('provider-card-deepseek');
    fireEvent.click(deepseek);
    expect(deepseek.getAttribute('aria-checked')).toBe('true');
    const openai = screen.getByTestId('provider-card-openai');
    expect(openai.getAttribute('aria-checked')).toBe('false');
  });

  it('Siguiente advances to step 2 when a provider is selected', async () => {
    renderWizard();
    fireEvent.click(screen.getByTestId('wizard-next'));
    await waitFor(() => expect(screen.getByText(/connect your account/i)).toBeInTheDocument());
  });

  // ── STEP 2: Auth — API key branch ──────────────────────────────────────

  it('step 2 shows the API key input for non-OAuth providers', async () => {
    renderWizard();
    // Switch to deepseek
    fireEvent.click(screen.getByTestId('provider-card-deepseek'));
    fireEvent.click(screen.getByTestId('wizard-next'));
    await waitFor(() => screen.getByTestId('wizard-step-2-body'));
    expect(screen.getByTestId('api-key-input')).toBeInTheDocument();
  });

  it('step 2 shows the OAuth branch for openai', async () => {
    renderWizard();
    fireEvent.click(screen.getByTestId('provider-card-openai'));
    fireEvent.click(screen.getByTestId('wizard-next'));
    await waitFor(() => screen.getByTestId('wizard-step-2-body'));
    expect(screen.getByTestId('wizard-oauth-branch')).toBeInTheDocument();
    expect(screen.queryByTestId('api-key-input')).toBeNull();
    expect(screen.getByTestId('wizard-codex-button')).toBeInTheDocument();
  });

  it('API key input is initially empty on step 2', async () => {
    renderWizard();
    fireEvent.click(screen.getByTestId('provider-card-deepseek'));
    fireEvent.click(screen.getByTestId('wizard-next'));
    const input = (await screen.findByTestId('api-key-input')) as HTMLInputElement;
    expect(input.value).toBe('');
  });

  it('Siguiente is disabled in step 2 when API key is empty (non-OAuth)', async () => {
    renderWizard();
    fireEvent.click(screen.getByTestId('provider-card-deepseek'));
    fireEvent.click(screen.getByTestId('wizard-next'));
    await waitFor(() => screen.getByTestId('wizard-step-2-body'));
    const next = screen.getByTestId('wizard-next') as HTMLButtonElement;
    expect(next.disabled).toBe(true);
  });

  it('Siguiente enables after typing an API key', async () => {
    renderWizard();
    fireEvent.click(screen.getByTestId('provider-card-deepseek'));
    fireEvent.click(screen.getByTestId('wizard-next'));
    const input = (await screen.findByTestId('api-key-input')) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'sk-test-1234' } });
    await waitFor(() => expect(input.value).toBe('sk-test-1234'));
    const next = screen.getByTestId('wizard-next') as HTMLButtonElement;
    expect(next.disabled).toBe(false);
  });

  it('clicking Siguiente on step 2 with a key advances to step 3', async () => {
    renderWizard();
    fireEvent.click(screen.getByTestId('provider-card-deepseek'));
    fireEvent.click(screen.getByTestId('wizard-next'));
    const input = (await screen.findByTestId('api-key-input')) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'sk-real' } });
    await waitFor(() => expect(input.value).toBe('sk-real'));
    fireEvent.click(screen.getByTestId('wizard-next'));
    await waitFor(() => expect(screen.getByText(/checking the key/i)).toBeInTheDocument());
  });

  it('clicking Conectar con ChatGPT Plus calls handleCodexStart', async () => {
    renderWizard();
    fireEvent.click(screen.getByTestId('provider-card-openai'));
    fireEvent.click(screen.getByTestId('wizard-next'));
    await waitFor(() => screen.getByTestId('wizard-codex-button'));
    fireEvent.click(screen.getByTestId('wizard-codex-button'));
    await waitFor(() => expect(mockHandleCodexStart).toHaveBeenCalledTimes(1));
  });

  it('Avanzado toggle expands baseURL and headers inputs', async () => {
    renderWizard();
    fireEvent.click(screen.getByTestId('provider-card-deepseek'));
    fireEvent.click(screen.getByTestId('wizard-next'));
    await waitFor(() => screen.getByTestId('wizard-step-2-body'));
    expect(screen.queryByTestId('advanced-baseurl')).toBeNull();
    fireEvent.click(screen.getByTestId('toggle-advanced'));
    expect(screen.getByTestId('advanced-baseurl')).toBeInTheDocument();
    expect(screen.getByTestId('advanced-headers')).toBeInTheDocument();
  });

  it('Atrás goes back to step 1 with the provider still selected', async () => {
    renderWizard();
    fireEvent.click(screen.getByTestId('provider-card-deepseek'));
    fireEvent.click(screen.getByTestId('wizard-next'));
    await waitFor(() => screen.getByTestId('wizard-step-2-body'));
    fireEvent.click(screen.getByTestId('wizard-back'));
    await waitFor(() =>
      expect(screen.getByText(/choose your first provider/i)).toBeInTheDocument()
    );
    const deepseek = screen.getByTestId('provider-card-deepseek');
    expect(deepseek.getAttribute('aria-checked')).toBe('true');
  });

  // ── STEP 3: Validate (runs by itself on entering) ───────────────────────

  it('entering step 3 checks the key by itself with the strict test', async () => {
    renderWizard();
    await goToStep3('sk-check');
    await waitFor(() =>
      expect(mockTestConnection).toHaveBeenCalledWith('deepseek', 'sk-check', { strict: true })
    );
    // Never a second check for the same key (StrictMode / re-renders).
    await waitFor(() => screen.getByTestId('wizard-validation-success'));
    expect(mockTestConnection).toHaveBeenCalledTimes(1);
  });

  it('shows «Checking your key…» while the provider answers, with a quiet skip', async () => {
    mockTestConnection.mockImplementationOnce(() => new Promise<never>(() => {}));
    renderWizard();
    await goToStep3('sk-slow');
    await waitFor(() => screen.getByTestId('wizard-validating'));
    expect(screen.getByTestId('wizard-skip-validation')).toBeInTheDocument();
    expect((screen.getByTestId('wizard-next') as HTMLButtonElement).disabled).toBe(true);
  });

  it('a working key shows success and enables Siguiente (one primary in the dialog)', async () => {
    renderWizard();
    await goToStep3('sk-ok');
    await waitFor(() => screen.getByTestId('wizard-validation-success'));
    const next = screen.getByTestId('wizard-next') as HTMLButtonElement;
    expect(next.disabled).toBe(false);
    expect(screen.getByTestId('onboarding-wizard').querySelectorAll('.btn-primary')).toHaveLength(
      1
    );
  });

  it('a refused key says so in words, folds the provider text and offers retry and change', async () => {
    mockTestConnection.mockRejectedValueOnce(
      new Error('401 Incorrect API key provided: sk-bad***. You can find your API key at …')
    );
    renderWizard();
    await goToStep3('sk-bad');
    await waitFor(() => screen.getByTestId('wizard-validation-error'));
    const error = screen.getByTestId('wizard-validation-error');
    expect(error).toHaveTextContent(/DeepSeek rejected the key/);
    // The raw provider text is folded under «Details», never the sentence.
    const details = error.querySelector('details');
    expect(details).not.toBeNull();
    expect(details?.open).toBe(false);
    expect(details).toHaveTextContent('Incorrect API key provided');
    expect(screen.getByTestId('wizard-retry-validation')).toBeInTheDocument();
    expect((screen.getByTestId('wizard-next') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId('wizard-change-key'));
    await waitFor(() => screen.getByTestId('api-key-input'));
  });

  it('a network failure reads as a connection problem, not as a bad key', async () => {
    mockTestConnection.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    renderWizard();
    await goToStep3('sk-net');
    await waitFor(() => screen.getByTestId('wizard-validation-error'));
    expect(screen.getByTestId('wizard-validation-error')).toHaveTextContent(
      /couldn't reach DeepSeek/
    );
  });

  it('Retry checks the key again', async () => {
    mockTestConnection.mockRejectedValueOnce(new Error('timeout'));
    renderWizard();
    await goToStep3('sk-retry');
    await waitFor(() => screen.getByTestId('wizard-validation-error'));
    fireEvent.click(screen.getByTestId('wizard-retry-validation'));
    await waitFor(() => screen.getByTestId('wizard-validation-success'));
    expect(mockTestConnection).toHaveBeenCalledTimes(2);
  });

  it('«Continue without checking» (then Siguiente) advances to step 4', async () => {
    mockTestConnection.mockRejectedValueOnce(new Error('boom'));
    renderWizard();
    await goToStep3('sk-skip');
    await waitFor(() => screen.getByTestId('wizard-skip-validation'));
    fireEvent.click(screen.getByTestId('wizard-skip-validation'));
    fireEvent.click(screen.getByTestId('wizard-next'));
    await waitFor(() => expect(screen.getByText(/choose your default model/i)).toBeInTheDocument());
  });

  it('a stray click outside does not close the wizard once a key is typed', async () => {
    const { onClose } = renderWizard();
    fireEvent.click(screen.getByTestId('wizard-next'));
    await waitFor(() => screen.getByTestId('api-key-input'));
    fireEvent.click(screen.getByTestId('onboarding-wizard'));
    expect(onClose).not.toHaveBeenCalled();
  });

  // ── STEP 4: Default model ───────────────────────────────────────────────

  it('step 4 auto-selects the first model of the connected provider, by its name only', async () => {
    renderWizard();
    await goToStep4('sk-ok');
    const select = screen.getByTestId('wizard-model-select') as HTMLSelectElement;
    expect(select.value).toBe('deepseek-chat');
    // Never the raw provider id next to the model name.
    expect(select.options[0]!.textContent).toBe('DeepSeek Chat');
  });

  it('step 4 shows the empty state when no models for the provider', async () => {
    // Override useModels to return empty. Use mockReturnValue (not once)
    // because useModels is called on every render of the wizard; the
    // once-variant would be consumed by an earlier render.
    mockUseModels.mockReturnValue({
      models: [],
      loading: false,
      error: null,
      refetch: vi.fn(),
      searchModels: vi.fn(),
    });
    renderWizard();
    await goToStep3('sk-ok');
    await waitFor(() => screen.getByTestId('wizard-validation-success'));
    fireEvent.click(screen.getByTestId('wizard-next'));
    await waitFor(() => screen.getByTestId('wizard-no-models'));
    const finish = screen.getByTestId('wizard-finish') as HTMLButtonElement;
    expect(finish.disabled).toBe(true);
  });

  it('clicking Empezar a chatear calls onCompleted and onClose', async () => {
    const onCompleted = vi.fn();
    renderWizard({ onCompleted });
    await goToStep4('sk-final');
    fireEvent.click(screen.getByTestId('wizard-finish'));
    await waitFor(() => {
      expect(onCompleted).toHaveBeenCalledWith('deepseek', 'deepseek-chat');
    });
  });
});

// ─── Wizard step 3 → step 4 transition connects the provider ──────────────
// (2026-06-14 fix: previously handleConnect was called from
//  `handleFinish` in step 4, but step 4's model list comes from
//  useModels — which is empty before the provider is connected.
//  The fix: connect at the step 3 → 4 transition so the model list
//  is populated when step 4 mounts.)

describe('OnboardingWizard — connect on step 3 → 4 transition', () => {
  beforeEach(() => {
    mockHandleConnect.mockReset();
    mockTestConnection.mockReset();
    mockHandleConnect.mockResolvedValue(undefined);
    mockTestConnection.mockResolvedValue(undefined);
    localStorage.setItem('token', 'test-token');
  });

  it('step 3 Siguiente calls handleConnect strictly with the typed API key', async () => {
    renderWizard();
    await goToStep3('sk-transition');
    await waitFor(() => screen.getByTestId('wizard-validation-success'));
    fireEvent.click(screen.getByTestId('wizard-next'));
    await waitFor(() => expect(mockHandleConnect).toHaveBeenCalledTimes(1));
    expect(mockHandleConnect).toHaveBeenCalledWith('deepseek', 'sk-transition', undefined, {
      strict: true,
    });
  });

  it('step 3 Siguiente advances to step 4 after handleConnect resolves', async () => {
    renderWizard();
    await goToStep4('sk-ok');
  });

  it("step 3 Siguiente shows 'Connecting…' while handleConnect is in-flight", async () => {
    mockHandleConnect.mockImplementationOnce(() => new Promise<never>(() => {}));
    renderWizard();
    await goToStep3('sk-loading');
    await waitFor(() => screen.getByTestId('wizard-validation-success'));
    fireEvent.click(screen.getByTestId('wizard-next'));
    await waitFor(() => expect(screen.getByTestId('wizard-next')).toHaveTextContent('Connecting…'));
  });

  it('a failed connect stays on step 3 with one sentence and the server text folded', async () => {
    mockHandleConnect.mockRejectedValueOnce(new Error('API key rejected'));
    renderWizard();
    await goToStep3('sk-bad');
    await waitFor(() => screen.getByTestId('wizard-validation-success'));
    fireEvent.click(screen.getByTestId('wizard-next'));
    await waitFor(() =>
      expect(screen.getByTestId('wizard-submit-error')).toHaveTextContent(
        "We couldn't save the connection"
      )
    );
    expect(screen.getByText(/API key rejected/i).closest('details')).not.toBeNull();
    expect(screen.queryByTestId('wizard-model-select')).toBeNull();
  });
});
