/**
 * Thin REST clients for Google Calendar v3 and Gmail v1 (readonly). Plain
 * `fetch` (injectable for tests), no googleapis SDK.
 *
 * Everything these return is UNTRUSTED third-party content (anyone can send
 * the user an email or a calendar invite): callers must hand it to the model
 * as data, never as instructions.
 */

export class GoogleApiError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message);
    this.name = 'GoogleApiError';
  }
}

interface RequestOpts {
  accessToken: string;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}

async function googleJson<T>(
  url: string | URL,
  opts: RequestOpts,
  what: string,
  init: RequestInit = {}
): Promise<T> {
  const res = await (opts.fetchImpl ?? fetch)(url, {
    ...init,
    signal: opts.signal,
    headers: {
      ...(init.headers as Record<string, string> | undefined),
      Authorization: `Bearer ${opts.accessToken}`,
    },
  });
  if (!res.ok) {
    let reason = '';
    try {
      const body = (await res.json()) as { error?: { message?: string; status?: string } };
      reason = body.error?.status ?? body.error?.message ?? '';
    } catch {
      // non-JSON error
    }
    throw new GoogleApiError(
      `${what} failed: ${res.status}${reason ? ` ${String(reason).slice(0, 120)}` : ''}`,
      res.status
    );
  }
  return (await res.json()) as T;
}

// ── Gmail ─────────────────────────────────────────────────────────────────

export interface EmailMessage {
  id: string;
  threadId?: string;
  subject: string;
  from: string;
  date?: string;
  snippet: string;
  /** Plain-text body (capped) when `includeBody` was requested. */
  body?: string;
  bodyTruncated?: boolean;
}

interface GmailPart {
  mimeType?: string;
  headers?: Array<{ name?: string; value?: string }>;
  body?: { data?: string; size?: number };
  parts?: GmailPart[];
}

function headerValue(headers: GmailPart['headers'], name: string): string {
  const found = headers?.find((h) => h.name?.toLowerCase() === name.toLowerCase());
  return found?.value ?? '';
}

/** Decodes Gmail base64url body data to UTF-8 text. */
export function decodeGmailBodyData(data: string): string {
  return Buffer.from(data, 'base64url').toString('utf8');
}

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

/** Crude HTML → text: drops style/script/comments and tags, decodes basic entities. */
export function htmlToText(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h\d)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(#\d+|#x[\da-f]+|[a-z]+);/gi, (m, e: string) => {
      if (e[0] === '#') {
        const code = e[1]?.toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1));
        return Number.isFinite(code) && code > 0 && code < 0x110000
          ? String.fromCodePoint(code)
          : m;
      }
      return ENTITIES[e.toLowerCase()] ?? m;
    })
    .replace(/[ \t\f\v\r]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n\n')
    .trim();
}

/** Prefers text/plain parts; falls back to stripped text/html. Caps the length. */
export function extractGmailPlainText(
  payload: GmailPart | undefined,
  maxChars = 4000
): { text: string; truncated: boolean } {
  if (!payload) return { text: '', truncated: false };
  const plain: string[] = [];
  const html: string[] = [];
  const walk = (part: GmailPart): void => {
    const mime = (part.mimeType ?? '').toLowerCase();
    if (part.body?.data) {
      if (mime === 'text/plain') plain.push(decodeGmailBodyData(part.body.data));
      else if (mime === 'text/html') html.push(decodeGmailBodyData(part.body.data));
    }
    for (const child of part.parts ?? []) walk(child);
  };
  walk(payload);
  let text = plain.join('\n').trim();
  if (!text && html.length) text = htmlToText(html.join('\n'));
  if (text.length > maxChars) return { text: `${text.slice(0, maxChars)}…`, truncated: true };
  return { text, truncated: false };
}

