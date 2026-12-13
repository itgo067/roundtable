import { describe, it, expect } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { GenericToolCard } from './GenericToolCard';
import { PythonRunCard } from './PythonRunCard';
import { ToolCards, TOOL_CARDS, getToolCard, groupToolCalls, splitToolCalls } from './registry';
import { WebSearchCard } from './WebSearchCard';

describe('tool-card registry', () => {
  it('maps the built-in tools to their cards', () => {
    expect(Object.keys(TOOL_CARDS).sort()).toEqual([
      'agenda_cancel_event',
      'agenda_create_event',
      'agenda_free_slots',
      'agenda_list',
      'agenda_update_event',
      'browse',
      'cancel_reminder',
      'contact_find',
      'contact_upsert',
      'create_calendar_event',
      'create_file',
      'create_note',
      'create_reminder',
      'delete_note',
      'list_calendar_events',
      'list_notes',
      'list_reminders',
      'load_skill',
      'read_email',
      'run_python',
      'search_notes',
      'snooze_reminder',
      'task_add',
      'task_complete',
      'task_list',
      'task_update',
      'todo_write',
      'update_note',
      'update_reminder',
      'web_search',
    ]);
    expect(getToolCard('web_search')).toBe(WebSearchCard);
    expect(getToolCard('run_python')).toBe(PythonRunCard);
  });

  it('falls back to the generic card for unknown tools (incl. prototype keys)', () => {
    expect(getToolCard('calendar_lookup')).toBe(GenericToolCard);
    expect(getToolCard('toString')).toBe(GenericToolCard);
  });

  it('groups calls per tool in order of first appearance', () => {
    const groups = groupToolCalls([
      { name: 'run_python', args: { code: '1' } },
      { name: 'web_search', args: { query: 'a' } },
      { name: 'run_python', args: { code: '2' } },
    ]);
    expect(groups.map(([name, calls]) => [name, calls.length])).toEqual([
      ['run_python', 2],
      ['web_search', 1],
    ]);
  });

  it('renders one card per tool, using the generic card for unregistered tools', async () => {
    render(
      <ToolCards
        toolCalls={[
          { name: 'run_python', args: { code: 'print(1)' }, result: { stdout: '1\n' } },
          { name: 'unit_convert', args: { from: 'km', to: 'mi' }, result: { value: 0.62 } },
          { name: 'unit_convert', args: { from: 'kg', to: 'lb' } },
        ]}
      />
    );
    expect(screen.getByRole('article', { name: /I ran an analysis/i })).toBeInTheDocument();
    const generic = screen.getByRole('button', {
      name: /^I used Unit convert \(2 times\)/i,
    });
    expect(generic).toHaveAttribute('aria-expanded', 'false');

    await userEvent.click(generic);
    expect(generic).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText(/"value": 0.62/)).toBeInTheDocument();
    // The second call has no result yet: it shows the pending label.
    expect(screen.getByText('Running…')).toBeInTheDocument();
    expect(screen.getAllByText('Input')).toHaveLength(2);
  });

  it('renders a created reminder as the landing reminder card', () => {
    render(
      <MemoryRouter>
        <ToolCards
          toolCalls={[
            {
              name: 'create_reminder',
              args: {},
              result: {
                status: 'created',
                reminder: { text: 'Pay rent', dueAtLocal: '2026-11-09 16:00' },
                warning: 'no delivery',
              },
            },
          ]}
        />
      </MemoryRouter>
    );
    const card = screen.getByRole('article');
    expect(card).toHaveTextContent('Reminder');
    expect(card).toHaveTextContent('Pay rent');
    expect(card).toHaveTextContent('2026-11-09 16:00');
    expect(screen.getByText('Delivery is not configured on this server')).toBeInTheDocument();
  });

  it('splits a turn into plan, skills, inline calls and results', () => {
    const { plan, skills, inline, results } = splitToolCalls([
      { name: 'todo_write', args: {} },
      { name: 'load_skill', args: { name: 'deep-research' } },
      { name: 'web_search', args: { query: 'q' } },
      { name: 'create_reminder', result: { status: 'needs_clarification', message: 'When?' } },
      { name: 'mcp__github__create_issue', args: {} },
      { name: 'suggest_mode', args: { mode: 'council' } },
    ]);
    expect(plan.map((c) => c.name)).toEqual(['todo_write']);
    expect(skills.map((c) => c.name)).toEqual(['load_skill']);
    expect(results.map((c) => c.name)).toEqual(['web_search']);
    // A question for the user stays in the turn, never in the cards column.
    expect(inline.map((c) => c.name)).toEqual(['create_reminder', 'mcp__github__create_issue']);
  });
});
