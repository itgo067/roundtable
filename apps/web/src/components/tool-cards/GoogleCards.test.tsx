import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ToolCards } from './registry';
import { safeCalendarLink } from './GoogleCards';

describe('Google tool cards', () => {
  it('lists calendar events and links only to Google Calendar', async () => {
    render(
      <ToolCards
        toolCalls={[
          {
            name: 'list_calendar_events',
            args: {},
            result: {
              status: 'ok',
              events: [
                {
                  id: 'e1',
                  summary: 'Standup',
                  start: '2026-11-09T09:00:00-05:00',
                  end: '2026-11-09T09:15:00-05:00',
                  htmlLink: 'https://www.google.com/calendar/event?eid=1',
                },
                {
                  id: 'e2',
                  summary: 'Phish',
                  start: '2026-11-10',
                  end: '2026-11-11',
                  allDay: true,
                  htmlLink: 'https://evil.test/calendar',
                },
              ],
            },
          },
        ]}
      />
    );
    const toggle = screen.getByRole('button', { name: /I checked your calendar/i });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(toggle);
    expect(screen.getByText('Standup')).toBeInTheDocument();
    expect(screen.getByText('Phish')).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'Open in Google Calendar' })).toHaveLength(1);
  });

  it('shows the created event', async () => {
    render(
      <ToolCards
        toolCalls={[
          {
            name: 'create_calendar_event',
            args: { summary: 'Dentist' },
            result: {
              status: 'created',
              event: {
                id: 'n',
                summary: 'Dentist',
                start: '2026-11-09T10:00:00-05:00',
                end: '2026-11-09T11:00:00-05:00',
              },
            },
          },
        ]}
      />
    );
    // The landing event card: what and when, large.
    const card = screen.getByRole('article');
    expect(card).toHaveTextContent('Dentist');
    expect(card.querySelector('.res__when')).not.toBeNull();
  });

  it('points to Settings when Google is not connected', async () => {
    render(
      <ToolCards
        toolCalls={[
          {
            name: 'read_email',
            args: {},
            result: { status: 'needs_google', reason: 'not_connected' },
          },
        ]}
      />
    );
    expect(screen.getByText('Gmail is not connected')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Connect' })).toHaveAttribute(
      'href',
      '/settings?tab=connectors'
    );
  });

  it('says «not connected» ONCE however many calendar calls hit it', () => {
    const call = {
      name: 'list_calendar_events',
      args: {},
      result: { status: 'needs_google', reason: 'not_connected' },
    };
    render(<ToolCards toolCalls={[call, call, call, call]} />);
    expect(screen.getAllByText('Google Calendar is not connected')).toHaveLength(1);
    expect(screen.getAllByRole('link', { name: 'Connect' })).toHaveLength(1);
    // No «(4 times)» disclosure for calls that all failed the same way.
    expect(screen.queryByRole('button', { name: /checked your calendar/i })).toBeNull();
  });

  it('shows a repeated failure once inside a mixed calendar card', async () => {
    render(
      <ToolCards
        toolCalls={[
          { name: 'list_calendar_events', args: {}, result: { status: 'ok', events: [] } },
          { name: 'list_calendar_events', args: {}, result: { status: 'error', message: 'x' } },
          { name: 'list_calendar_events', args: {}, result: { status: 'error', message: 'y' } },
        ]}
      />
    );
    await userEvent.click(screen.getByRole('button', { name: /checked your calendar/i }));
    expect(screen.getAllByText('Google could not complete the request.')).toHaveLength(1);
  });

  it('renders email content as plain text', async () => {
    render(
      <ToolCards
        toolCalls={[
          {
            name: 'read_email',
            args: {},
            result: {
              status: 'ok',
              messages: [
                {
                  id: 'm1',
                  subject: '<b>Invoice</b>',
                  from: 'Ana <ana@x.test>',
                  snippet: 'Due soon',
                },
              ],
            },
          },
        ]}
      />
    );
    await userEvent.click(screen.getByRole('button', { name: /I read your email/i }));
    expect(screen.getByText('<b>Invoice</b>')).toBeInTheDocument();
    expect(screen.getByText('Ana <ana@x.test>')).toBeInTheDocument();
  });

  it('accepts only https Google Calendar links', () => {
    expect(safeCalendarLink('https://calendar.google.com/x')).toBe('https://calendar.google.com/x');
    expect(safeCalendarLink('javascript:alert(1)')).toBeUndefined();
    expect(safeCalendarLink('https://www.google.com/maps')).toBeUndefined();
    expect(safeCalendarLink(undefined)).toBeUndefined();
  });
});
