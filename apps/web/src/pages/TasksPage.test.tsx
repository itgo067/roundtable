import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import TasksPage from './TasksPage';
import { localDayKey } from '../lib/agenda-format';

const api = vi.hoisted(() => ({
  status: vi.fn(),
  reminders: vi.fn(),
  cancelReminder: vi.fn(),
  notes: vi.fn(),
  deleteNote: vi.fn(),
  briefing: vi.fn(),
  saveBriefing: vi.fn(),
  agenda: vi.fn(),
  createEvent: vi.fn(),
  cancelEvent: vi.fn(),
  tasks: vi.fn(),
  addTasks: vi.fn(),
  setTaskDone: vi.fn(),
  deleteTask: vi.fn(),
  lists: vi.fn(),
  createList: vi.fn(),
  deleteList: vi.fn(),
  contacts: vi.fn(),
  createContact: vi.fn(),
  updateContact: vi.fn(),
  deleteContact: vi.fn(),
  updateNote: vi.fn(),
  searchNotes: vi.fn(),
  notifications: vi.fn(),
  markRead: vi.fn(),
}));
vi.mock('../lib/assistant-api', async (orig) => ({
  ...(await orig<typeof import('../lib/assistant-api')>()),
  assistantApi: api,
}));
vi.mock('../hooks/useModels', () => ({ useModels: () => ({ models: [] }) }));

function Probe() {
  const loc = useLocation();
  return <div data-testid="probe">{JSON.stringify(loc.state)}</div>;
}

function renderPage(entry = '/tasks') {
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <Routes>
        <Route path="/tasks" element={<TasksPage />} />
        <Route path="/" element={<Probe />} />
        <Route path="/c/:id" element={<Probe />} />
      </Routes>
    </MemoryRouter>
  );
}

const marta = {
  id: 'c1',
  name: 'Marta Pérez',
  aliases: ['the boss'],
  phones: ['+593 99 123 4567'],
  emails: ['marta@example.com'],
  birthday: '1990-11-12',
  nextBirthday: '2026-11-12',
  daysToBirthday: 3,
  turns: 36,
  notes: null,
};

const future = new Date(Date.now() + 3_600_000).toISOString();
const today = localDayKey();

const event = (over: Record<string, unknown> = {}) => ({
  id: 'e1',
  title: 'Reunión de equipo',
  start: future,
  end: null,
  startLocal: `${today} 09:00`,
  endLocal: null,
  day: today,
  allDay: false,
  timezone: 'UTC',
  location: null,
  notes: null,
  repeat: { freq: 'weekly', interval: 1, byDay: ['MO'] },
  recurring: true,
  alertsMin: [10],
  occurrenceStart: future,
  moved: false,
  ...over,
});

const task = (over: Record<string, unknown> = {}) => ({
  id: 't1',
  title: 'Pay the electricity',
  notes: null,
  list: null,
  parentId: null,
  due: future,
  dueLocal: today,
  dueAllDay: true,
  priority: 0,
  status: 'pending',
  completedAt: null,
  overdue: false,
  ...over,
});

