import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import type { ActivityItem } from '../../lib/conversation-feed';
import { ConversationActionsContext } from '../../lib/conversation-actions';
import { bindThemeToUser } from '../../lib/theme';
import { TopBar } from './TopBar';
import { MesasDialog } from './MesasDialog';
import type { MesasFeed } from '../mesas/MesasBrowser';
import { BellPanel } from './BellPanel';
import { UserMenu } from './UserMenu';
import { localDayKey } from '../../lib/agenda-format';

const api = vi.hoisted(() => ({
  unreadCount: vi.fn(),
  notifications: vi.fn(),
  reminders: vi.fn(),
  notes: vi.fn(),
  cancelReminder: vi.fn(),
  deleteNote: vi.fn(),
  markRead: vi.fn(),
  markAllRead: vi.fn(),
  agenda: vi.fn(),
  setTaskDone: vi.fn(),
  snoozeReminder: vi.fn(),
  reminderDone: vi.fn(),
}));
vi.mock('../../lib/assistant-api', async (orig) => ({
  ...(await orig<typeof import('../../lib/assistant-api')>()),
  assistantApi: api,
}));
const mockSearch = vi.hoisted(() => vi.fn());
vi.mock('../../lib/api-client', async (orig) => ({
  ...(await orig<typeof import('../../lib/api-client')>()),
  searchConversations: mockSearch,
  apiGet: vi.fn(() => Promise.reject({ status: 403 })),
}));

// Local noon today, so «N minutes ago» never crosses midnight (the dialog
// groups by local day).
const NOW = (() => {
  const d = new Date();
  d.setHours(12, 0, 0, 0);
  return d;
})();
vi.useFakeTimers({ toFake: ['Date'], now: NOW });
const ago = (min: number) => new Date(NOW.getTime() - min * 60_000).toISOString();
function item(over: Partial<ActivityItem>): ActivityItem {
  return {
    id: 'x',
    title: 't',
    createdAt: ago(5),
    updatedAt: ago(5),
    mode: 'single',
    running: false,
    status: 'done',
    needs: null,
    request: null,
    answer: null,
    model: { provider: null, id: null },
    results: [],
    plan: null,
    council: null,
    suggestion: null,
    ...over,
  };
}

function Where() {
  const loc = useLocation();
  return <p data-testid="where">{loc.pathname}</p>;
}

beforeEach(() => {
  localStorage.setItem('token', 't');
  api.unreadCount.mockResolvedValue({ count: 1 });
  api.notifications.mockResolvedValue({
    items: [
      {
        id: 'n1',
        kind: 'reminder',
        title: 'Reminder',
        body: 'Send the proposal',
        reminderId: 'r1',
        conversationId: null,
        readAt: null,
        createdAt: ago(3),
      },
    ],
    unreadCount: 1,
  });
  api.reminders.mockResolvedValue({
    items: [
      {
        id: 'r1',
        text: 'Pay rent',
        dueAt: ago(-60),
        dueAtLocal: 'Thu 09:30',
        timezone: 'UTC',
        status: 'pending',
      },
    ],
  });
  api.notes.mockResolvedValue({
    items: [{ id: 'n1', content: 'Goals for the week', createdAt: ago(9), reminderId: null }],
  });
  api.cancelReminder.mockResolvedValue({ status: 'cancelled' });
  api.markAllRead.mockResolvedValue({ updated: 1 });
  api.markRead.mockResolvedValue({ ok: true });
  const today = localDayKey();
  api.agenda.mockResolvedValue({
    status: 'ok',
    from: today,
    to: today,
    timezone: 'UTC',
    days: [
      {
        day: today,
        events: [
          {
            id: 'e1',
            title: 'Supplier call',
            start: ago(-30),
            end: null,
            startLocal: `${today} 15:00`,
            endLocal: null,
            day: today,
            allDay: false,
            timezone: 'UTC',
            location: 'Office',
            notes: null,
            repeat: null,
            recurring: false,
            alertsMin: [10],
            occurrenceStart: ago(-30),
            moved: false,
          },
        ],
        tasks: [
          {
            id: 't1',
            title: 'Send invoice',
            notes: null,
            list: null,
            parentId: null,
            due: ago(-60),
            dueLocal: today,
            dueAllDay: true,
            priority: 0,
            status: 'pending',
            completedAt: null,
            overdue: false,
          },
        ],
        reminders: [
          {
            id: 'r1',
            text: 'Pay rent',
            dueAt: ago(-60),
            dueAtLocal: `${today} 16:00`,
            timezone: 'UTC',
            status: 'pending',
          },
        ],
      },
    ],
    overdueTasks: [],
  });
  api.setTaskDone.mockResolvedValue({ status: 'updated' });
  api.snoozeReminder.mockResolvedValue({ status: 'snoozed' });
  api.reminderDone.mockResolvedValue({ status: 'done' });
});
afterEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
});

