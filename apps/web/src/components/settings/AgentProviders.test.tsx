import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentProviders, type AgentsView } from './AgentProviders';

const http = vi.hoisted(() => ({ apiGet: vi.fn(), apiPut: vi.fn() }));
vi.mock('../../lib/api-client', () => ({ apiGet: http.apiGet, apiPut: http.apiPut }));

const RUNNING: AgentsView = {
  enabled: true,
  computer: 'running',
  agents: [
    { id: 'claude-code', label: 'Claude Code', installed: true, signedIn: true, on: false },
    { id: 'codex', label: 'Codex', installed: false, signedIn: false, on: false },
  ],
};

describe('AgentProviders («Agentes de tu computadora»)', () => {
  beforeEach(() => {
    http.apiGet.mockReset();
    http.apiPut.mockReset();
  });

  it('renders nothing when the instance has it off', async () => {
    http.apiGet.mockResolvedValue({ enabled: false, computer: 'none', agents: [] });
    const { container } = render(<AgentProviders />);
    await waitFor(() => expect(http.apiGet).toHaveBeenCalledWith('/providers/agents'));
    expect(container).toBeEmptyDOMElement();
  });

  it('one switch per agent; a missing one cannot be turned on', async () => {
    http.apiGet.mockResolvedValue(RUNNING);
    render(<AgentProviders />);
    const switches = await screen.findAllByRole('switch');
    expect(switches).toHaveLength(2);
    expect(switches[0]).toBeEnabled();
    expect(switches[1]).toBeDisabled();
    expect(screen.getByText('Signed in')).toBeInTheDocument();
    expect(screen.getByText('Not installed')).toBeInTheDocument();
  });

  it('turning an agent on saves it; Roundtable decides the rest', async () => {
    http.apiGet.mockResolvedValue(RUNNING);
    http.apiPut.mockResolvedValue({ id: 'claude-code', on: true });
    render(<AgentProviders />);
    const [claude] = await screen.findAllByRole('switch');
    await userEvent.click(claude!);
    expect(http.apiPut).toHaveBeenCalledWith('/providers/agents/claude-code', { on: true });
    expect(claude).toHaveAttribute('aria-checked', 'true');
  });

  it('a failed save puts the switch back and says so', async () => {
    http.apiGet.mockResolvedValue(RUNNING);
    http.apiPut.mockRejectedValue(new Error('500'));
    render(<AgentProviders />);
    const [claude] = await screen.findAllByRole('switch');
    await userEvent.click(claude!);
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(claude).toHaveAttribute('aria-checked', 'false');
  });
});
