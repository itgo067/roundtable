import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { ActiveModelsModal } from './ActiveModelsModal';

const saveMock = vi.fn().mockResolvedValue(undefined);

// Mutable state the mocked hook returns; reassigned per test.
let hookState: {
  models: Array<{
    id: string;
    name: string;
    provider: string;
    description: string;
    contextWindow: number;
    capabilities: string[];
  }>;
  activeIds: string[];
  enabled?: boolean;
  loading: boolean;
  error: string | null;
  save: typeof saveMock;
};

vi.mock('../hooks/useActiveModels', () => ({
  useActiveModels: () => hookState,
}));

function model(id: string, extra: { missing?: boolean } = {}) {
  return {
    ...extra,
    id,
    name: id.toUpperCase(),
    provider: 'openai',
    description: '',
    contextWindow: 1000,
    capabilities: [],
  };
}

describe('ActiveModelsModal (#1)', () => {
  beforeEach(() => {
    saveMock.mockClear();
    hookState = {
      models: [model('gpt-5.4'), model('gpt-5.4-mini'), model('o5')],
      activeIds: [],
      loading: false,
      error: null,
      save: saveMock,
    };
  });

  it('renders nothing when providerId is null', () => {
    const { container } = render(
      <ActiveModelsModal providerId={null} providerName="OpenAI" onClose={() => {}} />
    );
    expect(container.firstChild).toBeNull();
  });

  it('checks every model when no allow-list is saved (activeIds empty = show all)', () => {
    render(<ActiveModelsModal providerId="openai" providerName="OpenAI" onClose={() => {}} />);
    const boxes = screen.getAllByRole('checkbox') as HTMLInputElement[];
    expect(boxes).toHaveLength(3);
    expect(boxes.every((b) => b.checked)).toBe(true);
  });

  it('checks only the saved ids when an allow-list exists', () => {
    hookState.activeIds = ['gpt-5.4'];
    render(<ActiveModelsModal providerId="openai" providerName="OpenAI" onClose={() => {}} />);
    const boxes = screen.getAllByRole('checkbox') as HTMLInputElement[];
    const checked = boxes.filter((b) => b.checked);
    expect(checked).toHaveLength(1);
  });

  it('saves the chosen subset when the user unchecks a model', async () => {
    hookState.activeIds = ['gpt-5.4', 'gpt-5.4-mini', 'o5']; // start: all three
    render(<ActiveModelsModal providerId="openai" providerName="OpenAI" onClose={() => {}} />);
    const boxes = screen.getAllByRole('checkbox') as HTMLInputElement[];
    fireEvent.click(boxes[2]); // uncheck "o5"
    fireEvent.click(screen.getByText('Save'));
    await waitFor(() => expect(saveMock).toHaveBeenCalled());
    expect(saveMock).toHaveBeenCalledWith(['gpt-5.4', 'gpt-5.4-mini']);
  });

  it('saves an empty list (reset to show all) when every model stays selected', async () => {
    render(<ActiveModelsModal providerId="openai" providerName="OpenAI" onClose={() => {}} />);
    fireEvent.click(screen.getByText('Save'));
    await waitFor(() => expect(saveMock).toHaveBeenCalled());
    expect(saveMock).toHaveBeenCalledWith([]);
  });

  it('lists every model (no cap) with the active ones first', () => {
    hookState.models = Array.from({ length: 40 }, (_, i) => model(`m-${i}`));
    hookState.activeIds = ['m-39'];
    render(<ActiveModelsModal providerId="openai" providerName="OpenAI" onClose={() => {}} />);
    const boxes = screen.getAllByRole('checkbox') as HTMLInputElement[];
    expect(boxes).toHaveLength(40);
    expect(boxes[0]!.checked).toBe(true);
    expect(screen.getByText('1 of 40 active')).toBeInTheDocument();
  });

  it('searches long lists and «All» only adds what is listed', () => {
    hookState.models = Array.from({ length: 12 }, (_, i) =>
      model(i < 3 ? `claude-${i}` : `x-${i}`)
    );
    hookState.activeIds = ['x-5'];
    render(<ActiveModelsModal providerId="openai" providerName="OpenAI" onClose={() => {}} />);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'claude' } });
    expect(screen.getAllByRole('checkbox')).toHaveLength(3);
    fireEvent.click(screen.getByText('All results'));
    expect(screen.getByText('4 of 12 active')).toBeInTheDocument();
  });

  it('does not save an empty selection (switch the provider off instead)', () => {
    render(<ActiveModelsModal providerId="openai" providerName="OpenAI" onClose={() => {}} />);
    fireEvent.click(screen.getByText('None'));
    expect(screen.getByText('Save')).toBeDisabled();
    expect(screen.getByText(/turn it off in Providers/)).toBeInTheDocument();
  });

  it('keeps a saved model the catalogue dropped, flagged, and says when the provider is inactive', () => {
    hookState.models = [model('gpt-5.4'), model('gone', { missing: true })];
    hookState.activeIds = ['gpt-5.4', 'gone'];
    hookState.enabled = false;
    render(<ActiveModelsModal providerId="openai" providerName="OpenAI" onClose={() => {}} />);
    expect(screen.getByText('No longer in the provider catalogue')).toBeInTheDocument();
    expect(screen.getByText(/This provider is inactive/)).toBeInTheDocument();
    // The count is over the catalogue: the dropped id is not a model to count.
    expect(screen.getByText(/1 of 1 active/)).toBeInTheDocument();
  });
});