describe('TopBar', () => {
  it('is the frame bar: logo left; Mesas, one bell and the avatar right. Nothing else', () => {
    const onHome = vi.fn();
    const onOpenHistory = vi.fn();
    render(
      <MemoryRouter>
        <TopBar
          onHome={onHome}
          onOpenHistory={onOpenHistory}
          historyOpen={false}
          feedItems={[]}
          userName="ana"
          displayName="Ana"
          onLogout={vi.fn()}
        />
      </MemoryRouter>
    );
    const bar = screen.getByRole('banner');
    expect(within(bar).getAllByRole('button')).toHaveLength(4);
    expect(within(bar).queryByRole('link')).toBeNull();
    fireEvent.click(within(bar).getByRole('button', { name: /new table/i }));
    expect(onHome).toHaveBeenCalled();
    fireEvent.click(within(bar).getByRole('button', { name: /^tables/i }));
    expect(onOpenHistory).toHaveBeenCalled();
    expect(within(bar).getAllByRole('button', { name: /tasks and notifications/i })).toHaveLength(
      1
    );
  });
});

describe('«Tus mesas» dialog', () => {
  const feed = (items: ActivityItem[]): MesasFeed => ({
    items,
    loading: false,
    error: false,
    hasMore: false,
    loadingMore: false,
    loadMore: vi.fn(),
    refresh: vi.fn(),
  });

  function renderDialog(items: ActivityItem[], onClose = vi.fn(), actions = {}) {
    return render(
      <MemoryRouter initialEntries={['/']}>
        <ConversationActionsContext.Provider
          value={{ rename: vi.fn(), remove: vi.fn(), ...actions }}
        >
          <MesasDialog
            open
            onClose={onClose}
            feed={feed(items)}
            activeId={null}
            onNewChat={vi.fn()}
          />
          <Routes>
            <Route path="*" element={<Where />} />
          </Routes>
        </ConversationActionsContext.Provider>
      </MemoryRouter>
    );
  }

  it('is a centered modal dialog with mesa cards grouped by day', () => {
    renderDialog([
      item({ id: 'a', title: 'Weekly report', updatedAt: ago(10) }),
      item({
        id: 'b',
        title: 'Hire or agency?',
        mode: 'council',
        updatedAt: ago(20),
        counts: { files: 3, reminders: 1 },
      }),
    ]);
    const dialog = screen.getByRole('dialog', { name: /your tables/i });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    const today = within(dialog).getByRole('region', { name: /today/i });
    const cards = within(today).getAllByRole('link');
    expect(cards).toHaveLength(2);
    expect(cards[1]).toHaveTextContent('Council');
    expect(cards[1]).toHaveTextContent('3 files');
    expect(cards[1]).toHaveTextContent('1 reminder');
    expect(cards[0]).not.toHaveTextContent('Council');
    // No redundant «See all»: the dialog IS the full view.
    expect(within(dialog).queryByRole('link', { name: /see all/i })).toBeNull();
  });

  it('opens a mesa on selection and closes; Escape closes', () => {
    const onClose = vi.fn();
    renderDialog([item({ id: 'a', title: 'Weekly report' })], onClose);
    fireEvent.click(screen.getByRole('link', { name: /weekly report/i }));
    expect(screen.getByTestId('where')).toHaveTextContent('/c/a');
    expect(onClose).toHaveBeenCalled();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('searches titles and messages (⌘K) and offers rename / delete per card', async () => {
    mockSearch.mockResolvedValue({
      results: [
        { id: 'z', title: 'Budget', updatedAt: ago(5), matchedIn: 'content', snippet: null },
      ],
    });
    const remove = vi.fn();
    renderDialog(
      [item({ id: 'a', title: 'One' }), item({ id: 'z', title: 'Budget', updatedAt: ago(5) })],
      vi.fn(),
      { remove }
    );
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'budget' } });
    await waitFor(() => expect(screen.queryByRole('link', { name: /^One/ })).toBeNull());
    expect(mockSearch).toHaveBeenCalledWith('budget', 50, expect.anything());
    fireEvent.click(screen.getByRole('button', { name: /delete table budget/i }));
    expect(remove).toHaveBeenCalledWith('z', 'Budget');
  });
});

