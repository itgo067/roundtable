import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ConnectorsSection } from './ConnectorsSection';
import type { McpServerView } from '../../hooks/useMcpServers';
import type {
  GoogleIntegrationStatus,
  UseGoogleIntegration,
} from '../../hooks/useGoogleIntegration';
import type { GoogleOAuthNotice } from './GoogleConnector';

const hook = vi.hoisted(() => ({ useMcpServers: vi.fn(), useConnectorDirectory: vi.fn() }));
vi.mock('../../hooks/useMcpServers', () => ({ useMcpServers: hook.useMcpServers }));
vi.mock('../../hooks/useConnectorDirectory', () => ({
  useConnectorDirectory: hook.useConnectorDirectory,
}));

const directoryFns = {
  connect: vi.fn(),
  refetch: vi.fn(),
  dismissNotice: vi.fn(),
  setQuery: vi.fn(),
  setCategory: vi.fn(),
  loadMore: vi.fn(),
};
function directoryValue(overrides: Record<string, unknown> = {}) {
  return {
    entries: [
      {
        id: 'linear',
        name: 'Linear',
        mark: 'Li',
        category: 'projects',
        description: { es: 'Issues y proyectos.', en: 'Issues and projects.' },
        url: 'https://mcp.linear.app/mcp',
        docs: 'https://linear.app/docs/mcp',
        adminApproval: false,
        serverId: null,
        toolCount: 0,
        enabledToolCount: 0,
        lastError: null,
      },
      {
        id: 'notion',
        name: 'Notion',
        mark: 'N',
        category: 'docs',
        description: { es: 'Páginas.', en: 'Pages.' },
        url: 'https://mcp.notion.com/mcp',
        docs: 'https://developers.notion.com/docs/mcp',
        adminApproval: false,
        serverId: 'srv-notion',
        toolCount: 7,
        enabledToolCount: 6,
        lastError: null,
      },
    ],
    total: 2,
    categories: { projects: 1, docs: 1 },
    unlisted: [],
    query: '',
    category: '',
    loadingMore: false,
    loading: false,
    error: null,
    pending: null,
    notice: null,
    ...directoryFns,
    ...overrides,
  };
}

const server: McpServerView = {
  id: 'srv-1',
  name: 'GitHub',
  slug: 'github',
  url: 'https://mcp.example.com/mcp',
  transport: 'auto',
  enabled: true,
  auth: { type: 'bearer', headerName: null, masked: 'ghp_...1234' },
  toolsFetchedAt: '2026-11-08T00:00:00.000Z',
  lastError: null,
  tools: [
    {
      name: 'search',
      title: null,
      description: 'Search issues',
      exposedName: 'mcp__github__search',
      readOnly: true,
      destructive: false,
      enabled: true,
      autoApproved: false,
      offered: true,
      needsApproval: false,
    },
    {
      name: 'create_issue',
      title: null,
      description: 'Create an issue',
      exposedName: 'mcp__github__create_issue',
      readOnly: false,
      destructive: false,
      enabled: true,
      autoApproved: false,
      offered: true,
      needsApproval: true,
    },
  ],
};

const fns = {
  refetch: vi.fn(),
  refreshTools: vi.fn(),
  createServer: vi.fn(),
  updateServer: vi.fn(),
  deleteServer: vi.fn(),
  setTool: vi.fn(),
  testConfig: vi.fn(),
};

function mcpValue(overrides: Record<string, unknown> = {}) {
  return {
    servers: [server],
    allowPrivateNetworks: false,
    loading: false,
    error: null,
    busyId: null,
    ...fns,
    ...overrides,
  };
}

function google(
  status: Partial<GoogleIntegrationStatus> | null,
  overrides: Partial<UseGoogleIntegration> = {}
): UseGoogleIntegration {
  return {
    status: status
      ? {
          available: true,
          gmailAvailable: false,
          connected: false,
          email: null,
          connectedAt: null,
          calendar: false,
          gmail: false,
          needsReconnect: false,
          ...status,
        }
      : null,
    loading: false,
    busy: false,
    error: false,
    connect: vi.fn(async () => undefined),
    disconnect: vi.fn(async () => undefined),
    refetch: vi.fn(),
    ...overrides,
  };
}

function renderSection(
  integration: UseGoogleIntegration = google({}),
  notice: GoogleOAuthNotice | null = null,
  onDismissNotice = vi.fn()
) {
  return render(
    <ConnectorsSection
      headingId="h"
      google={integration}
      notice={notice}
      onDismissNotice={onDismissNotice}
    />
  );
}

