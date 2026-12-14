import { api, apiBlob, apiDelete, apiPatch, apiPost, apiPut } from './api-client';

/** Client for the `/assistant` REST surface (Tasks view, inbox, briefing). */

export interface ReminderItem {
  id: string;
  text: string;
  /** UTC ISO instant. */
  dueAt: string;
  dueAtLocal: string;
  timezone: string;
  status: 'pending' | 'delivered' | 'cancelled' | 'failed' | string;
  /** Present when the reminder repeats. */
  repeat?: RepeatView | null;
  snoozedUntil?: string | null;
  /** The person it is about (phase 2), with a phone to call. */
  contact?: ReminderContact | null;
}

export interface ReminderContact {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
}

/** A person in the user's contacts. */
export interface ContactItem {
  id: string;
  name: string;
  aliases: string[];
  phones: string[];
  emails: string[];
  /** `YYYY-MM-DD`, or `--MM-DD` when the year is unknown. */
  birthday: string | null;
  /** Local day of the next birthday (today counts). */
  nextBirthday: string | null;
  daysToBirthday: number | null;
  /** Age turned on the next birthday, when the year is known. */
  turns: number | null;
  notes: string | null;
}

export type ContactInput = Partial<
  Pick<ContactItem, 'name' | 'aliases' | 'phones' | 'emails' | 'birthday' | 'notes'>
>;

/** A contact's birthday on an agenda day. */
export interface BirthdayItem {
  contactId: string;
  name: string;
  day: string;
  turns: number | null;
  phone: string | null;
}

/** Web Push state for this user and server. */
export interface PushSettings {
  /** The server has VAPID keys (otherwise notices stay in the bell). */
  configured: boolean;
  publicKey: string | null;
  /** Browsers of this user that receive notices. */
  subscriptions: number;
}

export type DataKind = 'agenda' | 'contacts' | 'tasks' | 'notes';
export type DataFormat = 'ics' | 'vcf' | 'md' | 'csv';

export interface ImportResult {
  status: 'imported' | 'empty';
  imported: number;
  skipped: number;
  warnings: string[];
}

/** Recurrence as the API describes it (RRULE subset). */
export interface RepeatView {
  freq: 'daily' | 'weekly' | 'monthly' | 'yearly';
  interval: number;
  byDay?: string[];
  byMonthDay?: number[];
  until?: string;
  count?: number;
}

/** One occurrence of a native agenda event. */
export interface AgendaEventItem {
  id: string;
  title: string;
  start: string;
  end: string | null;
  startLocal: string;
  endLocal: string | null;
  day: string;
  allDay: boolean;
  timezone: string;
  location: string | null;
  notes: string | null;
  repeat: RepeatView | null;
  recurring: boolean;
  alertsMin: number[];
  occurrenceStart: string;
  moved: boolean;
  source?: string;
}

export interface TaskItem {
  id: string;
  title: string;
  notes: string | null;
  list: { id: string; name: string } | null;
  parentId: string | null;
  due: string | null;
  dueLocal: string | null;
  dueAllDay: boolean;
  priority: number;
  status: 'pending' | 'done' | string;
  completedAt: string | null;
  overdue: boolean;
}

export interface TaskListItem {
  id: string;
  name: string;
  pending: number;
  done: number;
}

export interface AgendaDay {
  day: string;
  events: AgendaEventItem[];
  tasks: TaskItem[];
  reminders: ReminderItem[];
  /** Contacts' birthdays that day (phase 2; absent from older servers). */
  birthdays?: BirthdayItem[];
}

export interface AgendaRange {
  status: 'ok';
  from: string;
  to: string;
  timezone: string;
  days: AgendaDay[];
  overdueTasks: TaskItem[];
}

export interface NewEventInput {
  title: string;
  start: string;
  durationMinutes?: number;
  allDay?: boolean;
  location?: string;
  repeat?: Pick<RepeatView, 'freq'> & Partial<RepeatView>;
  allowConflict?: boolean;
}

/** `PATCH /assistant/events/:id`: one occurrence of a series (`occurrence`) or the whole event. */
export interface EventUpdateInput {
  scope: 'one' | 'series';
  occurrence?: string;
  title?: string;
  start?: string;
  durationMinutes?: number;
  allowConflict?: boolean;
}

export interface NoteItem {
  id: string;
  content: string;
  createdAt: string;
  updatedAt?: string | null;
  reminderId: string | null;
  /** Lower-case tags without «#» (phase 2). */
  tags?: string[];
}

export interface NotificationItem {
  id: string;
  kind: 'reminder' | 'event' | 'briefing' | 'system' | string;
  title: string;
  body: string;
  reminderId: string | null;
  conversationId: string | null;
  readAt: string | null;
  createdAt: string;
}

export interface BriefingSettings {
  enabled: boolean;
  time: string;
  timezone: string;
  providerId: string | null;
  modelId: string | null;
  lastSentDay: string | null;
  lastError: string | null;
  deliveryEnabled: boolean;
}

export interface AssistantStatus {
  deliveryEnabled: boolean;
  message?: string;
}

/** Browser IANA timezone, when the runtime exposes it. */
export function browserTimezone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
}

function withTz(path: string): string {
  const tz = browserTimezone();
  if (!tz) return path;
  return `${path}${path.includes('?') ? '&' : '?'}tz=${encodeURIComponent(tz)}`;
}

const fresh = <T>(path: string) => api<T>(path, { method: 'GET', skipCache: true });

const q = encodeURIComponent;