describe('BellPanel', () => {
  function renderBell(feedItems: ActivityItem[] = []) {
    return render(
      <MemoryRouter initialEntries={['/']}>
        <BellPanel feedItems={feedItems} />
        <Routes>
          <Route path="*" element={<Where />} />
        </Routes>
      </MemoryRouter>
    );
  }

  it('lists only real pending items on top, with their one action', async () => {
    renderBell([
      item({ id: 'done', title: 'Weekly report' }),
      item({
        id: 'q',
        title: 'Trip plan',
        status: 'needs_you',
        needs: { kind: 'question', text: 'Which dates?' },
      }),
      item({
        id: 'ok',
        title: 'Publish in Notion',
        status: 'needs_you',
        needs: { kind: 'approval', text: null },
      }),
    ]);
    await waitFor(() => expect(screen.getByTestId('unread-badge')).toHaveTextContent('3'));
    fireEvent.click(screen.getByTestId('bell'));
    const needs = screen.getByRole('region', { name: /needs you/i });
    const rows = within(needs).getAllByRole('listitem');
    expect(rows.map((r) => r.textContent)).toEqual([
      expect.stringContaining('Publish in Notion'),
      expect.stringContaining('Which dates?'),
    ]);
    expect(needs).not.toHaveTextContent('Weekly report');
    fireEvent.click(within(needs).getByRole('button', { name: /answer: trip plan/i }));
    expect(screen.getByTestId('where')).toHaveTextContent('/c/q');
  });

  it('has «Today» (today’s agenda: events, tasks, reminders) and «Notifications» tabs', async () => {
    renderBell();
    fireEvent.click(screen.getByTestId('bell'));
    const todayTab = screen.getByRole('tab', { name: /today/i });
    expect(todayTab).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByText('Pay rent')).toBeInTheDocument();
    expect(screen.getByText('Supplier call')).toBeInTheDocument();
    expect(screen.getByText('Send invoice')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: /mark as done: send invoice/i }));
    await waitFor(() => expect(api.setTaskDone).toHaveBeenCalledWith('t1', true));
    fireEvent.click(screen.getByRole('button', { name: /cancel reminder: pay rent/i }));
    await waitFor(() => expect(screen.queryByText('Pay rent')).toBeNull());
    expect(api.cancelReminder).toHaveBeenCalledWith('r1');

    fireEvent.keyDown(todayTab, { key: 'ArrowRight' });
    const inboxTab = screen.getByRole('tab', { name: /notifications/i });
    expect(inboxTab).toHaveAttribute('aria-selected', 'true');
    expect(inboxTab).toHaveFocus();
    expect(screen.getByText('Send the proposal')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /mark all as read/i }));
    await waitFor(() => expect(api.markAllRead).toHaveBeenCalled());
    expect(screen.getByRole('link', { name: /see all/i })).toHaveAttribute('href', '/tasks');
  });

  it('a reminder notice offers «Snooze 10 min» and «Done»', async () => {
    renderBell();
    fireEvent.click(screen.getByTestId('bell'));
    fireEvent.click(screen.getByRole('tab', { name: /notifications/i }));
    fireEvent.click(
      await screen.findByRole('button', { name: /snooze 10 minutes: send the proposal/i })
    );
    await waitFor(() => expect(api.snoozeReminder).toHaveBeenCalledWith('r1', 10));
    expect(api.markRead).toHaveBeenCalledWith('n1');
    expect(await screen.findByText('Snoozed 10 min')).toBeInTheDocument();
  });
});

describe('UserMenu (avatar)', () => {
  beforeEach(() => {
    bindThemeToUser(null);
    document.documentElement.removeAttribute('data-theme');
  });

  it('holds Settings and logout only; theme and language live in Ajustes → Preferencias', () => {
    const onLogout = vi.fn();
    render(
      <MemoryRouter>
        <UserMenu userName="ana" displayName="Ana" onLogout={onLogout} />
      </MemoryRouter>
    );
    fireEvent.click(screen.getByTestId('user-menu-avatar'));
    expect(screen.getByRole('menuitem', { name: /settings/i })).toHaveAttribute(
      'href',
      '/settings'
    );
    expect(screen.queryByRole('radiogroup', { name: /theme/i })).toBeNull();
    expect(screen.queryByRole('group', { name: /language/i })).toBeNull();
    fireEvent.click(screen.getByRole('menuitem', { name: /log out/i }));
    expect(onLogout).toHaveBeenCalled();
  });
});
