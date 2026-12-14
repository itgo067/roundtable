/**
 * Assistant domain (reminders, notes, notifications, daily briefing).
 *
 * Hexagonal `assistant` module (domain / application / infrastructure), adapted to
 * Roundtable: there is no "rolling conversation", tools live in normal chats
 * and the delivery surface is the in-app notification inbox.
 *
 * Multi-tenant rule: every port method that reads or mutates user data takes
 * the `userId` and the adapters MUST filter by it.
 */

export const REMINDER_STATUSES = ['pending', 'delivered', 'cancelled', 'failed'] as const;
export type ReminderStatus = (typeof REMINDER_STATUSES)[number];

export interface Reminder {
  id: string;
  userId: string;
  text: string;
  dueAt: Date;
  status: ReminderStatus | string;
  timezone: string | null;
  conversationId: string | null;
  deliveredAt: Date | null;
  createdAt: Date;
  /** Recurrence (RRULE subset, ./recurrence.ts); `dueAt` is the next occurrence. */
  rrule?: string | null;
  exdates?: Date[];
  /** «Posponer»: delivered again at this instant, once. */
  snoozedUntil?: Date | null;
  /** The person it is about (phase 2, `Contact`). */
  contactId?: string | null;
}

export type ReminderPatch = Partial<
  Pick<Reminder, 'text' | 'dueAt' | 'status' | 'timezone' | 'rrule' | 'snoozedUntil'>
>;

export interface Note {
  id: string;
  userId: string;
  content: string;
  reminderId: string | null;
  /** Lower-case tags without «#» (phase 2). */
  tags?: string[];
  createdAt: Date;
  updatedAt?: Date;
}

export type NotePatch = Partial<Pick<Note, 'content'>> & { tags?: string[] };

export type NotificationKind = 'reminder' | 'event' | 'briefing' | 'system';

export interface Notification {
  id: string;
  userId: string;
  kind: NotificationKind | string;
  title: string;
  body: string;
  reminderId: string | null;
  conversationId: string | null;
  readAt: Date | null;
  createdAt: Date;
}

export interface BriefingSettings {
  userId: string;
  enabled: boolean;
  /** Local `HH:mm`. */
  time: string;
  timezone: string;
  providerId: string | null;
  modelId: string | null;
  lastSentDay: string | null;
  lastError: string | null;
}

/** Reminders + notes persistence (user-scoped). */
export interface TasksRepository {
  createReminder(input: {
    userId: string;
    text: string;
    dueAt: Date;
    timezone: string | null;
    conversationId: string | null;
    rrule?: string | null;
    contactId?: string | null;
  }): Promise<Reminder>;
  getReminder(userId: string, id: string): Promise<Reminder | null>;
  /** Null when the reminder is not the user's. */
  updateReminder(userId: string, id: string, patch: ReminderPatch): Promise<Reminder | null>;
  listReminders(
    userId: string,
    filter: { status: ReminderStatus | 'all'; limit: number }
  ): Promise<Reminder[]>;
  /** Pending → cancelled. Returns the row as it is after the call, or null if not owned. */
  cancelReminder(
    userId: string,
    id: string
  ): Promise<{ outcome: 'cancelled' | 'not_found' | 'not_pending'; status?: string }>;
  createNote(input: {
    userId: string;
    content: string;
    reminderId: string | null;
    tags?: string[];
  }): Promise<Note>;
  getNote(userId: string, id: string): Promise<Note | null>;
  /** Null when the note is not the user's. */
  updateNote(userId: string, id: string, patch: NotePatch): Promise<Note | null>;
  /** Newest first; `query` = substring (case-insensitive), `tag` = has that tag. */
  listNotes(
    userId: string,
    filter: { limit: number; query?: string; tag?: string }
  ): Promise<Note[]>;
  /** True when a note owned by the user was deleted. */
  deleteNote(userId: string, id: string): Promise<boolean>;
}

/** Notification inbox persistence. */
export interface NotificationsRepository {
  /** Idempotent on `dedupeKey`: returns the existing row instead of a duplicate. */
  create(input: {
    userId: string;
    kind: NotificationKind;
    title: string;
    body: string;
    reminderId?: string | null;
    conversationId?: string | null;
    dedupeKey?: string | null;
  }): Promise<{ id: string; created: boolean }>;
}
