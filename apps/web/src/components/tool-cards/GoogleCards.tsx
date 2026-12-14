import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { ToolCallRecord } from '../../types/chat';
import type { ToolCardProps } from './types';
import { AlertIcon } from './icons';
import { ToolDisclosure } from './ToolDisclosure';
import { ResultCard } from './ResultCard';
import { cardWhen } from './card-format';

/* ── Google integration tool cards ── list_calendar_events,
 * create_calendar_event and read_email (apps/api/src/tools/google.ts).
 * Everything shown here is third-party content: it is rendered as plain text
 * (React escapes it), and the only links followed are Google Calendar's own. */

export interface CalendarEventView {
  id: string;
  summary: string;
  start: string;
  end: string;
  allDay?: boolean;
  location?: string;
  htmlLink?: string;
}

interface EmailView {
  id: string;
  subject: string;
  from: string;
  date?: string;
  snippet: string;
  body?: string;
}

type GoogleResult =
  | { status: 'ok'; events?: CalendarEventView[]; messages?: EmailView[] }
  | { status: 'created'; event: CalendarEventView }
  | { status: 'needs_google'; reason?: string }
  | { status: 'invalid_input' | 'error'; message?: string };

function resultOf(call: ToolCallRecord): GoogleResult | undefined {
  const r = call.result as GoogleResult | undefined;
  return r && typeof r === 'object' && typeof r.status === 'string' ? r : undefined;
}

/** Only Google Calendar URLs become links (the API returns `htmlLink`). */
export function safeCalendarLink(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:') return undefined;
    if (u.hostname === 'calendar.google.com') return u.toString();
    if (u.hostname === 'www.google.com' && u.pathname.startsWith('/calendar')) return u.toString();
  } catch {
    // not a URL
  }
  return undefined;
}

function formatWhen(event: CalendarEventView, locale: string): string {
  try {
    if (event.allDay) {
      // All-day events carry plain dates; format them without a timezone shift.
      const d = new Date(`${event.start}T00:00:00`);
      return new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(d);
    }
    const start = new Date(event.start);
    const end = new Date(event.end);
    if (Number.isNaN(start.getTime())) return event.start;
    const day = new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(start);
    const time = new Intl.DateTimeFormat(locale, { timeStyle: 'short' });
    const endText = Number.isNaN(end.getTime()) ? '' : ` – ${time.format(end)}`;
    return `${day}, ${time.format(start)}${endText}`;
  } catch {
    return event.start;
  }
}

function CalendarIcon() {
  return (
    <svg
      className="w-3.5 h-3.5 shrink-0"
      fill="none"
      stroke="currentColor"
      viewBox="0 0 24 24"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <rect x="3" y="5" width="18" height="16" rx="2" />
      <line x1="3" y1="10" x2="21" y2="10" />
      <line x1="8" y1="3" x2="8" y2="7" />
      <line x1="16" y1="3" x2="16" y2="7" />
    </svg>
  );
}

function MailIcon() {
  return (
    <svg
      className="w-3.5 h-3.5 shrink-0"
      fill="none"
      stroke="currentColor"
      viewBox="0 0 24 24"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <polyline points="3 7 12 13 21 7" />
    </svg>
  );
}

const LINK =
  'w-fit underline underline-offset-[3px] decoration-[color:var(--accent-line)] hover:decoration-current';

/** Shared provenance line + collapsible panel, mirroring the other tool cards. */
function ToolChip({
  icon,
  label,
  pending,
  children,
}: {
  icon: ReactNode;
  label: string;
  pending: boolean;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <ToolDisclosure
      icon={icon}
      label={label}
      meta={pending ? t('chat.message.toolCard.pending') : undefined}
      state={pending ? 'running' : 'done'}
    >
      {children}
    </ToolDisclosure>
  );
}

/** Not connected / failure line for one call. */
function StatusLine({ result }: { result: GoogleResult | undefined }) {
  const { t } = useTranslation();
  if (!result) return null;
  if (result.status === 'needs_google') {
    return (
      <p className="text-xs" style={{ color: 'var(--text-2)' }}>
        {t(
          result.reason === 'missing_scope'
            ? 'chat.message.google.missingScope'
            : 'chat.message.google.notConnected'
        )}{' '}
        <a href="/settings?tab=connectors" className={LINK} style={{ color: 'var(--accent-text)' }}>
          {t('chat.message.google.openSettings')}
        </a>
      </p>
    );
  }
  if (result.status === 'error' || result.status === 'invalid_input') {
    return (
      <p className="inline-flex items-center gap-1.5 text-xs" style={{ color: 'var(--danger)' }}>
        <AlertIcon />
        {t('chat.message.google.failed')}
      </p>
    );
  }
  return null;
}