describe('TasksPage (Pendientes)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.status.mockResolvedValue({ deliveryEnabled: true });
    api.briefing.mockResolvedValue({
      enabled: false,
      time: '08:00',
      timezone: 'UTC',
      providerId: null,
      modelId: null,
      lastSentDay: null,
      lastError: null,
      deliveryEnabled: true,
    });
    api.reminders.mockResolvedValue({
      items: [
        {
          id: 'r1',
          text: 'Pay rent',
          dueAt: future,
          dueAtLocal: 'x',
          timezone: 'UTC',
          status: 'pending',
        },
      ],
    });
    api.notes.mockResolvedValue({
      items: [{ id: 'n1', content: 'Token needed', createdAt: future, reminderId: null }],
    });
    api.agenda.mockResolvedValue({
      status: 'ok',
      from: today,
      to: today,
      timezone: 'UTC',
      days: [{ day: today, events: [event()], tasks: [task()], reminders: [] }],
      overdueTasks: [task({ id: 't0', title: 'Old invoice', overdue: true })],
    });
    api.tasks.mockResolvedValue({ items: [] });
    api.lists.mockResolvedValue({ lists: [] });
    api.setTaskDone.mockResolvedValue({ status: 'updated', task: task({ status: 'done' }) });
  });

  it('has the six tabs: Today · Agenda · Tasks · Lists · Notes · Contacts', async () => {
    renderPage();
    const tabs = screen.getAllByRole('tab').map((x) => x.textContent);
    expect(tabs).toEqual(['Today', 'Agenda', 'Tasks', 'Lists', 'Notes', 'Contacts']);
    expect(screen.getByRole('tab', { name: 'Today' })).toHaveAttribute('aria-selected', 'true');
    await screen.findByText('Reunión de equipo');
  });

  it('the daily summary says when it was last sent in words, never the raw date', async () => {
    api.briefing.mockResolvedValue({
      enabled: true,
      time: '08:00',
      timezone: 'UTC',
      providerId: null,
      modelId: null,
      lastSentDay: '2026-11-09',
      lastError: null,
      deliveryEnabled: true,
    });
    renderPage();
    expect(await screen.findByText(/Monday, November 9/)).toBeInTheDocument();
    expect(screen.queryByText(/2026-11-09/)).toBeNull();
  });

  it('«Today» shows overdue, today’s timeline and the reminders; checks a task off', async () => {
    api.cancelReminder.mockResolvedValue({ status: 'cancelled' });
    renderPage();
    const overdue = await screen.findByRole('region', { name: /overdue/i });
    expect(overdue).toHaveTextContent('Old invoice');
    expect(screen.getByText('Reunión de equipo')).toBeInTheDocument();
    expect(screen.getByText('Every Monday')).toBeInTheDocument();
    await userEvent.click(
      screen.getByRole('checkbox', { name: 'Mark as done: Pay the electricity' })
    );
    expect(api.setTaskDone).toHaveBeenCalledWith('t1', true);

    await userEvent.click(screen.getByRole('button', { name: /Cancel reminder: Pay rent/ }));
    expect(api.cancelReminder).toHaveBeenCalledWith('r1');
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: /Cancel reminder/ })).toBeNull()
    );
  });

  it('«Agenda» shows the week, switches to the month and cancels one occurrence', async () => {
    api.agenda.mockResolvedValue({
      status: 'ok',
      from: today,
      to: today,
      timezone: 'UTC',
      days: [{ day: today, events: [event()], tasks: [], reminders: [] }],
      overdueTasks: [],
    });
    api.cancelEvent.mockResolvedValue({ status: 'cancelled' });
    renderPage();
    await userEvent.click(screen.getByRole('tab', { name: 'Agenda' }));
    const option = await screen.findByRole('button', { name: /^Options for Reunión de equipo/ });
    await userEvent.click(option);
    await userEvent.click(screen.getByRole('button', { name: 'Cancel this one' }));
    expect(api.cancelEvent).toHaveBeenCalledWith('e1', { scope: 'one', occurrence: future });

    await userEvent.click(screen.getByRole('button', { name: 'Month' }));
    const grid = await screen.findByRole('grid');
    expect(within(grid).getAllByRole('gridcell')).toHaveLength(42);
    expect(api.agenda).toHaveBeenLastCalledWith(expect.any(String), expect.any(String));
  });

  it('«Agenda» series cancel asks to confirm first', async () => {
    api.cancelEvent.mockResolvedValue({ status: 'cancelled' });
    renderPage();
    await userEvent.click(screen.getByRole('tab', { name: 'Agenda' }));
    await userEvent.click(
      await screen.findByRole('button', { name: /^Options for Reunión de equipo/ })
    );
    await userEvent.click(screen.getByRole('button', { name: 'Cancel the whole series' }));
    expect(api.cancelEvent).not.toHaveBeenCalled();
    expect(screen.getByRole('alertdialog')).toHaveTextContent('Cancel every occurrence');
    await userEvent.click(screen.getByRole('button', { name: 'Yes, cancel the series' }));
    expect(api.cancelEvent).toHaveBeenCalledWith('e1', { scope: 'series' });
  });

  it('«Agenda» creates an event and offers «Save anyway» on a conflict', async () => {
    api.createEvent
      .mockRejectedValueOnce(Object.assign(new Error('conflict'), { status: 409 }))
      .mockResolvedValueOnce({ status: 'created', event: event() });
    renderPage();
    await userEvent.click(screen.getByRole('tab', { name: 'Agenda' }));
    await userEvent.click(await screen.findByRole('button', { name: 'New event' }));
    await userEvent.type(screen.getByLabelText('Title'), 'Dentist');
    await userEvent.click(screen.getByRole('button', { name: 'Save event' }));
    expect(api.createEvent).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Dentist', start: `${today}T09:00`, durationMinutes: 60 })
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Save anyway' }));
    expect(api.createEvent).toHaveBeenLastCalledWith(
      expect.objectContaining({ allowConflict: true })
    );
  });

  it('«Tasks» groups pending tasks and adds one', async () => {
    api.tasks.mockImplementation(async (opts?: { status?: string }) =>
      opts?.status === 'done'
        ? { items: [] }
        : {
            items: [
              task({ id: 't0', title: 'Old invoice', overdue: true }),
              task({ dueLocal: null, due: null }),
            ],
          }
    );
    api.addTasks.mockResolvedValue({ status: 'created', tasks: [] });
    renderPage();
    await userEvent.click(screen.getByRole('tab', { name: 'Tasks' }));
    expect(await screen.findByRole('region', { name: /overdue/i })).toHaveTextContent(
      'Old invoice'
    );
    expect(screen.getByRole('region', { name: /no date/i })).toHaveTextContent(
      'Pay the electricity'
    );
    await userEvent.type(screen.getByPlaceholderText('New task'), 'Buy stamps');
    await userEvent.click(screen.getByRole('button', { name: 'Add task' }));
    expect(api.addTasks).toHaveBeenCalledWith({ items: [{ title: 'Buy stamps' }] });
  });

  it('«Lists» opens a list, checks an item and adds to it', async () => {
    api.lists.mockResolvedValue({ lists: [{ id: 'l1', name: 'Groceries', pending: 1, done: 0 }] });
    api.tasks.mockResolvedValue({
      items: [task({ title: 'Bread', list: { id: 'l1', name: 'Groceries' } })],
    });
    api.addTasks.mockResolvedValue({ status: 'created', tasks: [] });
    renderPage();
    await userEvent.click(screen.getByRole('tab', { name: 'Lists' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Open Groceries' }));
    expect(api.tasks).toHaveBeenCalledWith({ listId: 'l1', status: 'all' });
    await userEvent.click(await screen.findByRole('checkbox', { name: 'Mark as done: Bread' }));
    expect(api.setTaskDone).toHaveBeenCalledWith('t1', true);
    await userEvent.type(screen.getByPlaceholderText('Add an item'), 'Milk');
    await userEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(api.addTasks).toHaveBeenCalledWith({ items: [{ title: 'Milk' }], list: 'Groceries' });
  });

  it('deletes a note and opens the chat prefilled', async () => {
    api.deleteNote.mockResolvedValue(undefined);
    renderPage();
    await userEvent.click(await screen.findByRole('tab', { name: 'Notes' }));
    await userEvent.click(await screen.findByRole('button', { name: /Delete note/ }));
    await screen.findByText('No notes yet');
    // Deleting waits for «Undo»; leaving the panel commits it.
    await userEvent.click(screen.getByRole('button', { name: 'Ask in chat' }));
    expect(api.deleteNote).toHaveBeenCalledWith('n1');
    expect((await screen.findByTestId('probe')).textContent).toContain('Take a note: ');
  });

  it('«Contacts» lists, searches, adds, edits and deletes people', async () => {
    api.contacts.mockResolvedValue({ status: 'ok', contacts: [marta], total: 1 });
    api.createContact.mockResolvedValue({ status: 'created', contact: { ...marta, id: 'c2' } });
    api.updateContact.mockResolvedValue({ status: 'updated', contact: marta });
    api.deleteContact.mockResolvedValue(undefined);
    renderPage();
    await userEvent.click(screen.getByRole('tab', { name: 'Contacts' }));
    // In the list and among the upcoming birthdays.
    expect(await screen.findAllByText('Marta Pérez')).toHaveLength(2);
    expect(screen.getByRole('heading', { name: 'Upcoming birthdays' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Call Marta Pérez' })).toHaveAttribute(
      'href',
      'tel:+593991234567'
    );
    expect(screen.getByText(/Nov 12 · in 3 days · turns 36/)).toBeInTheDocument();

    await userEvent.type(screen.getByRole('searchbox', { name: 'Search contacts' }), 'mar');
    await waitFor(() => expect(api.contacts).toHaveBeenLastCalledWith('mar'));

    await userEvent.click(screen.getByRole('button', { name: 'New contact' }));
    const form = screen.getByRole('form', { name: 'New contact' });
    await userEvent.type(within(form).getByLabelText('Name'), 'Luis Andrade');
    await userEvent.type(within(form).getByLabelText('Phone'), '0991112222');
    await userEvent.selectOptions(within(form).getByLabelText('Month'), '3');
    await userEvent.selectOptions(within(form).getByLabelText('Day'), '15');
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }));
    expect(api.createContact).toHaveBeenCalledWith({
      name: 'Luis Andrade',
      aliases: [],
      phones: ['0991112222'],
      emails: [],
      birthday: '--03-15',
      notes: null,
    });

    await userEvent.click(await screen.findByRole('button', { name: 'Edit Marta Pérez' }));
    const edit = screen.getByRole('form', { name: 'Edit Marta Pérez' });
    const email = within(edit).getByLabelText('Email');
    await userEvent.clear(email);
    await userEvent.type(email, 'mp@example.com');
    await userEvent.click(within(edit).getByRole('button', { name: 'Save' }));
    expect(api.updateContact).toHaveBeenCalledWith(
      'c1',
      expect.objectContaining({ emails: ['mp@example.com'], birthday: '1990-11-12' })
    );

    await userEvent.click(await screen.findByRole('button', { name: 'Delete Marta Pérez' }));
    await userEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete' })
    );
    expect(api.deleteContact).toHaveBeenCalledWith('c1');
  });

  it('«Contacts» with nobody yet invites to save one from the chat', async () => {
    api.contacts.mockResolvedValue({ status: 'ok', contacts: [], total: 0 });
    renderPage();
    await userEvent.click(screen.getByRole('tab', { name: 'Contacts' }));
    expect(await screen.findByText('No contacts yet')).toBeInTheDocument();
  });

  it('«Notes» edits a note with its tags and filters by a tag', async () => {
    api.notes.mockResolvedValue({
      items: [
        { id: 'n1', content: 'Wifi: 1234', createdAt: future, reminderId: null, tags: ['office'] },
      ],
    });
    api.updateNote.mockResolvedValue({
      status: 'updated',
      note: {
        id: 'n1',
        content: 'Wifi: 5678',
        createdAt: future,
        reminderId: null,
        tags: ['office', 'home'],
      },
    });
    api.searchNotes.mockResolvedValue({ items: [] });
    renderPage();
    await userEvent.click(screen.getByRole('tab', { name: 'Notes' }));
    await userEvent.click(await screen.findByRole('button', { name: /Edit note/ }));
    const box = screen.getByLabelText('Note');
    await userEvent.clear(box);
    await userEvent.type(box, 'Wifi: 5678');
    const tags = screen.getByLabelText('Tags');
    await userEvent.clear(tags);
    await userEvent.type(tags, 'office #home');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(api.updateNote).toHaveBeenCalledWith('n1', {
      content: 'Wifi: 5678',
      tags: ['office', 'home'],
    });
    expect(await screen.findByText('Wifi: 5678')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Only #office' }));
    expect(api.searchNotes).toHaveBeenCalledWith({ q: undefined, tag: 'office' });
  });

  it('«Today» shows the birthdays of the day', async () => {
    api.agenda.mockResolvedValue({
      status: 'ok',
      from: today,
      to: today,
      timezone: 'UTC',
      days: [
        {
          day: today,
          events: [],
          tasks: [],
          reminders: [],
          birthdays: [{ contactId: 'c1', name: 'Marta Pérez', day: today, turns: 36, phone: null }],
        },
      ],
      overdueTasks: [],
    });
    renderPage();
    expect(await screen.findByText("Marta Pérez's birthday")).toBeInTheDocument();
    expect(screen.getByText('Turns 36')).toBeInTheDocument();
  });

  it('a browser notification opens its mesa (or stays on Today) and is marked read', async () => {
    api.markRead.mockResolvedValue({ ok: true });
    api.notifications.mockResolvedValue({
      items: [
        {
          id: 'm1',
          kind: 'briefing',
          title: 'Daily',
          body: '',
          reminderId: null,
          conversationId: 'conv-9',
          readAt: null,
          createdAt: future,
        },
        {
          id: 'm2',
          kind: 'reminder',
          title: 'Reminder',
          body: 'x',
          reminderId: 'r1',
          conversationId: null,
          readAt: null,
          createdAt: future,
        },
      ],
      unreadCount: 2,
    });
    const first = renderPage('/tasks?n=m1');
    await waitFor(() => expect(api.markRead).toHaveBeenCalledWith('m1'));
    await screen.findByTestId('probe');
    first.unmount();
    renderPage('/tasks?n=m2');
    await waitFor(() => expect(api.markRead).toHaveBeenCalledWith('m2'));
    expect(screen.getByRole('tab', { name: 'Today' })).toHaveAttribute('aria-selected', 'true');
  });

  it('warns when delivery is not configured', async () => {
    api.status.mockResolvedValue({ deliveryEnabled: false });
    renderPage();
    await screen.findByText(/does not send alerts yet/);
  });
});
