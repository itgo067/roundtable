import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { CouncilMembersModal } from './CouncilMembersModal';
import type { ModelInfo } from '@chat/sdk';
import type { CouncilConfig } from '../hooks/useCouncilConfig';

const mockModels: ModelInfo[] = [
  {
    id: 'gpt-4o',
    name: 'GPT-4o',
    provider: 'openai',
    description: 'Flagship model',
    contextWindow: 128000,
    capabilities: ['text', 'vision'],
  },
  {
    id: 'gpt-4o-mini',
    name: 'GPT-4o Mini',
    provider: 'openai',
    description: 'Fast and affordable',
    contextWindow: 128000,
    capabilities: ['text'],
  },
  {
    id: 'claude-3-opus',
    name: 'Claude 3 Opus',
    provider: 'anthropic',
    description: 'Most capable',
    contextWindow: 200000,
    capabilities: ['text'],
  },
  {
    id: 'claude-3-haiku',
    name: 'Claude 3 Haiku',
    provider: 'anthropic',
    description: 'Fast',
    contextWindow: 200000,
    capabilities: ['text'],
  },
];

function renderModal(props: Partial<Parameters<typeof CouncilMembersModal>[0]> = {}) {
  const defaultProps = {
    open: true,
    onClose: vi.fn(),
    models: mockModels,
    currentConfig: null as CouncilConfig | null,
    onSave: vi.fn(),
    onReset: vi.fn(),
  };
  return render(<CouncilMembersModal {...defaultProps} {...props} />);
}

