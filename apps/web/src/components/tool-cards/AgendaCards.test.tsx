import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18n from '../../i18n';
import { ToolCards, splitToolCalls } from './registry';

const api = vi.hoisted(() => ({ setTaskDone: vi.fn() }));
vi.mock('../../lib/assistant-api', async (orig) => ({
  ...(await orig<typeof import('../../lib/assistant-api')>()),
  assistantApi: api,
}));
const post = vi.hoisted(() => vi.fn());
vi.mock('../../lib/api-client', async (orig) => ({
  ...(await orig<typeof import('../../lib/api-client')>()),
  apiPost: post,
}));

const event = {
  id: 'e1',
  title: 'Reunión de equipo',
  start: '2026-11-09T14:00:00.000Z',
  end: '2026-11-09T15:00:00.000Z',
  startLocal: '2026-11-09 09:00',
  endLocal: '2026-11-09 10:00',
  day: '2026-11-09',
  allDay: false,
  timezone: 'America/Guayaquil',
  location: 'Sala 2',
  notes: null,
  repeat: { freq: 'weekly', interval: 1, byDay: ['MO'] },
  recurring: true,
  alertsMin: [10],
  occurrenceStart: '2026-11-09T14:00:00.000Z',
  moved: false,
};

const wrap = (ui: React.ReactNode) => render(<MemoryRouter>{ui}</MemoryRouter>);

beforeEach(async () => {
  vi.clearAllMocks();
  await i18n.changeLanguage('es');
});

describe('native assistant cards', () => {
  it('a created event is an «Evento» result card with its repetition', () => {
    const calls = [
      {
        name: 'agenda_create_event',
        args: { title: 'Reunión de equipo' },
        result: { status: 'created', event },
      },
    ];
    expect(splitToolCalls(calls).results).toHaveLength(1);
    wrap(<ToolCards toolCalls={calls} />);
    const card = screen.getByRole('article');
    expect(card).toHaveTextContent('Evento');
    expect(card).toHaveTextContent('Reunión de equipo');
    expect(card).toHaveTextContent('Sala 2');
    expect(card).toHaveTextContent('Cada lunes');
    expect(card).not.toHaveTextContent('agenda_create_event');
  });

  it('a conflict says so instead of pretending it was saved', () => {
    wrap(
      <ToolCards
        toolCalls={[
          {
            name: 'agenda_create_event',
            args: { title: 'Dentista' },
            result: { status: 'conflict', conflicts: [{ ...event, title: 'Proveedor' }] },
          },
        ]}
      />
    );
    expect(screen.getByRole('article')).toHaveTextContent('Choca con Proveedor (09:00)');
  });

  it('a question from the tool stays inline (asked in the composer)', () => {
    const calls = [
      {
        name: 'agenda_create_event',
        args: { title: 'Dentista' },
        result: { status: 'needs_clarification', message: 'ask' },
      },
    ];
    expect(splitToolCalls(calls).inline).toHaveLength(1);
  });

  it('added tasks are a checkable «Lista» card', async () => {
    api.setTaskDone.mockResolvedValue({ status: 'updated' });
    wrap(
      <ToolCards
        toolCalls={[
          {
            name: 'task_add',
            args: { items: [{ title: 'pan' }, { title: 'leche' }], list: 'compras' },
            result: {
              status: 'created',
              list: { id: 'l1', name: 'Compras', created: true },
              tasks: [
                { id: 't1', title: 'Pan', status: 'pending', dueLocal: null },
                { id: 't2', title: 'Leche', status: 'pending', dueLocal: null },
              ],
            },
          },
        ]}
      />
    );
    expect(screen.getByRole('article')).toHaveTextContent('Lista nueva · Compras');
    const pan = screen.getByRole('checkbox', { name: 'Marcar como hecha: Pan' });
    await userEvent.click(pan);
    expect(api.setTaskDone).toHaveBeenCalledWith('t1', true);
    expect(pan).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Marcar como pendiente: Pan' })).toBeChecked();
  });

  it('rolls a check back when saving fails', async () => {
    api.setTaskDone.mockRejectedValue(new Error('down'));
    wrap(
      <ToolCards
        toolCalls={[
          {
            name: 'task_add',
            args: { items: [{ title: 'pan' }] },
            result: {
              status: 'created',
              list: null,
              tasks: [{ id: 't1', title: 'Pan', status: 'pending' }],
            },
          },
        ]}
      />
    );
    await userEvent.click(screen.getByRole('checkbox'));
    await waitFor(() => expect(screen.getByRole('checkbox')).not.toBeChecked());
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });

  it('reading the agenda is one quiet human line, never the tool id', () => {
    wrap(
      <ToolCards
        toolCalls={[
          {
            name: 'agenda_list',
            args: { from: '2026-11-09' },
            result: {
              status: 'ok',
              days: [{ day: '2026-11-09', events: [event], tasks: [], reminders: [] }],
              overdueTasks: [],
            },
          },
        ]}
      />
    );
    const line = screen.getByTestId('agenda-card-agenda_list');
    expect(line).toHaveTextContent('Revisé tu agenda');
    expect(line).toHaveTextContent('1 evento');
    expect(line).not.toHaveTextContent('tareas');
    expect(line).not.toHaveTextContent('agenda_list');
  });

  it('deleting a series asks Permitir / Denegar and sends the decision', async () => {
    post.mockResolvedValue({ ok: true });
    wrap(
      <ToolCards
        toolCalls={[
          {
            name: 'agenda_cancel_event',
            args: { id: 'e1', scope: 'series' },
            events: [
              {
                name: 'approval.request',
                data: {
                  toolName: 'agenda_cancel_event',
                  callId: 'call-1',
                  conversationId: 'c1',
                  server: '',
                  tool: 'agenda_cancel_event',
                  destructive: true,
                  argsSummary: '«Reunión de equipo» (FREQ=WEEKLY;BYDAY=MO)',
                },
              },
            ],
          },
        ]}
      />
    );
    expect(screen.getByRole('group')).toHaveTextContent('Confirma antes de borrar');
    await userEvent.click(screen.getByRole('button', { name: 'Permitir' }));
    expect(post).toHaveBeenCalledWith('/mcp/approvals/call-1', {
      approved: true,
      conversationId: 'c1',
    });
  });

  it('a denied series deletion reads as not cancelled', () => {
    wrap(
      <ToolCards
        toolCalls={[
          {
            name: 'agenda_cancel_event',
            args: { id: 'e1', scope: 'series' },
            result: { status: 'denied', denied: true, message: 'x' },
          },
        ]}
      />
    );
    const line = screen.getByTestId('agenda-card-agenda_cancel_event');
    expect(line).toHaveTextContent('No se canceló la serie');
    expect(line).not.toHaveTextContent('Cancelé');
  });

  it('a failed call never reads as done', () => {
    wrap(
      <ToolCards
        toolCalls={[
          {
            name: 'task_complete',
            args: { ids: ['x'] },
            result: { status: 'not_found', message: 'No task with those ids for this user.' },
          },
        ]}
      />
    );
    const line = screen.getByTestId('agenda-card-task_complete');
    expect(line).toHaveTextContent('No se pudo completar');
    expect(line).not.toHaveTextContent('Marqué');
    expect(line).not.toHaveTextContent('No task with');
  });
});