/**
 * Every call came back «Google is not connected» (or revoked / missing a
 * permission): the reason, when they all share it. The card then says it
 * ONCE as a single line with the way out, never N copies of the same notice.
 */
export function sharedNeedsGoogle(calls: readonly ToolCallRecord[]): string | null {
  if (calls.length === 0) return null;
  const reasons = new Set<string>();
  for (const call of calls) {
    const r = resultOf(call);
    if (r?.status !== 'needs_google') return null;
    reasons.add(r.reason ?? 'not_connected');
  }
  return reasons.size === 1 ? [...reasons][0]! : null;
}

/** «Google Calendar no está conectado · Conectar», one line, links to Conectores. */
function NotConnectedLine({
  icon,
  service,
  reason,
}: {
  icon: ReactNode;
  service: 'calendar' | 'gmail';
  reason: string;
}) {
  const { t } = useTranslation();
  const text =
    reason === 'missing_scope'
      ? t('chat.message.google.missingScope')
      : t(
          service === 'gmail'
            ? 'chat.message.google.gmailNotConnected'
            : 'chat.message.google.calendarNotConnected'
        );
  const action = t(
    reason === 'not_connected' ? 'chat.message.google.connect' : 'chat.message.google.reconnect'
  );
  return (
    <p
      className="mb-2 inline-flex max-w-full flex-wrap items-center gap-x-1.5 gap-y-0.5 py-1 text-xs font-medium"
      style={{ color: 'var(--text-2)' }}
    >
      <span className="inline-flex shrink-0" style={{ color: 'var(--accent)' }}>
        {icon}
      </span>
      <span className="min-w-0">{text}</span>
      <span aria-hidden style={{ color: 'var(--text-3)' }}>
        ·
      </span>
      <a href="/settings?tab=connectors" className={LINK} style={{ color: 'var(--accent-text)' }}>
        {action}
      </a>
    </p>
  );
}

/** Status lines, each distinct one once (the same failure N times reads once). */
function distinctStatusKey(result: GoogleResult | undefined): string | null {
  if (!result) return null;
  if (result.status === 'needs_google') return `needs:${result.reason ?? ''}`;
  if (result.status === 'error' || result.status === 'invalid_input') return 'failed';
  return null;
}

const ROW = 'flex min-w-0 flex-col gap-0.5 py-1.5 text-xs';
const LIST = 'flex flex-col divide-y divide-[color:var(--border)] -my-1.5';

function EventRow({ event, locale }: { event: CalendarEventView; locale: string }) {
  const { t } = useTranslation();
  const link = safeCalendarLink(event.htmlLink);
  return (
    <li className={ROW}>
      <span className="text-[13px] font-medium" style={{ color: 'var(--text-1)' }}>
        {event.summary}
      </span>
      <span className="tnum" style={{ color: 'var(--text-3)' }}>
        {formatWhen(event, locale)}
        {event.location ? ` · ${event.location}` : ''}
      </span>
      {link && (
        <a
          href={link}
          target="_blank"
          rel="noopener noreferrer"
          className={LINK}
          style={{ color: 'var(--accent-text)' }}
        >
          {t('chat.message.google.openInCalendar')}
        </a>
      )}
    </li>
  );
}

/**
 * The landing-style event card for a created event: what, when (large), where.
 * Shared with the native agenda cards (`AgendaCards.tsx`), which pass their
 * own tag and an extra line (repetition, «movido»).
 */
