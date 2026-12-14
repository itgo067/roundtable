import { describe, expect, it, vi } from 'vitest';
import {
  createCalendarEvent,
  DEFAULT_EMAIL_QUERY,
  listCalendarEvents,
  readEmail,
  UNTRUSTED_NOTICE,
  type TokenGetter,
} from './use-cases';

const okToken: TokenGetter = async () => ({ status: 'ok', accessToken: 'at' });
const noGoogle: TokenGetter = async () => ({ status: 'needs_google', reason: 'not_connected' });

describe('listCalendarEvents', () => {
  it('defaults to the next 7 days in the user timezone and marks content untrusted', async () => {
    const listEvents = vi.fn(async () => []);
    const r = await listCalendarEvents(
      {},
      {
        getToken: okToken,
        userTimeZone: 'America/Guayaquil',
        now: new Date('2026-11-08T12:00:00Z'),
        listEvents,
      }
    );
    expect(r).toMatchObject({
      status: 'ok',
      timeZone: 'America/Guayaquil',
      timeMin: '2026-11-08T12:00:00.000Z',
      timeMax: '2026-11-15T12:00:00.000Z',
      notice: UNTRUSTED_NOTICE,
    });
    expect(listEvents).toHaveBeenCalledWith(
      expect.objectContaining({ accessToken: 'at', maxResults: 20, timeZone: 'America/Guayaquil' })
    );
  });

  it('resolves local bounds in the user timezone', async () => {
    const listEvents = vi.fn(async () => []);
    await listCalendarEvents(
      { timeMin: '2026-11-09T00:00', timeMax: '2026-11-10T00:00', maxResults: 500 },
      { getToken: okToken, userTimeZone: 'America/Guayaquil', listEvents }
    );
    expect(listEvents).toHaveBeenCalledWith(
      expect.objectContaining({
        timeMinIso: '2026-11-09T05:00:00.000Z',
        timeMaxIso: '2026-11-10T05:00:00.000Z',
        maxResults: 50,
      })
    );
  });

  it('rejects an inverted range before touching Google', async () => {
    const getToken = vi.fn(okToken);
    const r = await listCalendarEvents(
      { timeMin: '2026-11-10', timeMax: '2026-11-09' },
      { getToken, listEvents: vi.fn() }
    );
    expect(r.status).toBe('invalid_input');
    expect(getToken).not.toHaveBeenCalled();
  });

  it('points to Settings when Google is not connected', async () => {
    const r = await listCalendarEvents({}, { getToken: noGoogle, listEvents: vi.fn() });
    expect(r).toMatchObject({ status: 'needs_google', reason: 'not_connected' });
    const message = (r as { message: string }).message;
    expect(message).toContain('Ajustes > Conectores');
    expect(message).toContain('Settings > Connectors');
    expect(message).not.toContain('Integrations');
    expect(message).toContain('Do not call Google tools again');
  });

  it('soft-fails Google errors', async () => {
    const r = await listCalendarEvents(
      {},
      {
        getToken: okToken,
        listEvents: async () => {
          throw new Error('Calendar list failed: 500');
        },
      }
    );
    expect(r).toEqual({ status: 'error', message: 'Calendar list failed: 500' });
  });
});

describe('createCalendarEvent', () => {
  const createEvent = vi.fn(async (a: { summary: string; start: string; end: string }) => ({
    id: 'e1',
    summary: a.summary,
    start: a.start,
    end: a.end,
    allDay: false,
  }));

  it('creates the event in the user timezone with normalized local times', async () => {
    const r = await createCalendarEvent(
      { summary: '  Dentist ', start: '2026-11-09T10:00', end: '2026-11-09T11:00' },
      { getToken: okToken, userTimeZone: 'America/Guayaquil', createEvent }
    );
    expect(r).toMatchObject({ status: 'created', timeZone: 'America/Guayaquil' });
    expect(createEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        summary: 'Dentist',
        start: '2026-11-09T10:00:00',
        end: '2026-11-09T11:00:00',
        timeZone: 'America/Guayaquil',
      })
    );
  });

  it('prefers an explicit timezone and rejects unknown ones', async () => {
    await createCalendarEvent(
      {
        summary: 'Call',
        start: '2026-11-09T10:00',
        end: '2026-11-09T10:30',
        timeZone: 'Europe/Madrid',
      },
      { getToken: okToken, userTimeZone: 'America/Guayaquil', createEvent }
    );
    expect(createEvent).toHaveBeenLastCalledWith(
      expect.objectContaining({ timeZone: 'Europe/Madrid' })
    );
    const bad = await createCalendarEvent(
      {
        summary: 'Call',
        start: '2026-11-09T10:00',
        end: '2026-11-09T10:30',
        timeZone: 'Mars/Base',
      },
      { getToken: okToken, createEvent }
    );
    expect(bad.status).toBe('invalid_input');
  });

  it('requires a title and end after start', async () => {
    const getToken = vi.fn(okToken);
    expect(
      (
        await createCalendarEvent(
          { summary: ' ', start: '2026-11-09T10:00', end: '2026-11-09T11:00' },
          { getToken, createEvent }
        )
      ).status
    ).toBe('invalid_input');
    expect(
      (
        await createCalendarEvent(
          { summary: 'X', start: '2026-11-09T11:00', end: '2026-11-09T10:00' },
          { getToken, createEvent }
        )
      ).status
    ).toBe('invalid_input');
    expect(getToken).not.toHaveBeenCalled();
  });
});

describe('readEmail', () => {
  it('uses a recent-inbox default and caps the count', async () => {
    const listMessages = vi.fn(async () => []);
    const r = await readEmail({ maxResults: 99 }, { getToken: okToken, listMessages });
    expect(r).toMatchObject({ status: 'ok', query: DEFAULT_EMAIL_QUERY, notice: UNTRUSTED_NOTICE });
    expect(listMessages).toHaveBeenCalledWith(
      expect.objectContaining({ maxResults: 15, includeBody: false })
    );
  });

  it('fetches fewer messages when bodies are requested', async () => {
    const listMessages = vi.fn(async () => []);
    await readEmail(
      { query: 'from:ana', includeBody: true, maxResults: 15 },
      { getToken: okToken, listMessages }
    );
    expect(listMessages).toHaveBeenCalledWith(
      expect.objectContaining({ query: 'from:ana', maxResults: 5, includeBody: true })
    );
  });

  it('reports a missing Gmail permission', async () => {
    const r = await readEmail(
      {},
      {
        getToken: async () => ({ status: 'needs_google', reason: 'missing_scope' }),
        listMessages: vi.fn(),
      }
    );
    expect(r).toMatchObject({ status: 'needs_google', reason: 'missing_scope' });
  });
});
