import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { ProviderRow, type ProviderRowProps } from './ProviderRow';

const provider = {
  id: 'openai',
  name: 'OpenAI',
  npm: '@ai-sdk/openai',
  doc: 'https://docs',
  env: ['OPENAI_API_KEY'],
  modelCount: 12,
};

function makeProps(overrides: Partial<ProviderRowProps> = {}): ProviderRowProps {
  return {
    provider,
    isConnected: false,
    maskedKey: '',
    apiKey: '',
    showKey: false,
    onToggleShowKey: vi.fn(),
    onApiKeyChange: vi.fn(),
    onConnect: vi.fn(),
    onTestConnection: vi.fn(),
    onRequestDisconnect: vi.fn(),
    onCodexConnect: vi.fn(),
    saving: false,
    testing: false,
    codexConnecting: false,
    message: null,
    advancedOpen: false,
    onToggleAdvanced: vi.fn(),
    options: {},
    onOptionsChange: vi.fn(),
    defaultOpen: true,
    ...overrides,
  };
}

describe('ProviderRow', () => {
  it('starts collapsed in long lists and opens the key form on «Add key»', () => {
    render(<ProviderRow {...makeProps({ defaultOpen: false })} />);
    expect(screen.queryByLabelText('OpenAI API key')).toBeNull();
    const add = screen.getByRole('button', { name: 'Add key' });
    expect(add).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(add);
    expect(screen.getByLabelText('OpenAI API key')).toBeInTheDocument();
  });

  it('stays open while a key is typed even when collapsed by default', () => {
    render(<ProviderRow {...makeProps({ defaultOpen: false, apiKey: 'sk-1' })} />);
    expect(screen.getByLabelText('OpenAI API key')).toBeInTheDocument();
  });

  it('shows the connect form when not connected', () => {
    render(<ProviderRow {...makeProps()} />);
    expect(screen.getByText('OpenAI')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Paste your OPENAI_API_KEY...')).toBeInTheDocument();
    expect(screen.getByText('Connect')).toBeInTheDocument();
  });

  it('calls onConnect when the API key is present', () => {
    const onConnect = vi.fn();
    render(<ProviderRow {...makeProps({ apiKey: 'sk-test', onConnect })} />);
    fireEvent.click(screen.getByText('Connect'));
    expect(onConnect).toHaveBeenCalledOnce();
  });

  it('shows the masked credential and Disconnect when connected', () => {
    render(<ProviderRow {...makeProps({ isConnected: true, maskedKey: 'sk-...abcd' })} />);
    expect(screen.getByText('sk-...abcd')).toBeInTheDocument();
    expect(screen.getByText('Disconnect')).toBeInTheDocument();
    expect(screen.queryByText('Connect')).not.toBeInTheDocument();
  });

  it('calls onRequestDisconnect when the Disconnect button is clicked', () => {
    const onRequestDisconnect = vi.fn();
    render(
      <ProviderRow
        {...makeProps({ isConnected: true, maskedKey: 'sk-...abcd', onRequestDisconnect })}
      />
    );
    fireEvent.click(screen.getByText('Disconnect'));
    expect(onRequestDisconnect).toHaveBeenCalledOnce();
  });

  it('offers ChatGPT OAuth for the openai provider', () => {
    render(<ProviderRow {...makeProps()} />);
    expect(screen.getByText('Sign in with OpenAI')).toBeInTheDocument();
  });

  it('shows a healthy dot when the connected provider is operational', () => {
    render(
      <ProviderRow
        {...makeProps({
          isConnected: true,
          maskedKey: 'sk-...x',
          health: { ok: true, checkedAt: 1 },
        })}
      />
    );
    expect(screen.getByLabelText('Provider operational')).toBeInTheDocument();
  });

  it('a failed probe says why in words (dot label and a line), never the raw error', () => {
    render(
      <ProviderRow
        {...makeProps({
          isConnected: true,
          maskedKey: 'sk-...x',
          health: { ok: false, error: 'API key invalid', checkedAt: 1 },
        })}
      />
    );
    const why = 'The provider rejected the key. Check that it is complete and active.';
    expect(screen.getByLabelText(`Provider unavailable: ${why}`)).toBeInTheDocument();
    expect(screen.getByText(why)).toBeInTheDocument();
    expect(screen.queryByText(/API key invalid/)).toBeNull();
    // Never a red «Connected»: a failing key says so in its own words.
    expect(screen.queryByText('Connected')).not.toBeInTheDocument();
    expect(screen.getByText('Connection error').closest('.provider__state')).toHaveAttribute(
      'data-tone',
      'error'
    );
  });

  it('«Connected» uses the success tone (also while checking)', () => {
    render(
      <ProviderRow
        {...makeProps({ isConnected: true, maskedKey: 'sk-...x', healthLoading: true })}
      />
    );
    expect(screen.getByText('Connected').closest('.provider__state')).toHaveAttribute(
      'data-tone',
      'ok'
    );
  });

  it('shows a checking dot while health is still loading', () => {
    render(
      <ProviderRow
        {...makeProps({ isConnected: true, maskedKey: 'sk-...x', healthLoading: true })}
      />
    );
    expect(screen.getByLabelText('Checking provider status')).toBeInTheDocument();
  });

  it('labels the key input and links to the provider key page', () => {
    render(<ProviderRow {...makeProps()} />);
    expect(screen.getByLabelText('OpenAI API key')).toBeInTheDocument();
    const link = screen.getByRole('link', { name: /get a openai api key/i });
    expect(link).toHaveAttribute('href', 'https://platform.openai.com/api-keys');
    expect(link).toHaveAttribute('target', '_blank');
    expect(screen.getByTestId('provider-get-key-openai').textContent).toMatch(
      /billed by OpenAI, not by Roundtable/
    );
  });

  it('shows no key link for providers without a known key page', () => {
    render(<ProviderRow {...makeProps({ provider: { ...provider, id: 'some-gateway' } })} />);
    expect(screen.queryByTestId('provider-get-key-some-gateway')).toBeNull();
  });

  it('announces connect errors to assistive tech', () => {
    render(<ProviderRow {...makeProps({ message: { text: 'Invalid key', type: 'error' } })} />);
    expect(screen.getByRole('alert')).toHaveTextContent('Invalid key');
  });

  it('renders no health dot when disconnected', () => {
    render(<ProviderRow {...makeProps({ isConnected: false })} />);
    expect(screen.queryByLabelText('Provider operational')).not.toBeInTheDocument();
  });

  it('switches a connected provider on and off without disconnecting it', () => {
    const onToggleEnabled = vi.fn();
    const onRequestDisconnect = vi.fn();
    render(
      <ProviderRow
        {...makeProps({
          isConnected: true,
          maskedKey: 'sk-...1234',
          enabled: true,
          onToggleEnabled,
          onRequestDisconnect,
          modelSummary: { total: 51, active: 3 },
        })}
      />
    );
    expect(screen.getByText(/3 of 51 models active/)).toBeInTheDocument();
    const toggle = screen.getByRole('switch', { name: 'OpenAI active' });
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(toggle);
    expect(onToggleEnabled).toHaveBeenCalledWith(false);
    expect(onRequestDisconnect).not.toHaveBeenCalled();
  });

  it('an inactive provider says so and hides its health dot', () => {
    render(
      <ProviderRow
        {...makeProps({
          isConnected: true,
          enabled: false,
          onToggleEnabled: vi.fn(),
          health: { ok: true, checkedAt: 1 },
        })}
      />
    );
    expect(screen.getAllByText('Inactive').length).toBeGreaterThan(0);
    expect(screen.queryByText('Connected')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Provider operational')).not.toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'OpenAI active' })).toHaveAttribute(
      'aria-checked',
      'false'
    );
  });
});