export function EventCard({
  event,
  tag,
  extra,
}: {
  event: CalendarEventView;
  tag?: string;
  extra?: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const when =
    (!event.allDay &&
      cardWhen(event.start, i18n.language, {
        today: t('app.card.today'),
        tomorrow: t('app.card.tomorrow'),
      })) ||
    formatWhen(event, i18n.language || 'en');
  const end = new Date(event.end);
  const endTime =
    !event.allDay && !Number.isNaN(end.getTime())
      ? new Intl.DateTimeFormat(i18n.language, {
          hour: '2-digit',
          minute: '2-digit',
          hourCycle: 'h23',
        }).format(end)
      : null;
  const link = safeCalendarLink(event.htmlLink);
  return (
    <ResultCard kind="event" icon="calendar" tag={tag ?? t('app.card.event')}>
      <p className="res__title">{event.summary}</p>
      <p className="res__when tnum">
        {when}
        {endTime && <span className="res__until"> – {endTime}</span>}
      </p>
      {event.location && <p className="meta">{event.location}</p>}
      {extra}
      {link && (
        <a
          href={link}
          target="_blank"
          rel="noopener noreferrer"
          className={`text-xs ${LINK}`}
          style={{ color: 'var(--accent-text)' }}
        >
          {t('chat.message.google.openInCalendar')}
        </a>
      )}
    </ResultCard>
  );
}

/** Card for `list_calendar_events` and `create_calendar_event`. */
export function GoogleCalendarCard({ toolName, calls }: ToolCardProps) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language || 'en';
  const creating = toolName === 'create_calendar_event';
  const created = calls
    .map(resultOf)
    .filter((r): r is Extract<GoogleResult, { status: 'created' }> => r?.status === 'created');
  if (creating && created.length === calls.length && created.length > 0) {
    return (
      <>
        {created.map((r) => (
          <EventCard key={r.event.id} event={r.event} />
        ))}
      </>
    );
  }
  const needs = sharedNeedsGoogle(calls);
  if (needs) return <NotConnectedLine icon={<CalendarIcon />} service="calendar" reason={needs} />;
  const count = calls.length;
  const base = creating ? 'chat.message.google.createdEvent' : 'chat.message.google.listedEvents';
  const label = t(count === 1 ? `${base}.one` : `${base}.other`, { count });
  const pending = calls.some((c) => c.result === undefined);
  const seen = new Set<string>();

  return (
    <ToolChip icon={<CalendarIcon />} label={label} pending={pending}>
      {calls.map((call, i) => {
        const result = resultOf(call);
        const statusKey = distinctStatusKey(result);
        if (statusKey) {
          if (seen.has(statusKey)) return null;
          seen.add(statusKey);
        }
        if (result?.status === 'created') {
          return (
            <ul key={i} className={LIST}>
              <EventRow event={result.event} locale={locale} />
            </ul>
          );
        }
        if (result?.status === 'ok') {
          const events = result.events ?? [];
          return events.length === 0 ? (
            <p key={i} className="text-xs" style={{ color: 'var(--text-3)' }}>
              {t('chat.message.google.noEvents')}
            </p>
          ) : (
            <ul key={i} className={LIST}>
              {events.map((event) => (
                <EventRow key={event.id} event={event} locale={locale} />
              ))}
            </ul>
          );
        }
        return <StatusLine key={i} result={result} />;
      })}
    </ToolChip>
  );
}

/** Card for `read_email`: subjects, senders and snippets as plain text. */
export function EmailCard({ calls }: ToolCardProps) {
  const { t } = useTranslation();
  const needs = sharedNeedsGoogle(calls);
  if (needs) return <NotConnectedLine icon={<MailIcon />} service="gmail" reason={needs} />;
  const count = calls.length;
  const label = t(
    count === 1 ? 'chat.message.google.readEmail.one' : 'chat.message.google.readEmail.other',
    { count }
  );
  const pending = calls.some((c) => c.result === undefined);
  const seen = new Set<string>();

  return (
    <ToolChip icon={<MailIcon />} label={label} pending={pending}>
      {calls.map((call, i) => {
        const result = resultOf(call);
        const statusKey = distinctStatusKey(result);
        if (statusKey) {
          if (seen.has(statusKey)) return null;
          seen.add(statusKey);
        }
        if (result?.status !== 'ok') return <StatusLine key={i} result={result} />;
        const messages = result.messages ?? [];
        if (messages.length === 0) {
          return (
            <p key={i} className="text-xs" style={{ color: 'var(--text-3)' }}>
              {t('chat.message.google.noEmails')}
            </p>
          );
        }
        return (
          <ul key={i} className={LIST}>
            {messages.map((m) => (
              <li key={m.id} className={ROW}>
                <span className="text-[13px] font-medium" style={{ color: 'var(--text-1)' }}>
                  {m.subject}
                </span>
                <span className="truncate" style={{ color: 'var(--text-3)' }}>
                  {m.from}
                  {m.date ? ` · ${m.date}` : ''}
                </span>
                {m.snippet && <span style={{ color: 'var(--text-2)' }}>{m.snippet}</span>}
              </li>
            ))}
          </ul>
        );
      })}
    </ToolChip>
  );
}