describe('CouncilMembersModal', () => {
  beforeEach(() => {
    localStorage.setItem('token', 'test-token');
  });
  afterEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it('renders header and close button', () => {
    renderModal();
    expect(screen.getByText('Council members')).toBeInTheDocument();
    expect(screen.getByLabelText('Close')).toBeInTheDocument();
  });

  it('groups models by provider (brand names) with the family voice', () => {
    const { container } = renderModal();
    expect(screen.getByText('OpenAI')).toBeInTheDocument();
    expect(screen.getByText('Anthropic')).toBeInTheDocument();
    expect(screen.queryByText('openai')).not.toBeInTheDocument();
    const dots = [...container.ownerDocument.querySelectorAll<HTMLElement>('.council-modal__dot')];
    expect(dots.map((d) => d.style.backgroundColor)).toEqual(
      expect.arrayContaining(['var(--voice-1)', 'var(--voice-2)'])
    );
    expect(screen.getByText('GPT-4o')).toBeInTheDocument();
    expect(screen.getByText('Claude 3 Opus')).toBeInTheDocument();
  });

  it('shows tier badges (Strong/Light)', () => {
    renderModal();
    expect(screen.getAllByText('Strong').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('Light').length).toBeGreaterThanOrEqual(1);
  });

  it('updates counter when selecting models', () => {
    renderModal();
    const checkboxes = screen
      .getAllByRole('checkbox')
      .filter((cb) => cb.getAttribute('type') === 'checkbox');
    // Auto mode is on by default when no config, so first we need to turn it off
    fireEvent.click(screen.getByRole('switch', { name: 'Use automatic selection' }));

    // Now select models
    const gpt4o = checkboxes.find((cb) => cb.closest('label')?.textContent?.includes('GPT-4o'));
    const claude = checkboxes.find((cb) =>
      cb.closest('label')?.textContent?.includes('Claude 3 Opus')
    );
    if (gpt4o) fireEvent.click(gpt4o);
    if (claude) fireEvent.click(claude);

    expect(screen.getByText((content) => content.includes('selected'))).toBeInTheDocument();
  });

  it('disables checkboxes and shows auto-selected models when auto toggle is on', () => {
    renderModal();
    // Auto toggle is on by default
    const checkboxes = screen
      .getAllByRole('checkbox')
      .filter((cb) => cb.getAttribute('type') === 'checkbox');
    expect(checkboxes.length).toBeGreaterThan(0);
    for (const cb of checkboxes) {
      expect(cb).toBeDisabled();
    }
  });

  it('shows validation error when fewer than 2 models selected', async () => {
    renderModal();
    // Turn off auto
    fireEvent.click(screen.getByRole('switch', { name: 'Use automatic selection' }));

    // Uncheck all but one
    const checkboxes = screen
      .getAllByRole('checkbox')
      .filter((cb) => cb.getAttribute('type') === 'checkbox');
    for (const cb of checkboxes) {
      if ((cb as HTMLInputElement).checked) fireEvent.click(cb);
    }
    // Check just one
    if (checkboxes[0]) fireEvent.click(checkboxes[0]);

    await waitFor(() => {
      expect(screen.getByText('Select at least 2 models')).toBeInTheDocument();
    });
  });

  it('disables Guardar when manual selection is invalid', () => {
    renderModal();
    // Turn off auto
    fireEvent.click(screen.getByRole('switch', { name: 'Use automatic selection' }));

    // Uncheck all
    const checkboxes = screen
      .getAllByRole('checkbox')
      .filter((cb) => cb.getAttribute('type') === 'checkbox');
    for (const cb of checkboxes) {
      if ((cb as HTMLInputElement).checked) fireEvent.click(cb);
    }

    const guardar = screen.getByText('Save');
    expect(guardar).toBeDisabled();
  });

  it('calls onSave when Guardar clicked with valid manual selection', () => {
    const onSave = vi.fn();
    renderModal({
      currentConfig: {
        id: 'cfg-1',
        userId: 'u-1',
        modelIds: ['openai:gpt-4o', 'anthropic:claude-3-opus'],
        mode: 'manual',
        createdAt: '',
        updatedAt: '',
      },
      onSave,
    });

    const guardar = screen.getByText('Save');
    fireEvent.click(guardar);
    expect(onSave).toHaveBeenCalledWith(
      expect.arrayContaining(['openai:gpt-4o', 'anthropic:claude-3-opus']),
      'manual'
    );
  });

  it('calls onReset when Guardar clicked in auto mode', async () => {
    const onReset = vi.fn();
    renderModal({ onReset });
    // Auto mode is on by default
    const guardar = screen.getByText('Save');
    await act(async () => {
      fireEvent.click(guardar);
    });
    expect(onReset).toHaveBeenCalled();
  });

  it('calls onClose when Cancel is clicked', () => {
    const onClose = vi.fn();
    renderModal({ onClose });
    fireEvent.click(screen.getByText('Cancel'));
    expect(onClose).toHaveBeenCalled();
  });

  it('calls onClose when Escape is pressed', () => {
    const onClose = vi.fn();
    renderModal({ onClose });
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });

  it('previews the automatic seats the API computed', () => {
    renderModal({ autoIds: ['openai:gpt-4o', 'anthropic:claude-3-haiku'] });
    const checked = (screen.getAllByRole('checkbox') as HTMLInputElement[]).filter(
      (b) => b.checked
    );
    expect(checked).toHaveLength(2);
    expect(screen.getByText('2 selected · min 2 · max 8')).toBeInTheDocument();
  });

  it('shows a saved seat of an inactive provider, labelled and not counted', () => {
    renderModal({
      providers: [
        { id: 'openai', enabled: true },
        { id: 'anthropic', enabled: true },
        { id: 'deepseek', enabled: false },
      ],
      currentConfig: {
        id: 'cfg-1',
        userId: 'u-1',
        modelIds: ['openai:gpt-4o', 'anthropic:claude-3-opus', 'deepseek:deepseek-v4-flash'],
        mode: 'manual',
        createdAt: '',
        updatedAt: '',
      },
    });
    expect(screen.getByText(/2 selected .* 1 not taking part/)).toBeInTheDocument();
    expect(screen.getByText('Inactive')).toBeInTheDocument();
    const checked = (screen.getAllByRole('checkbox') as HTMLInputElement[]).filter(
      (b) => b.checked
    );
    // Listed and checked = 3 (2 usable + 1 inactive, shown, not counted).
    expect(checked).toHaveLength(3);
  });
});
