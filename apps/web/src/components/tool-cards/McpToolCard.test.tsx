import { describe, it, expect } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { vi } from 'vitest';
import { getToolCard } from './registry';
import { McpToolCard, parseMcpToolName } from './McpToolCard';

describe('McpToolCard', () => {
  it('is picked for every mcp__ tool through the prefix registry', () => {
    expect(getToolCard('mcp__github__search_issues')).toBe(McpToolCard);
  });

  it('parses namespaced names', () => {
    expect(parseMcpToolName('mcp__github__search__issues')).toEqual({
      server: 'github',
      tool: 'search__issues',
    });
    expect(parseMcpToolName('web_search')).toBeNull();
  });

  it('labels the call with the server display name from the result', () => {
    render(
      <McpToolCard
        toolName="mcp__github__search"
        calls={[
          {
            name: 'mcp__github__search',
            args: { q: 'bug' },
            result: { server: 'GitHub', tool: 'search', untrusted: true, content: '[]' },
          },
        ]}
      />
    );
    expect(screen.getByRole('button', { name: /Search on GitHub/ })).toBeInTheDocument();
  });

  it('falls back to the slug while the call is running', () => {
    render(
      <McpToolCard
        toolName="mcp__github__search"
        calls={[{ name: 'mcp__github__search', args: {} }]}
      />
    );
    expect(screen.getByRole('button', { name: /Search on github/ })).toBeInTheDocument();
  });
});

const post = vi.hoisted(() => vi.fn());
vi.mock('../../lib/api-client', () => ({ apiPost: post }));

describe('McpToolCard approval', () => {
  const request = {
    name: 'approval.request',
    data: {
      toolName: 'mcp__gh__create_issue',
      callId: 'call-1',
      conversationId: 'conv-1',
      server: 'GitHub',
      tool: 'create_issue',
      destructive: false,
      argsSummary: 'title: Bug',
    },
  };

  it('renders the full arguments in a scrollable monospace block', () => {
    const long = `{\n  "body": "${'x'.repeat(2000)}HIDDEN-TAIL"\n}`;
    render(
      <McpToolCard
        toolName="mcp__gh__create_issue"
        calls={[
          {
            name: 'mcp__gh__create_issue',
            args: {},
            events: [{ ...request, data: { ...request.data, argsSummary: long } }],
          },
        ]}
      />
    );
    const block = screen.getByLabelText('The exact data it will send');
    expect(block.textContent).toContain('HIDDEN-TAIL');
    expect(block.style.overflow).toBe('auto');
  });

  it('shows Allow / Deny and posts the decision scoped to the call and conversation', async () => {
    post.mockResolvedValue({ ok: true });
    render(
      <McpToolCard
        toolName="mcp__gh__create_issue"
        calls={[{ name: 'mcp__gh__create_issue', args: { title: 'Bug' }, events: [request] }]}
      />
    );
    // Human words, never the snake_case id or «MCP server».
    expect(screen.getByText('It wants to use «Create issue» in GitHub.')).toBeInTheDocument();
    expect(screen.getByText('Connector · GitHub')).toBeInTheDocument();
    expect(screen.queryByText(/create_issue|MCP/)).toBeNull();
    expect(screen.getByText(/title: Bug/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Allow' }));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith('/mcp/approvals/call-1', {
        approved: true,
        conversationId: 'conv-1',
      })
    );
  });

  it('shows the outcome once resolved and no buttons', () => {
    render(
      <McpToolCard
        toolName="mcp__gh__create_issue"
        calls={[
          {
            name: 'mcp__gh__create_issue',
            events: [
              request,
              { name: 'approval.resolved', data: { callId: 'call-1', outcome: 'denied' } },
            ],
          },
        ]}
      />
    );
    expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull();
    expect(screen.getByText('You denied this action.')).toBeInTheDocument();
  });
});
