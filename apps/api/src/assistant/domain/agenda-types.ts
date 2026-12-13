/**
 * Native assistant: agenda events, task lists and tasks (phase 1 of
 * openspec/changes/native-assistant).
 *
 * Multi-tenant rule (same as ./types.ts): every port method that reads or
 * mutates user data takes the `userId` and the adapters MUST filter by it. A
 * foreign id behaves exactly like a missing one.
 */

export const EVENT_STATUSES = ['confirmed', 'cancelled'] as const;
export const TASK_STATUSES = ['pending', 'done'] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export interface AgendaEvent {
  id: string;
  userId: string;
  title: string;
  notes: string | null;
  location: string | null;
  /** First occurrence (UTC). All-day: local midnight of the day in `timezone`. */
  start: Date;
  /** End of the first occurrence; null = no duration given. */
  end: Date | null;
  allDay: boolean;
  timezone: string;
  rrule: string | null;
  exdates: Date[];
  alertsMin: number[];
  conversationId: string | null;
  source: string;
  status: string;
  createdAt: Date;
  /** Origin id of an imported event (`ics:<UID>`), for re-import without duplicates. */
  externalId?: string | null;
}

export interface EventOverride {
  eventId: string;
  originalStart: Date;
  start: Date;
  end: Date | null;
  title: string | null;
}

export type NewEvent = Pick<
  AgendaEvent,
  | 'userId'
  | 'title'
  | 'notes'
  | 'location'
  | 'start'
  | 'end'
  | 'allDay'
  | 'timezone'
  | 'rrule'
  | 'alertsMin'
  | 'conversationId'
> &
  Partial<Pick<AgendaEvent, 'exdates' | 'externalId'>>;

export type EventPatch = Partial<
  Pick<
    AgendaEvent,
    | 'title'
    | 'notes'
    | 'location'
    | 'start'
    | 'end'
    | 'allDay'
    | 'timezone'
    | 'rrule'
    | 'exdates'
    | 'alertsMin'
    | 'status'
  >
>;

export interface AgendaRepository {
  createEvent(input: NewEvent): Promise<AgendaEvent>;
  getEvent(userId: string, id: string): Promise<AgendaEvent | null>;
  /**
   * Confirmed events that may have an occurrence overlapping `[from, to)`:
   * every recurring event that starts before `to`, plus one-off events
   * overlapping the window (a missing end counts as the default duration).
   */
  findEventsInRange(userId: string, from: Date, to: Date): Promise<AgendaEvent[]>;
  /** Null when the event is not the user's. */
  updateEvent(userId: string, id: string, patch: EventPatch): Promise<AgendaEvent | null>;
  listOverrides(userId: string, eventIds: readonly string[]): Promise<EventOverride[]>;
  /** False when the event is not the user's. */
  upsertOverride(userId: string, override: EventOverride): Promise<boolean>;
  /** Every confirmed event of the user (export), oldest first. */
  allEvents(userId: string, limit: number): Promise<AgendaEvent[]>;
  /** Which of these external ids the user already has (re-import). */
  existingExternalIds(userId: string, externalIds: readonly string[]): Promise<string[]>;
}

export interface TaskList {
  id: string;
  userId: string;
  name: string;
  createdAt: Date;
}

export interface TaskListSummary extends TaskList {
  pending: number;
  done: number;
}

export interface Task {
  id: string;
  userId: string;
  listId: string | null;
  parentId: string | null;
  title: string;
  notes: string | null;
  dueAt: Date | null;
  dueAllDay: boolean;
  timezone: string | null;
  priority: number;
  status: TaskStatus | string;
  completedAt: Date | null;
  conversationId: string | null;
  createdAt: Date;
}

export type NewTask = Pick<
  Task,
  | 'userId'
  | 'listId'
  | 'parentId'
  | 'title'
  | 'notes'
  | 'dueAt'
  | 'dueAllDay'
  | 'timezone'
  | 'priority'
  | 'conversationId'
>;

export type TaskPatch = Partial<
  Pick<
    Task,
    'title' | 'notes' | 'dueAt' | 'dueAllDay' | 'timezone' | 'priority' | 'status' | 'listId'
  > & { completedAt: Date | null }
>;

export interface TaskFilter {
  status: TaskStatus | 'all';
  listId?: string;
  /** Only tasks with a due date before this instant. */
  dueBefore?: Date;
  /** Only tasks with a due date at or after this instant. */
  dueFrom?: Date;
  limit: number;
}

export interface TodoRepository {
  listLists(userId: string): Promise<TaskListSummary[]>;
  getList(userId: string, id: string): Promise<TaskList | null>;
  /** Idempotent on (userId, name): returns the existing list when it exists. */
  createList(userId: string, name: string): Promise<{ list: TaskList; created: boolean }>;
  deleteList(userId: string, id: string): Promise<boolean>;
  createTasks(inputs: readonly NewTask[]): Promise<Task[]>;
  listTasks(userId: string, filter: TaskFilter): Promise<Task[]>;
  getTasks(userId: string, ids: readonly string[]): Promise<Task[]>;
  updateTask(userId: string, id: string, patch: TaskPatch): Promise<Task | null>;
  deleteTask(userId: string, id: string): Promise<boolean>;
}