describe('ConnectorsSection (Integrations + MCP unified)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    hook.useMcpServers.mockReturnValue(mcpValue());
    hook.useConnectorDirectory.mockReturnValue(directoryValue());
    fns.setTool.mockResolvedValue(server);
    fns.refreshTools.mockResolvedValue({ ok: true, server });
  });

  it('lists Google Calendar and every MCP server in one Connectors list', () => {
    renderSection();
    expect(screen.getByRole('heading', { level: 2, name: 'Connectors' })).toBeInTheDocument();
    const list = screen.getByRole('list', { name: 'Your other connectors' });
    const items = Array.from(list.children) as HTMLElement[];
    expect(items).toHaveLength(2);
    expect(within(items[0]!).getByRole('heading', { name: 'Google Calendar' })).toBeInTheDocument();
    expect(within(items[0]!).getByText('Built in')).toBeInTheDocument();
    expect(within(items[1]!).getByRole('heading', { name: 'GitHub' })).toBeInTheDocument();
    expect(within(items[1]!).getByText('MCP')).toBeInTheDocument();
    // «Conector personalizado» is part of the same section.
    expect(screen.getByRole('heading', { name: 'Not in the list?' })).toBeInTheDocument();
  });

  it('hides the Google connector when the instance does not offer it', () => {
    renderSection(google({ available: false }));
    expect(screen.queryByRole('heading', { name: 'Google Calendar' })).toBeNull();
    expect(screen.getByRole('heading', { name: 'GitHub' })).toBeInTheDocument();
  });

  it('with nothing connected shows the directory, «Add by URL» and the custom connector', () => {
    hook.useMcpServers.mockReturnValue(mcpValue({ servers: [] }));
    renderSection(google({ available: false }));
    expect(screen.queryByRole('list', { name: 'Your other connectors' })).not.toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Connectors directory' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add by URL' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'With a token' })).toBeInTheDocument();
  });

  describe('directory', () => {
    it('shows each service with «Connect», or its tool count and «Manage» once connected', () => {
      renderSection(google({ available: false }));
      const grid = screen.getByRole('list', { name: 'Connectors directory' });
      const cards = within(grid).getAllByRole('listitem');
      expect(cards).toHaveLength(2);
      expect(within(cards[0]!).getByRole('heading', { name: 'Linear' })).toBeInTheDocument();
      expect(within(cards[0]!).getByText('Projects')).toBeInTheDocument();
      expect(within(cards[0]!).getByText('Issues and projects.')).toBeInTheDocument();
      expect(within(cards[1]!).getByText('Connected · 6 tools')).toBeInTheDocument();
      expect(within(cards[1]!).getByRole('button', { name: 'Manage Notion' })).toBeInTheDocument();
    });

    it('«Connect» starts the OAuth popup for that entry', async () => {
      renderSection(google({ available: false }));
      await userEvent.click(screen.getByRole('button', { name: 'Connect Linear' }));
      expect(directoryFns.connect).toHaveBeenCalledWith({ catalogId: 'linear' }, 'linear');
    });

    it('«Manage» opens the tools with per-tool approval and «Reconnect»', async () => {
      const notion: McpServerView = {
        ...server,
        id: 'srv-notion',
        name: 'Notion',
        catalogId: 'notion',
        auth: { type: 'oauth', headerName: null, masked: null },
      };
      hook.useMcpServers.mockReturnValue(mcpValue({ servers: [server, notion] }));
      renderSection(google({ available: false }));
      // Directory servers do not repeat in «Your other connectors».
      const yours = screen.getByRole('list', { name: 'Your other connectors' });
      expect(within(yours).queryByRole('heading', { name: 'Notion' })).not.toBeInTheDocument();
      await userEvent.click(screen.getByRole('button', { name: 'Manage Notion' }));
      const dialog = screen.getByRole('dialog', { name: 'Manage Notion' });
      expect(within(dialog).getAllByRole('radio', { name: 'Always allow' })).toHaveLength(1);
      await userEvent.click(within(dialog).getByRole('button', { name: 'Reconnect' }));
      expect(directoryFns.connect).toHaveBeenCalledWith({ serverId: 'srv-notion' }, 'srv-notion');
    });

    it('searches, filters by category and shows more (MCP Registry entries)', async () => {
      const registry = {
        id: 'reg:io.example-mcp',
        name: 'Example Notes',
        mark: 'EN',
        category: 'other',
        description: { es: '', en: 'Notes from the registry.' },
        url: 'https://mcp.example.io/mcp',
        docs: 'https://example.io',
        adminApproval: false,
        source: 'registry',
        auth: 'oauth',
        logo: { kind: 'img', url: '/api/mcp/directory/reg%3Aio.example-mcp/icon' },
        serverId: null,
        toolCount: 0,
        enabledToolCount: 0,
        lastError: null,
      };
      const base = directoryValue();
      hook.useConnectorDirectory.mockReturnValue(
        directoryValue({
          entries: [...(base.entries as unknown[]), registry],
          total: 120,
          categories: { projects: 1, docs: 1, other: 118 },
        })
      );
      renderSection(google({ available: false }));
      // Registry text is English only: the card falls back to it.
      expect(screen.getByText('Notes from the registry.')).toBeInTheDocument();
      fireEvent.change(screen.getByRole('searchbox', { name: 'Search connectors' }), {
        target: { value: 'notes' },
      });
      expect(directoryFns.setQuery).toHaveBeenCalledWith('notes');
      const chips = screen.getByRole('group', { name: 'Filter by category' });
      expect(within(chips).getByRole('button', { name: 'All' })).toHaveAttribute(
        'aria-pressed',
        'true'
      );
      // Only categories present in the directory, in chip order.
      expect(
        within(chips)
          .getAllByRole('button')
          .map((b) => b.textContent)
      ).toEqual(['All', 'Projects', 'Notes and docs', 'Other']);
      await userEvent.click(within(chips).getByRole('button', { name: 'Other' }));
      expect(directoryFns.setCategory).toHaveBeenCalledWith('other');
      await userEvent.click(screen.getByRole('button', { name: 'Show more (117)' }));
      expect(directoryFns.loadMore).toHaveBeenCalled();
    });

    it('says when nothing matches the search', () => {
      hook.useConnectorDirectory.mockReturnValue(
        directoryValue({ entries: [], total: 0, query: 'zzz' })
      );
      renderSection(google({ available: false }));
      expect(screen.getByText('0 connectors')).toBeInTheDocument();
      expect(screen.getByText(/No connectors match/)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Show more/ })).not.toBeInTheDocument();
    });

    it('a connected server whose entry left the directory joins «Your other connectors»', () => {
      const gone: McpServerView = {
        ...server,
        id: 'srv-gone',
        name: 'Gone',
        catalogId: 'reg:io.gone-mcp',
        auth: { type: 'oauth', headerName: null, masked: null },
      };
      hook.useMcpServers.mockReturnValue(mcpValue({ servers: [server, gone] }));
      hook.useConnectorDirectory.mockReturnValue(directoryValue({ unlisted: ['reg:io.gone-mcp'] }));
      renderSection(google({ available: false }));
      const yours = screen.getByRole('list', { name: 'Your other connectors' });
      expect(within(yours).getByRole('heading', { name: 'Gone' })).toBeInTheDocument();
    });

    it('«Add by URL» connects any OAuth server', async () => {
      renderSection(google({ available: false }));
      await userEvent.click(screen.getByRole('button', { name: 'Add by URL' }));
      await userEvent.type(screen.getByLabelText('Name'), 'Mine');
      await userEvent.type(screen.getByLabelText('Server URL'), 'https://mcp.mine.dev/mcp');
      await userEvent.click(screen.getByRole('button', { name: 'Connect' }));
      expect(directoryFns.connect).toHaveBeenCalledWith(
        { url: 'https://mcp.mine.dev/mcp', name: 'Mine' },
        'url'
      );
    });
  });

  describe('Google Calendar', () => {
    it('connects when not connected (Gmail hidden unless enabled)', async () => {
      const value = google({});
      renderSection(value);
      expect(screen.getByText('Not connected')).toBeInTheDocument();
      expect(screen.queryByText(/Gmail: read-only/)).not.toBeInTheDocument();
      await userEvent.click(screen.getByRole('button', { name: 'Connect' }));
      expect(value.connect).toHaveBeenCalled();
    });

    it('shows the account and permissions, and confirms before disconnecting', async () => {
      const value = google({
        connected: true,
        email: 'a@gmail.com',
        calendar: true,
        gmailAvailable: true,
        gmail: true,
      });
      renderSection(value);
      expect(
        screen.getByRole('heading', { name: 'Google Calendar and Gmail' })
      ).toBeInTheDocument();
      expect(screen.getByText('Connected as a@gmail.com')).toBeInTheDocument();
      expect(screen.getByText('Gmail: read-only')).toBeInTheDocument();
      expect(screen.getAllByText('Granted')).toHaveLength(2);
      expect(screen.queryByRole('button', { name: 'Connect' })).not.toBeInTheDocument();

      await userEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
      expect(screen.getByRole('dialog', { name: 'Disconnect Google?' })).toBeInTheDocument();
      await userEvent.click(screen.getAllByRole('button', { name: 'Disconnect' }).at(-1)!);
      expect(value.disconnect).toHaveBeenCalled();
    });

    it('asks to reconnect when Gmail became available later', () => {
      renderSection(
        google({ connected: true, calendar: true, gmailAvailable: true, needsReconnect: true })
      );
      expect(screen.getByRole('button', { name: 'Reconnect' })).toBeInTheDocument();
      expect(screen.getByText('Needs reconnecting')).toBeInTheDocument();
      expect(screen.getByText(/Reconnect to grant it/)).toBeInTheDocument();
    });

    it('announces the OAuth result and maps unknown reasons to a generic message', async () => {
      const onDismiss = vi.fn();
      const { rerender } = renderSection(
        google({}),
        { type: 'error', reason: 'access_denied' },
        onDismiss
      );
      expect(screen.getByRole('status')).toHaveTextContent(
        'You cancelled the connection on Google.'
      );
      rerender(
        <ConnectorsSection
          headingId="h"
          google={google({})}
          notice={{ type: 'error', reason: '<script>' }}
          onDismissNotice={onDismiss}
        />
      );
      expect(screen.getByRole('status')).toHaveTextContent(
        'Could not complete the Google connection'
      );
      await userEvent.click(screen.getByRole('button', { name: 'Dismiss notification' }));
      expect(onDismiss).toHaveBeenCalled();
    });
  });

  describe('MCP connectors', () => {
    it('shows tools with per-tool «Always ask / Always allow» and on/off', () => {
      renderSection();
      expect(screen.getByText('2 of 2 tools available to the assistant')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Show tools' }));
      expect(screen.getByText('Read-only')).toBeInTheDocument();
      expect(screen.getByText('Can modify data')).toBeInTheDocument();
      expect(screen.getByText('Asks before every use')).toBeInTheDocument();
      // Read-only tools have no approval choice; write tools do.
      expect(screen.queryByRole('radiogroup', { name: 'Approval for search' })).toBeNull();
      const approval = screen.getByRole('radiogroup', { name: 'Approval for create_issue' });
      expect(within(approval).getByRole('radio', { name: 'Always ask' })).toHaveAttribute(
        'aria-checked',
        'true'
      );
      fireEvent.click(within(approval).getByRole('radio', { name: 'Always allow' }));
      expect(fns.setTool).toHaveBeenCalledWith('srv-1', 'create_issue', { autoApprove: true });
      fireEvent.click(screen.getByRole('switch', { name: 'Enable tool search' }));
      expect(fns.setTool).toHaveBeenCalledWith('srv-1', 'search', { enabled: false });
    });

    it('pauses a server and tests the connection again', () => {
      fns.updateServer.mockResolvedValue(server);
      renderSection();
      fireEvent.click(screen.getByRole('switch', { name: 'Use server GitHub' }));
      expect(fns.updateServer).toHaveBeenCalledWith('srv-1', { enabled: false });
      fireEvent.click(screen.getByRole('button', { name: 'Test and refresh' }));
      expect(fns.refreshTools).toHaveBeenCalledWith('srv-1');
    });

    it('adds a custom connector with a URL and token, then refreshes its tools', async () => {
      hook.useMcpServers.mockReturnValue(mcpValue({ servers: [] }));
      fns.createServer.mockResolvedValue({ ...server, id: 'srv-new' });
      renderSection();
      fireEvent.click(screen.getByRole('button', { name: 'With a token' }));
      fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'GitHub' } });
      fireEvent.change(screen.getByLabelText('Server URL'), {
        target: { value: 'https://mcp.example.com/mcp' },
      });
      fireEvent.change(screen.getByLabelText('Authentication'), { target: { value: 'bearer' } });
      expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled(); // token missing
      fireEvent.change(screen.getByLabelText('Token'), { target: { value: 'tok' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() =>
        expect(fns.createServer).toHaveBeenCalledWith({
          name: 'GitHub',
          url: 'https://mcp.example.com/mcp',
          transport: 'auto',
          auth: { type: 'bearer', secret: 'tok' },
        })
      );
      await waitFor(() => expect(fns.refreshTools).toHaveBeenCalledWith('srv-new'));
    });

    it('edits in place and tests an unsaved configuration', async () => {
      fns.testConfig.mockResolvedValue({ ok: false, error: 'Timed out' });
      renderSection();
      fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
      expect(screen.getByLabelText('Token')).toHaveAttribute(
        'placeholder',
        'Leave empty to keep the saved one (ghp_...1234)'
      );
      fireEvent.click(screen.getByRole('button', { name: 'Test connection' }));
      await waitFor(() =>
        expect(fns.testConfig).toHaveBeenCalledWith(
          {
            name: 'GitHub',
            url: 'https://mcp.example.com/mcp',
            transport: 'auto',
            auth: { type: 'bearer' },
          },
          'srv-1'
        )
      );
      expect(await screen.findByText('Could not connect: Timed out')).toBeInTheDocument();
    });

    it('asks for confirmation before removing a connector', async () => {
      fns.deleteServer.mockResolvedValue(undefined);
      renderSection();
      fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
      expect(screen.getByRole('dialog', { name: 'Remove connector' })).toBeInTheDocument();
      fireEvent.click(screen.getAllByRole('button', { name: 'Remove' }).at(-1)!);
      await waitFor(() => expect(fns.deleteServer).toHaveBeenCalledWith('srv-1'));
    });
  });
});