export const assistantApi = {
  agenda: (from: string, to: string = from) =>
    fresh<AgendaRange>(withTz(`/assistant/agenda?from=${q(from)}&to=${q(to)}`)),
  createEvent: (body: NewEventInput) =>
    apiPost<{ status: 'created'; event: AgendaEventItem }>(withTz('/assistant/events'), body),
  updateEvent: (id: string, body: EventUpdateInput) =>
    apiPatch<{ status: 'updated'; event: AgendaEventItem }>(
      withTz(`/assistant/events/${q(id)}`),
      body
    ),
  cancelEvent: (id: string, body: { scope: 'one' | 'series'; occurrence?: string }) =>
    apiPost<{ status: string }>(withTz(`/assistant/events/${q(id)}/cancel`), body),
  tasks: (opts: { listId?: string; status?: 'pending' | 'done' | 'all' } = {}) =>
    fresh<{ items: TaskItem[] }>(
      withTz(
        `/assistant/tasks?status=${opts.status ?? 'pending'}${opts.listId ? `&listId=${q(opts.listId)}` : ''}`
      )
    ),
  addTasks: (body: { items: Array<{ title: string; due?: string }>; list?: string }) =>
    apiPost<{ status: 'created'; tasks: TaskItem[] }>(withTz('/assistant/tasks'), body),
  setTaskDone: (id: string, done: boolean) =>
    apiPatch<{ status: string; task: TaskItem }>(withTz(`/assistant/tasks/${q(id)}`), { done }),
  deleteTask: (id: string) => apiDelete(`/assistant/tasks/${q(id)}`),
  lists: () => fresh<{ lists: TaskListItem[] }>('/assistant/lists'),
  createList: (name: string) =>
    apiPost<{ list: { id: string; name: string }; created: boolean }>('/assistant/lists', { name }),
  deleteList: (id: string) => apiDelete(`/assistant/lists/${q(id)}`),
  snoozeReminder: (id: string, minutes: number) =>
    apiPost<{ status: string; until: string }>(withTz(`/assistant/reminders/${q(id)}/snooze`), {
      minutes,
    }),
  reminderDone: (id: string) =>
    apiPost<{ status: string }>(`/assistant/reminders/${q(id)}/done`, {}),
  status: () => fresh<AssistantStatus>('/assistant/status'),
  reminders: (status: 'pending' | 'all') =>
    fresh<{ items: ReminderItem[] }>(withTz(`/assistant/reminders?status=${status}&limit=100`)),
  cancelReminder: (id: string) =>
    apiPost<{ status: string }>(`/assistant/reminders/${encodeURIComponent(id)}/cancel`, {}),
  notes: () => fresh<{ items: NoteItem[] }>('/assistant/notes?limit=100'),
  deleteNote: (id: string) => apiDelete(`/assistant/notes/${encodeURIComponent(id)}`),
  notifications: () =>
    fresh<{ items: NotificationItem[]; unreadCount: number }>('/assistant/notifications?limit=30'),
  unreadCount: () => fresh<{ count: number }>('/assistant/notifications/unread-count'),
  markRead: (id: string) =>
    apiPost<{ ok: boolean }>(`/assistant/notifications/${encodeURIComponent(id)}/read`, {}),
  markAllRead: () => apiPost<{ updated: number }>('/assistant/notifications/read-all', {}),
  briefing: () => fresh<BriefingSettings>(withTz('/assistant/briefing')),
  saveBriefing: (
    body: Pick<BriefingSettings, 'enabled' | 'time' | 'timezone' | 'providerId' | 'modelId'>
  ) => apiPut<BriefingSettings>('/assistant/briefing', body),
  // Phase 2: notes edit / search, contacts, browser notifications, data.
  searchNotes: (opts: { q?: string; tag?: string }) =>
    fresh<{ items: NoteItem[] }>(
      `/assistant/notes?limit=100${opts.q ? `&q=${q(opts.q)}` : ''}${opts.tag ? `&tag=${q(opts.tag)}` : ''}`
    ),
  updateNote: (id: string, body: { content?: string; tags?: string[] }) =>
    apiPatch<{ status: 'updated'; note: NoteItem }>(`/assistant/notes/${q(id)}`, body),
  contacts: (query?: string) =>
    fresh<{ status: 'ok'; contacts: ContactItem[]; total: number }>(
      withTz(`/assistant/contacts?limit=200${query ? `&q=${q(query)}` : ''}`)
    ),
  createContact: (body: ContactInput & { name: string }) =>
    apiPost<{ status: 'created'; contact: ContactItem }>(withTz('/assistant/contacts'), body),
  updateContact: (id: string, body: ContactInput) =>
    apiPatch<{ status: 'updated'; contact: ContactItem }>(
      withTz(`/assistant/contacts/${q(id)}`),
      body
    ),
  deleteContact: (id: string) => apiDelete(`/assistant/contacts/${q(id)}`),
  push: () => fresh<PushSettings>('/assistant/push'),
  savePushSubscription: (sub: PushSubscriptionJSON) =>
    apiPost<{ ok: boolean }>('/assistant/push/subscription', {
      endpoint: sub.endpoint,
      keys: { p256dh: sub.keys?.p256dh, auth: sub.keys?.auth },
    }),
  removePushSubscription: (endpoint: string) =>
    api<void>('/assistant/push/subscription', {
      method: 'DELETE',
      body: JSON.stringify({ endpoint }),
    }),
  exportFile: (kind: DataKind, format: DataFormat, lang: string) =>
    apiBlob(
      withTz(
        `/assistant/export/${kind}?format=${format}&lang=${lang.startsWith('en') ? 'en' : 'es'}`
      )
    ),
  importFile: (kind: DataKind, content: string, format?: DataFormat) =>
    apiPost<ImportResult>(withTz(`/assistant/import/${kind}`), {
      content,
      ...(format ? { format } : {}),
    }),
};

/** Event the web app dispatches when notifications change (read, new). */
export const NOTIFICATIONS_CHANGED_EVENT = 'r8e:notifications-changed';