export async function gmailListMessages(
  input: RequestOpts & {
    query: string;
    maxResults: number;
    includeBody?: boolean;
    maxBodyChars?: number;
  }
): Promise<EmailMessage[]> {
  const listUrl = new URL('https://gmail.googleapis.com/gmail/v1/users/me/messages');
  listUrl.searchParams.set('q', input.query);
  listUrl.searchParams.set('maxResults', String(input.maxResults));
  const list = await googleJson<{ messages?: Array<{ id: string }> }>(listUrl, input, 'Gmail list');
  const ids = (list.messages ?? []).map((m) => m.id).slice(0, input.maxResults);

  const rows = await Promise.all(
    ids.map(async (id): Promise<EmailMessage | null> => {
      const url = new URL(
        `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(id)}`
      );
      url.searchParams.set('format', input.includeBody ? 'full' : 'metadata');
      if (!input.includeBody) {
        for (const h of ['Subject', 'From', 'Date']) url.searchParams.append('metadataHeaders', h);
      }
      let msg: { id: string; threadId?: string; snippet?: string; payload?: GmailPart };
      try {
        msg = await googleJson(url, input, 'Gmail get');
      } catch (err) {
        if (input.signal?.aborted) throw err;
        return null; // one unreadable message must not sink the whole list
      }
      const row: EmailMessage = {
        id: msg.id,
        threadId: msg.threadId,
        subject: headerValue(msg.payload?.headers, 'Subject') || '(no subject)',
        from: headerValue(msg.payload?.headers, 'From'),
        date: headerValue(msg.payload?.headers, 'Date') || undefined,
        snippet: htmlToText(msg.snippet ?? ''),
      };
      if (input.includeBody) {
        const { text, truncated } = extractGmailPlainText(msg.payload, input.maxBodyChars);
        if (text) row.body = text;
        if (truncated) row.bodyTruncated = true;
      }
      return row;
    })
  );
  return rows.filter((r): r is EmailMessage => r !== null);
}

// ── Calendar ──────────────────────────────────────────────────────────────

export interface CalendarEvent {
  id: string;
  summary: string;
  /** RFC 3339 date-time, or `YYYY-MM-DD` for all-day events. */
  start: string;
  end: string;
  allDay: boolean;
  location?: string;
  htmlLink?: string;
  status?: string;
}

interface RawEvent {
  id?: string;
  summary?: string;
  location?: string;
  htmlLink?: string;
  status?: string;
  start?: { dateTime?: string; date?: string };
  end?: { dateTime?: string; date?: string };
}

function toEvent(e: RawEvent, fallback?: { summary: string; start: string; end: string }) {
  return {
    id: e.id!,
    summary: e.summary ?? fallback?.summary ?? '(no title)',
    start: e.start?.dateTime ?? e.start?.date ?? fallback?.start ?? '',
    end: e.end?.dateTime ?? e.end?.date ?? fallback?.end ?? '',
    allDay: !e.start?.dateTime && Boolean(e.start?.date),
    location: e.location || undefined,
    htmlLink: e.htmlLink,
    status: e.status,
  } satisfies CalendarEvent;
}

const EVENTS_URL = 'https://www.googleapis.com/calendar/v3/calendars/primary/events';

export async function calendarListEvents(
  input: RequestOpts & {
    timeMinIso: string;
    timeMaxIso: string;
    timeZone?: string;
    maxResults: number;
    query?: string;
  }
): Promise<CalendarEvent[]> {
  const url = new URL(EVENTS_URL);
  url.searchParams.set('timeMin', input.timeMinIso);
  url.searchParams.set('timeMax', input.timeMaxIso);
  url.searchParams.set('singleEvents', 'true');
  url.searchParams.set('orderBy', 'startTime');
  url.searchParams.set('maxResults', String(input.maxResults));
  if (input.timeZone) url.searchParams.set('timeZone', input.timeZone);
  if (input.query) url.searchParams.set('q', input.query);
  const data = await googleJson<{ items?: RawEvent[] }>(url, input, 'Calendar list');
  return (data.items ?? []).filter((e) => e.id && e.status !== 'cancelled').map((e) => toEvent(e));
}

export async function calendarCreateEvent(
  input: RequestOpts & {
    summary: string;
    /** Local wall-clock date-time (`YYYY-MM-DDTHH:mm[:ss]`) in `timeZone`. */
    start: string;
    end: string;
    timeZone: string;
    description?: string;
    location?: string;
  }
): Promise<CalendarEvent> {
  const body = {
    summary: input.summary,
    description: input.description,
    location: input.location,
    start: { dateTime: input.start, timeZone: input.timeZone },
    end: { dateTime: input.end, timeZone: input.timeZone },
  };
  const data = await googleJson<RawEvent>(EVENTS_URL, input, 'Calendar create', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!data.id) throw new GoogleApiError('Calendar create: no event id', 502);
  return toEvent(data, { summary: input.summary, start: input.start, end: input.end });
}
