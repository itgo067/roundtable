import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { localDayKey } from '../../lib/agenda-format';
import { BellPanel } from './BellPanel';

const api = vi.hoisted(() => ({
  unreadCount: vi.fn(),
  notifications: vi.fn(),
  agenda: vi.fn(),
  setTaskDone: vi.fn(),
  snoozeReminder: vi.fn(),
  reminderDone: vi.fn(),
  markRead: vi.fn(),
  markAllRead: vi.fn(),
  cancelReminder: vi.fn(),
}));
vi.mock('../../lib/assistant-api', async (orig) => ({
  ...(await orig<typeof import('../../lib/assistant-api')>()),
  assistantApi: api,
}));

beforeEach(() => {
  localStorage.setItem('token', 't');
  api.unreadCount.mockResolvedValue({ count: 0 });
  api.notifications.mockResolvedValue({ items: [], unreadCount: 0 });
  api.agenda.mockResolvedValue({
    days: [],
    overdueTasks: [
      {
        id: 'o1',
        title: 'Renew the domain',
        notes: null,
        list: null,
        parentId: null,
        due: '2026-11-07T00:00:00.000Z',
        dueLocal: '2026-11-07',
        dueAllDay: true,
        priority: 0,
        status: 'pending',
        completedAt: null,
        overdue: true,
      },
    ],
  });
});

describe('BellPanel · Hoy', () => {
  it('an overdue task reads its day in words, like Pendientes, never the raw date', async () => {
    render(
      <MemoryRouter>
        <BellPanel feedItems={[]} />
      </MemoryRouter>
    );
    fireEvent.click(screen.getByRole('button', { name: /tasks and notifications/i }));
    await waitFor(() => expect(screen.getByText('Renew the domain')).toBeInTheDocument());
    expect(screen.queryByText('2026-11-07')).toBeNull();
    expect(screen.getByText(/Sat, Nov 7/)).toBeInTheDocument();
  });
});

function DraftProbe() {
  const state = useLocation().state as { draft?: string } | null;
  return <p data-testid="draft">{state?.draft}</p>;
}

describe('BellPanel · failures and actions', () => {
  it('a failed load is one line with ONE «Try again», never an error over a skeleton', async () => {
    api.agenda.mockRejectedValueOnce(new Error('500'));
    render(
      <MemoryRouter>
        <BellPanel feedItems={[]} />
      </MemoryRouter>
    );
    fireEvent.click(screen.getByRole('button', { name: /tasks and notifications/i }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent("We couldn't load this section.");
    expect(document.querySelector('.bell__panel [aria-busy="true"]')).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Try again' })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(screen.getByText('Renew the domain')).toBeInTheDocument();
  });

  it('«Change in chat» drafts the reminder time in words, never the raw timestamp', async () => {
    const day = localDayKey();
    api.agenda.mockResolvedValueOnce({
      status: 'ok',
      from: day,
      to: day,
      timezone: 'UTC',
      overdueTasks: [],
      days: [
        {
          day,
          events: [],
          tasks: [],
          reminders: [
            {
              id: 'r1',
              text: 'Call Ana',
              dueAt: `${day}T16:00:00.000Z`,
              dueAtLocal: `${day}T16:00:00`,
              timezone: 'UTC',
              status: 'pending',
            },
          ],
        },
      ],
    });
    render(
      <MemoryRouter initialEntries={['/c/x']}>
        <Routes>
          <Route path="/c/x" element={<BellPanel feedItems={[]} />} />
          <Route path="/" element={<DraftProbe />} />
        </Routes>
      </MemoryRouter>
    );
    fireEvent.click(screen.getByRole('button', { name: /tasks and notifications/i }));
    fireEvent.click(
      await screen.findByRole('button', { name: 'Change reminder in chat: Call Ana' })
    );
    const draft = await screen.findByTestId('draft');
    expect(draft).toHaveTextContent('Call Ana');
    expect(draft).toHaveTextContent('Today · 16:00');
    expect(draft.textContent).not.toMatch(/\d{4}-\d{2}-\d{2}/);
  });
});
