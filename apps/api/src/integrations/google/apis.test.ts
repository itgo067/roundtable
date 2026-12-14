import { describe, expect, it, vi } from 'vitest';
import {
  calendarCreateEvent,
  calendarListEvents,
  extractGmailPlainText,
  gmailListMessages,
  htmlToText,
} from './apis';
import { normalizeLocalDateTime, toInstant } from './time';

const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64url');

describe('Gmail body extraction', () => {
  it('prefers text/plain parts', () => {
    const r = extractGmailPlainText({
      mimeType: 'multipart/alternative',
      parts: [
        { mimeType: 'text/html', body: { data: b64('<p>HTML</p>') } },
        { mimeType: 'text/plain', body: { data: b64('Hola ñandú') } },
      ],
    });
    expect(r).toEqual({ text: 'Hola ñandú', truncated: false });
  });

  it('falls back to stripped HTML and caps the length', () => {
    const r = extractGmailPlainText(
      {
        mimeType: 'text/html',
        body: { data: b64('<style>x{}</style><p>Hi &amp; bye</p><script>evil()</script>') },
      },
      5
    );
    expect(r).toEqual({ text: 'Hi & …', truncated: true });
  });

  it('decodes entities and drops comments', () => {
    expect(htmlToText('a<!-- secret -->&#39;b&#x41;&lt;')).toBe("a 'bA<");
  });
});

describe('Gmail client', () => {
  it('lists messages with metadata and skips unreadable ones', async () => {
    const fetchImpl = vi.fn(async (url: URL | string) => {
      const u = new URL(String(url));
      expect(u.hostname).toBe('gmail.googleapis.com');
      if (u.pathname.endsWith('/messages')) {
        expect(u.searchParams.get('q')).toBe('is:unread');
        return Response.json({ messages: [{ id: 'm1' }, { id: 'm2' }] });
      }
      if (u.pathname.endsWith('/m2')) return new Response('nope', { status: 404 });
      expect(u.searchParams.get('format')).toBe('metadata');
      return Response.json({
        id: 'm1',
        snippet: 'Hi &amp; hello',
        payload: {
          headers: [
            { name: 'Subject', value: 'Invoice' },
            { name: 'From', value: 'Ana <ana@x.test>' },
          ],
        },
      });
    });
    const out = await gmailListMessages({
      accessToken: 'at',
      query: 'is:unread',
      maxResults: 5,
      fetchImpl: fetchImpl as never,
    });
    expect(out).toEqual([
      {
        id: 'm1',
        threadId: undefined,
        subject: 'Invoice',
        from: 'Ana <ana@x.test>',
        date: undefined,
        snippet: 'Hi & hello',
      },
    ]);
  });

  it('throws on a failed list', async () => {
    const fetchImpl = vi.fn(async () =>
      Response.json({ error: { status: 'UNAUTHENTICATED' } }, { status: 401 })
    );
    await expect(
      gmailListMessages({
        accessToken: 'at',
        query: 'x',
        maxResults: 1,
        fetchImpl: fetchImpl as never,
      })
    ).rejects.toThrow('Gmail list failed: 401 UNAUTHENTICATED');
  });
});

describe('Calendar client', () => {
  it('lists events, dropping cancelled ones', async () => {
    const fetchImpl = vi.fn(async (url: URL | string) => {
      const u = new URL(String(url));
      expect(u.searchParams.get('singleEvents')).toBe('true');
      expect(u.searchParams.get('timeZone')).toBe('America/Guayaquil');
      return Response.json({
        items: [
          {
            id: 'e1',
            summary: 'Standup',
            start: { dateTime: '2026-11-09T09:00:00-05:00' },
            end: { dateTime: '2026-11-09T09:15:00-05:00' },
          },
          {
            id: 'e2',
            summary: 'Holiday',
            start: { date: '2026-11-10' },
            end: { date: '2026-11-11' },
          },
          { id: 'e3', status: 'cancelled', start: { date: '2026-11-10' } },
        ],
      });
    });
    const events = await calendarListEvents({
      accessToken: 'at',
      timeMinIso: '2026-11-09T05:00:00.000Z',
      timeMaxIso: '2026-11-16T05:00:00.000Z',
      timeZone: 'America/Guayaquil',
      maxResults: 10,
      fetchImpl: fetchImpl as never,
    });
    expect(events.map((e) => [e.id, e.allDay])).toEqual([
      ['e1', false],
      ['e2', true],
    ]);
  });

  it('creates an event with the user timezone', async () => {
    const fetchImpl = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      expect(body.start).toEqual({
        dateTime: '2026-11-09T10:00:00',
        timeZone: 'America/Guayaquil',
      });
      return Response.json({
        id: 'new',
        htmlLink: 'https://www.google.com/calendar/event?eid=x',
        ...body,
      });
    });
    const event = await calendarCreateEvent({
      accessToken: 'at',
      summary: 'Dentist',
      start: '2026-11-09T10:00:00',
      end: '2026-11-09T11:00:00',
      timeZone: 'America/Guayaquil',
      fetchImpl: fetchImpl as never,
    });
    expect(event).toMatchObject({ id: 'new', summary: 'Dentist', start: '2026-11-09T10:00:00' });
  });
});

describe('time helpers', () => {
  it('reads local times in the given timezone', () => {
    expect(new Date(toInstant('2026-11-09T10:00', 'America/Guayaquil')!).toISOString()).toBe(
      '2026-11-09T15:00:00.000Z'
    );
    expect(new Date(toInstant('2026-11-09', 'Europe/Madrid')!).toISOString()).toBe(
      '2026-11-08T23:00:00.000Z'
    );
  });

  it('handles DST and explicit offsets', () => {
    // New York switches to EDT (UTC-4) on 2026-03-08.
    expect(new Date(toInstant('2026-03-08T12:00', 'America/New_York')!).toISOString()).toBe(
      '2026-03-08T16:00:00.000Z'
    );
    expect(toInstant('2026-11-09T10:00:00Z', 'Asia/Tokyo')).toBe(
      Date.parse('2026-11-09T10:00:00Z')
    );
  });

  it('rejects invalid values', () => {
    expect(toInstant('tomorrow', 'UTC')).toBeNull();
    expect(toInstant('2026-02-30T10:00', 'UTC')).toBeNull();
    expect(normalizeLocalDateTime('2026-11-09T10:00')).toBe('2026-11-09T10:00:00');
    expect(normalizeLocalDateTime('2026-11-09T10:00Z')).toBeNull();
  });
});
